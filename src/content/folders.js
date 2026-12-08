(() => {
  'use strict';

  if (window.self !== window.top) return;
  const FOLDERS_VERSION = 19;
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
  const storeFactory = window.GeminiFoldersStore;
  const uiFactory = window.GeminiFoldersUI;
  if (!common || !storeFactory || !uiFactory) return;

  const {
    ITEM_PREFIX,
    isHashedAccountKey,
    sanitizeAccountIndex,
    sanitizeAccountKey,
    sanitizeConvId
  } = common;

  const STORAGE_KEY = settingsLib ? settingsLib.STORAGE_KEY : 'customizerSettings';
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
  const getActiveAccountEmail =
    utils && utils.getActiveAccountEmail ? utils.getActiveAccountEmail : () => null;
  const onSpaNavigate = utils ? utils.onSpaNavigate : () => () => {};
  const escapeCssIdent =
    utils && typeof utils.escapeCssIdent === 'function'
      ? utils.escapeCssIdent
      : (str) => String(str).replace(/([^\w-])/g, '\\$1');
  const log = utils ? utils.log : () => {};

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
  let recentsObserver = null;
  let observedRecentsRoot = null;
  let recentsSyncTimer = null;
  let mountRetryTimer = null;
  let unsubscribeSpaNav = null;
  let tornDown = false;
  const nativeRowDragHandlers = new WeakMap();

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

  function findNativeConversationRow(convId) {
    if (!convId) return null;
    const safeId = escapeCssIdent(convId);
    const byAttr = document.querySelector(
      `conversations-list [data-conversation-id="c_${safeId}"], ` +
        `conversations-list [data-conversation-id="${safeId}"]`
    );
    if (byAttr) {
      return byAttr.closest('gem-nav-list-item, [data-test-id="conversation"]') || byAttr;
    }
    const byHref = document.querySelector(`conversations-list a[href*="/${safeId}"]`);
    return byHref?.closest('gem-nav-list-item, [data-test-id="conversation"]') || byHref || null;
  }

  let ui = null;
  let lastNavigatedConvId = parseConversationFromPath(window.location.pathname)?.id || null;
  const store = storeFactory.createFoldersStore({
    common,
    utils,
    T,
    getCurrentConversationId: () => parseConversationFromPath(window.location.pathname)?.id || null,
    hooks: {
      onFullRender: () => ui && ui.renderFoldersSection(),
      onFolderCollapseToggled: (folderId) => ui && ui.updateFolderBlockCollapsedUI(folderId),
      onConversationTitleUpdated: (convId, newTitle) =>
        ui && ui.updateConversationTitleInUI(convId, newTitle),
      onSyncRecents: () => syncRecentsList()
    }
  });

  ui = uiFactory.createFoldersUI({
    common,
    utils,
    T,
    store,
    getFoldersEnabled: () => foldersEnabled,
    parseConversationFromPath,
    findNativeConversationRow
  });

  function extractTitleFromNativeRow(row) {
    if (!row) return '';
    const titleEl = row.querySelector('.title-text, .conversation-title');
    if (titleEl && titleEl.textContent) {
      const txt = store.sanitizeTitle(titleEl.textContent);
      if (txt) return txt;
    }
    const link = row.querySelector('a[aria-label]');
    if (link) {
      const lbl = store.sanitizeTitle(link.getAttribute('aria-label'));
      if (lbl) return lbl;
    }
    return '';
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
        row.querySelectorAll('[data-gem-link-nodrag]').forEach((a) => {
          a.removeAttribute('draggable');
          a.removeAttribute('data-gem-link-nodrag');
        });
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
    const filedConvIds = store.getFiledConvIds();
    const folderOrder = store.getFolderOrder();
    const foldersById = store.getFoldersById();

    for (const row of rows) {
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
            store.queueTitleUpdate(folderId);
            // Update title in place without rebuilding the entire folders section
            ui.updateConversationTitleInUI(info.id, info.title);
          }
        }
      } else if (row.hasAttribute('data-gem-filed')) {
        row.removeAttribute('data-gem-filed');
      }

      if (!row.dataset.gemDragBound) {
        row.dataset.gemDragBound = '1';
        row.setAttribute('draggable', 'true');
        if (!row.matches('a[href]')) {
          row.querySelectorAll('a[href]').forEach((a) => {
            a.setAttribute('draggable', 'false');
            a.setAttribute('data-gem-link-nodrag', '1');
          });
        }
        const onDragStart = (e) => {
          if (!foldersEnabled || !e.dataTransfer) return;
          const liveInfo = extractConvInfoFromNativeRow(row);
          if (!liveInfo) return;
          // Strip URL drag payloads so browsers don't open Split View / link drop zones
          try {
            e.dataTransfer.clearData();
          } catch (_) {}
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData(ui.DRAG_MIME, JSON.stringify(liveInfo));
          ui.setConversationDragGhost(e.dataTransfer, liveInfo.title);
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
        btn.appendChild(ui.createSvg(ui.ICONS.folderPlus, '', 14));
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const liveInfo = extractConvInfoFromNativeRow(row);
          if (!liveInfo) return;
          ui.openFolderPicker(liveInfo, btn);
        });
        row.appendChild(btn);
      }
    }

    ui.scheduleFoldersHorizontalAlignment(convList);
  }

  function isExtensionOnlyMutation(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return false;
    for (const m of mutations) {
      if (m.type !== 'childList') return false;
      const nodes = [...m.addedNodes, ...m.removedNodes];
      for (const n of nodes) {
        if (n.nodeType !== 1) continue;
        if (
          !n.classList?.contains('gem-recents-folder-btn') &&
          !n.classList?.contains('mat-ripple-element')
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
      ui.ensureSectionMounted();
      syncRecentsList();
    }, 150);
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
    ui.cancelAlignmentRaf();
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
    ui.ensureSectionMounted();
    if (forceRender || !ui.isSectionConnected() || !ui.hasSectionContent()) {
      ui.renderFoldersSection();
    } else {
      ui.updateActiveFolderItemHighlight();
    }

    if (alreadyAttached) {
      syncRecentsList();
      return;
    }

    if (recentsObserver) recentsObserver.disconnect();
    observedRecentsRoot = convList;
    recentsObserver = new MutationObserver(scheduleRecentsSync);
    recentsObserver.observe(convList, { childList: true, subtree: true });
    syncRecentsList();
  }

  function startSpaWatcherIfEnabled() {
    if (foldersEnabled && !unsubscribeSpaNav) {
      unsubscribeSpaNav = onSpaNavigate(handleSpaNavigation, 2000);
    } else if (!foldersEnabled && unsubscribeSpaNav) {
      unsubscribeSpaNav();
      unsubscribeSpaNav = null;
    }
  }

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
      ui.hideFolderPicker();
      ui.hideFolderContextMenu();
      ui.closeFolderModal();
      ui.closeDeleteModal();
      stopRecentsObserver();
      ui.removeSection();
      document
        .querySelectorAll('[data-gem-native-conv-heading="true"]')
        .forEach((el) => el.removeAttribute('data-gem-native-conv-heading'));
      cleanupNativeRows();
    } else if (enabledChanged || !ui.isSectionConnected()) {
      attachRecentsObserver(0, { forceRender: true });
    }
  }

  function onDocumentPointerDown(e) {
    ui.handlePointerDown(e.target);
    if (
      foldersEnabled &&
      (!ui.isSectionConnected() || !recentsObserver) &&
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
    ui.hideFolderPicker();
    ui.hideFolderContextMenu();
  }

  function onDocumentKeyDown(e) {
    if (e.key === 'Escape' && ui.handleEscapeKey()) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function onStorageChanged(changes, areaName) {
    if (areaName === 'local' && changes[STORAGE_KEY]) {
      applySettings(changes[STORAGE_KEY].newValue);
      return;
    }
    if (areaName === 'sync' || areaName === 'local') {
      if (store.shouldIgnoreSyncEcho()) return;
      const activeAccountKey = store.getActiveAccountKey();
      const currentMetaKey = store.getMetaKey(activeAccountKey);
      const foldersById = store.getFoldersById();
      const hasRelevantFolderChange = Object.keys(changes).some((k) => {
        if (k === currentMetaKey) return true;
        if (!k.startsWith(ITEM_PREFIX)) return false;
        if (foldersById.has(k.slice(ITEM_PREFIX.length))) return true;
        const nextAcc = changes[k]?.newValue?.acc;
        return nextAcc !== undefined && sanitizeAccountKey(nextAcc) === activeAccountKey;
      });
      if (hasRelevantFolderChange) {
        store.loadFoldersForAccount(activeAccountKey);
      }
    }
  }

  function onRuntimeMessage(message) {
    if (message && message.action === 'APPLY_CUSTOMIZER_SETTINGS') {
      applySettings(message.settings);
    }
  }

  function handleSpaNavigation(payload) {
    const nextIdx = sanitizeAccountIndex(getActiveAccountIndex());
    const nextConvId =
      parseConversationFromPath(payload?.pathname || window.location.pathname)?.id || null;
    const convChanged = nextConvId !== lastNavigatedConvId;
    lastNavigatedConvId = nextConvId;

    if (
      nextIdx !== store.getActiveAccountIndex() ||
      (!isHashedAccountKey(store.getActiveAccountKey()) && getActiveAccountEmail())
    ) {
      store.resolveActiveAccountAndLoad();
    } else if (foldersEnabled) {
      if (convChanged) {
        store.collapseFoldersExcludingConversation(nextConvId);
      }
      ui.updateActiveFolderItemHighlight();
      if (!observedRecentsRoot || !observedRecentsRoot.isConnected || !ui.isSectionConnected()) {
        attachRecentsObserver(0, { forceRender: !ui.isSectionConnected() });
      }
    }
  }

  function onSidebarCleanupApplied() {
    if (!foldersEnabled) return;
    const target = ui.findSidebarMountTarget();
    if (target) {
      if (!ui.isSectionConnected()) {
        attachRecentsObserver(0, { forceRender: true });
      } else {
        ui.resetAlignmentCache();
        ui.scheduleFoldersHorizontalAlignment(target.convList);
      }
    }
  }

  async function onExternalConvRenamed(e) {
    const detail = e?.detail;
    if (!detail || !detail.convId || !detail.newTitle) return;
    let changed = false;
    const cleanTitle = store.sanitizeTitle(detail.newTitle);
    const foldersById = store.getFoldersById();
    for (const folderId of store.getFolderOrder()) {
      const folder = foldersById.get(folderId);
      if (!folder) continue;
      const item = folder.items.find((it) => it.id === detail.convId);
      if (item && item.title !== cleanTitle) {
        item.title = cleanTitle;
        await store.persistFolder(folder);
        changed = true;
      }
    }
    if (changed) ui.updateConversationTitleInUI(detail.convId, cleanTitle);
  }

  async function onExternalConvDeleted(e) {
    const convId = e?.detail?.convId;
    if (!convId) return;
    let changed = false;
    const foldersById = store.getFoldersById();
    for (const folderId of [...store.getFolderOrder()]) {
      const folder = foldersById.get(folderId);
      if (!folder) continue;
      if (folder.items.some((it) => it.id === convId)) {
        await store.removeConversationFromFolder(folderId, convId, {
          silent: true,
          skipRender: true
        });
        changed = true;
      }
    }
    if (changed) {
      store.rebuildFiledIndex();
      ui.renderFoldersSection();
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
    store.teardown();
    stopRecentsObserver();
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
    ui.teardown();
  };

  log(`folders.js v${FOLDERS_VERSION} initialized on`, window.location.href);
  chrome.storage.local.get([STORAGE_KEY], (res) => {
    if (tornDown) return;
    if (!chrome.runtime.lastError && res) {
      applySettings(res[STORAGE_KEY]);
    } else {
      startSpaWatcherIfEnabled();
    }
    store.resolveActiveAccountAndLoad().then(() => {
      if (!tornDown && foldersEnabled) {
        attachRecentsObserver(0, { forceRender: true });
      }
    });
  });
})();
