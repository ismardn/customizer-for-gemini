importScripts(
  'src/shared/utils.js',
  'src/shared/settings.js',
  'src/shared/folders-common.js',
  'src/shared/tab-injector.js',
  'src/background/storage-helpers.js',
  'src/background/dev-quota-lab.js',
  'src/background/quota-engine.js',
  'src/background/bookmarks-codec.js',
  'src/background/bookmarks-tree.js',
  'src/background/bookmarks-sync.js'
);

const bg = globalThis.GeminiBgHelpers;
const quotaEngine = globalThis.GeminiQuotaEngine;
const devLab = globalThis.GeminiDevQuotaLab;
const bookmarksSync = globalThis.GeminiBookmarksSync;

const {
  DEFAULT_REFRESH_INTERVAL_MINUTES,
  DEFAULT_PROMPT_REFRESH_THRESHOLD,
  ensureSessionStorageAccessLevel,
  getLocalStorage,
  setLocalStorage,
  queryGeminiTabs,
  scheduleNextAlarm,
  injectCustomizerIntoOpenTabs
} = bg;

const {
  commitUsageData,
  scheduleResetFollowUp,
  handleResetAlarmTriggered,
  handleDeferredPromptRefresh,
  runBackgroundUsageExtraction,
  handleIncrementPromptCounter
} = quotaEngine;

const BOOKMARKS_SYNC_ALARM_NAME = 'sync_bookmarks_periodic';
const BOOKMARKS_SYNC_PERIOD_MINUTES = 15;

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
  const shouldRun = explicitEnabled === false ? false : await isBookmarksSyncActive();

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
    'promptProgressByAccount',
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
      bookmarksSync.runSync('pull');
    }
    scheduleNextAlarm(minutes);

    const activeAccount = result.last_active_account || '0';
    const usageRes = await getLocalStorage([`usage_${activeAccount}`, 'usage_0']);
    const usage = usageRes[`usage_${activeAccount}`] || usageRes.usage_0;
    if (usage && usage.current) {
      scheduleResetFollowUp(usage, usageRes[`usage_${activeAccount}`] ? activeAccount : '0');
    }
    const activePromptProgress =
      typeof result.promptProgressByAccount?.[activeAccount] === 'number'
        ? result.promptProgressByAccount[activeAccount]
        : result.promptProgress;
    if (typeof activePromptProgress === 'number' && activePromptProgress >= 0.999) {
      handleDeferredPromptRefresh(activeAccount);
    }
  });
});

chrome.runtime.onStartup.addListener(() => {
  ensureSessionStorageAccessLevel();
  syncBookmarksPeriodicAlarm().then((syncActive) => {
    if (syncActive && bookmarksSync) {
      bookmarksSync.attachBookmarkListeners();
      bookmarksSync.runSync('pull');
    }
  });
  getLocalStorage([
    'refreshInterval',
    'last_updated',
    'last_active_account',
    'promptProgress',
    'promptProgressByAccount',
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
      scheduleResetFollowUp(usage, usageRes[`usage_${activeAccount}`] ? activeAccount : '0');
    }
    const activePromptProgress =
      typeof result.promptProgressByAccount?.[activeAccount] === 'number'
        ? result.promptProgressByAccount[activeAccount]
        : result.promptProgress;
    if (typeof activePromptProgress === 'number' && activePromptProgress >= 0.999) {
      handleDeferredPromptRefresh(activeAccount);
    }

    const now = Date.now();
    const lastUpdated = usage?.timestamp || result.last_updated || 0;
    const STALE_STARTUP_MS = 60 * 60 * 1000;
    if (!lastUpdated || now - lastUpdated >= STALE_STARTUP_MS) {
      const tabs = await queryGeminiTabs();
      if (tabs.length > 0) {
        runBackgroundUsageExtraction({
          accountIndex: activeAccount,
          force: false,
          trigger: 'startup'
        });
      }
    }
  });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === BOOKMARKS_SYNC_ALARM_NAME) {
    syncBookmarksPeriodicAlarm().then((syncActive) => {
      if (syncActive && bookmarksSync) {
        bookmarksSync.attachBookmarkListeners();
        bookmarksSync.runSync('pull');
      }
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

  if (alarm.name === 'check_gemini_reset' || alarm.name.startsWith('check_gemini_reset:')) {
    const alarmAccount = alarm.name.startsWith('check_gemini_reset:')
      ? alarm.name.slice('check_gemini_reset:'.length)
      : null;
    handleResetAlarmTriggered(alarmAccount && /^\d+$/.test(alarmAccount) ? alarmAccount : null);
    return;
  }

  if (alarm.name.startsWith('check_gemini_prompt_deferred:')) {
    const alarmAccount = alarm.name.slice('check_gemini_prompt_deferred:'.length);
    handleDeferredPromptRefresh(/^\d+$/.test(alarmAccount) ? alarmAccount : null);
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
  if (sender?.id && chrome.runtime?.id && sender.id !== chrome.runtime.id) return;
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
    bookmarksSync.runSync(message.mode || 'merge').then((res) => sendResponse(res));
    return true;
  }

  if (message.action.startsWith('DEV_QUOTA_LAB_') && devLab) {
    devLab
      .handleDevLabMessage(message, {
        commitUsageData,
        handleIncrementPromptCounter,
        handleDeferredPromptRefresh
      })
      .then((res) => sendResponse(res));
    return true;
  }
});
