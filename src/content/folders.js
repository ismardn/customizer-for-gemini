(() => {
  'use strict';

  if (window.self !== window.top) return;
  const FOLDERS_VERSION = 23;
  if (window.__gemFoldersVersion >= FOLDERS_VERSION) return;
  if (typeof window.__gemFoldersTeardown === 'function') {
    try {
      window.__gemFoldersTeardown();
    } catch (_) {}
  }
  window.__gemFoldersVersion = FOLDERS_VERSION;

  const settingsLib = window.GeminiCustomizerSettings;
  const utils = window.GeminiCustomizerUtils;
  const dom = window.GeminiDomAdapter || null;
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
  const isConversationRowPinned =
    utils && typeof utils.isConversationRowPinned === 'function'
      ? utils.isConversationRowPinned
      : () => false;
  const findNativePinIndicator =
    utils && typeof utils.findNativePinIndicator === 'function'
      ? utils.findNativePinIndicator
      : () => null;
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
    pinned: 'Pinned',
    folderFull: 'This folder reached the 8 KB sync limit.',
    syncQuotaError: 'Sync storage quota reached. Consider exporting a JSON backup.'
  };

  let foldersEnabled = true;
  let hideFiledInRecents = true;
  let recentsObserver = null;
  let observedRecentsRoot = null;
  let recentsSyncTimer = null;
  let scrollNudgeTimer = null;
  let mountRetryTimer = null;
  let unsubscribeSpaNav = null;
  let tornDown = false;
  let lastNudgeTs = 0;
  let lastNudgedTotalRows = -1;
  let autoNudgesForSameCount = 0;
  let consecutiveAutoPages = 0;
  const MAX_AUTO_NUDGES_SAME_COUNT = 2;
  const MAX_CONSECUTIVE_AUTO_PAGES = 6;
  const AUTO_NUDGE_COOLDOWN_MS = 500;
  const WHEEL_NUDGE_COOLDOWN_MS = 400;
  const nativeRowDragHandlers = new WeakMap();
  let pinnedConvIds = new Set();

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

  function getConversationsListContainer() {
    if (dom?.getConversationsContainer) {
      return dom.getConversationsContainer(document);
    }
    return document.querySelector('conversations-list');
  }

  function findNativeConversationRow(convId) {
    if (!convId) return null;
    if (dom?.findConversationRowById) {
      return dom.findConversationRowById(convId, { doc: document });
    }
    const safeId = escapeCssIdent(convId);
    const byAttr = document.querySelector(
      `conversations-list [data-conversation-id="c_${safeId}"], ` +
        `conversations-list [data-conversation-id="${safeId}"], ` +
        `[data-test-id="conversation"] [data-conversation-id="c_${safeId}"], ` +
        `[data-test-id="conversation"] [data-conversation-id="${safeId}"]`
    );
    if (byAttr) {
      return byAttr.closest('gem-nav-list-item, [data-test-id="conversation"]') || byAttr;
    }
    const byHref = document.querySelector(
      `conversations-list a[href*="/${safeId}"], [data-test-id="conversation"] a[href*="/${safeId}"]`
    );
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
      onFolderCollapseToggled: (folderId) => {
        if (ui) ui.updateFolderBlockCollapsedUI(folderId);
        const folder = store.getFoldersById().get(folderId);
        if (folder?.collapsed && hideFiledInRecents) {
          const convList = getConversationsListContainer();
          if (convList) {
            const totalRows = convList.querySelectorAll(
              'gem-nav-list-item, [data-test-id="conversation"]'
            ).length;
            const hiddenCount = convList.querySelectorAll('[data-gem-filed="true"]').length;
            maybeScheduleScrollNudge(convList, totalRows, hiddenCount, { forceReset: true });
          }
        }
      },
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
    findNativeConversationRow,
    isConversationPinned: (convId) => pinnedConvIds.has(convId)
  });

  function extractTitleFromNativeRow(row) {
    if (!row) return '';
    if (dom?.getConversationTitle) {
      const txt = store.sanitizeTitle(dom.getConversationTitle(row));
      if (txt) return txt;
    }
    const titleEl = row.querySelector(
      '[data-test-id="conversation-title"], .title-text, .conversation-title'
    );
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
      const rawDataId =
        row.getAttribute('data-conversation-id') ||
        row.querySelector?.('[data-conversation-id]')?.getAttribute?.('data-conversation-id') ||
        '';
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
    pinnedConvIds = new Set();
    const convList = getConversationsListContainer();
    if (convList) {
      convList.querySelectorAll('gem-nav-list-item, [data-test-id="conversation"]').forEach((row) => {
        row.removeAttribute('data-gem-filed');
        row.removeAttribute('data-gem-pinned');
        row.querySelectorAll('[data-gem-native-pin-icon]').forEach((icon) => {
          icon.removeAttribute('data-gem-native-pin-icon');
        });
        const btn = row.querySelector('.gem-recents-folder-btn');
        if (btn) btn.remove();
        const pinBadge = row.querySelector('.gem-recents-pin-badge');
        if (pinBadge) pinBadge.remove();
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
    document.querySelectorAll('[data-gem-chats-header-row]').forEach((el) => {
      el.removeAttribute('data-gem-chats-header-row');
    });
  }

  function syncRecentsList() {
    const convList = getConversationsListContainer();
    if (!convList) return;

    if (!foldersEnabled) {
      cleanupNativeRows();
      return;
    }

    const rows = convList.querySelectorAll('gem-nav-list-item, [data-test-id="conversation"]');
    const filedConvIds = store.getFiledConvIds();
    const folderOrder = store.getFolderOrder();
    const foldersById = store.getFoldersById();
    const filedItemsByConvId = new Map();
    if (filedConvIds.size > 0) {
      for (const folderId of folderOrder) {
        const folder = foldersById.get(folderId);
        if (!folder || !Array.isArray(folder.items)) continue;
        for (const item of folder.items) {
          if (!item || !item.id) continue;
          let list = filedItemsByConvId.get(item.id);
          if (!list) {
            list = [];
            filedItemsByConvId.set(item.id, list);
          }
          list.push({ folderId, item });
        }
      }
    }
    const nextPinnedIds = new Set();
    let totalRows = 0;
    let hiddenCount = 0;

    for (const row of rows) {
      if (row.parentElement?.closest('gem-nav-list-item, [data-test-id="conversation"]')) {
        continue;
      }

      const info = extractConvInfoFromNativeRow(row);
      if (!info) continue;
      totalRows++;

      const nativePinEl = findNativePinIndicator(row);
      const isPinned = Boolean(nativePinEl || isConversationRowPinned(row));
      if (isPinned) {
        nextPinnedIds.add(info.id);
        if (row.getAttribute('data-gem-pinned') !== 'true') {
          row.setAttribute('data-gem-pinned', 'true');
        }
        const hasNativePin = Boolean(nativePinEl);
        if (nativePinEl && nativePinEl.getAttribute?.('data-gem-native-pin-icon') !== 'true') {
          nativePinEl.setAttribute?.('data-gem-native-pin-icon', 'true');
        }
        const existingFallbackBadge = row.querySelector('.gem-recents-pin-badge');
        if (!hasNativePin && !existingFallbackBadge && ui.ICONS?.pin) {
          const pinBadge = document.createElement('span');
          pinBadge.className = 'gem-recents-pin-badge';
          pinBadge.title = T.pinned;
          pinBadge.setAttribute('aria-label', T.pinned);
          pinBadge.appendChild(ui.createSvg(ui.ICONS.pin, '', 13));
          row.appendChild(pinBadge);
        } else if (hasNativePin && existingFallbackBadge) {
          existingFallbackBadge.remove();
        }
      } else {
        if (row.hasAttribute('data-gem-pinned')) {
          row.removeAttribute('data-gem-pinned');
        }
        row.querySelectorAll('[data-gem-native-pin-icon]').forEach((icon) => {
          icon.removeAttribute('data-gem-native-pin-icon');
        });
        const existingFallbackBadge = row.querySelector('.gem-recents-pin-badge');
        if (existingFallbackBadge) existingFallbackBadge.remove();
      }

      const isFiled = filedConvIds.has(info.id);
      if (isFiled) {
        hiddenCount++;
        if (row.getAttribute('data-gem-filed') !== 'true') {
          row.setAttribute('data-gem-filed', 'true');
        }
        const matches = filedItemsByConvId.get(info.id);
        if (matches && info.title && info.title !== 'Untitled chat') {
          for (const { folderId, item } of matches) {
            if (item.title !== info.title) {
              item.title = info.title;
              store.queueTitleUpdate(folderId);
              // Update title in place without rebuilding the entire folders section
              ui.updateConversationTitleInUI(info.id, info.title);
            }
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

    let pinnedChanged = nextPinnedIds.size !== pinnedConvIds.size;
    if (!pinnedChanged) {
      for (const id of nextPinnedIds) {
        if (!pinnedConvIds.has(id)) {
          pinnedChanged = true;
          break;
        }
      }
    }
    if (pinnedChanged) {
      pinnedConvIds = nextPinnedIds;
      ui.updatePinnedIndicators?.(pinnedConvIds);
    }

    ui.scheduleFoldersHorizontalAlignment(convList);
    maybeScheduleScrollNudge(convList, totalRows, hiddenCount);
  }

  function findSidebarScrollContainer(convList) {
    if (!convList) return null;
    if (dom?.getSidebarScrollContainer) {
      return dom.getSidebarScrollContainer(convList);
    }
    const innerScroller = convList.querySelector?.(
      'infinite-scroller, .overflow-container, [data-id$="-viewport"][data-has-overflow-y], .base-ui-disable-scrollbar'
    );
    if (innerScroller && innerScroller.clientHeight > 0) {
      return innerScroller;
    }

    let fallback = null;
    let cur = convList;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const isKnownScroller =
        typeof cur.matches === 'function' &&
        cur.matches(
          'infinite-scroller, .overflow-container, .conversations-container, [data-id$="-viewport"], .base-ui-disable-scrollbar'
        );
      let hasScrollableOverflow = false;
      if (typeof window.getComputedStyle === 'function') {
        try {
          const ovY = window.getComputedStyle(cur)?.overflowY || '';
          hasScrollableOverflow = ovY === 'auto' || ovY === 'scroll' || ovY === 'overlay';
        } catch (_) {}
      }
      if (isKnownScroller || hasScrollableOverflow) {
        if (cur.clientHeight > 0) return cur;
        if (!fallback) fallback = cur;
      }
      if (
        typeof cur.matches === 'function' &&
        cur.matches('[data-test-id="side-nav"], bard-sidenav, .sidenav-with-history-container')
      ) {
        break;
      }
      cur = cur.parentElement;
    }
    return fallback;
  }

  function dispatchScrollNudge(scrollEl, convList, { allowTemporaryOverflow = true } = {}) {
    if (!scrollEl || tornDown) return false;
    const targets = new Set([scrollEl]);
    if (convList && convList !== scrollEl && convList.matches?.('infinite-scroller')) {
      targets.add(convList);
    }
    const ancestorInf = scrollEl.closest?.('infinite-scroller');
    if (ancestorInf) targets.add(ancestorInf);
    const childInf = scrollEl.querySelector?.('infinite-scroller');
    if (childInf) targets.add(childInf);

    const prevScrollTop = Number(scrollEl.scrollTop) || 0;
    const clientH = Number(scrollEl.clientHeight) || 0;
    const scrollH = Number(scrollEl.scrollHeight) || 0;
    const isUnderFilled = clientH > 0 && scrollH <= clientH + 2;
    const isAtBottom = clientH > 0 && scrollH - prevScrollTop - clientH <= 2;

    const emitScroll = () => {
      for (const target of targets) {
        try {
          target.dispatchEvent(new Event('scroll', { bubbles: false }));
        } catch (_) {}
      }
    };

    // When hiding filed chats collapses scrollHeight <= clientHeight, browsers clamp scrollTop to 0
    // and never emit native scroll events. A synchronous transient spacer lets Angular's scroll
    // listener observe scrollTop > 0 near the bottom before paint (zero flicker, zero leftover DOM).
    if (isUnderFilled && allowTemporaryOverflow && typeof document.createElement === 'function') {
      const spacer = document.createElement('div');
      spacer.setAttribute('data-gem-scroll-nudge-spacer', '1');
      spacer.style.height = `${Math.max(8, clientH - scrollH + 12)}px`;
      spacer.style.width = '1px';
      spacer.style.pointerEvents = 'none';
      spacer.style.visibility = 'hidden';
      spacer.style.flexShrink = '0';
      try {
        scrollEl.appendChild(spacer);
        scrollEl.scrollTop = 4;
        emitScroll();
      } catch (_) {
        emitScroll();
      } finally {
        try {
          scrollEl.scrollTop = prevScrollTop;
        } catch (_) {}
        spacer.remove();
      }
      return true;
    }

    if (isAtBottom && prevScrollTop > 0) {
      try {
        scrollEl.scrollTop = Math.max(0, prevScrollTop - 2);
        scrollEl.scrollTop = prevScrollTop;
      } catch (_) {}
    }
    emitScroll();
    return true;
  }

  function clearScrollNudgeTimer() {
    if (scrollNudgeTimer) {
      clearTimeout(scrollNudgeTimer);
      scrollNudgeTimer = null;
    }
  }

  function maybeScheduleScrollNudge(convList, totalRows, hiddenCount, { forceReset = false } = {}) {
    if (!foldersEnabled || !hideFiledInRecents || tornDown || !convList || hiddenCount <= 0) {
      clearScrollNudgeTimer();
      if (hiddenCount <= 0) {
        consecutiveAutoPages = 0;
        autoNudgesForSameCount = 0;
        lastNudgedTotalRows = -1;
      }
      return;
    }

    if (forceReset) {
      autoNudgesForSameCount = 0;
      consecutiveAutoPages = 0;
    } else if (lastNudgedTotalRows >= 0 && totalRows > lastNudgedTotalRows) {
      autoNudgesForSameCount = 0;
      consecutiveAutoPages++;
    }

    if (
      autoNudgesForSameCount >= MAX_AUTO_NUDGES_SAME_COUNT ||
      consecutiveAutoPages >= MAX_CONSECUTIVE_AUTO_PAGES
    ) {
      return;
    }

    const scrollEl = findSidebarScrollContainer(convList);
    if (!scrollEl || !(scrollEl.clientHeight > 0)) return;

    const remainingBelow =
      (Number(scrollEl.scrollHeight) || 0) -
      (Number(scrollEl.scrollTop) || 0) -
      (Number(scrollEl.clientHeight) || 0);
    if (remainingBelow > 80) return;

    if (scrollNudgeTimer) return;
    const elapsed = Date.now() - lastNudgeTs;
    const delayMs = elapsed >= AUTO_NUDGE_COOLDOWN_MS ? 120 : AUTO_NUDGE_COOLDOWN_MS - elapsed;

    scrollNudgeTimer = setTimeout(() => {
      scrollNudgeTimer = null;
      if (!foldersEnabled || !hideFiledInRecents || tornDown) return;
      if (!convList.isConnected) return;
      const liveScrollEl = findSidebarScrollContainer(convList);
      if (!liveScrollEl || !(liveScrollEl.clientHeight > 0)) return;
      const liveHiddenCount = convList.querySelectorAll('[data-gem-filed="true"]').length;
      if (liveHiddenCount <= 0) return;
      const liveRemaining =
        (Number(liveScrollEl.scrollHeight) || 0) -
        (Number(liveScrollEl.scrollTop) || 0) -
        (Number(liveScrollEl.clientHeight) || 0);
      if (liveRemaining > 80) return;

      lastNudgeTs = Date.now();
      lastNudgedTotalRows = totalRows;
      autoNudgesForSameCount++;
      dispatchScrollNudge(liveScrollEl, convList, { allowTemporaryOverflow: true });
    }, delayMs);
  }

  function onSidebarWheel(e) {
    if (!foldersEnabled || !hideFiledInRecents || tornDown || !(e.deltaY > 0)) return;
    if (!e.target?.closest?.('[data-test-id="side-nav"], bard-sidenav, .sidenav-with-history-container')) {
      return;
    }
    if (Date.now() - lastNudgeTs < WHEEL_NUDGE_COOLDOWN_MS) return;

    const convList = getConversationsListContainer();
    if (!convList || !convList.querySelector('[data-gem-filed="true"]')) return;

    const scrollEl = findSidebarScrollContainer(convList);
    if (!scrollEl || !(scrollEl.clientHeight > 0)) return;

    const remainingBelow =
      (Number(scrollEl.scrollHeight) || 0) -
      (Number(scrollEl.scrollTop) || 0) -
      (Number(scrollEl.clientHeight) || 0);
    if (remainingBelow > 48) return;

    clearScrollNudgeTimer();
    autoNudgesForSameCount = 0;
    consecutiveAutoPages = 0;
    lastNudgeTs = Date.now();
    dispatchScrollNudge(scrollEl, convList, { allowTemporaryOverflow: true });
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
          !n.classList?.contains('gem-recents-pin-badge') &&
          !n.classList?.contains('mat-ripple-element') &&
          !n.hasAttribute?.('data-gem-scroll-nudge-spacer')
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
    clearScrollNudgeTimer();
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

    const convList = getConversationsListContainer();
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
    const hideFiledChanged = nextHideFiled !== hideFiledInRecents;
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
    } else if (hideFiledChanged) {
      syncRecentsList();
    }
  }

  function onDocumentPointerDown(e) {
    ui.handlePointerDown(e.target);
    if (
      foldersEnabled &&
      (!ui.isSectionConnected() || !recentsObserver) &&
      e.target?.closest?.(
        dom?.SIDEBAR_TOGGLE_SELECTOR ||
          '[data-test-id="side-nav-open-button"], [data-test-id="side-nav-close-button"], button[aria-label*="barre latérale" i], button[aria-label*="sidebar" i], button[aria-label*="sidenav" i], .side-nav-sparkle-button, [data-test-id="side-nav-sparkle-button"], [data-test-id="side-nav-menu-button"]'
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

  function onExternalConvUnpinned(e) {
    const convId = e?.detail?.convId;
    if (!convId) return;
    if (pinnedConvIds.delete(convId)) {
      ui.updatePinnedIndicators?.(pinnedConvIds);
    }
    const nativeRow = findNativeConversationRow(convId);
    if (nativeRow && !isConversationRowPinned(nativeRow)) {
      nativeRow.removeAttribute('data-gem-pinned');
      const existingFallbackBadge = nativeRow.querySelector('.gem-recents-pin-badge');
      if (existingFallbackBadge) existingFallbackBadge.remove();
    }
  }

  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  document.addEventListener('keydown', onDocumentKeyDown, true);
  document.addEventListener('wheel', onSidebarWheel, { capture: true, passive: true });
  window.addEventListener('scroll', onDismissOverlays, { capture: true, passive: true });
  window.addEventListener('blur', onDismissOverlays);
  window.addEventListener('resize', onDismissOverlays);
  window.addEventListener('gem-sidebar-cleanup-applied', onSidebarCleanupApplied);
  window.addEventListener('gem-conv-renamed', onExternalConvRenamed);
  window.addEventListener('gem-conv-deleted', onExternalConvDeleted);
  window.addEventListener('gem-conv-unpinned', onExternalConvUnpinned);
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
    document.removeEventListener('wheel', onSidebarWheel, true);
    window.removeEventListener('scroll', onDismissOverlays, true);
    window.removeEventListener('blur', onDismissOverlays);
    window.removeEventListener('resize', onDismissOverlays);
    window.removeEventListener('gem-sidebar-cleanup-applied', onSidebarCleanupApplied);
    window.removeEventListener('gem-conv-renamed', onExternalConvRenamed);
    window.removeEventListener('gem-conv-deleted', onExternalConvDeleted);
    window.removeEventListener('gem-conv-unpinned', onExternalConvUnpinned);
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
