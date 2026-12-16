(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiFoldersUI) return;

  function createFoldersUI({
    common,
    utils,
    T,
    store,
    getFoldersEnabled,
    parseConversationFromPath,
    findNativeConversationRow,
    isConversationPinned = () => false
  }) {
    const { FOLDER_COLORS } = common;
    const dialogsLib = globalRoot.GeminiFoldersDialogs;
    const dom = globalRoot.GeminiDomAdapter || null;
    const escapeCssIdent =
      utils && typeof utils.escapeCssIdent === 'function'
        ? utils.escapeCssIdent
        : (str) => String(str).replace(/([^\w-])/g, '\\$1');

    const DRAG_MIME = 'application/x-gem-conv';
    const FOLDER_DRAG_MIME = 'application/x-gem-folder';

    const ICONS = {
      chevron: '<polyline points="9 18 15 12 9 6"></polyline>',
      folder:
        '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>',
      folderPlus:
        '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path><line x1="12" y1="11" x2="12" y2="17"></line><line x1="9" y1="14" x2="15" y2="14"></line>',
      plus: '<line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>',
      close: '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>',
      chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>',
      check: '<polyline points="20 6 9 17 4 12"></polyline>',
      pin: '<line x1="12" y1="17" x2="12" y2="22"></line><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"></path>'
    };

    let sectionEl = null;
    let convHeadingEl = null;
    let draggingFolderId = null;
    let draggingConv = null;
    let alignRafId = null;
    let navFallbackTimer = null;
    let tornDown = false;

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

    const dialogs = dialogsLib
      ? dialogsLib.createFoldersDialogs({
          FOLDER_COLORS,
          T,
          store,
          ICONS,
          createSvg,
          isTornDown: () => tornDown
        })
      : {
          openFolderPicker: () => {},
          hideFolderPicker: () => {},
          openFolderModal: () => {},
          closeFolderModal: () => {},
          showFolderContextMenu: () => {},
          hideFolderContextMenu: () => {},
          openDeleteModal: () => {},
          closeDeleteModal: () => {},
          handlePointerDown: () => {},
          handleEscapeKey: () => false,
          teardown: () => {}
        };

    function findSidebarMountTarget() {
      const convList = dom?.getConversationsContainer
        ? dom.getConversationsContainer(document)
        : document.querySelector('conversations-list');
      if (!convList || !convList.parentElement) return null;

      const chatsSectionInfo = dom?.getChatsExpandableSection
        ? dom.getChatsExpandableSection(convList)
        : (() => {
            const legacy = convList.closest(
              'expandable-section[storagekey="chats"], [data-test-id="chats-expandable-section"]'
            );
            if (!legacy) return null;
            return {
              section: legacy,
              headerRow: legacy.querySelector(':scope > .expandable-section-header-row'),
              isLegacy: true
            };
          })();

      const chatsSection = chatsSectionInfo?.section || null;
      const headerRow = chatsSectionInfo?.headerRow || null;
      const hasNativeExpandableHeader = Boolean(
        chatsSection && chatsSection.parentElement && headerRow
      );

      if (hasNativeExpandableHeader) {
        if (headerRow.getAttribute?.('data-gem-chats-header-row') !== 'true') {
          headerRow.setAttribute?.('data-gem-chats-header-row', 'true');
        }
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
          let rowRect = null;
          const candidates = convList.querySelectorAll(
            'gem-nav-list-item:not([data-gem-filed="true"]) a[href], [data-test-id="conversation"]:not([data-gem-filed="true"]) a[href], gem-nav-list-item:not([data-gem-filed="true"]), [data-test-id="conversation"]:not([data-gem-filed="true"])'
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
          const refLeft = rowRect
            ? rowRect.left
            : convRect.width > 80
              ? convRect.left + (parseFloat(convCs.paddingLeft) || 0)
              : null;
          const refRight = rowRect
            ? rowRect.right
            : convRect.width > 80
              ? convRect.right - (parseFloat(convCs.paddingRight) || 0)
              : null;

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

          if (sectionEl.style.getPropertyValue('--gem-folders-inset-left') !== sectionInsets.left) {
            sectionEl.style.setProperty('--gem-folders-inset-left', sectionInsets.left);
          }
          if (
            sectionEl.style.getPropertyValue('--gem-folders-inset-right') !== sectionInsets.right
          ) {
            sectionEl.style.setProperty('--gem-folders-inset-right', sectionInsets.right);
          }

          if (convHeadingEl) {
            if (
              convHeadingEl.style.getPropertyValue('--gem-folders-inset-left') !==
              headingInsets.left
            ) {
              convHeadingEl.style.setProperty('--gem-folders-inset-left', headingInsets.left);
            }
            if (
              convHeadingEl.style.getPropertyValue('--gem-folders-inset-right') !==
              headingInsets.right
            ) {
              convHeadingEl.style.setProperty('--gem-folders-inset-right', headingInsets.right);
            }

            // Align "Conversations" pixel-for-pixel with the rendered "Folders" title
            const foldersTitleEl = sectionEl.querySelector('.gem-folders-title');
            const foldersTitleRect = foldersTitleEl?.getBoundingClientRect?.();
            const headingBoxRect = convHeadingEl.getBoundingClientRect?.();
            if (
              foldersTitleRect &&
              headingBoxRect &&
              foldersTitleRect.width > 0 &&
              headingBoxRect.width > 0
            ) {
              const exactHeadingLeft = `${Math.max(
                0,
                Math.round(foldersTitleRect.left - headingBoxRect.left)
              )}px`;
              if (
                convHeadingEl.style.getPropertyValue('--gem-conv-heading-left') !==
                exactHeadingLeft
              ) {
                convHeadingEl.style.setProperty('--gem-conv-heading-left', exactHeadingLeft);
              }
            }
          }
        } catch (_) {}
      });
    }

    function hideDuplicateNativeConversationsHeading(convList) {
      if (!convList) return;
      const headingRe = /^(?:recent|recents|récents|chats|discussions|conversations)$/i;
      const candidates = convList.querySelectorAll(
        'h1, h2, h3, .title, .title-container, .section-title'
      );
      for (const el of candidates) {
        if (el.closest('gem-nav-list-item, [data-test-id="conversation"]')) continue;
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (headingRe.test(txt)) {
          const container = el.closest('.title-container, .conversations-header') || el;
          if (
            container &&
            !container.querySelector('gem-nav-list-item, [data-test-id="conversation"]')
          ) {
            container.setAttribute('data-gem-native-conv-heading', 'true');
          }
        }
      }
    }

    function ensureSectionMounted() {
      if (!getFoldersEnabled()) {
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
      } else if (
        target.headingBefore &&
        target.headingBefore.parentElement === target.headingParent
      ) {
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
        itemRow.classList.toggle(
          'is-active',
          Boolean(activeConvId && itemRow.dataset.convId === activeConvId)
        );
      });
    }

    function cancelNavFallbackTimer() {
      if (navFallbackTimer !== null) {
        clearTimeout(navFallbackTimer);
        navFallbackTimer = null;
      }
    }

    function isSafeConversationClickTarget(el) {
      if (!el || typeof el.click !== 'function') return false;
      if (
        typeof el.closest === 'function' &&
        el.closest(
          '.gem-recents-folder-btn, [data-test-id="actions-menu-button"], button.mat-mdc-menu-trigger, button[aria-haspopup="menu"]'
        )
      ) {
        return false;
      }
      return true;
    }

    function navigateToConversation(item, event) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
        return;
      }
      const currentConv = parseConversationFromPath(window.location.pathname);
      if (currentConv && currentConv.id === item.id) {
        event.preventDefault();
        return;
      }

      const nativeRow = findNativeConversationRow(item.id);
      if (!nativeRow) return;

      const nativeLink = nativeRow.matches('a[href]')
        ? nativeRow
        : nativeRow.querySelector('a[href]');
      if (nativeLink && isSafeConversationClickTarget(nativeLink)) {
        event.preventDefault();
        nativeLink.click();
        return;
      }

      const nativeClickable =
        (nativeRow.matches('[data-test-id="conversation"]')
          ? nativeRow
          : nativeRow.querySelector('[data-test-id="conversation"]')) ||
        nativeRow.querySelector('a, [role="link"], .title-text, .conversation-title');

      if (nativeClickable && isSafeConversationClickTarget(nativeClickable)) {
        event.preventDefault();
        const prevHref = window.location.href;
        const targetHref =
          event.currentTarget?.getAttribute?.('href') ||
          `/u/${store.getActiveAccountIndex()}${item.path}`;
        nativeClickable.click();
        cancelNavFallbackTimer();
        navFallbackTimer = setTimeout(() => {
          navFallbackTimer = null;
          if (tornDown) return;
          const afterConv = parseConversationFromPath(window.location.pathname);
          if (window.location.href === prevHref && afterConv?.id !== item.id) {
            window.location.assign(targetHref);
          }
        }, 180);
      }
    }

    function clearAllDragIndicators() {
      if (!sectionEl) return;
      sectionEl
        .querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-target')
        .forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-target'));
    }

    function setConversationDragGhost(dataTransfer, title) {
      if (!dataTransfer || typeof dataTransfer.setDragImage !== 'function' || !document.body) {
        return;
      }
      const ghost = document.createElement('div');
      ghost.className = 'gem-drag-ghost';
      ghost.appendChild(createSvg(ICONS.chat, 'gem-drag-ghost-icon', 13));
      const label = document.createElement('span');
      label.className = 'gem-drag-ghost-title';
      label.textContent = title || 'Untitled chat';
      ghost.appendChild(label);
      document.body.appendChild(ghost);
      try {
        dataTransfer.setDragImage(ghost, 14, 16);
      } catch (_) {}
      setTimeout(() => {
        ghost.remove();
      }, 0);
    }

    function syncFolderItemPinBadge(itemRow, isPinned) {
      if (!itemRow) return;
      itemRow.classList.toggle('is-pinned', isPinned);
      if (isPinned) {
        itemRow.dataset.gemPinned = 'true';
        if (!itemRow.querySelector('.gem-folder-item-pin')) {
          const pinBadge = document.createElement('span');
          pinBadge.className = 'gem-folder-item-pin';
          pinBadge.title = T.pinned || 'Pinned';
          pinBadge.setAttribute('aria-label', T.pinned || 'Pinned');
          pinBadge.appendChild(createSvg(ICONS.pin, '', 12));
          const removeBtn = itemRow.querySelector('.gem-folder-item-remove');
          if (removeBtn && typeof itemRow.insertBefore === 'function') {
            itemRow.insertBefore(pinBadge, removeBtn);
          } else {
            itemRow.appendChild(pinBadge);
          }
        }
      } else {
        delete itemRow.dataset.gemPinned;
        const existingPin = itemRow.querySelector('.gem-folder-item-pin');
        if (existingPin) existingPin.remove();
      }
    }

    function updatePinnedIndicators(pinnedSet) {
      if (!sectionEl || !sectionEl.isConnected) return;
      const check = (convId) =>
        pinnedSet ? pinnedSet.has(convId) : Boolean(isConversationPinned(convId));

      sectionEl.querySelectorAll('.gem-folder-item').forEach((itemRow) => {
        const convId = itemRow.dataset.convId;
        syncFolderItemPinBadge(itemRow, Boolean(convId && check(convId)));
      });
    }

    function buildFolderItemsElement(folder, folderBlock, activeConvId) {
      const itemsWrap = document.createElement('div');
      itemsWrap.className = 'gem-folder-items';

      if (folder.items.length === 0) {
        const emptyHint = document.createElement('div');
        emptyHint.className = 'gem-folder-empty';
        emptyHint.textContent = T.emptyFolder;
        itemsWrap.appendChild(emptyHint);
        return itemsWrap;
      }

      const activeAccountIndex = store.getActiveAccountIndex();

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
          // Keep payload strictly in-page so browsers don't trigger Split View drop overlays
          try {
            e.dataTransfer.clearData();
          } catch (_) {}
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData(
            DRAG_MIME,
            JSON.stringify({
              id: item.id,
              title: item.title,
              path: item.path,
              fromFolderId: folder.id
            })
          );
          setConversationDragGhost(e.dataTransfer, item.title);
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

          const isSelf = Boolean(
            draggingConv && draggingConv.id === item.id && draggingConv.folderId === folder.id
          );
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
                store.reorderConversationInFolder(folder.id, payload.id, item.id, position);
              } else {
                store.addConversationToFolder(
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
          store.removeConversationFromFolder(folder.id, item.id);
        });
        itemRow.appendChild(removeBtn);

        syncFolderItemPinBadge(itemRow, Boolean(isConversationPinned(item.id)));

        itemsWrap.appendChild(itemRow);
      }

      return itemsWrap;
    }

    /**
     * Incremental DOM update for expanding/collapsing a single folder.
     * Preserves the .gem-folder-row element (keeping keyboard focus intact)
     * and avoids rebuilding sibling folders.
     */
    function updateFolderBlockCollapsedUI(folderId) {
      if (!sectionEl || !sectionEl.isConnected) {
        renderFoldersSection();
        return;
      }
      const folder = store.getFoldersById().get(folderId);
      if (!folder) {
        renderFoldersSection();
        return;
      }
      const safeId = escapeCssIdent(folderId);
      const folderBlock = sectionEl.querySelector(`.gem-folder-block[data-folder-id="${safeId}"]`);
      if (!folderBlock) {
        renderFoldersSection();
        return;
      }

      folderBlock.classList.toggle('is-collapsed', Boolean(folder.collapsed));
      const row = folderBlock.querySelector(':scope > .gem-folder-row');
      if (row) {
        row.setAttribute('aria-expanded', folder.collapsed ? 'false' : 'true');
      }

      const existingItemsWrap = folderBlock.querySelector(':scope > .gem-folder-items');
      if (folder.collapsed) {
        if (existingItemsWrap) existingItemsWrap.remove();
      } else if (!existingItemsWrap) {
        const currentConv = parseConversationFromPath(window.location.pathname);
        const activeConvId = currentConv ? currentConv.id : null;
        folderBlock.appendChild(buildFolderItemsElement(folder, folderBlock, activeConvId));
      }
    }

    /**
     * Incremental DOM update for conversation title changes (no full section rebuild).
     */
    function updateConversationTitleInUI(convId, newTitle) {
      if (!sectionEl || !sectionEl.isConnected || !convId) return;
      const safeId = escapeCssIdent(convId);
      sectionEl.querySelectorAll(`.gem-folder-item[data-conv-id="${safeId}"]`).forEach((itemRow) => {
        itemRow.dataset.convTitle = newTitle;
        const link = itemRow.querySelector('.gem-folder-item-link');
        if (link) link.title = newTitle;
        const titleEl = itemRow.querySelector('.gem-folder-item-title');
        if (titleEl && titleEl.textContent !== newTitle) {
          titleEl.textContent = newTitle;
        }
      });
    }

    function renderFoldersSection() {
      if (!getFoldersEnabled()) {
        if (sectionEl && sectionEl.isConnected) sectionEl.remove();
        if (convHeadingEl && convHeadingEl.isConnected) convHeadingEl.remove();
        return;
      }
      if (!ensureSectionMounted() || !sectionEl) return;

      const currentConv = parseConversationFromPath(window.location.pathname);
      const activeConvId = currentConv ? currentConv.id : null;
      const folderOrder = store.getFolderOrder();
      const foldersById = store.getFoldersById();

      sectionEl.textContent = '';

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
        dialogs.openFolderModal({ mode: 'create' });
      });
      header.appendChild(newBtn);
      sectionEl.appendChild(header);

      if (folderOrder.length === 0) return;

      const listWrap = document.createElement('div');
      listWrap.className = 'gem-folders-list';

      for (const folderId of folderOrder) {
        const folder = foldersById.get(folderId);
        if (!folder) continue;

        const folderBlock = document.createElement('div');
        folderBlock.className = `gem-folder-block${folder.collapsed ? ' is-collapsed' : ''}`;
        folderBlock.dataset.folderId = folder.id;

        const row = document.createElement('div');
        row.className = 'gem-folder-row';
        row.setAttribute('role', 'button');
        row.setAttribute('tabindex', '0');
        row.setAttribute('aria-expanded', folder.collapsed ? 'false' : 'true');

        row.appendChild(createSvg(ICONS.chevron, 'gem-folder-chevron', 13));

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

        row.addEventListener('click', () => store.toggleFolderCollapsed(folder.id));

        row.addEventListener('contextmenu', (e) => {
          if (e.shiftKey) {
            dialogs.hideFolderContextMenu();
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          dialogs.showFolderContextMenu(folder.id, e.clientX, e.clientY);
        });

        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            store.toggleFolderCollapsed(folder.id);
          }
        });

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
            store.reorderFolder(folderSourceId, folder.id, dropAfter ? 'after' : 'before');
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
                if (
                  row.contains(e.target) &&
                  folder.items.length > 0 &&
                  folder.items[0].id !== payload.id
                ) {
                  store.reorderConversationInFolder(
                    folder.id,
                    payload.id,
                    folder.items[0].id,
                    'before'
                  );
                }
                return;
              }
              store.addConversationToFolder(
                folder.id,
                { id: payload.id, title: payload.title, path: payload.path },
                { moveFromFolderId: payload.fromFolderId || null }
              );
            }
          } catch (_) {}
        });

        folderBlock.appendChild(row);

        if (!folder.collapsed) {
          folderBlock.appendChild(buildFolderItemsElement(folder, folderBlock, activeConvId));
        }

        listWrap.appendChild(folderBlock);
      }

      sectionEl.appendChild(listWrap);
    }

    return {
      DRAG_MIME,
      ICONS,
      createSvg,
      setConversationDragGhost,
      findSidebarMountTarget,
      scheduleFoldersHorizontalAlignment,
      resetAlignmentCache: () => {},
      ensureSectionMounted,
      isSectionConnected: () => Boolean(sectionEl?.isConnected),
      hasSectionContent: () => Boolean(sectionEl?.hasChildNodes()),
      removeSection() {
        if (sectionEl && sectionEl.isConnected) sectionEl.remove();
        if (convHeadingEl && convHeadingEl.isConnected) convHeadingEl.remove();
      },
      renderFoldersSection,
      updateFolderBlockCollapsedUI,
      updateConversationTitleInUI,
      updateActiveFolderItemHighlight,
      updatePinnedIndicators,
      openFolderPicker: dialogs.openFolderPicker,
      hideFolderPicker: dialogs.hideFolderPicker,
      hideFolderContextMenu: dialogs.hideFolderContextMenu,
      closeFolderModal: dialogs.closeFolderModal,
      closeDeleteModal: dialogs.closeDeleteModal,
      handlePointerDown: dialogs.handlePointerDown,
      handleEscapeKey: dialogs.handleEscapeKey,
      cancelAlignmentRaf() {
        if (alignRafId !== null) {
          cancelAnimationFrame(alignRafId);
          alignRafId = null;
        }
      },
      teardown() {
        tornDown = true;
        cancelNavFallbackTimer();
        if (alignRafId !== null) {
          cancelAnimationFrame(alignRafId);
          alignRafId = null;
        }
        dialogs.teardown();
        if (sectionEl) sectionEl.remove();
        if (convHeadingEl) convHeadingEl.remove();
      }
    };
  }

  globalRoot.GeminiFoldersUI = {
    createFoldersUI
  };
})();
