(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiFoldersStore) return;

  function createFoldersStore({ common, utils, T, hooks, getCurrentConversationId = null }) {
    const {
      EMAIL_META_PREFIX,
      ITEM_PREFIX,
      LOCAL_EMAIL_COLLAPSED_PREFIX,
      LOCAL_ACCOUNT_MAP_KEY,
      MAX_SYNC_ITEM_BYTES,
      getFolderStorage,
      storageGet: commonStorageGet,
      storageSet: commonStorageSet,
      storageRemove: commonStorageRemove,
      estimateSyncItemBytes,
      normalizeName,
      sanitizeTitle: commonSanitizeTitle,
      isValidHexColor,
      normalizeAccountEmail,
      normalizeHashedAccountKey,
      hashAccountEmail,
      isHashedAccountKey,
      sanitizeAccountIndex,
      sanitizeAccountKey,
      getMetaKeyForAccount,
      getLocalCollapsedKeyForAccount,
      sanitizeConvId,
      normalizeGeminiPath,
      generateFolderId
    } = common;

    const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
    const getActiveAccountEmail =
      utils && utils.getActiveAccountEmail ? utils.getActiveAccountEmail : () => null;
    const waitForCondition = utils && utils.waitForCondition ? utils.waitForCondition : null;
    const showToast = utils ? utils.showToast : () => {};

    let activeAccountIndex = sanitizeAccountIndex(getActiveAccountIndex());
    let activeAccountKey = activeAccountIndex;
    let accountResolveGen = 0;
    let migrationQueue = Promise.resolve();

    let folderOrder = [];
    let foldersById = new Map();
    let filedConvIds = new Set();
    let collapsedByFolderId = {}; // per-tab sessionStorage UI state (fresh tabs start collapsed)
    let collapsedStateAccountKey = null;
    let collapsedStateAccountIndex = null;
    const pendingInitialConvFilter = new Set();

    let titleSyncTimer = null;
    const pendingTitleUpdates = new Map();
    let loadGeneration = 0;
    let ignoreSyncEchoUntil = 0;
    let tornDown = false;

    const sanitizeTitle = (raw) => commonSanitizeTitle(raw, 90);
    const sanitizeColor = (hex) => (isValidHexColor(hex) ? hex.toLowerCase() : '#3b82f6');
    const getMetaKey = (acc = activeAccountKey) => getMetaKeyForAccount(acc);
    const getItemKey = (folderId) => `${ITEM_PREFIX}${folderId}`;
    const getSessionOpenKey = (acc = activeAccountKey) =>
      `gem_f_session_open_${sanitizeAccountKey(acc)}`;

    function readSessionCollapsedState(acc) {
      const out = {};
      try {
        const storage = globalRoot.sessionStorage;
        if (!storage) return out;
        const raw = storage.getItem(getSessionOpenKey(acc));
        if (!raw) return out;
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === 'string' && id) out[id] = false;
          }
        }
      } catch (_) {}
      return out;
    }

    function writeSessionCollapsedState(acc = activeAccountKey, stateMap = collapsedByFolderId) {
      try {
        const storage = globalRoot.sessionStorage;
        if (!storage) return;
        const key = getSessionOpenKey(acc);
        const openIds = Object.keys(stateMap).filter((id) => stateMap[id] === false);
        if (openIds.length === 0) {
          storage.removeItem(key);
        } else {
          storage.setItem(key, JSON.stringify(openIds));
        }
      } catch (_) {}
    }

    function clearSessionCollapsedState(acc) {
      try {
        const storage = globalRoot.sessionStorage;
        if (!storage) return;
        storage.removeItem(getSessionOpenKey(acc));
      } catch (_) {}
    }

    function storageGet(keys) {
      return commonStorageGet(getFolderStorage(), keys);
    }

    async function storageSet(payload) {
      ignoreSyncEchoUntil = Date.now() + 500;
      const ok = await commonStorageSet(getFolderStorage(), payload);
      return { ok };
    }

    function storageRemove(keys) {
      ignoreSyncEchoUntil = Date.now() + 500;
      return commonStorageRemove(getFolderStorage(), keys);
    }

    async function readCachedAccountKey(accIdx) {
      const safeIdx = sanitizeAccountIndex(accIdx);
      const res = await commonStorageGet(chrome.storage.local, [LOCAL_ACCOUNT_MAP_KEY]);
      const map = res[LOCAL_ACCOUNT_MAP_KEY];
      if (!map || typeof map !== 'object') return null;
      const rawVal = map[safeIdx];
      const hashed = normalizeHashedAccountKey(rawVal);
      if (hashed) return hashed;
      const legacyHash = hashAccountEmail(rawVal);
      if (legacyHash) {
        saveCachedAccountKey(safeIdx, legacyHash);
        return legacyHash;
      }
      return null;
    }

    async function saveCachedAccountKey(accIdx, hashedKey) {
      const safeIdx = sanitizeAccountIndex(accIdx);
      const cleanHash = normalizeHashedAccountKey(hashedKey);
      if (!cleanHash) return;
      const res = await commonStorageGet(chrome.storage.local, [LOCAL_ACCOUNT_MAP_KEY]);
      const existing =
        res[LOCAL_ACCOUNT_MAP_KEY] && typeof res[LOCAL_ACCOUNT_MAP_KEY] === 'object'
          ? { ...res[LOCAL_ACCOUNT_MAP_KEY] }
          : {};
      if (existing[safeIdx] === cleanHash) return;
      existing[safeIdx] = cleanHash;
      await commonStorageSet(chrome.storage.local, { [LOCAL_ACCOUNT_MAP_KEY]: existing });
    }

    function migrateLegacyAccountIfNeeded(numericIdx, hashedAccountKey, rawEmailForCleanup = null) {
      const safeIdx = sanitizeAccountIndex(numericIdx);
      const cleanHash = normalizeHashedAccountKey(hashedAccountKey);
      const cleanLegacyEmail = normalizeAccountEmail(rawEmailForCleanup);
      if (!cleanHash) return Promise.resolve(false);

      const job = async () => {
        const legacyNumericMetaKey = getMetaKeyForAccount(safeIdx);
        const legacyEmailMetaKey = cleanLegacyEmail
          ? `${EMAIL_META_PREFIX}${cleanLegacyEmail}`
          : null;
        const targetMetaKey = getMetaKeyForAccount(cleanHash);
        const keysToFetch = [legacyNumericMetaKey, targetMetaKey];
        if (legacyEmailMetaKey) keysToFetch.push(legacyEmailMetaKey);

        const metaRes = await storageGet(keysToFetch);
        const legacySources = [];
        for (const mk of [legacyEmailMetaKey, legacyNumericMetaKey]) {
          if (!mk) continue;
          const meta = metaRes[mk];
          if (meta && typeof meta === 'object') {
            legacySources.push({
              metaKey: mk,
              order: Array.isArray(meta.order) ? meta.order.filter((id) => typeof id === 'string') : []
            });
          }
        }
        if (legacySources.length === 0) return false;

        const legacyOrder = [];
        const legacyKeysToRemove = [];
        for (const src of legacySources) {
          legacyKeysToRemove.push(src.metaKey);
          for (const id of src.order) {
            if (!legacyOrder.includes(id)) legacyOrder.push(id);
          }
        }
        if (legacyOrder.length === 0) {
          await storageRemove(legacyKeysToRemove);
          return false;
        }

        const targetMeta = metaRes[targetMetaKey];
        const existingTargetOrder = Array.isArray(targetMeta?.order)
          ? targetMeta.order.filter((id) => typeof id === 'string')
          : [];

        const allIds = [...new Set([...existingTargetOrder, ...legacyOrder])];
        const itemsRes = await storageGet(allIds.map(getItemKey));

        const nextOrder = [];
        const folderById = new Map();
        const folderByNormName = new Map();
        const dirtyFolderIds = new Set();
        const keysToRemove = [...legacyKeysToRemove];

        const sanitizeFolderRecord = (folderId, raw) => {
          if (!raw || typeof raw !== 'object' || !raw.name) return null;
          const cleanItems = [];
          if (Array.isArray(raw.items)) {
            for (const it of raw.items) {
              if (!it) continue;
              const safeId = sanitizeConvId(it.id);
              const safePath = normalizeGeminiPath(it.path, safeId);
              if (!safeId || !safePath) continue;
              cleanItems.push({
                id: safeId,
                title: sanitizeTitle(it.title) || 'Untitled chat',
                path: safePath
              });
            }
          }
          return {
            id: folderId,
            acc: cleanHash,
            name: sanitizeTitle(raw.name).slice(0, 60) || 'Folder',
            color: sanitizeColor(raw.color),
            items: cleanItems
          };
        };

        for (const fid of existingTargetOrder) {
          const rec = sanitizeFolderRecord(fid, itemsRes[getItemKey(fid)]);
          if (!rec) continue;
          nextOrder.push(fid);
          folderById.set(fid, rec);
          const norm = normalizeName(rec.name);
          if (norm && !folderByNormName.has(norm)) folderByNormName.set(norm, rec);
        }

        for (const legacyId of legacyOrder) {
          if (folderById.has(legacyId)) continue;
          const legacyRec = sanitizeFolderRecord(legacyId, itemsRes[getItemKey(legacyId)]);
          if (!legacyRec) continue;

          const norm = normalizeName(legacyRec.name);
          const existingSameName = norm ? folderByNormName.get(norm) : null;
          if (existingSameName) {
            const seenIds = new Set(existingSameName.items.map((it) => it.id));
            let addedAny = false;
            for (const it of legacyRec.items) {
              if (seenIds.has(it.id)) continue;
              existingSameName.items.push(it);
              if (
                estimateSyncItemBytes(getItemKey(existingSameName.id), existingSameName) >
                MAX_SYNC_ITEM_BYTES
              ) {
                existingSameName.items.pop();
                break;
              }
              seenIds.add(it.id);
              addedAny = true;
            }
            if (addedAny) dirtyFolderIds.add(existingSameName.id);
            keysToRemove.push(getItemKey(legacyId));
          } else {
            nextOrder.push(legacyId);
            folderById.set(legacyId, legacyRec);
            if (norm) folderByNormName.set(norm, legacyRec);
            dirtyFolderIds.add(legacyId);
          }
        }

        const payload = {
          [targetMetaKey]: { v: 1, order: nextOrder }
        };
        for (const fid of dirtyFolderIds) {
          const rec = folderById.get(fid);
          if (!rec) continue;
          const itemKey = getItemKey(fid);
          while (rec.items.length > 0 && estimateSyncItemBytes(itemKey, rec) > MAX_SYNC_ITEM_BYTES) {
            rec.items.pop();
          }
          payload[itemKey] = rec;
        }

        const writeRes = await storageSet(payload);
        if (!writeRes.ok) return false;
        await storageRemove(keysToRemove);

        // Clean up any legacy local collapsed keys
        const legacyCollapsedKeys = [getLocalCollapsedKeyForAccount(safeIdx)];
        if (cleanLegacyEmail) {
          legacyCollapsedKeys.push(`${LOCAL_EMAIL_COLLAPSED_PREFIX}${cleanLegacyEmail}`);
        }
        await commonStorageRemove(chrome.storage.local, legacyCollapsedKeys);

        return true;
      };

      const next = migrationQueue.then(job, job);
      migrationQueue = next.catch(() => {});
      return next;
    }

    function rebuildFiledIndex() {
      filedConvIds = new Set();
      for (const folderId of folderOrder) {
        const folder = foldersById.get(folderId);
        if (!folder || !Array.isArray(folder.items)) continue;
        for (const item of folder.items) {
          if (item && item.id) filedConvIds.add(item.id);
        }
      }
    }

    async function loadFoldersForAccount(acc = activeAccountKey) {
      const safeAcc = sanitizeAccountKey(acc);
      const myGen = ++loadGeneration;
      const metaKey = getMetaKey(safeAcc);

      const metaRes = await storageGet([metaKey]);
      if (tornDown || myGen !== loadGeneration || safeAcc !== activeAccountKey) return;

      if (collapsedStateAccountKey !== safeAcc) {
        const prevAccKey = collapsedStateAccountKey;
        const prevAccIdx = collapsedStateAccountIndex;
        const prevState = collapsedByFolderId;
        const sessionState = readSessionCollapsedState(safeAcc);

        const isSameAccountHashUpgrade =
          prevAccKey !== null &&
          prevAccIdx === activeAccountIndex &&
          prevAccKey === activeAccountIndex &&
          isHashedAccountKey(safeAcc);

        collapsedStateAccountKey = safeAcc;
        collapsedStateAccountIndex = activeAccountIndex;
        pendingInitialConvFilter.clear();
        for (const fid of Object.keys(sessionState)) {
          if (sessionState[fid] === false && !(isSameAccountHashUpgrade && fid in prevState)) {
            pendingInitialConvFilter.add(fid);
          }
        }
        collapsedByFolderId = isSameAccountHashUpgrade
          ? { ...sessionState, ...prevState }
          : sessionState;

        if (isSameAccountHashUpgrade) {
          writeSessionCollapsedState(safeAcc, collapsedByFolderId);
          clearSessionCollapsedState(prevAccKey);
        }
      }

      const meta = metaRes[metaKey];
      const order = Array.isArray(meta?.order) ? meta.order.filter((id) => typeof id === 'string') : [];

      if (order.length === 0) {
        folderOrder = [];
        foldersById = new Map();
        rebuildFiledIndex();
        hooks.onFullRender();
        hooks.onSyncRecents();
        return;
      }

      const itemsRes = await storageGet(order.map(getItemKey));
      if (tornDown || myGen !== loadGeneration || safeAcc !== activeAccountKey) return;

      const nextOrder = [];
      const nextMap = new Map();

      for (const folderId of order) {
        const raw = itemsRes[getItemKey(folderId)];
        if (!raw || typeof raw !== 'object' || !raw.name) continue;
        nextOrder.push(folderId);
        const cleanItems = [];
        if (Array.isArray(raw.items)) {
          for (const it of raw.items) {
            if (!it) continue;
            const safeId = sanitizeConvId(it.id);
            const safePath = normalizeGeminiPath(it.path, safeId);
            if (!safeId || !safePath) continue;
            cleanItems.push({
              id: safeId,
              title: sanitizeTitle(it.title) || 'Untitled chat',
              path: safePath
            });
          }
        }
        const isCollapsed =
          folderId in collapsedByFolderId ? Boolean(collapsedByFolderId[folderId]) : true;
        nextMap.set(folderId, {
          id: folderId,
          acc: sanitizeAccountKey(raw.acc || safeAcc),
          name: sanitizeTitle(raw.name) || 'Folder',
          color: sanitizeColor(raw.color),
          collapsed: isCollapsed,
          items: cleanItems
        });
      }

      folderOrder = nextOrder;
      foldersById = nextMap;
      let sessionStateChanged = false;
      for (const fid of Object.keys(collapsedByFolderId)) {
        if (!nextMap.has(fid)) {
          delete collapsedByFolderId[fid];
          pendingInitialConvFilter.delete(fid);
          sessionStateChanged = true;
        }
      }
      if (pendingInitialConvFilter.size > 0 && typeof getCurrentConversationId === 'function') {
        const activeConvId = sanitizeConvId(getCurrentConversationId());
        for (const fid of pendingInitialConvFilter) {
          const folder = nextMap.get(fid);
          if (!folder || folder.collapsed) continue;
          const containsActive = Boolean(
            activeConvId && folder.items.some((it) => it.id === activeConvId)
          );
          if (!containsActive) {
            folder.collapsed = true;
            collapsedByFolderId[fid] = true;
            sessionStateChanged = true;
          }
        }
        pendingInitialConvFilter.clear();
      }
      if (sessionStateChanged) {
        writeSessionCollapsedState(safeAcc, collapsedByFolderId);
      }
      rebuildFiledIndex();
      hooks.onFullRender();
      hooks.onSyncRecents();
    }

    async function resolveActiveAccountAndLoad() {
      const myResolveGen = ++accountResolveGen;
      activeAccountIndex = sanitizeAccountIndex(getActiveAccountIndex());

      const detectedEmailNow = normalizeAccountEmail(getActiveAccountEmail());
      const detectedHashNow = hashAccountEmail(detectedEmailNow);
      if (detectedHashNow) {
        activeAccountKey = detectedHashNow;
        saveCachedAccountKey(activeAccountIndex, detectedHashNow);
        await migrateLegacyAccountIfNeeded(activeAccountIndex, detectedHashNow, detectedEmailNow);
        if (tornDown || myResolveGen !== accountResolveGen) return;
        await loadFoldersForAccount(activeAccountKey);
        return;
      }

      const cachedKey = await readCachedAccountKey(activeAccountIndex);
      if (tornDown || myResolveGen !== accountResolveGen) return;

      activeAccountKey = cachedKey || activeAccountIndex;
      await loadFoldersForAccount(activeAccountKey);
      if (tornDown || myResolveGen !== accountResolveGen || !waitForCondition) return;

      waitForCondition(
        () => (tornDown || myResolveGen !== accountResolveGen ? '__abort__' : getActiveAccountEmail()),
        10000,
        350
      ).then(async (lateResult) => {
        if (tornDown || myResolveGen !== accountResolveGen || lateResult === '__abort__') return;

        const normalizedLateEmail = normalizeAccountEmail(lateResult);
        const lateHash = hashAccountEmail(normalizedLateEmail);
        if (!lateHash) return;

        saveCachedAccountKey(activeAccountIndex, lateHash);
        const migrated = await migrateLegacyAccountIfNeeded(
          activeAccountIndex,
          lateHash,
          normalizedLateEmail
        );
        if (tornDown || myResolveGen !== accountResolveGen) return;

        if (lateHash !== activeAccountKey || migrated) {
          activeAccountKey = lateHash;
          await loadFoldersForAccount(activeAccountKey);
        }
      });
    }

    function buildSyncFolderPayload(folder) {
      return {
        id: folder.id,
        acc: sanitizeAccountKey(folder.acc || activeAccountKey),
        name: folder.name,
        color: folder.color,
        items: folder.items
      };
    }

    async function persistFolder(folder) {
      const key = getItemKey(folder.id);
      const syncObj = buildSyncFolderPayload(folder);
      if (estimateSyncItemBytes(key, syncObj) > MAX_SYNC_ITEM_BYTES) {
        showToast(T.folderFull, { variant: 'error', duration: 3200 });
        return false;
      }
      const res = await storageSet({ [key]: syncObj });
      if (!res.ok) {
        showToast(T.syncQuotaError, { variant: 'error', duration: 3500 });
        return false;
      }
      return true;
    }

    async function persistMeta() {
      const res = await storageSet({
        [getMetaKey(activeAccountKey)]: { v: 1, order: folderOrder }
      });
      if (!res.ok) {
        showToast(T.syncQuotaError, { variant: 'error', duration: 3500 });
        return false;
      }
      return true;
    }

    async function createFolder(name, color) {
      const cleanName = sanitizeTitle(name).slice(0, 60);
      if (!cleanName) return null;
      const folder = {
        id: generateFolderId(),
        acc: activeAccountKey,
        name: cleanName,
        color: sanitizeColor(color),
        collapsed: true,
        items: []
      };
      const okItem = await persistFolder(folder);
      if (!okItem) return null;

      folderOrder.push(folder.id);
      foldersById.set(folder.id, folder);
      const okMeta = await persistMeta();
      if (!okMeta) {
        folderOrder.pop();
        foldersById.delete(folder.id);
        await storageRemove([getItemKey(folder.id)]);
        return null;
      }
      rebuildFiledIndex();
      hooks.onFullRender();
      showToast(T.folderCreated(folder.name), { variant: 'success', duration: 1800 });
      return folder;
    }

    async function updateFolderMeta(folderId, { name, color }) {
      const folder = foldersById.get(folderId);
      if (!folder) return false;
      const cleanName = sanitizeTitle(name).slice(0, 60);
      if (!cleanName) return false;
      const prevName = folder.name;
      const prevColor = folder.color;
      folder.name = cleanName;
      folder.color = sanitizeColor(color);
      const ok = await persistFolder(folder);
      if (!ok) {
        folder.name = prevName;
        folder.color = prevColor;
        return false;
      }
      hooks.onFullRender();
      return true;
    }

    async function deleteFolder(folderId) {
      const folder = foldersById.get(folderId);
      if (!folder) return;
      folderOrder = folderOrder.filter((id) => id !== folderId);
      foldersById.delete(folderId);
      delete collapsedByFolderId[folderId];
      pendingInitialConvFilter.delete(folderId);
      writeSessionCollapsedState(activeAccountKey, collapsedByFolderId);
      await storageRemove([getItemKey(folderId)]);
      await persistMeta();
      rebuildFiledIndex();
      hooks.onFullRender();
      hooks.onSyncRecents();
      showToast(T.folderDeleted(folder.name), { variant: 'info', duration: 1800 });
    }

    function toggleFolderCollapsed(folderId) {
      const folder = foldersById.get(folderId);
      if (!folder) return;
      folder.collapsed = !folder.collapsed;
      collapsedByFolderId[folderId] = folder.collapsed;
      pendingInitialConvFilter.delete(folderId);
      writeSessionCollapsedState(activeAccountKey, collapsedByFolderId);
      // Incremental single-block DOM update (preserves keyboard focus & sibling folders)
      hooks.onFolderCollapseToggled(folderId);
    }

    function collapseFoldersExcludingConversation(convId) {
      const targetConvId = convId ? sanitizeConvId(convId) : null;
      const collapsedIds = [];

      for (const folderId of folderOrder) {
        const folder = foldersById.get(folderId);
        if (!folder || folder.collapsed) continue;
        const containsConv = Boolean(
          targetConvId && folder.items.some((it) => it.id === targetConvId)
        );
        if (!containsConv) {
          folder.collapsed = true;
          collapsedByFolderId[folderId] = true;
          pendingInitialConvFilter.delete(folderId);
          collapsedIds.push(folderId);
        }
      }

      if (collapsedIds.length > 0) {
        writeSessionCollapsedState(activeAccountKey, collapsedByFolderId);
        for (const folderId of collapsedIds) {
          hooks.onFolderCollapseToggled(folderId);
        }
      }
      return collapsedIds;
    }

    async function reorderFolder(sourceId, targetId, position = 'before') {
      if (!sourceId || !targetId || sourceId === targetId) return false;
      const fromIdx = folderOrder.indexOf(sourceId);
      const initialTargetIdx = folderOrder.indexOf(targetId);
      if (fromIdx === -1 || initialTargetIdx === -1) return false;

      const nextOrder = folderOrder.filter((id) => id !== sourceId);
      const targetIdx = nextOrder.indexOf(targetId);
      if (targetIdx === -1) return false;

      const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
      nextOrder.splice(insertIdx, 0, sourceId);

      if (nextOrder.every((id, idx) => id === folderOrder[idx])) return false;

      folderOrder = nextOrder;
      hooks.onFullRender();
      await persistMeta();
      return true;
    }

    async function reorderConversationInFolder(
      folderId,
      sourceConvId,
      targetConvId,
      position = 'before'
    ) {
      if (!folderId || !sourceConvId || !targetConvId || sourceConvId === targetConvId) return false;
      const folder = foldersById.get(folderId);
      if (!folder || !Array.isArray(folder.items)) return false;

      const fromIdx = folder.items.findIndex((it) => it.id === sourceConvId);
      const initialTargetIdx = folder.items.findIndex((it) => it.id === targetConvId);
      if (fromIdx === -1 || initialTargetIdx === -1) return false;

      const movingItem = folder.items[fromIdx];
      const nextItems = folder.items.filter((it) => it.id !== sourceConvId);
      const targetIdx = nextItems.findIndex((it) => it.id === targetConvId);
      if (targetIdx === -1) return false;

      const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
      nextItems.splice(insertIdx, 0, movingItem);

      if (nextItems.every((it, idx) => it.id === folder.items[idx]?.id)) return false;

      const prevItems = folder.items;
      folder.items = nextItems;
      hooks.onFullRender();
      const ok = await persistFolder(folder);
      if (!ok) {
        folder.items = prevItems;
        hooks.onFullRender();
        return false;
      }
      return true;
    }

    async function addConversationToFolder(folderId, conv, options = {}) {
      const {
        silent = false,
        moveFromFolderId = null,
        targetConvId = null,
        position = 'before'
      } = options;
      const folder = foldersById.get(folderId);
      if (!folder || !conv || !conv.id) return false;

      const existing = folder.items.find((it) => it.id === conv.id);
      if (existing) {
        if (targetConvId && targetConvId !== conv.id) {
          return reorderConversationInFolder(folderId, conv.id, targetConvId, position);
        }
        if (conv.title && existing.title !== conv.title) {
          existing.title = sanitizeTitle(conv.title);
          await persistFolder(folder);
          hooks.onConversationTitleUpdated(existing.id, existing.title);
        } else if (!silent) {
          showToast(T.alreadyIn(folder.name), { variant: 'info', duration: 1600 });
        }
        return true;
      }

      const safeConvId = sanitizeConvId(conv.id);
      const safePath = normalizeGeminiPath(conv.path, safeConvId);
      if (!safeConvId || !safePath) return false;

      const newItem = {
        id: safeConvId,
        title: sanitizeTitle(conv.title) || 'Untitled chat',
        path: safePath
      };

      const nextItems = [...folder.items];
      if (targetConvId) {
        const targetIdx = nextItems.findIndex((it) => it.id === targetConvId);
        if (targetIdx !== -1) {
          const insertIdx = position === 'after' ? targetIdx + 1 : targetIdx;
          nextItems.splice(insertIdx, 0, newItem);
        } else {
          nextItems.unshift(newItem);
        }
      } else {
        nextItems.unshift(newItem);
      }

      const candidate = { ...folder, collapsed: false, items: nextItems };
      const ok = await persistFolder(candidate);
      if (!ok) return false;

      folder.collapsed = false;
      collapsedByFolderId[folderId] = false;
      pendingInitialConvFilter.delete(folderId);
      writeSessionCollapsedState(activeAccountKey, collapsedByFolderId);
      folder.items = nextItems;

      if (moveFromFolderId && moveFromFolderId !== folderId) {
        await removeConversationFromFolder(moveFromFolderId, safeConvId, {
          silent: true,
          skipRender: true
        });
      }

      rebuildFiledIndex();
      hooks.onFullRender();
      hooks.onSyncRecents();
      if (!silent) {
        showToast(T.addedTo(folder.name), { variant: 'success', duration: 1800 });
      }
      return true;
    }

    async function removeConversationFromFolder(folderId, convId, options = {}) {
      const { silent = false, skipRender = false } = options;
      const folder = foldersById.get(folderId);
      if (!folder) return;
      const before = folder.items.length;
      folder.items = folder.items.filter((it) => it.id !== convId);
      if (folder.items.length === before) return;

      await persistFolder(folder);
      if (!skipRender) {
        rebuildFiledIndex();
        hooks.onFullRender();
        hooks.onSyncRecents();
      }
      if (!silent) {
        showToast(T.removedFrom(folder.name), { variant: 'info', duration: 1600 });
      }
    }

    async function flushPendingTitleUpdates() {
      titleSyncTimer = null;
      if (pendingTitleUpdates.size === 0) return;
      const batch = {};
      for (const folderId of pendingTitleUpdates.keys()) {
        const folder = foldersById.get(folderId);
        if (!folder) continue;
        const key = getItemKey(folder.id);
        const syncObj = buildSyncFolderPayload(folder);
        if (estimateSyncItemBytes(key, syncObj) <= MAX_SYNC_ITEM_BYTES) {
          batch[key] = syncObj;
        }
      }
      pendingTitleUpdates.clear();
      if (Object.keys(batch).length > 0) {
        await storageSet(batch);
      }
    }

    function queueTitleUpdate(folderId) {
      pendingTitleUpdates.set(folderId, true);
      if (titleSyncTimer) return;
      titleSyncTimer = setTimeout(flushPendingTitleUpdates, 800);
    }

    return {
      getActiveAccountIndex: () => activeAccountIndex,
      getActiveAccountKey: () => activeAccountKey,
      getFolderOrder: () => folderOrder,
      getFoldersById: () => foldersById,
      getFiledConvIds: () => filedConvIds,
      getMetaKey,
      shouldIgnoreSyncEcho: () => Date.now() < ignoreSyncEchoUntil,
      sanitizeTitle,
      rebuildFiledIndex,
      resolveActiveAccountAndLoad,
      loadFoldersForAccount,
      persistFolder,
      createFolder,
      updateFolderMeta,
      deleteFolder,
      toggleFolderCollapsed,
      collapseFoldersExcludingConversation,
      reorderFolder,
      reorderConversationInFolder,
      addConversationToFolder,
      removeConversationFromFolder,
      queueTitleUpdate,
      teardown() {
        tornDown = true;
        accountResolveGen++;
        if (titleSyncTimer) {
          clearTimeout(titleSyncTimer);
          titleSyncTimer = null;
        }
      }
    };
  }

  globalRoot.GeminiFoldersStore = {
    createFoldersStore
  };
})();
