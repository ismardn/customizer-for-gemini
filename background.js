importScripts('utils.js', 'settings.js', 'folders-common.js', 'bookmarks-sync.js');

const utils = globalThis.GeminiCustomizerUtils;
const bookmarksSync = globalThis.GeminiBookmarksSync;
const calculateResetEpochMs = utils ? utils.calculateResetEpochMs : () => null;
const resolveModelPromptThreshold =
  utils && typeof utils.resolveModelPromptThreshold === 'function'
    ? utils.resolveModelPromptThreshold
    : (_m, _map, g) => ({ threshold: parseInt(g, 10) || 3, isOverride: false, matchedKey: null });
const advanceWeightedPromptProgress =
  utils && typeof utils.advanceWeightedPromptProgress === 'function'
    ? utils.advanceWeightedPromptProgress
    : (p, t) => {
        if (!t || t <= 0) return { progress: p || 0, triggered: false, delta: 0 };
        const next = (p || 0) + 1 / t;
        if (next >= 1 - 1e-6) return { progress: 0, triggered: true, delta: 1 / t };
        return { progress: Math.round(next * 1e9) / 1e9, triggered: false, delta: 1 / t };
      };

const DEFAULT_REFRESH_INTERVAL_MINUTES = 0;
const DEFAULT_PROMPT_REFRESH_THRESHOLD = 3;
const EXTRACTION_COOLDOWN_MS = 60000;
const RESET_REFRESH_COOLDOWN_MS = 15000;
const EXTRACTION_LOCK_TTL_MS = 20000;
const BOOKMARKS_SYNC_ALARM_NAME = 'sync_bookmarks_periodic';
const BOOKMARKS_SYNC_PERIOD_MINUTES = 15;
const DEV_QUOTA_STATS_KEY = 'gem_dev_quota_stats';
const DEV_QUOTA_SIM_KEY = 'gem_dev_quota_sim';
const DEV_FLAG_PATH = 'dev/dev-mode.local.json';
const MAX_DEV_QUOTA_EVENTS = 40;

const USAGE_URL_RE = /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;

// Fallback in-memory session state when chrome.storage.session is unavailable
const memorySessionState = {
  extractionLockUntil: 0,
  extractionTabId: null,
  lastExtractionTimestamp: 0
};

let promptCounterQueue = Promise.resolve();
let extractionDispatchInFlight = false;
let devStatsQueue = Promise.resolve();
let devFlagPromise = null;

function isDevModeEnabled() {
  if (devFlagPromise) return devFlagPromise;
  devFlagPromise = (async () => {
    try {
      if (typeof fetch !== 'function' || !chrome.runtime?.getURL) {
        return false;
      }
      const res = await fetch(chrome.runtime.getURL(DEV_FLAG_PATH), { cache: 'no-store' });
      if (!res || !res.ok) return false;
      const data = await res.json();
      return Boolean(data && data.enabled === true);
    } catch (_) {
      return false;
    }
  })();
  return devFlagPromise;
}

function createEmptyDevQuotaStats() {
  return {
    startedAt: Date.now(),
    realRequests: 0,
    simulatedRequests: 0,
    blockedCount: 0,
    byTrigger: {},
    byReason: {},
    events: []
  };
}

