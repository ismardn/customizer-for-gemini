(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const utils = globalRoot.GeminiCustomizerUtils;
  const tabInjector = globalRoot.GeminiTabInjector;
  const calculateResetEpochMs = utils ? utils.calculateResetEpochMs : () => null;
  const USAGE_URL_RE = tabInjector
    ? tabInjector.USAGE_URL_RE
    : /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;

  const DEFAULT_REFRESH_INTERVAL_MINUTES = 0;
  const DEFAULT_PROMPT_REFRESH_THRESHOLD = 3;

  // Fallback in-memory session state when chrome.storage.session is unavailable
  const memorySessionState = {
    extractionLockUntil: 0,
    extractionAccountIndex: null,
    lastExtractionTimestamp: 0,
    lastExtractionByAccount: {},
    staleResetRetryByAccount: {},
    lastNewWindowAttemptByAccount: {}
  };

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

  function cloneSessionFallback() {
    return {
      ...memorySessionState,
      lastExtractionByAccount: { ...memorySessionState.lastExtractionByAccount },
      staleResetRetryByAccount: { ...memorySessionState.staleResetRetryByAccount },
      lastNewWindowAttemptByAccount: { ...memorySessionState.lastNewWindowAttemptByAccount }
    };
  }

  function getSessionState() {
    return new Promise((resolve) => {
      if (chrome.storage && chrome.storage.session) {
        chrome.storage.session.get(
          [
            'extractionLockUntil',
            'extractionAccountIndex',
            'lastExtractionTimestamp',
            'lastExtractionByAccount',
            'staleResetRetryByAccount',
            'lastNewWindowAttemptByAccount'
          ],
          (res) => {
            if (chrome.runtime.lastError || !res) {
              resolve(cloneSessionFallback());
              return;
            }
            resolve({
              extractionLockUntil: res.extractionLockUntil || 0,
              extractionAccountIndex: res.extractionAccountIndex ?? null,
              lastExtractionTimestamp: res.lastExtractionTimestamp || 0,
              lastExtractionByAccount:
                res.lastExtractionByAccount && typeof res.lastExtractionByAccount === 'object'
                  ? { ...res.lastExtractionByAccount }
                  : {},
              staleResetRetryByAccount:
                res.staleResetRetryByAccount && typeof res.staleResetRetryByAccount === 'object'
                  ? { ...res.staleResetRetryByAccount }
                  : {},
              lastNewWindowAttemptByAccount:
                res.lastNewWindowAttemptByAccount &&
                typeof res.lastNewWindowAttemptByAccount === 'object'
                  ? { ...res.lastNewWindowAttemptByAccount }
                  : {}
            });
          }
        );
        return;
      }
      resolve(cloneSessionFallback());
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
    if (utils && typeof utils.extractAccountIndexFromUrl === 'function') {
      return utils.extractAccountIndexFromUrl(url);
    }
    if (!url || typeof url !== 'string') return null;
    const match = url.match(/\/u\/(\d+)(?:\/|\?|#|$)/);
    if (match) return match[1];
    if (/^https?:\/\/gemini\.google\.com(?:\/|\?|#|$)/i.test(url.trim())) {
      return '0';
    }
    return null;
  }

  async function resolveTargetAccountIndex(preferredAccountIndex = null) {
    if (
      preferredAccountIndex !== null &&
      preferredAccountIndex !== undefined &&
      /^\d+$/.test(String(preferredAccountIndex))
    ) {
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
    if (fromFocused !== null) return fromFocused;

    const tabs = await queryGeminiTabs();
    const activeTab = tabs.find((t) => t.active) || tabs[0];
    const fromTab = extractAccountIndexFromUrl(activeTab?.url);
    if (fromTab !== null) return fromTab;

    const local = await getLocalStorage(['last_active_account']);
    return local.last_active_account || '0';
  }

  function calculateJitteredDelayMs(baseMinutes) {
    const safeMinutes = Math.max(1, parseInt(baseMinutes, 10) || 1);
    const baseMs = safeMinutes * 60 * 1000;
    const maxJitterSec = Math.min(45, Math.max(20, Math.round(safeMinutes * 3)));
    const jitterSec = Math.floor(Math.random() * (maxJitterSec * 2 + 1)) - maxJitterSec;
    return Math.max(60 * 1000, baseMs + jitterSec * 1000);
  }

  function scheduleNextAlarm(intervalMinutes) {
    const minutes =
      intervalMinutes !== undefined
        ? parseInt(intervalMinutes, 10)
        : DEFAULT_REFRESH_INTERVAL_MINUTES;
    chrome.alarms.clear('check_gemini_usage', () => {
      if (isNaN(minutes) || minutes <= 0) return;
      chrome.alarms.create('check_gemini_usage', {
        when: Date.now() + calculateJitteredDelayMs(minutes)
      });
    });
  }

  function scheduleResetAlarm(currentMetrics, accountIndex = '0', overrideWhenMs = null) {
    const safeAccount = /^\d+$/.test(String(accountIndex ?? '')) ? String(accountIndex) : '0';
    const alarmName = `check_gemini_reset:${safeAccount}`;
    // Clear legacy unscoped alarm if present
    chrome.alarms.clear('check_gemini_reset', () => {
      void chrome.runtime.lastError;
    });
    chrome.alarms.clear(alarmName, () => {
      const now = Date.now();
      if (typeof overrideWhenMs === 'number' && Number.isFinite(overrideWhenMs) && overrideWhenMs > now) {
        chrome.alarms.create(alarmName, { when: overrideWhenMs });
        return;
      }
      if (!currentMetrics) return;
      const epochMs = calculateResetEpochMs(currentMetrics);
      if (epochMs && epochMs > now) {
        chrome.alarms.create(alarmName, {
          when: epochMs + 1500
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

  async function injectCustomizerIntoOpenTabs() {
    if (!tabInjector || !chrome.scripting) return;
    const tabs = await queryGeminiTabs();
    for (const tab of tabs) {
      if (!tab.id || USAGE_URL_RE.test(tab.url || '')) continue;
      await tabInjector.injectIntoTab(tab.id, {
        files: tabInjector.FULL_CONTENT_SCRIPTS,
        includeMainWorld: true
      });
    }
  }

  globalRoot.GeminiBgHelpers = {
    USAGE_URL_RE,
    DEFAULT_REFRESH_INTERVAL_MINUTES,
    DEFAULT_PROMPT_REFRESH_THRESHOLD,
    ensureSessionStorageAccessLevel,
    getSessionState,
    setSessionState,
    getLocalStorage,
    setLocalStorage,
    queryGeminiTabs,
    extractAccountIndexFromUrl,
    resolveTargetAccountIndex,
    scheduleNextAlarm,
    scheduleResetAlarm,
    broadcastToChatTabs,
    injectCustomizerIntoOpenTabs
  };
})();
