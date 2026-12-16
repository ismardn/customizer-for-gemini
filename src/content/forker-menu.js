(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiForkerMenu) return;

  function createForkerMenuController({ utils, fUtils, getSettings, callbacks }) {
    const { showToast, sleep, waitForCondition } = utils;
    const isConversationRowPinned =
      utils && typeof utils.isConversationRowPinned === 'function'
        ? utils.isConversationRowPinned
        : () => false;
    const {
      getCurrentConversationId,
      getOverlayRoot,
      findConversationSidebarItem,
      getConversationTitleFromItem,
      findMoreMenuControl,
      findResponseCopyButton,
      findResponseRetryControl,
      findRetryMenuItem,
      writeTextToClipboardFallback
    } = fUtils;

    let lastRightClicked = null;
    let lastRightClickedConv = null;
    let contextMenuEl = null;
    let isContextMenuOpen = false;
    let convContextMenuEl = null;
    let isConvContextMenuOpen = false;

    function positionFloatingMenu(menu, clientX, clientY) {
      if (utils && typeof utils.positionFloatingMenu === 'function') {
        utils.positionFloatingMenu(menu, clientX, clientY);
        return;
      }
      menu.classList.remove('visible');
      menu.style.left = `${clientX}px`;
      menu.style.top = `${clientY}px`;
      menu.style.display = 'block';
      requestAnimationFrame(() => {
        menu.classList.add('visible');
      });
    }

    function notifyCloseOtherMenus() {
      if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
        window.dispatchEvent(
          new CustomEvent('gem-close-context-menus', { detail: { source: 'forker' } })
        );
      }
    }

    function hideContextMenu() {
      isContextMenuOpen = false;
      if (contextMenuEl) {
        contextMenuEl.classList.remove('visible');
        contextMenuEl.style.display = 'none';
      }
    }

    function hideConvContextMenu() {
      isConvContextMenuOpen = false;
      if (convContextMenuEl) {
        convContextMenuEl.classList.remove('visible');
        convContextMenuEl.style.display = 'none';
      }
    }

    function resolveTargetModelResponse() {
      if (lastRightClicked && Date.now() - lastRightClicked.timestamp <= 60000) {
        const ref = lastRightClicked.modelResponseRef;
        const el = ref && typeof ref.deref === 'function' ? ref.deref() : ref;
        if (el && el.isConnected) return el;

        if (lastRightClicked.turnId) {
          const turnEl = document.getElementById(lastRightClicked.turnId);
          const recovered = turnEl?.querySelector('model-response, [data-test-id="model-response"]');
          if (recovered) return recovered;
        }
      }
      return null;
    }

    async function triggerCopySelection(selectedText) {
      if (!selectedText || !selectedText.trim()) return;
      const ok = await writeTextToClipboardFallback(selectedText);
      if (ok) {
        showToast('Copied selection', { variant: 'success', duration: 1600 });
      } else {
        showToast('Failed to copy selection.', { variant: 'error' });
      }
    }

    function triggerCopyResponse() {
      if (!getSettings().quickForkEnabled) return;
      const modelResponse = resolveTargetModelResponse();
      if (!modelResponse) {
        showToast('Right-click directly on a Gemini response to copy.', { variant: 'error' });
        return;
      }

      const nativeCopyBtn = findResponseCopyButton(modelResponse);
      if (
        nativeCopyBtn &&
        !nativeCopyBtn.disabled &&
        nativeCopyBtn.getAttribute('aria-disabled') !== 'true'
      ) {
        nativeCopyBtn.click();
        return;
      }

      const contentEl =
        modelResponse.querySelector('[data-model-response-turn-id]') ||
        modelResponse.querySelector('.markdown') ||
        modelResponse.querySelector('message-content') ||
        modelResponse.querySelector('.response-container-content');
      const text = (contentEl?.innerText || '').trim();
      const html = contentEl?.innerHTML || null;

      if (!text) {
        showToast('Nothing to copy from this response yet.', { variant: 'error' });
        return;
      }

      writeTextToClipboardFallback(text, html).then((ok) => {
        if (ok) {
          showToast('Copied response', { variant: 'success', duration: 1600 });
        } else {
          showToast('Failed to copy response.', { variant: 'error' });
        }
      });
    }

    async function triggerRetryResponse() {
      if (!getSettings().quickForkEnabled) return;
      if (callbacks.isBusy()) return;

      const modelResponse = resolveTargetModelResponse();
      if (!modelResponse) {
        showToast('Right-click directly on a Gemini response to retry.', { variant: 'error' });
        return;
      }

      callbacks.setBusy(true);
      document.documentElement.classList.add('gem-fork-hide-overlays');

      try {
        const retryControl = findResponseRetryControl(modelResponse);

        if (retryControl) {
          const { host: retryHost, button: retryBtn } = retryControl;
          if (retryBtn.disabled || retryBtn.getAttribute('aria-disabled') === 'true') {
            showToast('Retry is not available on this response right now.', { variant: 'error' });
            return;
          }

          const controlledMenuId =
            retryHost.getAttribute('aria-controls') ||
            retryBtn.getAttribute('aria-controls') ||
            retryBtn.closest('[aria-controls]')?.getAttribute('aria-controls') ||
            null;
          const hasMenuPopup =
            retryHost.getAttribute('aria-haspopup') === 'menu' ||
            retryHost.getAttribute('aria-haspopup') === 'true' ||
            retryBtn.getAttribute('aria-haspopup') === 'menu' ||
            retryBtn.getAttribute('aria-haspopup') === 'true' ||
            Boolean(controlledMenuId) ||
            retryHost.classList.contains('mat-mdc-menu-trigger') ||
            retryBtn.classList.contains('mat-mdc-menu-trigger') ||
            Boolean(retryHost.querySelector('gem-menu'));

          const wasExpanded =
            retryHost.getAttribute('aria-expanded') === 'true' ||
            retryBtn.getAttribute('aria-expanded') === 'true';

          if (!wasExpanded) {
            retryBtn.click();
          }

          const retryMenuItem = await waitForCondition(
            () => findRetryMenuItem(controlledMenuId, modelResponse),
            hasMenuPopup ? 2000 : 320,
            35,
            {
              root: getOverlayRoot(),
              attributes: true,
              attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
            }
          );

          if (retryMenuItem) {
            const clickTarget =
              retryMenuItem.querySelector('gem-menu-item-content') || retryMenuItem;
            clickTarget.click();
            showToast('Retrying response…', { variant: 'info', duration: 1800 });
            await sleep(80);
            return;
          }

          if (hasMenuPopup) {
            if (
              retryHost.getAttribute('aria-expanded') === 'true' ||
              retryBtn.getAttribute('aria-expanded') === 'true'
            ) {
              retryBtn.click();
            } else {
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            }
            showToast('Retry option not found in menu.', { variant: 'error' });
            return;
          }

          showToast('Retrying response…', { variant: 'info', duration: 1800 });
          await sleep(60);
          return;
        }

        const moreControl = findMoreMenuControl(modelResponse);
        if (!moreControl) {
          showToast('Retry is not available on this response.', { variant: 'error' });
          return;
        }

        const { host: moreMenuHost, button: moreMenuBtn } = moreControl;
        const controlledMenuId = moreMenuHost.getAttribute('aria-controls');
        if (moreMenuHost.getAttribute('aria-expanded') !== 'true') {
          moreMenuBtn.click();
        }

        const retryMenuItem = await waitForCondition(
          () => findRetryMenuItem(controlledMenuId, modelResponse),
          1200,
          35,
          {
            root: getOverlayRoot(),
            attributes: true,
            attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
          }
        );

        if (!retryMenuItem) {
          if (moreMenuHost.getAttribute('aria-expanded') === 'true') {
            moreMenuBtn.click();
          } else {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          }
          showToast('Retry is not available for this response.', { variant: 'error' });
          return;
        }

        const clickTarget = retryMenuItem.querySelector('gem-menu-item-content') || retryMenuItem;
        clickTarget.click();
        showToast('Retrying response…', { variant: 'info', duration: 1800 });
        await sleep(80);
      } catch (err) {
        console.error('[Customizer for Gemini] Quick retry failed:', err);
        showToast('Failed to retry response.', { variant: 'error' });
      } finally {
        document.documentElement.classList.remove('gem-fork-hide-overlays');
        callbacks.setBusy(false);
      }
    }

    function ensureContextMenuDom() {
      if (contextMenuEl && contextMenuEl.isConnected) return contextMenuEl;

      const existing = document.getElementById('gem-fork-context-menu');
      if (existing) existing.remove();

      contextMenuEl = document.createElement('div');
      contextMenuEl.id = 'gem-fork-context-menu';
      contextMenuEl.setAttribute('role', 'menu');
      contextMenuEl.setAttribute('aria-label', 'Gemini response actions');
      contextMenuEl.innerHTML = `
        <button type="button" class="gem-fork-ctx-item" id="gem-ctx-copy-selection-action" role="menuitem" style="display:none;">
          <svg class="gem-fork-ctx-icon gem-ctx-icon-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"></path>
            <rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect>
          </svg>
          <span>Copy selection</span>
        </button>
        <button type="button" class="gem-fork-ctx-item" id="gem-ctx-copy-action" role="menuitem">
          <svg class="gem-fork-ctx-icon gem-ctx-icon-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
          </svg>
          <span id="gem-ctx-copy-label">Copy</span>
        </button>
        <button type="button" class="gem-fork-ctx-item" id="gem-ctx-retry-action" role="menuitem">
          <svg class="gem-fork-ctx-icon gem-ctx-icon-retry" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 2v6h-6"></path>
            <path d="M21 13a9 9 0 1 1-3-6.7L21 8"></path>
          </svg>
          <span>Retry</span>
        </button>
        <div class="gem-fork-ctx-divider" role="separator"></div>
        <button type="button" class="gem-fork-ctx-item" id="gem-fork-ctx-action" role="menuitem">
          <svg class="gem-fork-ctx-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="6" cy="6" r="3"></circle>
            <circle cx="18" cy="6" r="3"></circle>
            <circle cx="12" cy="18" r="3"></circle>
            <path d="M6 9v1a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V9"></path>
            <line x1="12" y1="14" x2="12" y2="15"></line>
          </svg>
          <span>Fork from this response</span>
        </button>
      `;

      document.body.appendChild(contextMenuEl);

      contextMenuEl.querySelector('#gem-ctx-copy-selection-action').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const textToCopy = lastRightClicked?.selectedText || '';
        hideContextMenu();
        triggerCopySelection(textToCopy);
      });

      contextMenuEl.querySelector('#gem-ctx-copy-action').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideContextMenu();
        triggerCopyResponse();
      });

      contextMenuEl.querySelector('#gem-ctx-retry-action').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideContextMenu();
        triggerRetryResponse();
      });

      contextMenuEl.querySelector('#gem-fork-ctx-action').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideContextMenu();
        callbacks.onTriggerQuickFork();
      });

      contextMenuEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      return contextMenuEl;
    }

    function showContextMenu(clientX, clientY) {
      hideConvContextMenu();
      notifyCloseOtherMenus();
      const menu = ensureContextMenuDom();
      const copySelBtn = menu.querySelector('#gem-ctx-copy-selection-action');
      const copyLabel = menu.querySelector('#gem-ctx-copy-label');
      const hasSelection = Boolean(lastRightClicked?.selectedText);

      if (copySelBtn) copySelBtn.style.display = hasSelection ? 'flex' : 'none';
      if (copyLabel) copyLabel.textContent = hasSelection ? 'Copy response' : 'Copy';

      positionFloatingMenu(menu, clientX, clientY);
      isContextMenuOpen = true;
    }

    function findConversationTarget(target) {
      if (!target || typeof target.closest !== 'function') return null;

      const folderItem = target.closest('#gem-folders-section .gem-folder-item');
      if (folderItem) {
        const convId = folderItem.dataset.convId || '';
        if (!convId) return null;
        const title =
          folderItem.dataset.convTitle ||
          folderItem.querySelector('.gem-folder-item-title')?.textContent?.trim() ||
          '';
        const liveRow = findConversationSidebarItem(convId);
        const isPinned = liveRow
          ? Boolean(isConversationRowPinned(liveRow))
          : folderItem.dataset.gemPinned === 'true' || folderItem.classList.contains('is-pinned');
        return { convId, title, isFolderItem: true, isPinned };
      }

      const nativeRow = target.closest(
        'conversations-list gem-nav-list-item, conversations-list [data-test-id="conversation"], [data-test-id="conversation"]'
      );
      if (nativeRow) {
        let convId = '';
        const rawDataId =
          nativeRow.getAttribute('data-conversation-id') ||
          nativeRow.querySelector?.('[data-conversation-id]')?.getAttribute?.('data-conversation-id') ||
          '';
        if (rawDataId) convId = rawDataId.replace(/^c_/, '');
        if (!convId) {
          const link = nativeRow.matches('a[href]')
            ? nativeRow
            : nativeRow.querySelector('a[href]');
          const href = link?.getAttribute('href') || '';
          if (href) {
            try {
              const url = new URL(href, window.location.origin);
              convId = getCurrentConversationId(url.pathname) || '';
            } catch (_) {
              convId = getCurrentConversationId(href) || '';
            }
          }
        }
        if (!convId) return null;
        return {
          convId,
          title: getConversationTitleFromItem(nativeRow),
          isFolderItem: false,
          isPinned: Boolean(isConversationRowPinned(nativeRow))
        };
      }

      return null;
    }

    function ensureConvContextMenuDom() {
      if (convContextMenuEl && convContextMenuEl.isConnected) return convContextMenuEl;

      const existing = document.getElementById('gem-conv-context-menu');
      if (existing) existing.remove();

      convContextMenuEl = document.createElement('div');
      convContextMenuEl.id = 'gem-conv-context-menu';
      convContextMenuEl.setAttribute('role', 'menu');
      convContextMenuEl.setAttribute('aria-label', 'Conversation actions');
      convContextMenuEl.innerHTML = `
        <button type="button" class="gem-fork-ctx-item" id="gem-conv-ctx-rename" role="menuitem">
          <svg class="gem-fork-ctx-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 20h9"></path>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"></path>
          </svg>
          <span>Rename</span>
        </button>
        <button type="button" class="gem-fork-ctx-item" id="gem-conv-ctx-unpin" role="menuitem" style="display:none;">
          <svg class="gem-fork-ctx-icon gem-ctx-icon-unpin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="2" y1="2" x2="22" y2="22"></line>
            <line x1="12" y1="17" x2="12" y2="22"></line>
            <path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h12"></path>
            <path d="M15 9.34V6h1a2 2 0 0 0 0-4H7.89"></path>
          </svg>
          <span>Unpin</span>
        </button>
        <div class="gem-fork-ctx-divider" role="separator"></div>
        <button type="button" class="gem-fork-ctx-item gem-ctx-item-danger" id="gem-conv-ctx-delete" role="menuitem">
          <svg class="gem-fork-ctx-icon gem-ctx-icon-delete" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
            <path d="M10 11v6"></path>
            <path d="M14 11v6"></path>
            <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
          </svg>
          <span>Delete</span>
        </button>
      `;

      document.body.appendChild(convContextMenuEl);

      convContextMenuEl.querySelector('#gem-conv-ctx-rename').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const conv = lastRightClickedConv;
        hideConvContextMenu();
        if (!conv || !conv.convId) return;
        const liveItem = findConversationSidebarItem(conv.convId);
        const currentTitle = (liveItem && getConversationTitleFromItem(liveItem)) || conv.title || '';
        callbacks.onOpenRenameModal({
          convId: conv.convId,
          currentTitle,
          sourceTitle: '',
          mode: 'rename'
        });
      });

      convContextMenuEl.querySelector('#gem-conv-ctx-unpin').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const conv = lastRightClickedConv;
        hideConvContextMenu();
        if (!conv || !conv.convId) return;
        if (typeof callbacks.onTriggerUnpinConversation === 'function') {
          callbacks.onTriggerUnpinConversation(conv);
        }
      });

      convContextMenuEl.querySelector('#gem-conv-ctx-delete').addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const conv = lastRightClickedConv;
        hideConvContextMenu();
        if (!conv || !conv.convId) return;
        callbacks.onTriggerDeleteConversation(conv);
      });

      convContextMenuEl.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      return convContextMenuEl;
    }

    function showConvContextMenu(clientX, clientY) {
      hideContextMenu();
      notifyCloseOtherMenus();
      const menu = ensureConvContextMenuDom();
      const unpinBtn = menu.querySelector('#gem-conv-ctx-unpin');
      if (unpinBtn) {
        unpinBtn.style.display = lastRightClickedConv?.isPinned ? 'flex' : 'none';
      }
      positionFloatingMenu(menu, clientX, clientY);
      isConvContextMenuOpen = true;
    }

    function onContextMenu(e) {
      if (e.shiftKey) {
        hideContextMenu();
        hideConvContextMenu();
        return;
      }

      const settings = getSettings();

      if (!e.target?.closest?.('input, textarea')) {
        const convTarget = findConversationTarget(e.target);
        if (convTarget) {
          const allowConvMenu = convTarget.isFolderItem
            ? settings.foldersEnabled
            : settings.quickForkEnabled;
          if (allowConvMenu) {
            e.preventDefault();
            e.stopPropagation();
            lastRightClicked = null;
            lastRightClickedConv = convTarget;
            showConvContextMenu(e.clientX, e.clientY);
            return;
          }
        }
      }

      lastRightClickedConv = null;
      hideConvContextMenu();

      if (!settings.quickForkEnabled) {
        lastRightClicked = null;
        hideContextMenu();
        return;
      }

      if (e.target?.closest?.('a[href], img, video, audio, input, textarea')) {
        hideContextMenu();
        return;
      }

      const modelResponse =
        e.target?.closest?.('model-response, [data-test-id="model-response"]') || null;
      if (modelResponse) {
        e.preventDefault();
        e.stopPropagation();
        const turnContainer =
          modelResponse.closest('.conversation-container, [data-testid="latest-turn-exchange"]') ||
          modelResponse.parentElement?.closest?.('[id]');
        let selectedText = '';
        try {
          const selection = window.getSelection();
          if (selection && !selection.isCollapsed) {
            const rawSel = selection.toString();
            if (
              rawSel.trim() &&
              selection.anchorNode &&
              modelResponse.contains(selection.anchorNode)
            ) {
              selectedText = rawSel;
            }
          }
        } catch (_) {}

        lastRightClicked = {
          modelResponseRef:
            typeof WeakRef === 'function' ? new WeakRef(modelResponse) : modelResponse,
          turnId: turnContainer?.id || null,
          selectedText,
          timestamp: Date.now()
        };
        showContextMenu(e.clientX, e.clientY);
      } else {
        lastRightClicked = null;
        hideContextMenu();
      }
    }

    function onDocumentPointerDown(e) {
      if (isContextMenuOpen && (!contextMenuEl || !contextMenuEl.contains(e.target))) {
        hideContextMenu();
      }
      if (isConvContextMenuOpen && (!convContextMenuEl || !convContextMenuEl.contains(e.target))) {
        hideConvContextMenu();
      }
    }

    function onDismissAll() {
      if (isContextMenuOpen) hideContextMenu();
      if (isConvContextMenuOpen) hideConvContextMenu();
    }

    function onExternalCloseMenus(e) {
      if (e?.detail?.source === 'forker') return;
      if (isContextMenuOpen) hideContextMenu();
      if (isConvContextMenuOpen) hideConvContextMenu();
    }

    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('scroll', onDismissAll, { capture: true, passive: true });
    window.addEventListener('blur', onDismissAll);
    window.addEventListener('resize', onDismissAll);
    window.addEventListener('gem-close-context-menus', onExternalCloseMenus);

    return {
      resolveTargetModelResponse,
      hideContextMenu,
      hideConvContextMenu,
      isAnyMenuOpen: () => isContextMenuOpen || isConvContextMenuOpen,
      resetTargets() {
        lastRightClicked = null;
        lastRightClickedConv = null;
      },
      destroy() {
        lastRightClicked = null;
        lastRightClickedConv = null;
        document.removeEventListener('contextmenu', onContextMenu, true);
        document.removeEventListener('pointerdown', onDocumentPointerDown, true);
        document.removeEventListener('scroll', onDismissAll, true);
        window.removeEventListener('blur', onDismissAll);
        window.removeEventListener('resize', onDismissAll);
        window.removeEventListener('gem-close-context-menus', onExternalCloseMenus);
        hideContextMenu();
        hideConvContextMenu();
        if (contextMenuEl) contextMenuEl.remove();
        if (convContextMenuEl) convContextMenuEl.remove();
      }
    };
  }

  globalRoot.GeminiForkerMenu = {
    createForkerMenuController
  };
})();