function formatClockHHMM(epochMs) {
  if (!epochMs || !Number.isFinite(epochMs)) return '';
  const d = new Date(epochMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function recordDevQuotaEvent({
  trigger = 'unknown',
  outcome = 'blocked',
  reason = '',
  accountIndex = '0',
  simulated = false,
  note = ''
} = {}) {
  const job = async () => {
    if (!(await isDevModeEnabled())) return;
    const res = await getLocalStorage([DEV_QUOTA_STATS_KEY]);
    const stats =
      res[DEV_QUOTA_STATS_KEY] && typeof res[DEV_QUOTA_STATS_KEY] === 'object'
        ? res[DEV_QUOTA_STATS_KEY]
        : createEmptyDevQuotaStats();

    if (!stats.byTrigger || typeof stats.byTrigger !== 'object') stats.byTrigger = {};
    if (!stats.byReason || typeof stats.byReason !== 'object') stats.byReason = {};
    if (!Array.isArray(stats.events)) stats.events = [];

    if (outcome === 'started') {
      if (simulated) {
        stats.simulatedRequests = (stats.simulatedRequests || 0) + 1;
      } else {
        stats.realRequests = (stats.realRequests || 0) + 1;
      }
      stats.byTrigger[trigger] = (stats.byTrigger[trigger] || 0) + 1;
    } else {
      stats.blockedCount = (stats.blockedCount || 0) + 1;
      const reasonKey = reason || outcome || 'unknown';
      stats.byReason[reasonKey] = (stats.byReason[reasonKey] || 0) + 1;
    }

    stats.events.unshift({
      ts: Date.now(),
      trigger,
      outcome,
      reason: reason || '',
      accountIndex: String(accountIndex ?? '0'),
      simulated: Boolean(simulated),
      note: note ? String(note).slice(0, 120) : ''
    });
    if (stats.events.length > MAX_DEV_QUOTA_EVENTS) {
      stats.events.length = MAX_DEV_QUOTA_EVENTS;
    }

    await setLocalStorage({ [DEV_QUOTA_STATS_KEY]: stats });
  };

  const p = devStatsQueue.then(job, job);
  devStatsQueue = p.catch(() => {});
  return p;
}

async function commitUsageData(usageData, accountIndex, senderTabId = null) {
  const session = await getSessionState();
  const now = Date.now();

  await setLocalStorage({
    [`usage_${accountIndex}`]: usageData,
    last_active_account: accountIndex,
    last_updated: now
  });

  scheduleResetAlarm(usageData.current);

  if (senderTabId !== null && session.extractionTabId === senderTabId) {
    await closeTrackedExtractionTab(senderTabId);
  } else {
    await setSessionState({
      extractionLockUntil: 0,
      lastExtractionTimestamp: now
    });
  }

  await broadcastToChatTabs({
    action: 'SYNC_USAGE_DATA',
    data: usageData,
    accountIndex
  });
}

function buildSimulatedUsageStep(rawSim, targetAccount, now) {
  const sim = rawSim && typeof rawSim === 'object' ? { ...rawSim } : {};
  let currentPct = Number.isFinite(Number(sim.currentPct))
    ? Math.min(100, Math.max(0, Math.round(Number(sim.currentPct))))
    : 0;
  const weeklyPct = Number.isFinite(Number(sim.weeklyPct))
    ? Math.min(100, Math.max(0, Math.round(Number(sim.weeklyPct))))
    : 18;
  const incrementPerRefresh = Number.isFinite(Number(sim.incrementPerRefresh))
    ? Math.min(100, Math.max(0, Math.round(Number(sim.incrementPerRefresh))))
    : 0;
  let resetAtEpochMs =
    typeof sim.resetAtEpochMs === 'number' && Number.isFinite(sim.resetAtEpochMs)
      ? sim.resetAtEpochMs
      : null;
  let staleResetRemaining = Number.isFinite(Number(sim.staleResetRemaining))
    ? Math.max(0, Math.round(Number(sim.staleResetRemaining)))
    : 0;

  let stepNote = '';
  if (resetAtEpochMs !== null && resetAtEpochMs <= now) {
    if (staleResetRemaining > 0) {
      staleResetRemaining--;
      stepNote = `stale reset (${staleResetRemaining} left)`;
    } else {
      currentPct = 0;
      resetAtEpochMs = null;
      stepNote = 'window reset -> 0%';
    }
  } else {
    if (incrementPerRefresh > 0) {
      currentPct = Math.min(100, currentPct + incrementPerRefresh);
    }
    if (currentPct > 0 && resetAtEpochMs === null) {
      resetAtEpochMs = now + 5 * 3600 * 1000;
    }
    stepNote = `${currentPct}%`;
  }

  const nextSim = {
    ...sim,
    currentPct,
    weeklyPct,
    incrementPerRefresh,
    resetAtEpochMs,
    staleResetRemaining
  };

  const weeklyResetText =
    typeof sim.weeklyResetText === 'string' && sim.weeklyResetText.trim()
      ? sim.weeklyResetText.trim()
      : 'Monday at 09:00';

  const usageData = {
    timestamp: now,
    accountIndex: String(targetAccount),
    current: {
      percentage: currentPct,
      resetTime: resetAtEpochMs ? formatClockHHMM(resetAtEpochMs) : '',
      resetsAtEpochMs: resetAtEpochMs
    },
    weekly: {
      percentage: weeklyPct,
      resetTime: weeklyResetText
    }
  };

  return { usageData, nextSim, stepNote };
}

function ensureSessionStorageAccessLevel() {
  if (chrome.storage?.session?.setAccessLevel) {
    try {
      const maybePromise = chrome.storage.session.setAccessLevel({
        accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS'
      });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch (_) {}
  }
}

ensureSessionStorageAccessLevel();

function getSessionState() {
  return new Promise((resolve) => {
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.get(
        ['extractionLockUntil', 'extractionTabId', 'lastExtractionTimestamp'],
        (res) => {
          if (chrome.runtime.lastError || !res) {
            resolve({ ...memorySessionState });
            return;
          }
          resolve({
            extractionLockUntil: res.extractionLockUntil || 0,
            extractionTabId: res.extractionTabId ?? null,
            lastExtractionTimestamp: res.lastExtractionTimestamp || 0
          });
        }
      );
      return;
    }
    resolve({ ...memorySessionState });
  });
}

function setSessionState(patch) {
  Object.assign(memorySessionState, patch);
  return new Promise((resolve) => {
    if (chrome.storage && chrome.storage.session) {
      chrome.storage.session.set(patch, () => {
        void chrome.runtime.lastError;
        resolve();
      });
      return;
    }
    resolve();
  });
}

function getLocalStorage(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (res) => {
      if (chrome.runtime.lastError || !res) {
        resolve({});
        return;
      }
      resolve(res);
    });
  });
}

