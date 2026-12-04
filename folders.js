(() => {
  'use strict';

  if (window.self !== window.top) return;
  const FOLDERS_VERSION = 13;
  if (window.__gemFoldersVersion >= FOLDERS_VERSION) return;
  if (typeof window.__gemFoldersTeardown === 'function') {
    try {
      window.__gemFoldersTeardown();
    } catch (_) {}
  }
  window.__gemFoldersVersion = FOLDERS_VERSION;

  const settingsLib = window.GeminiCustomizerSettings;
  const utils = window.GeminiCustomizerUtils;
  const common = window.GeminiFoldersCommon;
  if (!common) return;

  const {
    EMAIL_META_PREFIX,
    ITEM_PREFIX,
    LOCAL_EMAIL_COLLAPSED_PREFIX,
    LOCAL_ACCOUNT_MAP_KEY,
    MAX_SYNC_ITEM_BYTES,
    FOLDER_COLORS,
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
    buildGeminiBookmarkUrl,
    generateFolderId
  } = common;

  const STORAGE_KEY = settingsLib ? settingsLib.STORAGE_KEY : 'customizerSettings';
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
  const getActiveAccountEmail = utils && utils.getActiveAccountEmail ? utils.getActiveAccountEmail : () => null;
  const waitForCondition = utils && utils.waitForCondition ? utils.waitForCondition : null;
  const onSpaNavigate = utils ? utils.onSpaNavigate : () => () => {};
  const showToast = utils ? utils.showToast : () => {};
  const log = utils ? utils.log : () => {};

  const DRAG_MIME = 'application/x-gem-conv';
  const FOLDER_DRAG_MIME = 'application/x-gem-folder';

  const T = {
    folders: 'Folders',
    conversations: 'Conversations',
    newFolder: 'New folder',
    editFolder: 'Rename folder',
    rename: 'Rename',
    deleteFolderTitle: 'Delete folder',
    folderNamePlaceholder: 'Folder name…',
    save: 'Save',
    create: 'Create',
    cancel: 'Cancel',
    delete: 'Delete',
    deleteConfirmTitle: (name) => `Delete “${name}”?`,
    deleteConfirmNote: (count) =>
      count > 0
        ? `This folder contains ${count} conversation${count === 1 ? '' : 's'}. Your Gemini conversations will stay intact.`
        : 'This empty folder will be removed. Your Gemini conversations will stay intact.',
    addToFolder: 'Add to folder',
    removeFromFolder: 'Remove from folder',
    emptyFolder: 'Drag a chat here',
    addedTo: (name) => `Added to “${name}”`,
    removedFrom: (name) => `Removed from “${name}”`,
    alreadyIn: (name) => `Already in “${name}”`,
    folderCreated: (name) => `Created folder “${name}”`,
    folderDeleted: (name) => `Deleted folder “${name}”`,
    folderFull: 'This folder reached the 8 KB sync limit.',
    syncQuotaError: 'Sync storage quota reached. Consider exporting a JSON backup.'
  };

  let foldersEnabled = true;
  let hideFiledInRecents = true;
  let activeAccountIndex = sanitizeAccountIndex(getActiveAccountIndex());
  let activeAccountKey = activeAccountIndex;
  let accountResolveGen = 0;
  let migrationQueue = Promise.resolve();

  let folderOrder = [];
  let foldersById = new Map(); // folderId -> { id, acc, name, color, collapsed, items: [{ id, title, path }] }
  let filedConvIds = new Set();
  let collapsedByFolderId = {}; // device-local UI state stored in chrome.storage.local

  let sectionEl = null;
  let convHeadingEl = null;
  let pickerEl = null;
  let pickerConv = null;
  let folderCtxMenuEl = null;
  let folderCtxFolderId = null;
  let modalState = null;
  let deleteModalFolderId = null;
  let draggingFolderId = null;
  let draggingConv = null; // { id, folderId } when dragging a conversation from a folder

  let recentsObserver = null;
  let observedRecentsRoot = null;
  let recentsSyncTimer = null;
  let mountRetryTimer = null;
  let alignRafId = null;
  let lastAlignKey = '';
  let unsubscribeSpaNav = null;
  let titleSyncTimer = null;
  let pendingTitleUpdates = new Map();
  let loadGeneration = 0;
  let ignoreSyncEchoUntil = 0;
  let tornDown = false;
  const nativeRowDragHandlers = new WeakMap();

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

  function getMetaKey(acc = activeAccountKey) {
    return getMetaKeyForAccount(acc);
  }

  function getItemKey(folderId) {
    return `${ITEM_PREFIX}${folderId}`;
  }

  function getLocalCollapsedKey(acc = activeAccountKey) {
    return getLocalCollapsedKeyForAccount(acc);
  }

  async function readCachedAccountKey(accIdx) {
    const safeIdx = sanitizeAccountIndex(accIdx);
    const res = await commonStorageGet(chrome.storage.local, [LOCAL_ACCOUNT_MAP_KEY]);
    const map = res[LOCAL_ACCOUNT_MAP_KEY];
    if (!map || typeof map !== 'object') return null;
    const rawVal = map[safeIdx];
    const hashed = normalizeHashedAccountKey(rawVal);
    if (hashed) return hashed;
    // Seamlessly upgrade any legacy cached plaintext email to its opaque hash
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
      const legacyEmailMetaKey = cleanLegacyEmail ? `${EMAIL_META_PREFIX}${cleanLegacyEmail}` : null;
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
        if (norm && !folderByNormName.has(norm)) {
          folderByNormName.set(norm, rec);
        }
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
            if (estimateSyncItemBytes(getItemKey(existingSameName.id), existingSameName) > MAX_SYNC_ITEM_BYTES) {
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
        [targetMetaKey]: {
          v: 1,
          order: nextOrder
        }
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

      // Only remove legacy keys after the hashed-account data is safely persisted
      await storageRemove(keysToRemove);

      // Migrate device-local collapsed state too (numeric & legacy plaintext email)
      const legacyNumericCollapsedKey = getLocalCollapsedKeyForAccount(safeIdx);
      const legacyEmailCollapsedKey = cleanLegacyEmail
        ? `${LOCAL_EMAIL_COLLAPSED_PREFIX}${cleanLegacyEmail}`
        : null;
      const targetCollapsedKey = getLocalCollapsedKeyForAccount(cleanHash);
      const collapsedKeys = [legacyNumericCollapsedKey, targetCollapsedKey];
      if (legacyEmailCollapsedKey) collapsedKeys.push(legacyEmailCollapsedKey);

      const collapsedRes = await commonStorageGet(chrome.storage.local, collapsedKeys);
      const mergedCollapsed = {};
      const collapsedKeysToRemove = [];
      for (const ck of [legacyNumericCollapsedKey, legacyEmailCollapsedKey]) {
        if (!ck) continue;
        if (collapsedRes[ck] && typeof collapsedRes[ck] === 'object') {
          Object.assign(mergedCollapsed, collapsedRes[ck]);
          collapsedKeysToRemove.push(ck);
        }
      }
      if (collapsedKeysToRemove.length > 0) {
        if (collapsedRes[targetCollapsedKey] && typeof collapsedRes[targetCollapsedKey] === 'object') {
          Object.assign(mergedCollapsed, collapsedRes[targetCollapsedKey]);
        }
        await commonStorageSet(chrome.storage.local, { [targetCollapsedKey]: mergedCollapsed });
        await commonStorageRemove(chrome.storage.local, collapsedKeysToRemove);
      }

      return true;
    };

    const next = migrationQueue.then(job, job);
    migrationQueue = next.catch(() => {});
    return next;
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

    // Wait in the background for Google OneBar to mount so initial sidebar rendering is never delayed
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

  function sanitizeTitle(raw) {
    return commonSanitizeTitle(raw, 90);
  }

  function sanitizeColor(hex) {
    return isValidHexColor(hex) ? hex.toLowerCase() : '#3b82f6';
  }

  function parseConversationFromPath(pathname) {
    if (!pathname) return null;
    const cleanPath = pathname.replace(/^\/u\/\d+/, '');
    const appMatch = cleanPath.match(/^\/app\/([a-zA-Z0-9_-]+)/);
    if (appMatch) {
      const safeId = sanitizeConvId(appMatch[1]);
      if (safeId) return { id: safeId, path: `/app/${safeId}` };
    }
    const gemMatch = cleanPath.match(/^\/gem\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)/);
    if (gemMatch) {
      const safeId = sanitizeConvId(gemMatch[2]);
      if (safeId) return { id: safeId, path: `/gem/${gemMatch[1]}/${safeId}` };
    }
    return null;
  }

  function persistLocalCollapsedState() {
    const key = getLocalCollapsedKey(activeAccountKey);
    return commonStorageSet(chrome.storage.local, { [key]: collapsedByFolderId });
  }

  function extractConvInfoFromNativeRow(row) {
    if (!row) return null;
    let id = '';
    let path = '';

    const link = row.matches('a[href]') ? row : row.querySelector('a[href]');
    const href = link?.getAttribute('href') || '';
    if (href) {
      try {
        const u = new URL(href, window.location.origin);
        const parsed = parseConversationFromPath(u.pathname);
        if (parsed) {
          id = parsed.id;
          path = parsed.path;
        }
      } catch (_) {}
    }

    if (!id) {
      const rawDataId = row.getAttribute('data-conversation-id') || '';
      if (rawDataId) {
        id = rawDataId.replace(/^c_/, '');
        path = `/app/${id}`;
      }
    }

    if (!id) return null;
    const title = extractTitleFromNativeRow(row) || 'Untitled chat';
    return { id, path: path || `/app/${id}`, title };
  }

  function extractTitleFromNativeRow(row) {
    if (!row) return '';
    const titleEl = row.querySelector('.title-text, .conversation-title');
    if (titleEl && titleEl.textContent) {
      const txt = sanitizeTitle(titleEl.textContent);
      if (txt) return txt;
    }
    const link = row.querySelector('a[aria-label]');
    if (link) {
      const lbl = sanitizeTitle(link.getAttribute('aria-label'));
      if (lbl) return lbl;
    }
    return '';
  }

  function escapeCssIdent(str) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(str);
    }
    return String(str).replace(/([^\w-])/g, '\\$1');
  }

  function findNativeConversationRow(convId) {
    if (!convId) return null;
    const safeId = escapeCssIdent(convId);
    const byAttr = document.querySelector(
      `conversations-list gem-nav-list-item[data-conversation-id="c_${safeId}"], ` +
      `conversations-list gem-nav-list-item[data-conversation-id="${safeId}"]`
    );
    if (byAttr) return byAttr;
    const byHref = document.querySelector(`conversations-list a[href*="/${safeId}"]`);
    return byHref?.closest('gem-nav-list-item, [data-test-id="conversation"]') || byHref || null;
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

  // --- Load & Persist Folders ---
  async function loadFoldersForAccount(acc = activeAccountKey) {
    const safeAcc = sanitizeAccountKey(acc);
    const myGen = ++loadGeneration;
    const metaKey = getMetaKey(safeAcc);
    const collapsedKey = getLocalCollapsedKey(safeAcc);

    const [metaRes, localCollapsedRes] = await Promise.all([
      storageGet([metaKey]),
      commonStorageGet(chrome.storage.local, [collapsedKey])
    ]);
    if (tornDown || myGen !== loadGeneration || safeAcc !== activeAccountKey) return;

    const localCollapsed =
      localCollapsedRes[collapsedKey] && typeof localCollapsedRes[collapsedKey] === 'object'
        ? localCollapsedRes[collapsedKey]
        : {};
    collapsedByFolderId = { ...localCollapsed };

    const meta = metaRes[metaKey];
    const order = Array.isArray(meta?.order) ? meta.order.filter((id) => typeof id === 'string') : [];

    if (order.length === 0) {
      folderOrder = [];
      foldersById = new Map();
      rebuildFiledIndex();
      renderFoldersSection();
      syncRecentsList();
      return;
    }

    const itemKeys = order.map(getItemKey);
    const itemsRes = await storageGet(itemKeys);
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
        folderId in collapsedByFolderId
          ? Boolean(collapsedByFolderId[folderId])
          : true;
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
    rebuildFiledIndex();
    renderFoldersSection();
    syncRecentsList();
  }

  function buildSyncFolderPayload(folder) {
    // Device-local `collapsed` state is intentionally omitted from sync storage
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
      [getMetaKey(activeAccountKey)]: {
        v: 1,
        order: folderOrder
      }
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
    renderFoldersSection();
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
    renderFoldersSection();
    return true;
  }

  async function deleteFolder(folderId) {
    const folder = foldersById.get(folderId);
    if (!folder) return;
    folderOrder = folderOrder.filter((id) => id !== folderId);
    foldersById.delete(folderId);
    delete collapsedByFolderId[folderId];
    persistLocalCollapsedState();
    await storageRemove([getItemKey(folderId)]);
    await persistMeta();
    rebuildFiledIndex();
    renderFoldersSection();
    syncRecentsList();
    showToast(T.folderDeleted(folder.name), { variant: 'info', duration: 1800 });
  }

  async function toggleFolderCollapsed(folderId) {
    const folder = foldersById.get(folderId);
    if (!folder) return;
    folder.collapsed = !folder.collapsed;
    collapsedByFolderId[folderId] = folder.collapsed;
    renderFoldersSection();
    // Device-local only: zero chrome.storage.sync writes and zero bookmark reconciliations!
    await persistLocalCollapsedState();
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

    // Skip if order did not actually change
    if (nextOrder.every((id, idx) => id === folderOrder[idx])) {
      return false;
    }

    folderOrder = nextOrder;
    renderFoldersSection();
    await persistMeta();
    return true;
  }

  async function reorderConversationInFolder(folderId, sourceConvId, targetConvId, position = 'before') {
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

    // Skip if order did not actually change
    if (nextItems.every((it, idx) => it.id === folder.items[idx]?.id)) {
      return false;
    }

    const prevItems = folder.items;
    folder.items = nextItems;
    renderFoldersSection();
    const ok = await persistFolder(folder);
    if (!ok) {
      folder.items = prevItems;
      renderFoldersSection();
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
        renderFoldersSection();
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
    persistLocalCollapsedState();
    folder.items = nextItems;

    if (moveFromFolderId && moveFromFolderId !== folderId) {
      await removeConversationFromFolder(moveFromFolderId, safeConvId, {
        silent: true,
        skipRender: true
      });
    }

    rebuildFiledIndex();
    renderFoldersSection();
    syncRecentsList();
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
      renderFoldersSection();
      syncRecentsList();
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

  // --- SVG Icon Builders (static, zero user-data interpolation) ---
  function createSvg(pathMarkup, className = '', size = 15) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    svg.innerHTML = pathMarkup;
    return svg;
  }

  const ICONS = {
    chevron: '<polyline points="9 18 15 12 9 6"></polyline>',
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>',
    folderPlus: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path><line x1="12" y1="11" x2="12" y2="17"></line><line x1="9" y1="14" x2="15" y2="14"></line>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>',
    close: '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>',
    check: '<polyline points="20 6 9 17 4 12"></polyline>'
  };

  // --- Sidebar Folders UI ---
  function findSidebarMountTarget() {
    const convList = document.querySelector('conversations-list');
    if (!convList || !convList.parentElement) return null;

    const chatsSection = convList.closest(
      'expandable-section[storagekey="chats"], [data-test-id="chats-expandable-section"]'
    );
    const hasNativeExpandableHeader = Boolean(
      chatsSection &&
      chatsSection.parentElement &&
      chatsSection.querySelector(':scope > .expandable-section-header-row')
    );

    if (hasNativeExpandableHeader) {
      return {
        foldersParent: chatsSection.parentElement,
        foldersBefore: chatsSection,
        headingParent: convList.parentElement,
        headingBefore: convList,
        convList,
        hasNativeExpandableHeader: true
      };
    }

    return {
      foldersParent: convList.parentElement,
      foldersBefore: convList,
      headingParent: convList.parentElement,
      headingBefore: convList,
      convList,
      hasNativeExpandableHeader: false
    };
  }

  function scheduleFoldersHorizontalAlignment(convList) {
    if (!sectionEl || !convList || alignRafId !== null) return;
    alignRafId = requestAnimationFrame(() => {
      alignRafId = null;
      if (tornDown || !sectionEl || !sectionEl.isConnected || !convList.isConnected) return;
      try {
        // Pick the first VISIBLE conversation row (skipping hidden filed chats)
        let rowRect = null;
        const candidates = convList.querySelectorAll(
          'gem-nav-list-item a[href], gem-nav-list-item, [data-test-id="conversation"]'
        );
        for (const el of candidates) {
          const r = el.getBoundingClientRect();
          if (r.width > 80 && r.height > 0) {
            rowRect = r;
            break;
          }
        }
        const convRect = convList.getBoundingClientRect();
        const convCs = window.getComputedStyle(convList);
        const refLeft =
          rowRect ? rowRect.left : convRect.width > 80 ? convRect.left + (parseFloat(convCs.paddingLeft) || 0) : null;
        const refRight =
          rowRect ? rowRect.right : convRect.width > 80 ? convRect.right - (parseFloat(convCs.paddingRight) || 0) : null;

        const computeInsetsForParent = (parentEl) => {
          if (!parentEl) return { left: '12px', right: '12px' };
          const parentRect = parentEl.getBoundingClientRect();
          const parentCs = window.getComputedStyle(parentEl);
          const contentLeft = parentRect.left + (parseFloat(parentCs.paddingLeft) || 0);
          const contentRight = parentRect.right - (parseFloat(parentCs.paddingRight) || 0);
          if (parentRect.width > 0 && refLeft !== null && refRight !== null) {
            return {
              left: `${Math.max(0, Math.round(refLeft - contentLeft))}px`,
              right: `${Math.max(0, Math.round(contentRight - refRight))}px`
            };
          }
          return {
            left: convCs.paddingLeft || '12px',
            right: convCs.paddingRight || '12px'
          };
        };

        const sectionInsets = computeInsetsForParent(sectionEl.parentElement);
        const headingInsets = convHeadingEl?.parentElement
          ? computeInsetsForParent(convHeadingEl.parentElement)
          : sectionInsets;

        const key = `${sectionInsets.left}|${sectionInsets.right}|${headingInsets.left}|${headingInsets.right}`;
        if (key === lastAlignKey) return;
        lastAlignKey = key;

        sectionEl.style.setProperty('--gem-folders-inset-left', sectionInsets.left);
        sectionEl.style.setProperty('--gem-folders-inset-right', sectionInsets.right);
        if (convHeadingEl) {
          convHeadingEl.style.setProperty('--gem-folders-inset-left', headingInsets.left);
          convHeadingEl.style.setProperty('--gem-folders-inset-right', headingInsets.right);
        }
      } catch (_) {}
    });
  }

  function hideDuplicateNativeConversationsHeading(convList) {
    if (!convList) return;
    const headingRe = /^(?:recent|recents|récents|chats|discussions|conversations)$/i;
    const candidates = convList.querySelectorAll('h1, h2, h3, .title, .title-container, .section-title');
    for (const el of candidates) {
      if (el.closest('gem-nav-list-item, [data-test-id="conversation"]')) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (headingRe.test(txt)) {
        const container = el.closest('.title-container, .conversations-header') || el;
        if (container && !container.querySelector('gem-nav-list-item, [data-test-id="conversation"]')) {
          container.setAttribute('data-gem-native-conv-heading', 'true');
        }
      }
    }
  }

  function ensureSectionMounted() {
    if (!foldersEnabled) {
      if (sectionEl && sectionEl.isConnected) sectionEl.remove();
      if (convHeadingEl && convHeadingEl.isConnected) convHeadingEl.remove();
      return false;
    }

    const target = findSidebarMountTarget();
    if (!target) return false;

    if (!sectionEl) {
      sectionEl = document.createElement('section');
      sectionEl.id = 'gem-folders-section';
      sectionEl.setAttribute('aria-label', T.folders);
    }

    if (!convHeadingEl) {
      convHeadingEl = document.createElement('div');
      convHeadingEl.id = 'gem-conversations-heading';
      const label = document.createElement('span');
      label.className = 'gem-folders-title';
      label.textContent = T.conversations;
      convHeadingEl.appendChild(label);
    }

    if (target.hasNativeExpandableHeader) {
      convHeadingEl.setAttribute('data-gem-replaces-expandable-header', 'true');
      if (
        target.foldersBefore &&
        target.foldersBefore.parentElement === target.foldersParent &&
        target.foldersBefore.previousElementSibling !== sectionEl
      ) {
        target.foldersParent.insertBefore(sectionEl, target.foldersBefore);
      }
      if (
        target.headingBefore &&
        target.headingBefore.parentElement === target.headingParent &&
        target.headingBefore.previousElementSibling !== convHeadingEl
      ) {
        target.headingParent.insertBefore(convHeadingEl, target.headingBefore);
      }
      hideDuplicateNativeConversationsHeading(target.convList);
      scheduleFoldersHorizontalAlignment(target.convList);
    } else if (target.headingBefore && target.headingBefore.parentElement === target.headingParent) {
      convHeadingEl.removeAttribute('data-gem-replaces-expandable-header');
      if (target.headingBefore.previousElementSibling !== convHeadingEl) {
        target.headingParent.insertBefore(convHeadingEl, target.headingBefore);
      }
      if (convHeadingEl.previousElementSibling !== sectionEl) {
        target.headingParent.insertBefore(sectionEl, convHeadingEl);
      }
      hideDuplicateNativeConversationsHeading(target.convList);
      scheduleFoldersHorizontalAlignment(target.convList);
    }
    return true;
  }

  function updateActiveFolderItemHighlight() {
    if (!sectionEl || !sectionEl.isConnected) return;
    const currentConv = parseConversationFromPath(window.location.pathname);
    const activeConvId = currentConv ? currentConv.id : null;
    sectionEl.querySelectorAll('.gem-folder-item').forEach((itemRow) => {
      itemRow.classList.toggle('is-active', Boolean(activeConvId && itemRow.dataset.convId === activeConvId));
    });
  }

  function navigateToConversation(item, event) {
    // Allow Ctrl+Click, Cmd+Click, Shift+Click, middle-click to open natively in new tab/window
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
      return;
    }
    // If Gemini already has this conversation in the sidebar DOM, click it for instant 0ms SPA transition
    const nativeRow = findNativeConversationRow(item.id);
    const nativeLink = nativeRow?.matches('a[href]')
      ? nativeRow
      : nativeRow?.querySelector('a[href]');
    if (nativeLink) {
      event.preventDefault();
      nativeLink.click();
    }
    // Otherwise let the native <a href="/u/X/app/ID"> navigate cleanly
  }

  function clearAllDragIndicators() {
    if (!sectionEl) return;
    sectionEl
      .querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-target')
      .forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-target'));
  }

  function renderFoldersSection() {
    if (!foldersEnabled) {
      if (sectionEl && sectionEl.isConnected) sectionEl.remove();
      if (convHeadingEl && convHeadingEl.isConnected) convHeadingEl.remove();
      return;
    }
    if (!ensureSectionMounted() || !sectionEl) return;

    const currentConv = parseConversationFromPath(window.location.pathname);
    const activeConvId = currentConv ? currentConv.id : null;

    sectionEl.textContent = '';

    // Header bar
    const header = document.createElement('div');
    header.className = 'gem-folders-header';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'gem-folders-title';
    titleSpan.textContent = T.folders;
    header.appendChild(titleSpan);

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'gem-folders-add-btn';
    newBtn.title = T.newFolder;
    newBtn.setAttribute('aria-label', T.newFolder);
    newBtn.appendChild(createSvg(ICONS.plus, '', 14));
    newBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openFolderModal({ mode: 'create' });
    });
    header.appendChild(newBtn);
    sectionEl.appendChild(header);

    if (folderOrder.length === 0) {
      return;
    }

    const listWrap = document.createElement('div');
    listWrap.className = 'gem-folders-list';

    for (const folderId of folderOrder) {
      const folder = foldersById.get(folderId);
      if (!folder) continue;

      const folderBlock = document.createElement('div');
      folderBlock.className = `gem-folder-block${folder.collapsed ? ' is-collapsed' : ''}`;
      folderBlock.dataset.folderId = folder.id;

      // Folder Header Row (click to expand/collapse + drop target)
      const row = document.createElement('div');
      row.className = 'gem-folder-row';
      row.setAttribute('role', 'button');
      row.setAttribute('tabindex', '0');
      row.setAttribute('aria-expanded', folder.collapsed ? 'false' : 'true');

      const chevron = createSvg(ICONS.chevron, 'gem-folder-chevron', 13);
      row.appendChild(chevron);

      const folderIcon = createSvg(ICONS.folder, 'gem-folder-icon', 14);
      folderIcon.style.color = folder.color;
      row.appendChild(folderIcon);

      const nameEl = document.createElement('span');
      nameEl.className = 'gem-folder-name';
      nameEl.textContent = folder.name;
      nameEl.title = folder.name;
      row.appendChild(nameEl);

      const countEl = document.createElement('span');
      countEl.className = 'gem-folder-count';
      countEl.textContent = String(folder.items.length);
      row.appendChild(countEl);

      row.addEventListener('click', () => {
        toggleFolderCollapsed(folder.id);
      });

      row.addEventListener('contextmenu', (e) => {
        if (e.shiftKey) {
          hideFolderContextMenu();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        showFolderContextMenu(folder.id, e.clientX, e.clientY);
      });

      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggleFolderCollapsed(folder.id);
        }
      });

      // Drag & Drop handlers: drag source on header row; drop target on entire folderBlock (including "Drag a chat here" placeholder!)
      row.setAttribute('draggable', 'true');

      row.addEventListener('dragstart', (e) => {
        if (!e.dataTransfer) return;
        draggingFolderId = folder.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(FOLDER_DRAG_MIME, folder.id);
        folderBlock.classList.add('is-dragging-folder');
      });

      row.addEventListener('dragend', () => {
        draggingFolderId = null;
        folderBlock.classList.remove('is-dragging-folder');
        clearAllDragIndicators();
      });

      folderBlock.addEventListener('dragover', (e) => {
        const isFolderDrag =
          Boolean(draggingFolderId) || Boolean(e.dataTransfer?.types?.includes(FOLDER_DRAG_MIME));
        if (isFolderDrag) {
          if (draggingFolderId === folder.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const rect = row.getBoundingClientRect();
          const dropAfter = e.clientY >= rect.top + rect.height / 2;
          if (dropAfter && !row.classList.contains('is-drop-after')) {
            row.classList.add('is-drop-after');
            row.classList.remove('is-drop-before');
          } else if (!dropAfter && !row.classList.contains('is-drop-before')) {
            row.classList.add('is-drop-before');
            row.classList.remove('is-drop-after');
          }
          folderBlock.classList.remove('is-drop-target');
          return;
        }

        if (!draggingConv && !e.dataTransfer?.types?.includes(DRAG_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const isSameFolderDrag = Boolean(draggingConv && draggingConv.folderId === folder.id);
        if (!isSameFolderDrag && !folderBlock.classList.contains('is-drop-target')) {
          folderBlock.classList.add('is-drop-target');
        } else if (isSameFolderDrag && folderBlock.classList.contains('is-drop-target')) {
          folderBlock.classList.remove('is-drop-target');
        }
      });

      folderBlock.addEventListener('dragleave', (e) => {
        // Ignore child-to-child transitions inside the same folderBlock to prevent flicker
        if (e.relatedTarget && folderBlock.contains(e.relatedTarget)) return;
        folderBlock.classList.remove('is-drop-target');
        row.classList.remove('is-drop-before', 'is-drop-after');
        folderBlock
          .querySelectorAll('.gem-folder-item.is-drop-before, .gem-folder-item.is-drop-after')
          .forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after'));
      });

      folderBlock.addEventListener('drop', (e) => {
        const dropAfter = row.classList.contains('is-drop-after');
        clearAllDragIndicators();

        const folderSourceId =
          draggingFolderId || e.dataTransfer?.getData(FOLDER_DRAG_MIME) || '';
        if (folderSourceId) {
          e.preventDefault();
          draggingFolderId = null;
          reorderFolder(folderSourceId, folder.id, dropAfter ? 'after' : 'before');
          return;
        }

        const raw = e.dataTransfer?.getData(DRAG_MIME);
        draggingConv = null;
        if (!raw) return;
        e.preventDefault();
        try {
          const payload = JSON.parse(raw);
          if (payload && payload.id) {
            if (payload.fromFolderId === folder.id) {
              // Dropping a conversation on its own folder header moves it to the top
              if (
                row.contains(e.target) &&
                folder.items.length > 0 &&
                folder.items[0].id !== payload.id
              ) {
                reorderConversationInFolder(folder.id, payload.id, folder.items[0].id, 'before');
              }
              return;
            }
            addConversationToFolder(
              folder.id,
              { id: payload.id, title: payload.title, path: payload.path },
              { moveFromFolderId: payload.fromFolderId || null }
            );
          }
        } catch (_) {}
      });

      folderBlock.appendChild(row);

      // Expanded Items List
      if (!folder.collapsed) {
        const itemsWrap = document.createElement('div');
        itemsWrap.className = 'gem-folder-items';

        if (folder.items.length === 0) {
          const emptyHint = document.createElement('div');
          emptyHint.className = 'gem-folder-empty';
          emptyHint.textContent = T.emptyFolder;
          itemsWrap.appendChild(emptyHint);
        } else {
          for (const item of folder.items) {
            const itemRow = document.createElement('div');
            itemRow.className = `gem-folder-item${activeConvId === item.id ? ' is-active' : ''}`;
            itemRow.dataset.convId = item.id;
            itemRow.dataset.convTitle = item.title;
            itemRow.dataset.convPath = item.path;
            itemRow.dataset.folderId = folder.id;
            itemRow.setAttribute('draggable', 'true');

            itemRow.addEventListener('dragstart', (e) => {
              if (!e.dataTransfer) return;
              e.stopPropagation();
              draggingConv = { id: item.id, folderId: folder.id };
              e.dataTransfer.effectAllowed = 'copyMove';
              e.dataTransfer.setData(
                DRAG_MIME,
                JSON.stringify({
                  id: item.id,
                  title: item.title,
                  path: item.path,
                  fromFolderId: folder.id
                })
              );
              const fullUrl = buildGeminiBookmarkUrl(activeAccountIndex, item.path, item.id);
              if (fullUrl) {
                e.dataTransfer.setData('text/uri-list', fullUrl);
                e.dataTransfer.setData('text/plain', fullUrl);
              }
              itemRow.classList.add('is-dragging');
            });

            itemRow.addEventListener('dragend', () => {
              draggingConv = null;
              itemRow.classList.remove('is-dragging');
              clearAllDragIndicators();
            });

            itemRow.addEventListener('dragover', (e) => {
              const isFolderDrag =
                Boolean(draggingFolderId) || Boolean(e.dataTransfer?.types?.includes(FOLDER_DRAG_MIME));
              if (isFolderDrag) return;
              if (!draggingConv && !e.dataTransfer?.types?.includes(DRAG_MIME)) return;

              e.preventDefault();
              e.stopPropagation();
              e.dataTransfer.dropEffect = 'move';

              const isSelf =
                Boolean(draggingConv && draggingConv.id === item.id && draggingConv.folderId === folder.id);
              const isSameFolder = Boolean(draggingConv && draggingConv.folderId === folder.id);
              folderBlock.classList.toggle('is-drop-target', !isSameFolder);

              if (isSelf) {
                itemRow.classList.remove('is-drop-before', 'is-drop-after');
                return;
              }

              const rect = itemRow.getBoundingClientRect();
              const dropAfter = e.clientY >= rect.top + rect.height / 2;
              if (dropAfter && !itemRow.classList.contains('is-drop-after')) {
                itemRow.classList.add('is-drop-after');
                itemRow.classList.remove('is-drop-before');
              } else if (!dropAfter && !itemRow.classList.contains('is-drop-before')) {
                itemRow.classList.add('is-drop-before');
                itemRow.classList.remove('is-drop-after');
              }
            });

            itemRow.addEventListener('dragleave', (e) => {
              if (e.relatedTarget && itemRow.contains(e.relatedTarget)) return;
              itemRow.classList.remove('is-drop-before', 'is-drop-after');
            });

            itemRow.addEventListener('drop', (e) => {
              const isFolderDrag =
                Boolean(draggingFolderId) || Boolean(e.dataTransfer?.types?.includes(FOLDER_DRAG_MIME));
              if (isFolderDrag) return;

              const raw = e.dataTransfer?.getData(DRAG_MIME);
              const dropAfter = itemRow.classList.contains('is-drop-after');
              const position = dropAfter ? 'after' : 'before';
              draggingConv = null;
              clearAllDragIndicators();
              if (!raw) return;

              e.preventDefault();
              e.stopPropagation();
              try {
                const payload = JSON.parse(raw);
                if (payload && payload.id) {
                  if (payload.fromFolderId === folder.id) {
                    reorderConversationInFolder(folder.id, payload.id, item.id, position);
                  } else {
                    addConversationToFolder(
                      folder.id,
                      { id: payload.id, title: payload.title, path: payload.path },
                      {
                        moveFromFolderId: payload.fromFolderId || null,
                        targetConvId: item.id,
                        position
                      }
                    );
                  }
                }
              } catch (_) {}
            });

            const link = document.createElement('a');
            link.className = 'gem-folder-item-link';
            link.href = `/u/${activeAccountIndex}${item.path}`;
            link.title = item.title;
            link.setAttribute('draggable', 'false');
            link.appendChild(createSvg(ICONS.chat, 'gem-folder-item-icon', 12));

            const label = document.createElement('span');
            label.className = 'gem-folder-item-title';
            label.textContent = item.title;
            link.appendChild(label);

            link.addEventListener('click', (e) => navigateToConversation(item, e));
            itemRow.appendChild(link);

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.className = 'gem-folder-item-remove';
            removeBtn.title = T.removeFromFolder;
            removeBtn.setAttribute('aria-label', T.removeFromFolder);
            removeBtn.appendChild(createSvg(ICONS.close, '', 11));
            removeBtn.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
              removeConversationFromFolder(folder.id, item.id);
            });
            itemRow.appendChild(removeBtn);

            itemsWrap.appendChild(itemRow);
          }
        }

        folderBlock.appendChild(itemsWrap);
      }

      listWrap.appendChild(folderBlock);
    }

    sectionEl.appendChild(listWrap);
  }

  // --- Folder Picker Popover (triggered from hover button on Recents rows) ---
  function hideFolderPicker() {
    pickerConv = null;
    if (pickerEl) {
      pickerEl.classList.remove('visible');
      pickerEl.style.display = 'none';
    }
  }

  function ensureFolderPicker() {
    if (pickerEl && pickerEl.isConnected) return pickerEl;
    const existing = document.getElementById('gem-folder-picker');
    if (existing) existing.remove();

    pickerEl = document.createElement('div');
    pickerEl.id = 'gem-folder-picker';
    pickerEl.setAttribute('role', 'menu');
    document.body.appendChild(pickerEl);
    return pickerEl;
  }

  function openFolderPicker(conv, anchorEl) {
    const picker = ensureFolderPicker();
    pickerConv = conv;
    picker.textContent = '';

    const title = document.createElement('div');
    title.className = 'gem-folder-picker-header';
    title.textContent = T.addToFolder;
    picker.appendChild(title);

    for (const folderId of folderOrder) {
      const folder = foldersById.get(folderId);
      if (!folder) continue;

      const isInFolder = folder.items.some((it) => it.id === conv.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `gem-folder-picker-item${isInFolder ? ' is-selected' : ''}`;
      btn.setAttribute('role', 'menuitemcheckbox');
      btn.setAttribute('aria-checked', isInFolder ? 'true' : 'false');

      const icon = createSvg(ICONS.folder, 'gem-folder-icon', 14);
      icon.style.color = folder.color;
      btn.appendChild(icon);

      const lbl = document.createElement('span');
      lbl.className = 'gem-folder-picker-name';
      lbl.textContent = folder.name;
      btn.appendChild(lbl);

      if (isInFolder) {
        btn.appendChild(createSvg(ICONS.check, 'gem-folder-picker-check', 13));
      }

      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isInFolder) {
          await removeConversationFromFolder(folder.id, conv.id);
        } else {
          await addConversationToFolder(folder.id, conv);
        }
        hideFolderPicker();
      });

      picker.appendChild(btn);
    }

    if (folderOrder.length > 0) {
      const div = document.createElement('div');
      div.className = 'gem-fork-ctx-divider';
      picker.appendChild(div);
    }

    const createBtn = document.createElement('button');
    createBtn.type = 'button';
    createBtn.className = 'gem-folder-picker-item gem-folder-picker-create';
    createBtn.appendChild(createSvg(ICONS.plus, '', 14));
    const createLbl = document.createElement('span');
    createLbl.textContent = T.newFolder;
    createBtn.appendChild(createLbl);
    createBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pendingConv = pickerConv;
      hideFolderPicker();
      openFolderModal({ mode: 'create', autoAddConv: pendingConv });
    });
    picker.appendChild(createBtn);

    picker.style.display = 'block';
    const anchorRect = anchorEl.getBoundingClientRect();
    const pickerRect = picker.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(
      Math.max(margin, anchorRect.right + 6),
      Math.max(margin, window.innerWidth - pickerRect.width - margin)
    );
    const top = Math.min(
      Math.max(margin, anchorRect.top - 4),
      Math.max(margin, window.innerHeight - pickerRect.height - margin)
    );
    picker.style.left = `${left}px`;
    picker.style.top = `${top}px`;

    requestAnimationFrame(() => {
      picker.classList.add('visible');
    });
  }

  // --- Create / Edit Folder Modal ---
  function ensureFolderModal() {
    let backdrop = document.getElementById('gem-folder-modal-backdrop');
    if (backdrop) return backdrop;

    backdrop = document.createElement('div');
    backdrop.id = 'gem-folder-modal-backdrop';
    backdrop.innerHTML = `
      <div id="gem-folder-modal" role="dialog" aria-modal="true" aria-labelledby="gem-folder-modal-title">
        <div class="gem-modal-header">
          <div class="gem-fork-modal-title-group">
            <span class="gem-modal-title" id="gem-folder-modal-title"></span>
          </div>
          <button class="gem-modal-close-btn" id="gem-folder-modal-close" type="button" aria-label="Close">✕</button>
        </div>
        <form id="gem-folder-modal-form">
          <input type="text" id="gem-folder-name-input" class="gem-fork-rename-input" maxlength="60" autocomplete="off" />
          <div class="gem-folder-color-row" id="gem-folder-color-swatches"></div>
          <div class="gem-modal-footer-actions">
            <button class="gem-modal-btn gem-modal-btn-secondary" id="gem-folder-cancel-btn" type="button"></button>
            <button class="gem-modal-btn gem-modal-btn-primary" id="gem-folder-save-btn" type="submit"></button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdrop);

    const modal = backdrop.querySelector('#gem-folder-modal');
    const form = backdrop.querySelector('#gem-folder-modal-form');
    const input = backdrop.querySelector('#gem-folder-name-input');
    const swatchesWrap = backdrop.querySelector('#gem-folder-color-swatches');
    const cancelBtn = backdrop.querySelector('#gem-folder-cancel-btn');
    const closeBtn = backdrop.querySelector('#gem-folder-modal-close');

    for (const hex of FOLDER_COLORS) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'gem-folder-color-dot';
      dot.dataset.color = hex;
      dot.style.backgroundColor = hex;
      dot.setAttribute('aria-label', hex);
      dot.addEventListener('click', () => {
        if (!modalState) return;
        modalState.color = hex;
        swatchesWrap.querySelectorAll('.gem-folder-color-dot').forEach((d) => {
          d.classList.toggle('active', d.dataset.color === hex);
        });
      });
      swatchesWrap.appendChild(dot);
    }

    modal.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        closeFolderModal();
      }
    });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeFolderModal();
    });
    cancelBtn.addEventListener('click', closeFolderModal);
    closeBtn.addEventListener('click', closeFolderModal);

    input.addEventListener('input', () => {
      const saveBtn = document.getElementById('gem-folder-save-btn');
      if (saveBtn) saveBtn.disabled = !input.value.trim();
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!modalState) return;
      const name = input.value.trim();
      if (!name) return;

      const state = modalState;
      closeFolderModal();

      if (state.mode === 'create') {
        const created = await createFolder(name, state.color);
        if (created && state.autoAddConv) {
          await addConversationToFolder(created.id, state.autoAddConv);
        }
      } else if (state.mode === 'edit' && state.folderId) {
        await updateFolderMeta(state.folderId, { name, color: state.color });
      }
    });

    return backdrop;
  }

  function closeFolderModal() {
    const backdrop = document.getElementById('gem-folder-modal-backdrop');
    if (backdrop) backdrop.classList.remove('active');
    modalState = null;
  }

  function openFolderModal({ mode = 'create', folder = null, autoAddConv = null }) {
    const backdrop = ensureFolderModal();
    const titleEl = backdrop.querySelector('#gem-folder-modal-title');
    const input = backdrop.querySelector('#gem-folder-name-input');
    const cancelBtn = backdrop.querySelector('#gem-folder-cancel-btn');
    const saveBtn = backdrop.querySelector('#gem-folder-save-btn');
    const swatchesWrap = backdrop.querySelector('#gem-folder-color-swatches');

    const initialColor = folder ? folder.color : FOLDER_COLORS[folderOrder.length % FOLDER_COLORS.length];
    modalState = {
      mode,
      folderId: folder ? folder.id : null,
      color: initialColor,
      autoAddConv
    };

    titleEl.textContent = mode === 'edit' ? T.editFolder : T.newFolder;
    input.placeholder = T.folderNamePlaceholder;
    input.value = folder ? folder.name : '';
    cancelBtn.textContent = T.cancel;
    saveBtn.textContent = mode === 'edit' ? T.save : T.create;
    saveBtn.disabled = !input.value.trim();

    swatchesWrap.querySelectorAll('.gem-folder-color-dot').forEach((d) => {
      d.classList.toggle('active', d.dataset.color === initialColor);
    });

    backdrop.classList.add('active');
    setTimeout(() => {
      input.focus();
      input.select();
    }, 30);
  }

  // --- Folder Right-Click Context Menu (Rename / Delete) ---
  function ensureFolderContextMenu() {
    if (folderCtxMenuEl && folderCtxMenuEl.isConnected) return folderCtxMenuEl;

    const existing = document.getElementById('gem-folder-context-menu');
    if (existing) existing.remove();

    folderCtxMenuEl = document.createElement('div');
    folderCtxMenuEl.id = 'gem-folder-context-menu';
    folderCtxMenuEl.setAttribute('role', 'menu');
    folderCtxMenuEl.setAttribute('aria-label', 'Folder actions');
    folderCtxMenuEl.innerHTML = `
      <button type="button" class="gem-fork-ctx-item" id="gem-folder-ctx-rename" role="menuitem">
        <svg class="gem-fork-ctx-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 20h9"></path>
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"></path>
        </svg>
        <span>${T.rename}</span>
      </button>
      <div class="gem-fork-ctx-divider" role="separator"></div>
      <button type="button" class="gem-fork-ctx-item gem-ctx-item-danger" id="gem-folder-ctx-delete" role="menuitem">
        <svg class="gem-fork-ctx-icon gem-ctx-icon-delete" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6"></path>
          <path d="M14 11v6"></path>
          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
        </svg>
        <span>${T.delete}</span>
      </button>
    `;

    document.body.appendChild(folderCtxMenuEl);

    const renameBtn = folderCtxMenuEl.querySelector('#gem-folder-ctx-rename');
    renameBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const fid = folderCtxFolderId;
      hideFolderContextMenu();
      const folder = fid ? foldersById.get(fid) : null;
      if (folder) {
        openFolderModal({ mode: 'edit', folder });
      }
    });

    const deleteBtn = folderCtxMenuEl.querySelector('#gem-folder-ctx-delete');
    deleteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const fid = folderCtxFolderId;
      hideFolderContextMenu();
      const folder = fid ? foldersById.get(fid) : null;
      if (folder) {
        openDeleteModal(folder);
      }
    });

    folderCtxMenuEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    return folderCtxMenuEl;
  }

  function showFolderContextMenu(folderId, clientX, clientY) {
    hideFolderPicker();
    for (const id of ['gem-conv-context-menu', 'gem-fork-context-menu']) {
      const other = document.getElementById(id);
      if (other) {
        other.classList.remove('visible');
        other.style.display = 'none';
      }
    }

    const menu = ensureFolderContextMenu();
    folderCtxFolderId = folderId;

    menu.classList.remove('visible');
    menu.style.left = `${clientX}px`;
    menu.style.top = `${clientY}px`;
    menu.style.display = 'block';

    const rect = menu.getBoundingClientRect();
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    menu.style.left = `${Math.min(Math.max(margin, clientX), maxLeft)}px`;
    menu.style.top = `${Math.min(Math.max(margin, clientY), maxTop)}px`;

    requestAnimationFrame(() => {
      menu.classList.add('visible');
    });
  }

  function hideFolderContextMenu() {
    folderCtxFolderId = null;
    if (folderCtxMenuEl) {
      folderCtxMenuEl.classList.remove('visible');
      folderCtxMenuEl.style.display = 'none';
    }
  }

  // --- Custom Delete Folder Confirmation Modal ---
  function ensureDeleteModal() {
    let backdrop = document.getElementById('gem-folder-delete-backdrop');
    if (backdrop) return backdrop;

    backdrop = document.createElement('div');
    backdrop.id = 'gem-folder-delete-backdrop';
    backdrop.innerHTML = `
      <div id="gem-folder-delete-modal" role="dialog" aria-modal="true" aria-labelledby="gem-folder-delete-title">
        <div class="gem-modal-header">
          <div class="gem-delete-modal-title-group">
            <span class="gem-delete-modal-icon-badge" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="3 6 5 6 21 6"></polyline>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
                <path d="M10 11v6"></path>
                <path d="M14 11v6"></path>
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
              </svg>
            </span>
            <span class="gem-modal-title" id="gem-folder-delete-title">${T.deleteFolderTitle}</span>
          </div>
          <button class="gem-modal-close-btn" id="gem-folder-delete-close" type="button" title="Close (Esc)" aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
        <p class="gem-delete-modal-message" id="gem-folder-delete-message"></p>
        <p class="gem-delete-modal-note" id="gem-folder-delete-note"></p>
        <div class="gem-modal-footer-actions">
          <button class="gem-modal-btn gem-modal-btn-secondary" id="gem-folder-delete-cancel" type="button">${T.cancel}</button>
          <button class="gem-modal-btn gem-modal-btn-danger" id="gem-folder-delete-confirm" type="button">${T.delete}</button>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);

    const modal = backdrop.querySelector('#gem-folder-delete-modal');
    const closeBtn = backdrop.querySelector('#gem-folder-delete-close');
    const cancelBtn = backdrop.querySelector('#gem-folder-delete-cancel');
    const confirmBtn = backdrop.querySelector('#gem-folder-delete-confirm');

    modal.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        closeDeleteModal();
      }
    });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeDeleteModal();
    });
    closeBtn.addEventListener('click', closeDeleteModal);
    cancelBtn.addEventListener('click', closeDeleteModal);
    confirmBtn.addEventListener('click', async () => {
      const fid = deleteModalFolderId;
      closeDeleteModal();
      if (fid) {
        await deleteFolder(fid);
      }
    });

    return backdrop;
  }

  function closeDeleteModal() {
    const backdrop = document.getElementById('gem-folder-delete-backdrop');
    if (backdrop) backdrop.classList.remove('active');
    deleteModalFolderId = null;
  }

  function openDeleteModal(folder) {
    if (!folder) return;
    const backdrop = ensureDeleteModal();
    const msgEl = backdrop.querySelector('#gem-folder-delete-message');
    const noteEl = backdrop.querySelector('#gem-folder-delete-note');
    const confirmBtn = backdrop.querySelector('#gem-folder-delete-confirm');

    deleteModalFolderId = folder.id;
    msgEl.textContent = T.deleteConfirmTitle(folder.name);
    noteEl.textContent = T.deleteConfirmNote(folder.items.length);

    backdrop.classList.add('active');
    setTimeout(() => {
      confirmBtn?.focus();
    }, 30);
  }

  // --- Recents List Integration (Drag source, hover folder button, filed badge, live title sync) ---
  function cleanupNativeRows() {
    const convList = document.querySelector('conversations-list');
    if (convList) {
      convList.querySelectorAll('gem-nav-list-item, [data-test-id="conversation"]').forEach((row) => {
        row.removeAttribute('data-gem-filed');
        const btn = row.querySelector('.gem-recents-folder-btn');
        if (btn) btn.remove();
        const handler = nativeRowDragHandlers.get(row);
        if (handler) {
          row.removeEventListener('dragstart', handler);
          nativeRowDragHandlers.delete(row);
        }
        if (row.dataset.gemDragBound) {
          row.removeAttribute('draggable');
          delete row.dataset.gemDragBound;
        }
      });
    }
    document.querySelectorAll('[data-gem-native-conv-heading]').forEach((el) => {
      el.removeAttribute('data-gem-native-conv-heading');
    });
  }

  function syncRecentsList() {
    const convList = document.querySelector('conversations-list');
    if (!convList) return;

    if (!foldersEnabled) {
      cleanupNativeRows();
      return;
    }

    const rows = convList.querySelectorAll('gem-nav-list-item, [data-test-id="conversation"]');
    let anyTitleChanged = false;

    for (const row of rows) {
      // Avoid double-matching nested [data-test-id="conversation"] inside gem-nav-list-item
      if (row.parentElement?.closest('gem-nav-list-item, [data-test-id="conversation"]')) {
        continue;
      }

      const info = extractConvInfoFromNativeRow(row);
      if (!info) continue;

      const isFiled = filedConvIds.has(info.id);
      if (isFiled) {
        if (row.getAttribute('data-gem-filed') !== 'true') {
          row.setAttribute('data-gem-filed', 'true');
        }
        for (const folderId of folderOrder) {
          const folder = foldersById.get(folderId);
          if (!folder) continue;
          const match = folder.items.find((it) => it.id === info.id);
          if (match && info.title && info.title !== 'Untitled chat' && match.title !== info.title) {
            match.title = info.title;
            queueTitleUpdate(folderId);
            anyTitleChanged = true;
          }
        }
      } else if (row.hasAttribute('data-gem-filed')) {
        row.removeAttribute('data-gem-filed');
      }

      // Enable drag-and-drop onto folders while preserving native URI drag to tab bar / bookmarks
      if (!row.dataset.gemDragBound) {
        row.dataset.gemDragBound = '1';
        row.setAttribute('draggable', 'true');
        const onDragStart = (e) => {
          if (!foldersEnabled || !e.dataTransfer) return;
          const liveInfo = extractConvInfoFromNativeRow(row);
          if (!liveInfo) return;
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData(DRAG_MIME, JSON.stringify(liveInfo));
          const fullUrl = buildGeminiBookmarkUrl(activeAccountIndex, liveInfo.path, liveInfo.id);
          if (fullUrl) {
            e.dataTransfer.setData('text/uri-list', fullUrl);
            e.dataTransfer.setData('text/plain', fullUrl);
          }
        };
        nativeRowDragHandlers.set(row, onDragStart);
        row.addEventListener('dragstart', onDragStart);
      }

      if (!row.querySelector('.gem-recents-folder-btn')) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gem-recents-folder-btn';
        btn.title = T.addToFolder;
        btn.setAttribute('aria-label', T.addToFolder);
        btn.appendChild(createSvg(ICONS.folderPlus, '', 14));
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const liveInfo = extractConvInfoFromNativeRow(row);
          if (!liveInfo) return;
          openFolderPicker(liveInfo, btn);
        });
        row.appendChild(btn);
      }
    }

    if (anyTitleChanged) {
      renderFoldersSection();
    }
    scheduleFoldersHorizontalAlignment(convList);
  }

  function isExtensionOnlyMutation(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return false;
    for (const m of mutations) {
      if (m.type !== 'childList') return false;
      const nodes = [...m.addedNodes, ...m.removedNodes];
      for (const n of nodes) {
        if (n.nodeType !== 1) continue;
        const el = n;
        if (
          !el.classList?.contains('gem-recents-folder-btn') &&
          !el.classList?.contains('mat-ripple-element')
        ) {
          return false;
        }
      }
    }
    return true;
  }

  function scheduleRecentsSync(mutations) {
    if (!foldersEnabled || tornDown) return;
    if (mutations && isExtensionOnlyMutation(mutations)) return;
    if (recentsSyncTimer) return;
    recentsSyncTimer = setTimeout(() => {
      recentsSyncTimer = null;
      if (!foldersEnabled || tornDown) return;
      ensureSectionMounted();
      syncRecentsList();
    }, 150);
  }

  function attachRecentsObserver(retries = 0, { forceRender = true } = {}) {
    if (!foldersEnabled || tornDown) {
      stopRecentsObserver();
      return;
    }

    const convList = document.querySelector('conversations-list');
    if (!convList) {
      if (mountRetryTimer) {
        clearTimeout(mountRetryTimer);
        mountRetryTimer = null;
      }
      if (retries < 18) {
        mountRetryTimer = setTimeout(() => {
          mountRetryTimer = null;
          attachRecentsObserver(retries + 1, { forceRender });
        }, 350);
      }
      return;
    }

    const alreadyAttached = observedRecentsRoot === convList && Boolean(recentsObserver);
    ensureSectionMounted();
    if (forceRender || !sectionEl?.isConnected || !sectionEl.hasChildNodes()) {
      renderFoldersSection();
    } else {
      updateActiveFolderItemHighlight();
    }

    if (alreadyAttached) {
      syncRecentsList();
      return;
    }

    if (recentsObserver) recentsObserver.disconnect();
    observedRecentsRoot = convList;
    recentsObserver = new MutationObserver(scheduleRecentsSync);
    recentsObserver.observe(convList, {
      childList: true,
      subtree: true
    });
    syncRecentsList();
  }

  function stopRecentsObserver() {
    if (recentsObserver) {
      recentsObserver.disconnect();
      recentsObserver = null;
    }
    observedRecentsRoot = null;
    if (recentsSyncTimer) {
      clearTimeout(recentsSyncTimer);
      recentsSyncTimer = null;
    }
    if (mountRetryTimer) {
      clearTimeout(mountRetryTimer);
      mountRetryTimer = null;
    }
    if (alignRafId !== null) {
      cancelAnimationFrame(alignRafId);
      alignRafId = null;
    }
  }

  function startSpaWatcherIfEnabled() {
    if (foldersEnabled && !unsubscribeSpaNav) {
      unsubscribeSpaNav = onSpaNavigate(handleSpaNavigation, 2000);
    } else if (!foldersEnabled && unsubscribeSpaNav) {
      unsubscribeSpaNav();
      unsubscribeSpaNav = null;
    }
  }

  // --- Settings & Lifecycle Listeners ---
  function applySettings(raw) {
    const merged =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(raw)
        : null;

    const nextEnabled = merged
      ? merged.modules?.foldersEnabled !== false
      : raw?.modules?.foldersEnabled !== false;
    const nextHideFiled = merged
      ? Boolean(merged.folders?.hideFiledInRecents)
      : raw?.folders?.hideFiledInRecents !== false;

    const enabledChanged = nextEnabled !== foldersEnabled;
    foldersEnabled = nextEnabled;
    hideFiledInRecents = nextHideFiled;

    if (document.documentElement) {
      document.documentElement.setAttribute(
        'data-gem-folders-enabled',
        foldersEnabled ? 'true' : 'false'
      );
      document.documentElement.setAttribute(
        'data-gem-hide-filed-recents',
        foldersEnabled && hideFiledInRecents ? 'true' : 'false'
      );
    }

    startSpaWatcherIfEnabled();

    if (!foldersEnabled) {
      hideFolderPicker();
      hideFolderContextMenu();
      closeFolderModal();
      closeDeleteModal();
      stopRecentsObserver();
      if (sectionEl && sectionEl.isConnected) sectionEl.remove();
      if (convHeadingEl && convHeadingEl.isConnected) convHeadingEl.remove();
      document
        .querySelectorAll('[data-gem-native-conv-heading="true"]')
        .forEach((el) => el.removeAttribute('data-gem-native-conv-heading'));
      cleanupNativeRows();
    } else if (enabledChanged || !sectionEl?.isConnected) {
      attachRecentsObserver(0, { forceRender: true });
    }
  }

  function onDocumentPointerDown(e) {
    if (pickerEl && pickerEl.style.display === 'block') {
      if (!pickerEl.contains(e.target) && !e.target?.closest?.('.gem-recents-folder-btn')) {
        hideFolderPicker();
      }
    }
    if (folderCtxMenuEl && folderCtxMenuEl.style.display === 'block') {
      if (!folderCtxMenuEl.contains(e.target)) {
        hideFolderContextMenu();
      }
    }
    // If sidebar started collapsed (>6.3s) and user opens it later, mount folders on demand
    if (
      foldersEnabled &&
      (!sectionEl?.isConnected || !recentsObserver) &&
      e.target?.closest?.(
        'button[aria-label*="barre latérale" i], button[aria-label*="sidebar" i], button[aria-label*="sidenav" i], .side-nav-sparkle-button, [data-test-id="side-nav-sparkle-button"], [data-test-id="side-nav-menu-button"]'
      )
    ) {
      setTimeout(() => {
        if (foldersEnabled && !tornDown) attachRecentsObserver(0, { forceRender: false });
      }, 220);
    }
  }

  function onDismissOverlays() {
    hideFolderPicker();
    hideFolderContextMenu();
  }

  function onDocumentKeyDown(e) {
    if (e.key === 'Escape') {
      const handled =
        (pickerEl && pickerEl.style.display === 'block') ||
        (folderCtxMenuEl && folderCtxMenuEl.style.display === 'block') ||
        Boolean(modalState) ||
        Boolean(deleteModalFolderId);
      if (!handled) return;
      e.preventDefault();
      e.stopPropagation();
      hideFolderPicker();
      hideFolderContextMenu();
      if (modalState) closeFolderModal();
      if (deleteModalFolderId) closeDeleteModal();
    }
  }

  function onStorageChanged(changes, areaName) {
    if (areaName === 'local' && changes[STORAGE_KEY]) {
      applySettings(changes[STORAGE_KEY].newValue);
      return;
    }
    if (areaName === 'sync' || areaName === 'local') {
      if (Date.now() < ignoreSyncEchoUntil) return;
      const currentMetaKey = getMetaKey(activeAccountKey);
      const hasRelevantFolderChange = Object.keys(changes).some((k) => {
        if (k === currentMetaKey) return true;
        if (!k.startsWith(ITEM_PREFIX)) return false;
        if (foldersById.has(k.slice(ITEM_PREFIX.length))) return true;
        const nextAcc = changes[k]?.newValue?.acc;
        return nextAcc !== undefined && sanitizeAccountKey(nextAcc) === activeAccountKey;
      });
      if (hasRelevantFolderChange) {
        loadFoldersForAccount(activeAccountKey);
      }
    }
  }

  function onRuntimeMessage(message) {
    if (!message || !message.action) return;
    if (message.action === 'APPLY_CUSTOMIZER_SETTINGS') {
      applySettings(message.settings);
    }
  }

  function handleSpaNavigation() {
    const nextIdx = sanitizeAccountIndex(getActiveAccountIndex());
    if (nextIdx !== activeAccountIndex || (!isHashedAccountKey(activeAccountKey) && getActiveAccountEmail())) {
      resolveActiveAccountAndLoad();
    } else if (foldersEnabled) {
      // Lightweight in-place active highlight update instead of double full DOM rebuild
      updateActiveFolderItemHighlight();
      if (!observedRecentsRoot || !observedRecentsRoot.isConnected || !sectionEl?.isConnected) {
        attachRecentsObserver(0, { forceRender: !sectionEl?.isConnected });
      }
    }
  }

  function onSidebarCleanupApplied() {
    if (!foldersEnabled) return;
    const target = findSidebarMountTarget();
    if (target) {
      if (!sectionEl || !sectionEl.isConnected) {
        attachRecentsObserver(0, { forceRender: true });
      } else {
        lastAlignKey = '';
        scheduleFoldersHorizontalAlignment(target.convList);
      }
    }
  }

  async function onExternalConvRenamed(e) {
    const detail = e?.detail;
    if (!detail || !detail.convId || !detail.newTitle) return;
    let changed = false;
    for (const folderId of folderOrder) {
      const folder = foldersById.get(folderId);
      if (!folder) continue;
      const item = folder.items.find((it) => it.id === detail.convId);
      if (item && item.title !== detail.newTitle) {
        item.title = sanitizeTitle(detail.newTitle);
        await persistFolder(folder);
        changed = true;
      }
    }
    if (changed) renderFoldersSection();
  }

  async function onExternalConvDeleted(e) {
    const convId = e?.detail?.convId;
    if (!convId) return;
    let changed = false;
    for (const folderId of [...folderOrder]) {
      const folder = foldersById.get(folderId);
      if (!folder) continue;
      if (folder.items.some((it) => it.id === convId)) {
        await removeConversationFromFolder(folderId, convId, { silent: true, skipRender: true });
        changed = true;
      }
    }
    if (changed) {
      rebuildFiledIndex();
      renderFoldersSection();
      syncRecentsList();
    }
  }

  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  document.addEventListener('keydown', onDocumentKeyDown, true);
  window.addEventListener('scroll', onDismissOverlays, { capture: true, passive: true });
  window.addEventListener('blur', onDismissOverlays);
  window.addEventListener('resize', onDismissOverlays);
  window.addEventListener('gem-sidebar-cleanup-applied', onSidebarCleanupApplied);
  window.addEventListener('gem-conv-renamed', onExternalConvRenamed);
  window.addEventListener('gem-conv-deleted', onExternalConvDeleted);
  chrome.storage.onChanged.addListener(onStorageChanged);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  window.__gemFoldersTeardown = () => {
    tornDown = true;
    accountResolveGen++;
    stopRecentsObserver();
    if (titleSyncTimer) clearTimeout(titleSyncTimer);
    if (unsubscribeSpaNav) {
      unsubscribeSpaNav();
      unsubscribeSpaNav = null;
    }
    cleanupNativeRows();
    if (document.documentElement) {
      document.documentElement.removeAttribute('data-gem-folders-enabled');
      document.documentElement.removeAttribute('data-gem-hide-filed-recents');
    }
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    window.removeEventListener('scroll', onDismissOverlays, true);
    window.removeEventListener('blur', onDismissOverlays);
    window.removeEventListener('resize', onDismissOverlays);
    window.removeEventListener('gem-sidebar-cleanup-applied', onSidebarCleanupApplied);
    window.removeEventListener('gem-conv-renamed', onExternalConvRenamed);
    window.removeEventListener('gem-conv-deleted', onExternalConvDeleted);
    chrome.storage.onChanged.removeListener(onStorageChanged);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    hideFolderPicker();
    hideFolderContextMenu();
    closeFolderModal();
    closeDeleteModal();
    if (pickerEl) pickerEl.remove();
    if (folderCtxMenuEl) folderCtxMenuEl.remove();
    if (sectionEl) sectionEl.remove();
    if (convHeadingEl) convHeadingEl.remove();
    const modalBackdrop = document.getElementById('gem-folder-modal-backdrop');
    if (modalBackdrop) modalBackdrop.remove();
    const deleteBackdrop = document.getElementById('gem-folder-delete-backdrop');
    if (deleteBackdrop) deleteBackdrop.remove();
  };

  // --- Init ---
  log('folders.js v13 initialized on', window.location.href);
  chrome.storage.local.get([STORAGE_KEY], (res) => {
    if (tornDown) return;
    if (!chrome.runtime.lastError && res) {
      applySettings(res[STORAGE_KEY]);
    } else {
      startSpaWatcherIfEnabled();
    }
    resolveActiveAccountAndLoad().then(() => {
      if (!tornDown && foldersEnabled) {
        attachRecentsObserver(0, { forceRender: true });
      }
    });
  });
})();
