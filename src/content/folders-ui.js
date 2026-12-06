(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiFoldersUI) return;

  function createFoldersUI({ common, utils, T, store, getFoldersEnabled, parseConversationFromPath, findNativeConversationRow }) {
    const { FOLDER_COLORS, buildGeminiBookmarkUrl } = common;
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
      check: '<polyline points="20 6 9 17 4 12"></polyline>'
    };

    let sectionEl = null;
    let convHeadingEl = null;
    let pickerEl = null;
    let pickerConv = null;
    let folderCtxMenuEl = null;
    let folderCtxFolderId = null;
    let modalState = null;
    let deleteModalFolderId = null;
    let draggingFolderId = null;
    let draggingConv = null;
    let alignRafId = null;
    let lastAlignKey = '';
    let modalFocusTimerId = null;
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
          let rowRect = null;
          const candidates = convList.querySelectorAll(
            'gem-nav-list-item:not([data-gem-filed="true"]) a[href], gem-nav-list-item:not([data-gem-filed="true"]), [data-test-id="conversation"]:not([data-gem-filed="true"])'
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

    function navigateToConversation(item, event) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
        return;
      }
      const nativeRow = findNativeConversationRow(item.id);
      const nativeLink = nativeRow?.matches('a[href]')
        ? nativeRow
        : nativeRow?.querySelector('a[href]');
      if (nativeLink) {
        event.preventDefault();
        nativeLink.click();
      }
    }

    function clearAllDragIndicators() {
      if (!sectionEl) return;
      sectionEl
        .querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-target')
        .forEach((el) => el.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-target'));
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
        openFolderModal({ mode: 'create' });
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

    // --- Folder Picker Popover ---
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

      const folderOrder = store.getFolderOrder();
      const foldersById = store.getFoldersById();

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
            await store.removeConversationFromFolder(folder.id, conv.id);
          } else {
            await store.addConversationToFolder(folder.id, conv);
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
          const created = await store.createFolder(name, state.color);
          if (created && state.autoAddConv) {
            await store.addConversationToFolder(created.id, state.autoAddConv);
          }
        } else if (state.mode === 'edit' && state.folderId) {
          await store.updateFolderMeta(state.folderId, { name, color: state.color });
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

      const initialColor = folder
        ? folder.color
        : FOLDER_COLORS[store.getFolderOrder().length % FOLDER_COLORS.length];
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
      if (modalFocusTimerId) clearTimeout(modalFocusTimerId);
      modalFocusTimerId = setTimeout(() => {
        modalFocusTimerId = null;
        if (tornDown) return;
        input.focus();
        input.select();
      }, 30);
    }

    // --- Folder Right-Click Context Menu ---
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

      folderCtxMenuEl.querySelector('#gem-folder-ctx-rename').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const fid = folderCtxFolderId;
        hideFolderContextMenu();
        const folder = fid ? store.getFoldersById().get(fid) : null;
        if (folder) openFolderModal({ mode: 'edit', folder });
      });

      folderCtxMenuEl.querySelector('#gem-folder-ctx-delete').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const fid = folderCtxFolderId;
        hideFolderContextMenu();
        const folder = fid ? store.getFoldersById().get(fid) : null;
        if (folder) openDeleteModal(folder);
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
        if (fid) await store.deleteFolder(fid);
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
      if (modalFocusTimerId) clearTimeout(modalFocusTimerId);
      modalFocusTimerId = setTimeout(() => {
        modalFocusTimerId = null;
        if (!tornDown) confirmBtn?.focus();
      }, 30);
    }

    return {
      DRAG_MIME,
      ICONS,
      createSvg,
      findSidebarMountTarget,
      scheduleFoldersHorizontalAlignment,
      resetAlignmentCache: () => {
        lastAlignKey = '';
      },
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
      openFolderPicker,
      hideFolderPicker,
      hideFolderContextMenu,
      closeFolderModal,
      closeDeleteModal,
      handlePointerDown(target) {
        if (pickerEl && pickerEl.style.display === 'block') {
          if (!pickerEl.contains(target) && !target?.closest?.('.gem-recents-folder-btn')) {
            hideFolderPicker();
          }
        }
        if (folderCtxMenuEl && folderCtxMenuEl.style.display === 'block') {
          if (!folderCtxMenuEl.contains(target)) {
            hideFolderContextMenu();
          }
        }
      },
      handleEscapeKey() {
        const handled =
          (pickerEl && pickerEl.style.display === 'block') ||
          (folderCtxMenuEl && folderCtxMenuEl.style.display === 'block') ||
          Boolean(modalState) ||
          Boolean(deleteModalFolderId);
        if (!handled) return false;
        hideFolderPicker();
        hideFolderContextMenu();
        if (modalState) closeFolderModal();
        if (deleteModalFolderId) closeDeleteModal();
        return true;
      },
      cancelAlignmentRaf() {
        if (alignRafId !== null) {
          cancelAnimationFrame(alignRafId);
          alignRafId = null;
        }
      },
      teardown() {
        tornDown = true;
        if (alignRafId !== null) {
          cancelAnimationFrame(alignRafId);
          alignRafId = null;
        }
        if (modalFocusTimerId) {
          clearTimeout(modalFocusTimerId);
          modalFocusTimerId = null;
        }
        hideFolderPicker();
        hideFolderContextMenu();
        closeFolderModal();
        closeDeleteModal();
        if (pickerEl) pickerEl.remove();
        if (folderCtxMenuEl) folderCtxMenuEl.remove();
        if (sectionEl) sectionEl.remove();
        if (convHeadingEl) convHeadingEl.remove();
        document.getElementById('gem-folder-modal-backdrop')?.remove();
        document.getElementById('gem-folder-delete-backdrop')?.remove();
      }
    };
  }

  globalRoot.GeminiFoldersUI = {
    createFoldersUI
  };
})();