function setLocalStorage(payload) {
  return new Promise((resolve) => {
    chrome.storage.local.set(payload, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function queryGeminiTabs() {
  return new Promise((resolve) => {
    chrome.tabs.query({ url: 'https://gemini.google.com/*' }, (tabs) => {
      if (chrome.runtime.lastError || !tabs) {
        resolve([]);
        return;
      }
      resolve(tabs);
    });
  });
}

function extractAccountIndexFromUrl(url) {
  if (!url) return null;
  const match = String(url).match(/\/u\/(\d+)/);
  return match ? match[1] : null;
}

function calculateJitteredDelayMs(baseMinutes) {
  const safeMinutes = Math.max(1, parseInt(baseMinutes, 10) || 1);
  const baseMs = safeMinutes * 60 * 1000;

  const maxJitterSec = Math.min(45, Math.max(20, Math.round(safeMinutes * 3)));
  const jitterSec = Math.floor(Math.random() * (maxJitterSec * 2 + 1)) - maxJitterSec;
  const jitterMs = jitterSec * 1000;

  return Math.max(60 * 1000, baseMs + jitterMs);
}

function scheduleNextAlarm(intervalMinutes) {
  const minutes =
    intervalMinutes !== undefined ? parseInt(intervalMinutes, 10) : DEFAULT_REFRESH_INTERVAL_MINUTES;
  chrome.alarms.clear('check_gemini_usage', () => {
    if (isNaN(minutes) || minutes <= 0) {
      return;
    }
    const delayMs = calculateJitteredDelayMs(minutes);
    chrome.alarms.create('check_gemini_usage', {
      when: Date.now() + delayMs
    });
  });
}

function scheduleResetAlarm(currentMetrics) {
  chrome.alarms.clear('check_gemini_reset', () => {
    if (!currentMetrics) return;
    const epochMs = calculateResetEpochMs(currentMetrics);
    const now = Date.now();
    if (epochMs && epochMs > now) {
      chrome.alarms.create('check_gemini_reset', {
        when: epochMs + 2000
      });
    }
  });
}

async function broadcastToChatTabs(payload) {
  const tabs = await queryGeminiTabs();
  for (const tab of tabs) {
    if (!tab.id || USAGE_URL_RE.test(tab.url || '')) continue;
    chrome.tabs.sendMessage(tab.id, payload).catch(() => {});
  }
}

async function closeTrackedExtractionTab(tabIdToClose = null) {
  const session = await getSessionState();
  const targetTabId = tabIdToClose ?? session.extractionTabId;
  if (targetTabId !== null && targetTabId !== undefined) {
    try {
      await chrome.tabs.remove(targetTabId);
    } catch (_) {}
  }
  chrome.alarms.clear('cleanup_extraction_tab');
  await setSessionState({
    extractionLockUntil: 0,
    extractionTabId: null
  });
}

async function resolveTargetAccountIndex(preferredAccountIndex = null) {
  if (preferredAccountIndex !== null && preferredAccountIndex !== undefined && /^\d+$/.test(String(preferredAccountIndex))) {
    return String(preferredAccountIndex);
  }
  const focusedTabs = await new Promise((resolve) => {
    chrome.tabs.query(
      { url: 'https://gemini.google.com/*', active: true, lastFocusedWindow: true },
      (tabs) => {
        if (chrome.runtime.lastError || !tabs) {
          resolve([]);
          return;
        }
        resolve(tabs);
      }
    );
  });
  const fromFocused = extractAccountIndexFromUrl(focusedTabs[0]?.url);
  if (fromFocused) return fromFocused;

  const tabs = await queryGeminiTabs();
  const activeTab = tabs.find((t) => t.active) || tabs[0];
  const fromTab = extractAccountIndexFromUrl(activeTab?.url);
  if (fromTab) return fromTab;

  const local = await getLocalStorage(['last_active_account']);
  return local.last_active_account || '0';
}

/**
 * Performs a CSP-safe usage extraction using a short-lived background tab (active: false)
 * that closes automatically as soon as extractor.js reports USAGE_DATA_SAVED.
 * No security headers (CSP / X-Frame-Options) are modified.
 */
async function runBackgroundUsageExtraction({
  accountIndex = null,
  force = false,
  isReset = false,
  ignoreModuleDisabled = false,
  trigger = 'unknown'
} = {}) {
  if (extractionDispatchInFlight) {
    await recordDevQuotaEvent({
      trigger,
      outcome: 'blocked',
      reason: 'in_progress',
      accountIndex: accountIndex ?? '0'
    });
    return { started: false, reason: 'in_progress' };
  }

  extractionDispatchInFlight = true;
  const now = Date.now();

  try {
    const isDev = await isDevModeEnabled();
    const localKeys = isDev
      ? ['last_updated', 'customizerSettings', DEV_QUOTA_SIM_KEY]
      : ['last_updated', 'customizerSettings'];
    const [session, local] = await Promise.all([getSessionState(), getLocalStorage(localKeys)]);

    const isUsageEnabled = local.customizerSettings?.modules?.usageTrackerEnabled !== false;
    if (!isUsageEnabled && !ignoreModuleDisabled) {
      await recordDevQuotaEvent({
        trigger,
        outcome: 'blocked',
        reason: 'disabled',
        accountIndex: accountIndex ?? '0'
      });
      return { started: false, reason: 'disabled' };
    }

    if (session.extractionLockUntil > now) {
      await recordDevQuotaEvent({
        trigger,
        outcome: 'blocked',
        reason: 'in_progress',
        accountIndex: accountIndex ?? '0'
      });
      return { started: false, reason: 'in_progress' };
    }

    if (!force) {
      const cooldownMs = isReset ? RESET_REFRESH_COOLDOWN_MS : EXTRACTION_COOLDOWN_MS;
      const lastTs = Math.max(session.lastExtractionTimestamp || 0, local.last_updated || 0);
      if (now - lastTs < cooldownMs) {
        await recordDevQuotaEvent({
          trigger,
          outcome: 'blocked',
          reason: 'cooldown',
          accountIndex: accountIndex ?? '0'
        });
        return { started: false, reason: 'cooldown' };
      }
    }

    const targetAccount = await resolveTargetAccountIndex(accountIndex);

    // Local unpacked dev-only dry-run simulator (never active in store/production builds)
    const simCfg = isDev ? local[DEV_QUOTA_SIM_KEY] : null;
    if (simCfg && simCfg.enabled) {
      await setSessionState({
        extractionLockUntil: now + EXTRACTION_LOCK_TTL_MS,
        lastExtractionTimestamp: now
      });

      broadcastToChatTabs({ action: 'USAGE_REFRESH_STARTED' });

      const { usageData, nextSim, stepNote } = buildSimulatedUsageStep(simCfg, targetAccount, now);
      await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
      await recordDevQuotaEvent({
        trigger,
        outcome: 'started',
        accountIndex: targetAccount,
        simulated: true,
        note: stepNote
      });

      const latencyMs = Number.isFinite(Number(simCfg.latencyMs))
        ? Math.min(3000, Math.max(0, Math.round(Number(simCfg.latencyMs))))
        : 200;

      const finishSimulation = async () => {
        await commitUsageData(usageData, targetAccount, null);
      };

      if (latencyMs > 0) {
        setTimeout(() => {
          finishSimulation().catch(() => {});
        }, latencyMs);
      } else {
        await finishSimulation();
      }

      return { started: true, simulated: true, tabId: null, accountIndex: targetAccount };
    }

    const usageUrl = `https://gemini.google.com/u/${targetAccount}/usage`;

    await setSessionState({
      extractionLockUntil: now + EXTRACTION_LOCK_TTL_MS,
      lastExtractionTimestamp: now
    });

    broadcastToChatTabs({ action: 'USAGE_REFRESH_STARTED' });

    try {
      const createdTab = await chrome.tabs.create({
        url: usageUrl,
        active: false
      });

      await setSessionState({
        extractionTabId: createdTab?.id ?? null
      });

      chrome.alarms.create('cleanup_extraction_tab', {
        when: Date.now() + EXTRACTION_LOCK_TTL_MS
      });

      await recordDevQuotaEvent({
        trigger,
        outcome: 'started',
        accountIndex: targetAccount,
        simulated: false
      });

      return { started: true, tabId: createdTab?.id ?? null, accountIndex: targetAccount };
    } catch (_) {
      await setSessionState({
        extractionLockUntil: 0,
        extractionTabId: null
      });
      broadcastToChatTabs({ action: 'USAGE_REFRESH_ENDED' });
      await recordDevQuotaEvent({
        trigger,
        outcome: 'blocked',
        reason: 'tab_create_failed',
        accountIndex: targetAccount
      });
      return { started: false, reason: 'tab_create_failed' };
    }
  } finally {
    extractionDispatchInFlight = false;
  }
}

async function injectCustomizerIntoOpenTabs() {
  if (!chrome.scripting) return;
  const tabs = await queryGeminiTabs();
  for (const tab of tabs) {
    if (!tab.id || USAGE_URL_RE.test(tab.url || '')) continue;
    try {
      // Only insert styles.css if not already loaded on this tab to avoid stacking duplicate stylesheets
      const probe = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () =>
          Boolean(
            getComputedStyle(document.documentElement)
              .getPropertyValue('--gem-tracker-modal-bg')
              .trim()
          )
      });
      const hasCss = Boolean(probe?.[0]?.result);
      if (!hasCss) {
        await chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ['styles.css']
        });
      }
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          files: ['periodic-guard.js']
        });
      } catch (_) {}
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: [
          'utils.js',
          'settings.js',
          'customizer.js',
          'forker.js',
          'model-switcher.js',
          'folders-common.js',
          'folders.js',
          'content.js'
        ]
      });
    } catch (_) {}
  }
}

