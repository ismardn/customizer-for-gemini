(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiFoldersDialogs) return;

  function createFoldersDialogs({ FOLDER_COLORS, T, store, ICONS, createSvg, isTornDown }) {
    let pickerEl = null;
    let pickerConv = null;
    let folderCtxMenuEl = null;
    let folderCtxFolderId = null;
    let modalState = null;
    let deleteModalFolderId = null;
    let modalFocusTimerId = null;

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
      backdrop.setAttribute('data-gem-ext-dialog', 'true');
      backdrop.innerHTML = `
        <div id="gem-folder-modal" data-gem-ext-dialog="true" role="dialog" aria-modal="true" aria-labelledby="gem-folder-modal-title">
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
        if (isTornDown()) return;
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
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('gem-close-context-menus', { detail: { source: 'folders' } })
        );
      }

      const menu = ensureFolderContextMenu();
      folderCtxFolderId = folderId;

      const utils = globalRoot.GeminiCustomizerUtils;
      if (utils && typeof utils.positionFloatingMenu === 'function') {
        utils.positionFloatingMenu(menu, clientX, clientY);
      } else {
        menu.classList.remove('visible');
        menu.style.left = `${clientX}px`;
        menu.style.top = `${clientY}px`;
        menu.style.display = 'block';
        requestAnimationFrame(() => {
          menu.classList.add('visible');
        });
      }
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
      backdrop.setAttribute('data-gem-ext-dialog', 'true');
      backdrop.innerHTML = `
        <div id="gem-folder-delete-modal" data-gem-ext-dialog="true" role="dialog" aria-modal="true" aria-labelledby="gem-folder-delete-title">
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
        if (!isTornDown()) confirmBtn?.focus();
      }, 30);
    }

    function handlePointerDown(target) {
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
    }

    function handleEscapeKey() {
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
    }

    function onExternalCloseMenus(e) {
      if (e?.detail?.source === 'folders') return;
      hideFolderPicker();
      hideFolderContextMenu();
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('gem-close-context-menus', onExternalCloseMenus);
    }

    function teardown() {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('gem-close-context-menus', onExternalCloseMenus);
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
      document.getElementById('gem-folder-modal-backdrop')?.remove();
      document.getElementById('gem-folder-delete-backdrop')?.remove();
    }

    return {
      openFolderPicker,
      hideFolderPicker,
      openFolderModal,
      closeFolderModal,
      showFolderContextMenu,
      hideFolderContextMenu,
      openDeleteModal,
      closeDeleteModal,
      handlePointerDown,
      handleEscapeKey,
      teardown
    };
  }

  globalRoot.GeminiFoldersDialogs = {
    createFoldersDialogs
  };
})();
