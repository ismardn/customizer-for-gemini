importScripts('utils.js', 'settings.js', 'folders-common.js', 'bookmarks-sync.js');

const utils = globalThis.GeminiCustomizerUtils;
const bookmarksSync = globalThis.GeminiBookmarksSync;
const calculateResetEpochMs = utils ? utils.calculateResetEpochMs : () => null;

const DEFAULT_REFRESH_INTERVAL_MINUTES = 0;
const DEFAULT_PROMPT_REFRESH_THRESHOLD = 3;
const EXTRACTION_COOLDOWN_MS = 60000;
const RESET_REFRESH_COOLDOWN_MS = 15000;
const EXTRACTION_LOCK_TTL_MS = 20000;
const BOOKMARKS_SYNC_ALARM_NAME = 'sync_bookmarks_periodic';
const BOOKMARKS_SYNC_PERIOD_MINUTES = 15;

const USAGE_URL_RE = /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;

// Fallback in-memory session state when chrome.storage.session is unavailable
const memorySessionState = {
  extractionLockUntil: 0,
  extractionTabId: null,
  lastExtractionTimestamp: 0
};

let promptCounterQueue = Promise.resolve();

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
  ignoreModuleDisabled = false
} = {}) {
  const now = Date.now();
  const [session, local] = await Promise.all([
    getSessionState(),
    getLocalStorage(['last_updated', 'customizerSettings'])
  ]);

  const isUsageEnabled = local.customizerSettings?.modules?.usageTrackerEnabled !== false;
  if (!isUsageEnabled && !ignoreModuleDisabled) {
    return { started: false, reason: 'disabled' };
  }

  if (session.extractionLockUntil > now) {
    return { started: false, reason: 'in_progress' };
  }

  if (!force) {
    const cooldownMs = isReset ? RESET_REFRESH_COOLDOWN_MS : EXTRACTION_COOLDOWN_MS;
    const lastTs = Math.max(session.lastExtractionTimestamp || 0, local.last_updated || 0);
    if (now - lastTs < cooldownMs) {
      return { started: false, reason: 'cooldown' };
    }
  }

  const targetAccount = await resolveTargetAccountIndex(accountIndex);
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

    return { started: true, tabId: createdTab?.id ?? null, accountIndex: targetAccount };
  } catch (_) {
    await setSessionState({
      extractionLockUntil: 0,
      extractionTabId: null
    });
    broadcastToChatTabs({ action: 'USAGE_REFRESH_ENDED' });
    return { started: false, reason: 'tab_create_failed' };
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

function handleIncrementPromptCounter(accountIndex) {
  const job = async () => {
    const res = await getLocalStorage([
      'promptCounter',
      'promptRefreshThreshold',
      'customizerSettings'
    ]);
    const isUsageEnabled = res.customizerSettings?.modules?.usageTrackerEnabled !== false;
    if (!isUsageEnabled) {
      return { counter: res.promptCounter || 0, threshold: 0, triggered: false };
    }

    const threshold =
      res.promptRefreshThreshold !== undefined
        ? parseInt(res.promptRefreshThreshold, 10)
        : DEFAULT_PROMPT_REFRESH_THRESHOLD;

    if (isNaN(threshold) || threshold <= 0) {
      return { counter: res.promptCounter || 0, threshold: 0, triggered: false };
    }

    const nextCount = (parseInt(res.promptCounter, 10) || 0) + 1;

    if (nextCount >= threshold) {
      await setLocalStorage({ promptCounter: 0 });
      const extractionRes = await runBackgroundUsageExtraction({
        accountIndex,
        force: false
      });
      return { counter: 0, threshold, triggered: extractionRes.started };
    }

    await setLocalStorage({ promptCounter: nextCount });
    return { counter: nextCount, threshold, triggered: false };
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
        runBackgroundUsageExtraction({ accountIndex: activeAccount, force: false });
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
          await runBackgroundUsageExtraction({ force: false });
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
          await runBackgroundUsageExtraction({ force: false, isReset: true });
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

      sendResponse({ status: 'success' });
    })();
    return true;
  }

  if (message.action === 'REQUEST_USAGE_REFRESH') {
    runBackgroundUsageExtraction({
      accountIndex: message.accountIndex ?? null,
      force: Boolean(message.force),
      isReset: Boolean(message.isReset),
      ignoreModuleDisabled: Boolean(message.force)
    }).then((result) => sendResponse(result));
    return true;
  }

  if (message.action === 'INCREMENT_PROMPT_COUNTER') {
    handleIncrementPromptCounter(message.accountIndex ?? null).then((result) =>
      sendResponse(result)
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
      ignoreModuleDisabled: true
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
});