function handleIncrementPromptCounter(accountIndex, modelInfo = null) {
  const job = async () => {
    const res = await getLocalStorage([
      'promptProgress',
      'promptCounter',
      'promptRefreshThreshold',
      'customizerSettings'
    ]);
    const isUsageEnabled = res.customizerSettings?.modules?.usageTrackerEnabled !== false;
    if (!isUsageEnabled) {
      return {
        counter: res.promptCounter || 0,
        progress: typeof res.promptProgress === 'number' ? res.promptProgress : 0,
        threshold: 0,
        isOverride: false,
        triggered: false
      };
    }

    const globalThreshold =
      res.promptRefreshThreshold !== undefined
        ? parseInt(res.promptRefreshThreshold, 10)
        : DEFAULT_PROMPT_REFRESH_THRESHOLD;
    const safeGlobalThreshold = isNaN(globalThreshold)
      ? DEFAULT_PROMPT_REFRESH_THRESHOLD
      : globalThreshold;

    const modelOverrides = res.customizerSettings?.quota?.modelPromptThresholds || {};
    const resolved = resolveModelPromptThreshold(modelInfo, modelOverrides, safeGlobalThreshold);
    const effectiveThreshold = resolved.threshold;

    let currentProgress = 0;
    if (typeof res.promptProgress === 'number' && Number.isFinite(res.promptProgress) && res.promptProgress >= 0) {
      currentProgress = Math.min(0.999999, res.promptProgress);
    } else if (res.promptCounter > 0 && safeGlobalThreshold > 0) {
      currentProgress = Math.min(0.999999, (parseInt(res.promptCounter, 10) || 0) / safeGlobalThreshold);
    }

    if (isNaN(effectiveThreshold) || effectiveThreshold <= 0) {
      return {
        counter: res.promptCounter || 0,
        progress: currentProgress,
        threshold: 0,
        isOverride: resolved.isOverride,
        matchedKey: resolved.matchedKey,
        triggered: false
      };
    }

    const step = advanceWeightedPromptProgress(currentProgress, effectiveThreshold);

    if (step.triggered) {
      await setLocalStorage({ promptProgress: 0, promptCounter: 0 });
      const extractionRes = await runBackgroundUsageExtraction({
        accountIndex,
        force: false,
        trigger: resolved.matchedKey ? `prompt:${resolved.matchedKey}` : 'prompt'
      });
      return {
        counter: 0,
        progress: 0,
        threshold: effectiveThreshold,
        isOverride: resolved.isOverride,
        matchedKey: resolved.matchedKey,
        triggered: extractionRes.started
      };
    }

    const approxCounter = Math.round(step.progress * effectiveThreshold);
    await setLocalStorage({ promptProgress: step.progress, promptCounter: approxCounter });
    return {
      counter: approxCounter,
      progress: step.progress,
      threshold: effectiveThreshold,
      isOverride: resolved.isOverride,
      matchedKey: resolved.matchedKey,
      triggered: false
    };
  };

  const resultPromise = promptCounterQueue.then(job, job);
  promptCounterQueue = resultPromise.catch(() => {});
  return resultPromise;
}

