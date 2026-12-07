(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const common = globalRoot.GeminiFoldersCommon;
  const codec = globalRoot.GeminiBookmarksCodec;
  const treeLib = globalRoot.GeminiBookmarksTree;
  if (!common || !codec || !treeLib) return;

  const {
    ITEM_PREFIX,
    MAX_SYNC_ITEM_BYTES,
    getFolderStorage,
    storageGet,
    storageSet,
    storageRemove,
    estimateSyncItemBytes,
    normalizeName,
    sanitizeTitle,
    isValidHexColor,
    isValidAccountKey,
    sanitizeAccountKey,
    getMetaKeyForAccount,
    parseAccountKeyFromMetaKey,
    isMetaKey,
    sanitizeConvId,
    normalizeGeminiPath,
    pickDeterministicColor
  } = common;

  const {
    isSettingsBookmarkUrl,
    normalizeQuotaPrefs,
    buildQuotaPrefsSignature,
    buildSettingsSignature,
    getDefaultSignatures
  } = codec;

  const { ROOT_FOLDER_TITLE, LEGACY_ROOT_TITLES, SETTINGS_BOOKMARK_TITLE } = treeLib;

  const STORAGE_KEY = 'customizerSettings';
  const SETTINGS_UPDATED_AT_KEY = 'gem_settings_updated_at';
  const SETTINGS_USER_EDITED_KEY = 'gem_settings_user_edited';
  const QUOTA_REFRESH_INTERVAL_KEY = 'refreshInterval';
  const QUOTA_PROMPT_THRESHOLD_KEY = 'promptRefreshThreshold';

  let syncQueue = Promise.resolve();
  let reconcileDepth = 0;
  let ignoreBookmarkEventsUntil = 0;
  let ignoreStorageEventsUntil = 0;
  let ignoreLocalSettingsEventsUntil = 0;
  let lastPulledSettingsSig = '';
  let lastPulledQuotaSig = '';
  let pushDebounceTimer = null;
  let pullDebounceTimer = null;
  let bookmarkListenersAttached = false;

  // Cached state to short-circuit unrelated bookmark events with 0 API calls
  let syncEnabledCache = null; // boolean | null (unknown until checked)

  const tree = treeLib.createBookmarksTree({
    common,
    codec,
    onMutationStart: () => {
      reconcileDepth++;
    },
    onMutationEnd: (cooldownMs = 450) => {
      reconcileDepth--;
      ignoreBookmarkEventsUntil = Date.now() + cooldownMs;
    }
  });

  function getSettingsLib() {
    return globalRoot.GeminiCustomizerSettings || null;
  }

  async function refreshSyncEnabledCache() {
    if (!chrome.bookmarks) {
      syncEnabledCache = false;
      return false;
    }
    const local = await storageGet(chrome.storage.local, [STORAGE_KEY]);
    const enabled = Boolean(local[STORAGE_KEY]?.folders?.bookmarksSyncEnabled);
    if (!enabled) {
      syncEnabledCache = false;
      return false;
    }

    if (chrome.permissions && chrome.permissions.contains) {
      const granted = await new Promise((resolve) => {
        chrome.permissions.contains({ permissions: ['bookmarks'] }, (ok) => {
          resolve(Boolean(!chrome.runtime.lastError && ok));
        });
      });
      syncEnabledCache = granted;
      return granted;
    }
    syncEnabledCache = true;
    return true;
  }

  async function isBookmarksSyncEnabledAndGranted() {
    return refreshSyncEnabledCache();
  }

  async function savePulledSettingsToLocal(remoteSettings, updatedAt, remoteQuotaPrefs = null) {
    if (!remoteSettings || typeof remoteSettings !== 'object') return false;
    const settingsLib = getSettingsLib();
    const existingLocal = await storageGet(chrome.storage.local, [STORAGE_KEY]);
    const prevUi = existingLocal[STORAGE_KEY]?.ui;

    const merged =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(remoteSettings)
        : JSON.parse(JSON.stringify(remoteSettings));

    if (!merged.folders || typeof merged.folders !== 'object') {
      merged.folders = { hideFiledInRecents: true, bookmarksSyncEnabled: true };
    } else {
      merged.folders.bookmarksSyncEnabled = true;
    }
    if (prevUi && merged.ui && typeof merged.ui === 'object') {
      if (prevUi.activePopupTab) merged.ui.activePopupTab = prevUi.activePopupTab;
      if (prevUi.activeAppearanceSubtab) {
        merged.ui.activeAppearanceSubtab = prevUi.activeAppearanceSubtab;
      }
      if (prevUi.previewTheme) merged.ui.previewTheme = prevUi.previewTheme;
    }
    if (settingsLib && settingsLib.version) {
      merged.schemaVersion = settingsLib.version;
    }

    const toStore = {
      [STORAGE_KEY]: merged,
      [SETTINGS_UPDATED_AT_KEY]: updatedAt > 0 ? updatedAt : 0
    };
    if (remoteQuotaPrefs && typeof remoteQuotaPrefs === 'object') {
      const normQuota = normalizeQuotaPrefs(
        remoteQuotaPrefs.refreshInterval,
        remoteQuotaPrefs.promptRefreshThreshold
      );
      toStore[QUOTA_REFRESH_INTERVAL_KEY] = normQuota.refreshInterval;
      toStore[QUOTA_PROMPT_THRESHOLD_KEY] = normQuota.promptRefreshThreshold;
    }

    lastPulledSettingsSig = buildSettingsSignature(merged);
    if (remoteQuotaPrefs && typeof remoteQuotaPrefs === 'object') {
      lastPulledQuotaSig = buildQuotaPrefsSignature(remoteQuotaPrefs);
    }
    ignoreLocalSettingsEventsUntil = Date.now() + 2500;
    await storageSet(chrome.storage.local, toStore);
    ignoreLocalSettingsEventsUntil = Date.now() + 800;
    return true;
  }

  // --- Storage Snapshot Helpers ---
  async function readFoldersFromStorage() {
    const all = await storageGet(getFolderStorage(), null);
    const accounts = {};

    for (const mk of Object.keys(all)) {
      const acc = parseAccountKeyFromMetaKey(mk);
      if (!acc) continue;
      if (!accounts[acc]) {
        accounts[acc] = { folders: [] };
      }
      const existingFolders = accounts[acc].folders;
      const seenFolderIds = new Set(existingFolders.map((f) => f.id));
      const order = Array.isArray(all[mk]?.order) ? all[mk].order : [];
      for (const fid of order) {
        if (seenFolderIds.has(fid)) continue;
        const raw = all[`${ITEM_PREFIX}${fid}`];
        if (!raw || typeof raw !== 'object' || !raw.name) continue;
        const cleanItems = [];
        if (Array.isArray(raw.items)) {
          for (const it of raw.items) {
            if (!it) continue;
            const safeId = sanitizeConvId(it.id);
            const safePath = normalizeGeminiPath(it.path, safeId);
            if (!safeId || !safePath) continue;
            cleanItems.push({
              id: safeId,
              title: sanitizeTitle(it.title, 90) || 'Untitled chat',
              path: safePath
            });
          }
        }
        const folderName = sanitizeTitle(raw.name, 60) || 'Folder';
        const sameName = existingFolders.find(
          (f) => normalizeName(f.name) === normalizeName(folderName)
        );
        if (sameName) {
          const seenItemIds = new Set(sameName.items.map((it) => it.id));
          for (const it of cleanItems) {
            if (!seenItemIds.has(it.id)) {
              seenItemIds.add(it.id);
              sameName.items.push(it);
            }
          }
          continue;
        }
        seenFolderIds.add(fid);
        existingFolders.push({
          id: fid,
          acc,
          name: folderName,
          color: isValidHexColor(raw.color)
            ? raw.color.toLowerCase()
            : pickDeterministicColor(raw.name, existingFolders.length),
          items: cleanItems
        });
      }
    }

    return { accounts, rawAll: all };
  }

  function buildNormalizedSignature(accounts) {
    const sortedAccs = Object.keys(accounts).sort();
    const compact = {};
    for (const acc of sortedAccs) {
      compact[acc] = (accounts[acc]?.folders || []).map((f) => ({
        n: f.name,
        c: isValidHexColor(f.color) ? f.color.toLowerCase() : '',
        i: (f.items || []).map((it) => `${it.id}|${it.title}|${it.path}`)
      }));
    }
    return JSON.stringify(compact);
  }

  async function writeAccountsToStorage(accounts, prevRawAll = null) {
    const area = getFolderStorage();
    const existingAll = prevRawAll || (await storageGet(area, null));

    const payload = {};
    const validItemKeys = new Set();
    const validMetaKeys = new Set();

    for (const [rawAcc, data] of Object.entries(accounts)) {
      if (!isValidAccountKey(rawAcc)) continue;
      const acc = sanitizeAccountKey(rawAcc);
      const folders = data?.folders || [];
      const metaKey = getMetaKeyForAccount(acc);
      const keptOrder = [];

      for (const f of folders) {
        const itemKey = `${ITEM_PREFIX}${f.id}`;
        const items = [];
        for (const it of f.items || []) {
          const safeId = sanitizeConvId(it.id);
          const safePath = normalizeGeminiPath(it.path, safeId);
          if (!safeId || !safePath) continue;
          items.push({
            id: safeId,
            title: sanitizeTitle(it.title, 90) || 'Untitled chat',
            path: safePath
          });
        }

        const itemObj = {
          id: f.id,
          acc,
          name: sanitizeTitle(f.name, 60) || 'Folder',
          color: f.color,
          items
        };

        while (
          itemObj.items.length > 0 &&
          estimateSyncItemBytes(itemKey, itemObj) > MAX_SYNC_ITEM_BYTES
        ) {
          itemObj.items.pop();
        }

        validItemKeys.add(itemKey);
        keptOrder.push(f.id);
        payload[itemKey] = itemObj;
      }

      validMetaKeys.add(metaKey);
      payload[metaKey] = {
        v: 1,
        order: keptOrder
      };
    }

    const keysToRemove = Object.keys(existingAll).filter(
      (k) =>
        (k.startsWith(ITEM_PREFIX) && !validItemKeys.has(k)) ||
        (isMetaKey(k) && !validMetaKeys.has(k))
    );

    ignoreStorageEventsUntil = Date.now() + 2500;
    let writeOk = true;
    if (Object.keys(payload).length > 0) {
      writeOk = await storageSet(area, payload);
    }
    if (writeOk && keysToRemove.length > 0) {
      await storageRemove(area, keysToRemove);
    }
    ignoreStorageEventsUntil = Date.now() + 800;
    return writeOk;
  }

  // --- Serialized Sync Operations ---
  function enqueueSync(task) {
    const next = syncQueue.then(task, task);
    syncQueue = next.catch(() => {});
    return next;
  }

  function runSync(mode = 'merge') {
    if ((mode === 'push' || mode === 'merge') && pushDebounceTimer) {
      clearTimeout(pushDebounceTimer);
      pushDebounceTimer = null;
    }
    return enqueueSync(async () => {
      const active = await isBookmarksSyncEnabledAndGranted();
      if (!active) {
        return { ok: false, reason: 'disabled_or_no_permission' };
      }

      try {
        const localData = await storageGet(chrome.storage.local, [
          STORAGE_KEY,
          SETTINGS_UPDATED_AT_KEY,
          SETTINGS_USER_EDITED_KEY,
          QUOTA_REFRESH_INTERVAL_KEY,
          QUOTA_PROMPT_THRESHOLD_KEY
        ]);
        const localSettings = localData[STORAGE_KEY] || null;
        const localQuotaPrefs = normalizeQuotaPrefs(
          localData[QUOTA_REFRESH_INTERVAL_KEY],
          localData[QUOTA_PROMPT_THRESHOLD_KEY]
        );
        const localUpdatedAt =
          typeof localData[SETTINGS_UPDATED_AT_KEY] === 'number'
            ? localData[SETTINGS_UPDATED_AT_KEY]
            : 0;
        const localUserEdited = Boolean(localData[SETTINGS_USER_EDITED_KEY]);
        const { defaultSettingsSig, defaultQuotaSig } = getDefaultSignatures();
        const localSig = buildSettingsSignature(localSettings);
        const localQuotaSig = buildQuotaPrefsSignature(localQuotaPrefs);
        const localIsUntouchedDefault =
          !localUserEdited &&
          (!localSig || localSig === defaultSettingsSig) &&
          localQuotaSig === defaultQuotaSig;

        const evaluateRemoteConfig = (remoteConfig) => {
          if (!remoteConfig?.settings) return { shouldAdopt: false };
          const remoteSig = buildSettingsSignature(remoteConfig.settings);
          if (!remoteSig) return { shouldAdopt: false };
          const remoteQuotaSig = remoteConfig.quotaPrefs
            ? buildQuotaPrefsSignature(remoteConfig.quotaPrefs)
            : localQuotaSig;
          const remoteIsDefault =
            remoteSig === defaultSettingsSig && remoteQuotaSig === defaultQuotaSig;
          const shouldAdopt =
            (localIsUntouchedDefault && !remoteIsDefault) ||
            (remoteConfig.updatedAt > 0 &&
              (!localUpdatedAt || remoteConfig.updatedAt > localUpdatedAt));
          return {
            shouldAdopt,
            remoteSig,
            remoteQuotaSig,
            remoteIsDefault,
            differsFromLocal: remoteSig !== localSig || remoteQuotaSig !== localQuotaSig
          };
        };

        if (mode === 'push') {
          const { accounts: storageAccounts, rawAll } = await readFoldersFromStorage();
          const existingRoots = await tree.findSyncRootSubtrees();
          let targetAccounts = storageAccounts;
          let existingRemoteConfig = null;
          if (existingRoots.length > 0) {
            const extracted = tree.extractAccountsFromSubtrees(existingRoots, storageAccounts);
            existingRemoteConfig = extracted.remoteConfig;
          }
          if (existingRoots.length > 1) {
            const { accounts: dupAccounts } = tree.extractAccountsFromSubtrees(
              existingRoots.slice(1),
              storageAccounts
            );
            targetAccounts = tree.mergeAccountsData(storageAccounts, dupAccounts);
            if (
              buildNormalizedSignature(storageAccounts) !== buildNormalizedSignature(targetAccounts)
            ) {
              await writeAccountsToStorage(targetAccounts, rawAll);
            }
          }

          let pushSettings = localSettings;
          let pushQuotaPrefs = localQuotaPrefs;
          let pushUpdatedAt = localIsUntouchedDefault ? 0 : localUpdatedAt;
          let settingsUpdated = false;

          const remoteCheck = evaluateRemoteConfig(existingRemoteConfig);
          if (remoteCheck.shouldAdopt) {
            pushSettings = existingRemoteConfig.settings;
            if (existingRemoteConfig.quotaPrefs) {
              pushQuotaPrefs = existingRemoteConfig.quotaPrefs;
            }
            pushUpdatedAt =
              existingRemoteConfig.updatedAt || (remoteCheck.remoteIsDefault ? 0 : 1);
            if (remoteCheck.differsFromLocal) {
              await savePulledSettingsToLocal(
                existingRemoteConfig.settings,
                pushUpdatedAt,
                existingRemoteConfig.quotaPrefs
              );
              settingsUpdated = true;
            }
          } else if (!localIsUntouchedDefault && !pushUpdatedAt) {
            // Never forge Date.now() on un-timestamped legacy local settings so real timestamped edits from another PC always win
            pushUpdatedAt = 1;
            await storageSet(chrome.storage.local, { [SETTINGS_UPDATED_AT_KEY]: pushUpdatedAt });
          }

          await tree.reconcileBookmarks(targetAccounts, pushSettings, pushUpdatedAt, pushQuotaPrefs);
          return { ok: true, mode: 'push', settingsUpdated };
        }

        if (mode === 'pull') {
          const { accounts: storageAccounts, rawAll } = await readFoldersFromStorage();
          const {
            found,
            accounts: bookmarkAccounts,
            remoteConfig
          } = await tree.readFromBookmarks(storageAccounts);
          if (!found) {
            return {
              ok: true,
              mode: 'pull',
              changed: false,
              settingsUpdated: false,
              rootMissing: true
            };
          }

          let foldersChanged = false;
          const prevSig = buildNormalizedSignature(storageAccounts);
          const nextSig = buildNormalizedSignature(bookmarkAccounts);
          if (prevSig !== nextSig) {
            const wrote = await writeAccountsToStorage(bookmarkAccounts, rawAll);
            foldersChanged = wrote;
          }

          let settingsUpdated = false;
          const remoteCheck = evaluateRemoteConfig(remoteConfig);
          if (remoteCheck.shouldAdopt && remoteCheck.differsFromLocal) {
            await savePulledSettingsToLocal(
              remoteConfig.settings,
              remoteConfig.updatedAt,
              remoteConfig.quotaPrefs
            );
            settingsUpdated = true;
          }

          return {
            ok: true,
            mode: 'pull',
            changed: foldersChanged || settingsUpdated,
            settingsUpdated
          };
        }

        const { accounts: storageAccounts, rawAll } = await readFoldersFromStorage();
        const {
          found,
          accounts: bookmarkAccounts,
          remoteConfig
        } = await tree.readFromBookmarks(storageAccounts);

        const mergedAccounts = found
          ? tree.mergeAccountsData(storageAccounts, bookmarkAccounts)
          : storageAccounts;

        const storageSig = buildNormalizedSignature(storageAccounts);
        const mergedSig = buildNormalizedSignature(mergedAccounts);
        if (storageSig !== mergedSig) {
          await writeAccountsToStorage(mergedAccounts, rawAll);
        }

        let winningSettings = localSettings;
        let winningQuotaPrefs = localQuotaPrefs;
        // Legacy un-timestamped local settings get fallback timestamp 1 (never Date.now())
        // so genuinely timestamped remote edits from another device always win
        let winningUpdatedAt = localIsUntouchedDefault ? 0 : localUpdatedAt || 1;
        let adoptedRemote = false;
        let settingsUpdated = false;

        const remoteCheck = evaluateRemoteConfig(remoteConfig);
        if (remoteCheck.shouldAdopt) {
          adoptedRemote = true;
          winningSettings = remoteConfig.settings;
          if (remoteConfig.quotaPrefs) {
            winningQuotaPrefs = remoteConfig.quotaPrefs;
          }
          winningUpdatedAt =
            remoteConfig.updatedAt || (remoteCheck.remoteIsDefault ? 0 : 1);
          if (remoteCheck.differsFromLocal) {
            await savePulledSettingsToLocal(
              remoteConfig.settings,
              winningUpdatedAt,
              remoteConfig.quotaPrefs
            );
            settingsUpdated = true;
          }
        }

        if (!adoptedRemote && !localIsUntouchedDefault && !localUpdatedAt && winningUpdatedAt > 0) {
          await storageSet(chrome.storage.local, { [SETTINGS_UPDATED_AT_KEY]: winningUpdatedAt });
        }

        await tree.reconcileBookmarks(
          mergedAccounts,
          winningSettings,
          winningUpdatedAt,
          winningQuotaPrefs
        );

        let folderCount = 0;
        let chatCount = 0;
        for (const accData of Object.values(mergedAccounts)) {
          folderCount += (accData.folders || []).length;
          for (const f of accData.folders || []) {
            chatCount += (f.items || []).length;
          }
        }

        return { ok: true, mode: 'merge', folderCount, chatCount, settingsUpdated };
      } catch (err) {
        return { ok: false, error: err?.message || 'sync_failed' };
      }
    });
  }

  function schedulePush(delayMs = 450, { forceCheck = false } = {}) {
    if (!forceCheck && syncEnabledCache === false) return;
    if (pushDebounceTimer) clearTimeout(pushDebounceTimer);
    pushDebounceTimer = setTimeout(() => {
      pushDebounceTimer = null;
      runSync('push');
    }, delayMs);
  }

  function triggerDebouncedPull() {
    if (pullDebounceTimer) clearTimeout(pullDebounceTimer);
    pullDebounceTimer = setTimeout(() => {
      pullDebounceTimer = null;
      runSync('pull');
    }, 700);
  }

  function schedulePullFromBookmarkEvent(candidateIds) {
    if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
    if (syncEnabledCache === false) return;

    (async () => {
      if (syncEnabledCache === null) {
        const enabled = await refreshSyncEnabledCache();
        if (!enabled) return;
      }
      if (!syncEnabledCache) return;
      const relevant = await tree.isAnyBookmarkIdInsideSyncRoot(candidateIds);
      if (!relevant) return;
      triggerDebouncedPull();
    })();
  }

  function attachBookmarkListeners() {
    if (bookmarkListenersAttached || !chrome.bookmarks) return;
    bookmarkListenersAttached = true;

    chrome.bookmarks.onCreated.addListener((id, node) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;

      if (
        node?.title === ROOT_FOLDER_TITLE ||
        LEGACY_ROOT_TITLES.includes(node?.title) ||
        isSettingsBookmarkUrl(node?.url)
      ) {
        tree.clearCachedIds();
        if (syncEnabledCache === true) {
          triggerDebouncedPull();
        } else {
          refreshSyncEnabledCache().then((ok) => {
            if (ok) triggerDebouncedPull();
          });
        }
        return;
      }
      schedulePullFromBookmarkEvent([id, node?.parentId]);
    });

    chrome.bookmarks.onChanged.addListener((id, changeInfo) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;

      if (isSettingsBookmarkUrl(changeInfo?.url)) {
        if (syncEnabledCache === true) {
          triggerDebouncedPull();
        } else {
          refreshSyncEnabledCache().then((ok) => {
            if (ok) triggerDebouncedPull();
          });
        }
        return;
      }
      schedulePullFromBookmarkEvent([id]);
    });

    chrome.bookmarks.onMoved.addListener((id, moveInfo) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;
      schedulePullFromBookmarkEvent([id, moveInfo?.parentId, moveInfo?.oldParentId]);
    });

    chrome.bookmarks.onRemoved.addListener((id, removeInfo) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;

      if (tree.hasCachedRootId(id)) {
        tree.deleteCachedRootId(id);
        tree.clearCachedManagedIds();
        return;
      }
      tree.deleteCachedManagedId(id);
      schedulePullFromBookmarkEvent([removeInfo?.parentId]);
    });
  }

  attachBookmarkListeners();
  refreshSyncEnabledCache().then((enabled) => {
    if (enabled) {
      tree.findSyncRootSubtrees();
    }
  });

  if (chrome.permissions && chrome.permissions.onAdded) {
    chrome.permissions.onAdded.addListener((permissions) => {
      if (permissions?.permissions?.includes('bookmarks')) {
        attachBookmarkListeners();
        refreshSyncEnabledCache();
      }
    });
  }

  if (chrome.permissions && chrome.permissions.onRemoved) {
    chrome.permissions.onRemoved.addListener((permissions) => {
      if (permissions?.permissions?.includes('bookmarks')) {
        bookmarkListenersAttached = false;
        syncEnabledCache = false;
        tree.clearCachedIds();
      }
    });
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' || areaName === 'local') {
      const hasFolderChange = Object.keys(changes).some(
        (k) => isMetaKey(k) || k.startsWith(ITEM_PREFIX)
      );
      if (hasFolderChange && Date.now() >= ignoreStorageEventsUntil) {
        schedulePush(450);
      }
    }

    if (areaName === 'local' && changes[STORAGE_KEY]) {
      const nextEnabled = Boolean(changes[STORAGE_KEY].newValue?.folders?.bookmarksSyncEnabled);
      if (!nextEnabled) {
        syncEnabledCache = false;
      } else {
        refreshSyncEnabledCache();
      }

      const prevSig = buildSettingsSignature(changes[STORAGE_KEY].oldValue);
      const nextSig = buildSettingsSignature(changes[STORAGE_KEY].newValue);
      const isPullEcho =
        Date.now() < ignoreLocalSettingsEventsUntil &&
        Boolean(lastPulledSettingsSig) &&
        nextSig === lastPulledSettingsSig;

      if (!isPullEcho && nextSig && nextSig !== prevSig) {
        if (
          !changes[SETTINGS_UPDATED_AT_KEY]?.newValue ||
          !changes[SETTINGS_USER_EDITED_KEY]?.newValue
        ) {
          storageSet(chrome.storage.local, {
            [SETTINGS_UPDATED_AT_KEY]: Date.now(),
            [SETTINGS_USER_EDITED_KEY]: true
          });
        }
        if (nextEnabled) {
          schedulePush(450, { forceCheck: true });
        }
      }
    }

    if (
      areaName === 'local' &&
      (changes[QUOTA_REFRESH_INTERVAL_KEY] || changes[QUOTA_PROMPT_THRESHOLD_KEY])
    ) {
      const prevInterval = normalizeQuotaPrefs(
        changes[QUOTA_REFRESH_INTERVAL_KEY]?.oldValue,
        3
      ).refreshInterval;
      const nextInterval = normalizeQuotaPrefs(
        changes[QUOTA_REFRESH_INTERVAL_KEY]?.newValue,
        3
      ).refreshInterval;
      const prevThreshold = normalizeQuotaPrefs(
        0,
        changes[QUOTA_PROMPT_THRESHOLD_KEY]?.oldValue
      ).promptRefreshThreshold;
      const nextThreshold = normalizeQuotaPrefs(
        0,
        changes[QUOTA_PROMPT_THRESHOLD_KEY]?.newValue
      ).promptRefreshThreshold;
      const intervalChanged =
        Boolean(changes[QUOTA_REFRESH_INTERVAL_KEY]) && prevInterval !== nextInterval;
      const thresholdChanged =
        Boolean(changes[QUOTA_PROMPT_THRESHOLD_KEY]) && prevThreshold !== nextThreshold;
      const nextQuotaSig = `${nextInterval}|${nextThreshold}`;
      const isPullQuotaEcho =
        Date.now() < ignoreLocalSettingsEventsUntil &&
        Boolean(lastPulledQuotaSig) &&
        (nextQuotaSig === lastPulledQuotaSig ||
          (changes[QUOTA_REFRESH_INTERVAL_KEY] &&
            !changes[QUOTA_PROMPT_THRESHOLD_KEY] &&
            lastPulledQuotaSig.startsWith(`${nextInterval}|`)) ||
          (!changes[QUOTA_REFRESH_INTERVAL_KEY] &&
            changes[QUOTA_PROMPT_THRESHOLD_KEY] &&
            lastPulledQuotaSig.endsWith(`|${nextThreshold}`)));
      if (!isPullQuotaEcho && (intervalChanged || thresholdChanged)) {
        if (
          !changes[SETTINGS_UPDATED_AT_KEY]?.newValue ||
          !changes[SETTINGS_USER_EDITED_KEY]?.newValue
        ) {
          storageSet(chrome.storage.local, {
            [SETTINGS_UPDATED_AT_KEY]: Date.now(),
            [SETTINGS_USER_EDITED_KEY]: true
          });
        }
        schedulePush(450, { forceCheck: true });
      }
    }
  });

  globalRoot.GeminiBookmarksSync = {
    ROOT_FOLDER_TITLE,
    SETTINGS_BOOKMARK_TITLE,
    attachBookmarkListeners,
    runSync
  };
})();