chrome.tabs.onRemoved.addListener((closedTabId) => {
  getSessionState().then((session) => {
    if (session.extractionTabId === closedTabId) {
      chrome.alarms.clear('cleanup_extraction_tab');
      setSessionState({
        extractionLockUntil: 0,
        extractionTabId: null
      });
      broadcastToChatTabs({ action: 'USAGE_REFRESH_ENDED' });
    }
  });
});

async function isBookmarksSyncActive() {
  const local = await getLocalStorage(['customizerSettings']);
  const enabled = Boolean(local.customizerSettings?.folders?.bookmarksSyncEnabled);
  if (!enabled) return false;
  if (!chrome.permissions?.contains) return Boolean(chrome.bookmarks);
  return new Promise((resolve) => {
    chrome.permissions.contains({ permissions: ['bookmarks'] }, (granted) => {
      resolve(Boolean(!chrome.runtime.lastError && granted));
    });
  });
}

async function syncBookmarksPeriodicAlarm(explicitEnabled = null) {
  if (!chrome.alarms) return false;
  let shouldRun = false;
  if (explicitEnabled === false) {
    shouldRun = false;
  } else {
    shouldRun = await isBookmarksSyncActive();
  }

  if (!shouldRun) {
    chrome.alarms.clear(BOOKMARKS_SYNC_ALARM_NAME, () => {
      void chrome.runtime.lastError;
    });
    return false;
  }

  chrome.alarms.get(BOOKMARKS_SYNC_ALARM_NAME, (existing) => {
    if (chrome.runtime.lastError || existing) return;
    chrome.alarms.create(BOOKMARKS_SYNC_ALARM_NAME, {
      periodInMinutes: BOOKMARKS_SYNC_PERIOD_MINUTES
    });
  });
  return true;
}

if (chrome.permissions?.onAdded) {
  chrome.permissions.onAdded.addListener((permissions) => {
    if (permissions?.permissions?.includes('bookmarks')) {
      syncBookmarksPeriodicAlarm();
    }
  });
}

if (chrome.permissions?.onRemoved) {
  chrome.permissions.onRemoved.addListener((permissions) => {
    if (permissions?.permissions?.includes('bookmarks')) {
      syncBookmarksPeriodicAlarm(false);
    }
  });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureSessionStorageAccessLevel();
  injectCustomizerIntoOpenTabs();

  getLocalStorage([
    'refreshInterval',
    'promptRefreshThreshold',
    'promptCounter',
    'promptProgress',
    'last_active_account'
  ]).then(async (result) => {
    const minutes =
      result.refreshInterval !== undefined
        ? result.refreshInterval
        : DEFAULT_REFRESH_INTERVAL_MINUTES;
    const threshold =
      result.promptRefreshThreshold !== undefined
        ? result.promptRefreshThreshold
        : DEFAULT_PROMPT_REFRESH_THRESHOLD;
    const updates = {};
    if (result.refreshInterval === undefined) {
      updates.refreshInterval = DEFAULT_REFRESH_INTERVAL_MINUTES;
    }
    if (result.promptRefreshThreshold === undefined) {
      updates.promptRefreshThreshold = threshold;
    }
    if (result.promptCounter === undefined) {
      updates.promptCounter = 0;
    }
    if (result.promptProgress === undefined) {
      updates.promptProgress =
        result.promptCounter > 0 && threshold > 0
          ? Math.min(0.999999, Math.round((result.promptCounter / threshold) * 1e6) / 1e6)
          : 0;
    }
    if (Object.keys(updates).length > 0) {
      await setLocalStorage(updates);
    }
    const syncActive = await syncBookmarksPeriodicAlarm();
    if (syncActive && bookmarksSync) {
      bookmarksSync.attachBookmarkListeners();
      bookmarksSync.runSync('merge');
    }
    scheduleNextAlarm(minutes);

    const activeAccount = result.last_active_account || '0';
    const usageRes = await getLocalStorage([`usage_${activeAccount}`, 'usage_0']);
    const usage = usageRes[`usage_${activeAccount}`] || usageRes.usage_0;
    if (usage && usage.current) {
      scheduleResetAlarm(usage.current);
    }
  });
});

chrome.runtime.onStartup.addListener(() => {
  ensureSessionStorageAccessLevel();
  syncBookmarksPeriodicAlarm().then((syncActive) => {
    if (syncActive && bookmarksSync) {
      bookmarksSync.attachBookmarkListeners();
      bookmarksSync.runSync('merge');
    }
  });
  getLocalStorage([
    'refreshInterval',
    'last_updated',
    'last_active_account',
    'customizerSettings'
  ]).then(async (result) => {
    const minutes =
      result.refreshInterval !== undefined
        ? result.refreshInterval
        : DEFAULT_REFRESH_INTERVAL_MINUTES;
    scheduleNextAlarm(minutes);

    const isUsageEnabled = result.customizerSettings?.modules?.usageTrackerEnabled !== false;
    if (!isUsageEnabled) return;

    const activeAccount = result.last_active_account || '0';
    const usageRes = await getLocalStorage([`usage_${activeAccount}`, 'usage_0']);
    const usage = usageRes[`usage_${activeAccount}`] || usageRes.usage_0;
    if (usage && usage.current) {
      scheduleResetAlarm(usage.current);
    }

    const now = Date.now();
    const lastUpdated = result.last_updated || 0;
    if (!lastUpdated || now - lastUpdated > 5 * 3600 * 1000) {
      const tabs = await queryGeminiTabs();
      if (tabs.length > 0) {
        runBackgroundUsageExtraction({ accountIndex: activeAccount, force: false, trigger: 'startup' });
      }
    }
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BOOKMARKS_SYNC_ALARM_NAME) {
    syncBookmarksPeriodicAlarm().then((syncActive) => {
      if (syncActive && bookmarksSync) {
        bookmarksSync.attachBookmarkListeners();
        bookmarksSync.runSync('merge');
      }
    });
    return;
  }

  if (alarm.name === 'cleanup_extraction_tab') {
    closeTrackedExtractionTab().then(() => {
      broadcastToChatTabs({ action: 'USAGE_REFRESH_ENDED' });
    });
    return;
  }

  if (alarm.name === 'check_gemini_usage') {
    getLocalStorage(['refreshInterval', 'customizerSettings']).then(async (result) => {
      const isUsageEnabled = result.customizerSettings?.modules?.usageTrackerEnabled !== false;
      if (isUsageEnabled) {
        const tabs = await queryGeminiTabs();
        if (tabs.length > 0) {
          await runBackgroundUsageExtraction({ force: false, trigger: 'interval' });
        }
      }
      const minutes =
        result.refreshInterval !== undefined
          ? result.refreshInterval
          : DEFAULT_REFRESH_INTERVAL_MINUTES;
      scheduleNextAlarm(minutes);
    });
    return;
  }

  if (alarm.name === 'check_gemini_reset') {
    getLocalStorage(['customizerSettings']).then(async (result) => {
      const isUsageEnabled = result.customizerSettings?.modules?.usageTrackerEnabled !== false;
      if (isUsageEnabled) {
        const tabs = await queryGeminiTabs();
        if (tabs.length > 0) {
          await runBackgroundUsageExtraction({
            force: false,
            isReset: true,
            trigger: 'reset_alarm'
          });
        }
      }
    });
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.refreshInterval) {
    const prevVal = changes.refreshInterval.oldValue;
    const nextVal = changes.refreshInterval.newValue;
    if (nextVal !== prevVal) {
      scheduleNextAlarm(nextVal);
    }
  }
  if (areaName === 'local' && changes.customizerSettings) {
    const prevSync = Boolean(changes.customizerSettings.oldValue?.folders?.bookmarksSyncEnabled);
    const nextSync = Boolean(changes.customizerSettings.newValue?.folders?.bookmarksSyncEnabled);
    if (nextSync !== prevSync) {
      syncBookmarksPeriodicAlarm(nextSync);
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.action) return;

  if (message.action === 'USAGE_DATA_SAVED' && message.data) {
    const usageData = message.data;
    const accountIndex = /^\d+$/.test(String(usageData.accountIndex || ''))
      ? String(usageData.accountIndex)
      : '0';

    const senderTabId = sender?.tab?.id ?? null;

    (async () => {
      await commitUsageData(usageData, accountIndex, senderTabId);
      sendResponse({ status: 'success' });
    })();
    return true;
  }

  if (message.action === 'REQUEST_USAGE_REFRESH') {
    runBackgroundUsageExtraction({
      accountIndex: message.accountIndex ?? null,
      force: Boolean(message.force),
      isReset: Boolean(message.isReset),
      ignoreModuleDisabled: Boolean(message.force),
      trigger:
        typeof message.trigger === 'string' && message.trigger
          ? message.trigger
          : message.force
            ? 'manual'
            : message.isReset
              ? 'reset'
              : 'content'
    }).then((result) => sendResponse(result));
    return true;
  }

  if (message.action === 'INCREMENT_PROMPT_COUNTER') {
    handleIncrementPromptCounter(message.accountIndex ?? null, message.modelInfo || null).then(
      (result) => sendResponse(result)
    );
    return true;
  }

  if (message.action === 'SET_REFRESH_INTERVAL') {
    const rawVal = parseInt(message.minutes, 10);
    const parsedMinutes = isNaN(rawVal) ? DEFAULT_REFRESH_INTERVAL_MINUTES : rawVal;
    setLocalStorage({
      refreshInterval: parsedMinutes,
      gem_settings_updated_at: Date.now(),
      gem_settings_user_edited: true
    }).then(() => {
      scheduleNextAlarm(parsedMinutes);
      sendResponse({ status: 'success', minutes: parsedMinutes });
    });
    return true;
  }

  if (message.action === 'SET_PROMPT_THRESHOLD') {
    const parsedThreshold = parseInt(message.threshold, 10);
    const safeThreshold = isNaN(parsedThreshold)
      ? DEFAULT_PROMPT_REFRESH_THRESHOLD
      : parsedThreshold;
    setLocalStorage({
      promptRefreshThreshold: safeThreshold,
      gem_settings_updated_at: Date.now(),
      gem_settings_user_edited: true
    }).then(() => {
      sendResponse({ status: 'success', threshold: safeThreshold });
    });
    return true;
  }

  if (message.action === 'FORCE_REFRESH') {
    runBackgroundUsageExtraction({
      accountIndex: message.accountIndex ?? null,
      force: true,
      ignoreModuleDisabled: true,
      trigger: 'manual'
    }).then(async (result) => {
      const local = await getLocalStorage(['refreshInterval']);
      const minutes =
        local.refreshInterval !== undefined
          ? local.refreshInterval
          : DEFAULT_REFRESH_INTERVAL_MINUTES;
      scheduleNextAlarm(minutes);
      sendResponse({ status: 'refresh_triggered', ...result });
    });
    return true;
  }

  if (message.action === 'OPEN_GEMINI_NEW_TAB' && typeof message.url === 'string') {
    if (/^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app(?:\/|\?|$)/i.test(message.url)) {
      chrome.tabs
        .create({
          url: message.url,
          active: Boolean(message.active),
          openerTabId: sender?.tab?.id
        })
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
  }

  if (message.action === 'SYNC_FOLDERS_BOOKMARKS') {
    if (!bookmarksSync) {
      sendResponse({ ok: false, error: 'sync_module_unavailable' });
      return true;
    }
    syncBookmarksPeriodicAlarm();
    bookmarksSync.attachBookmarkListeners();
    bookmarksSync
      .runSync(message.mode || 'merge')
      .then((res) => sendResponse(res));
    return true;
  }

  // --- Dev-only Quota Lab API (enabled only when local gitignored dev/dev-mode.local.json has {"enabled": true}) ---
  if (message.action.startsWith('DEV_QUOTA_LAB_')) {
    (async () => {
      if (!(await isDevModeEnabled())) {
        sendResponse({ ok: false, error: 'dev_only' });
        return;
      }

      if (message.action === 'DEV_QUOTA_LAB_GET_STATE') {
        const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
        const usageKey = `usage_${activeAccount}`;
        const local = await getLocalStorage([
          DEV_QUOTA_STATS_KEY,
          DEV_QUOTA_SIM_KEY,
          usageKey,
          'promptProgress',
          'promptCounter',
          'promptRefreshThreshold',
          'refreshInterval',
          'discoveredGeminiModels',
          'customizerSettings',
          'last_updated'
        ]);
        const session = await getSessionState();
        sendResponse({
          ok: true,
          isDev: true,
          activeAccount,
          usage: local[usageKey] || null,
          stats: local[DEV_QUOTA_STATS_KEY] || createEmptyDevQuotaStats(),
          sim: local[DEV_QUOTA_SIM_KEY] || {
            enabled: false,
            currentPct: 45,
            weeklyPct: 18,
            incrementPerRefresh: 10,
            resetAtEpochMs: null,
            staleResetRemaining: 0,
            latencyMs: 200,
            weeklyResetText: 'Monday at 09:00'
          },
          promptProgress: typeof local.promptProgress === 'number' ? local.promptProgress : 0,
          promptCounter: local.promptCounter || 0,
          promptRefreshThreshold:
            local.promptRefreshThreshold !== undefined ? local.promptRefreshThreshold : 3,
          refreshInterval: local.refreshInterval !== undefined ? local.refreshInterval : 0,
          discoveredModels: local.discoveredGeminiModels?.models || [],
          modelPromptThresholds: local.customizerSettings?.quota?.modelPromptThresholds || {},
          lastUpdated: local.last_updated || 0,
          session
        });
        return;
      }

      if (message.action === 'DEV_QUOTA_LAB_SET_SIM') {
        const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
        const usageKey = `usage_${activeAccount}`;
        const local = await getLocalStorage([DEV_QUOTA_SIM_KEY, usageKey]);
        const prevSim = local[DEV_QUOTA_SIM_KEY] || { enabled: false };
        const patch = message.sim && typeof message.sim === 'object' ? message.sim : {};
        const nextSim = { ...prevSim, ...patch };

        // Backup real usage data when turning simulation ON; restore when turning OFF
        if (!prevSim.enabled && nextSim.enabled) {
          nextSim.backupAccount = activeAccount;
          nextSim.backupUsage = local[usageKey] || null;
          await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
        } else if (prevSim.enabled && !nextSim.enabled) {
          const restoreAccount = prevSim.backupAccount || activeAccount;
          const restoredUsage = prevSim.backupUsage || null;
          delete nextSim.backupUsage;
          delete nextSim.backupAccount;
          await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
          if (restoredUsage) {
            await commitUsageData(restoredUsage, restoreAccount, null);
          }
        } else {
          await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
        }

        sendResponse({ ok: true, sim: nextSim });
        return;
      }

      if (message.action === 'DEV_QUOTA_LAB_PUSH_USAGE') {
        const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
        const now = Date.now();
        const cfg = message.payload && typeof message.payload === 'object' ? message.payload : {};
        const currentPct = Math.min(100, Math.max(0, Math.round(Number(cfg.currentPct) || 0)));
        const weeklyPct = Math.min(100, Math.max(0, Math.round(Number(cfg.weeklyPct) || 0)));
        const resetAtEpochMs =
          typeof cfg.resetAtEpochMs === 'number' && Number.isFinite(cfg.resetAtEpochMs)
            ? cfg.resetAtEpochMs
            : null;
        const usageData = {
          timestamp: now,
          accountIndex: activeAccount,
          current: {
            percentage: currentPct,
            resetTime: resetAtEpochMs ? formatClockHHMM(resetAtEpochMs) : '',
            resetsAtEpochMs: resetAtEpochMs
          },
          weekly: {
            percentage: weeklyPct,
            resetTime:
              typeof cfg.weeklyResetText === 'string' && cfg.weeklyResetText.trim()
                ? cfg.weeklyResetText.trim()
                : 'Monday at 09:00'
          }
        };

        const local = await getLocalStorage([DEV_QUOTA_SIM_KEY, `usage_${activeAccount}`]);
        const prevSim = local[DEV_QUOTA_SIM_KEY] || { enabled: false };
        const nextSim = {
          ...prevSim,
          enabled: true,
          currentPct,
          weeklyPct,
          resetAtEpochMs,
          staleResetRemaining:
            cfg.staleResetRemaining !== undefined
              ? Math.max(0, Math.round(Number(cfg.staleResetRemaining) || 0))
              : prevSim.staleResetRemaining || 0
        };
        if (!prevSim.enabled) {
          nextSim.backupAccount = activeAccount;
          nextSim.backupUsage = local[`usage_${activeAccount}`] || null;
        }
        await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });

        if (cfg.clearCooldown) {
          await setSessionState({ extractionLockUntil: 0, lastExtractionTimestamp: 0 });
        }

        await commitUsageData(usageData, activeAccount, null);
        if (cfg.clearCooldown) {
          await setLocalStorage({ last_updated: 0 });
          await setSessionState({ lastExtractionTimestamp: 0 });
        }

        await recordDevQuotaEvent({
          trigger: 'lab_inject',
          outcome: 'started',
          accountIndex: activeAccount,
          simulated: true,
          note: `${currentPct}%${resetAtEpochMs ? ` • reset ${formatClockHHMM(resetAtEpochMs)}` : ''}`
        });

        sendResponse({ ok: true, usage: usageData, sim: nextSim });
        return;
      }

      if (message.action === 'DEV_QUOTA_LAB_SIMULATE_PROMPT') {
        const result = await handleIncrementPromptCounter(
          message.accountIndex ?? null,
          message.modelInfo || null
        );
        sendResponse({ ok: true, result });
        return;
      }

      if (message.action === 'DEV_QUOTA_LAB_RESET_STATS') {
        const empty = createEmptyDevQuotaStats();
        const updates = { [DEV_QUOTA_STATS_KEY]: empty };
        if (message.resetPromptProgress) {
          updates.promptProgress = 0;
          updates.promptCounter = 0;
        }
        if (message.clearCooldown) {
          updates.last_updated = 0;
          await setSessionState({ extractionLockUntil: 0, lastExtractionTimestamp: 0 });
        }
        await setLocalStorage(updates);
        sendResponse({ ok: true, stats: empty });
      }
    })();
    return true;
  }
});
