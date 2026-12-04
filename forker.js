(() => {
  'use strict';

  if (window.self !== window.top) return;
  const FORKER_VERSION = 10;
  if (window.__gemForkerVersion >= FORKER_VERSION) return;
  if (typeof window.__gemForkerTeardown === 'function') {
    try {
      window.__gemForkerTeardown();
    } catch (_) {}
  }
  window.__gemForkerVersion = FORKER_VERSION;
  window.__gemForkerLoaded = true;

  const settingsLib = window.GeminiCustomizerSettings;
  const utils = window.GeminiCustomizerUtils;
  const STORAGE_KEY = settingsLib ? settingsLib.STORAGE_KEY : 'customizerSettings';
  const PENDING_FORK_KEY = 'pendingForkRename';
  const PENDING_FORK_TTL_MS = 30000;
  const WATCH_TIMEOUT_MS = 25000;

  let forkSettings = {
    quickForkEnabled: true,
    autoRenameModal: true,
    hideResponseActions: false,
    foldersEnabled: true
  };

  let lastRightClicked = null;
  let isForkingInProgress = false;
  let activeWatchCleanup = null;
  let activeWatchPendingId = null;
  let activeDeleteCleanup = null;
  let unsubscribeSpaNav = null;
  let focusTimerId = null;
  let toastHideTimerId = null;
  let tornDown = false;
  const handledForkIds = new Set();

  let contextMenuEl = null;
  let isContextMenuOpen = false;

  let convContextMenuEl = null;
  let isConvContextMenuOpen = false;
  let lastRightClickedConv = null;

  let renameModalState = null;

  // Ephemeral session storage for 30s fork handoffs (avoids leaving conversation titles on disk)
  function getPendingForkStorage() {
    return chrome.storage && chrome.storage.session ? chrome.storage.session : chrome.storage.local;
  }

  function getOverlayRoot() {
    return document.querySelector('.cdk-overlay-container') || document.body;
  }

  function getSidebarRoot() {
    return (
      document.querySelector('bard-sidenav') ||
      document.querySelector('.sidenav-with-history-container') ||
      document.body
    );
  }

  // --- Helpers ---
  const log = utils ? utils.log : () => {};
  const sleep = utils ? utils.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
  const onSpaNavigate = utils ? utils.onSpaNavigate : () => () => {};
  const isSidebarOpen = utils ? utils.isNavigationSidebarOpen : () => false;
  const showToast = utils ? utils.showToast : () => {};
  const hideToast = utils ? utils.hideToast : () => {};
  const waitForCondition = utils
    ? utils.waitForCondition
    : (predicate, timeoutMs = 2500, pollIntervalMs = 45) =>
        new Promise((resolve) => {
          const started = Date.now();
          const id = setInterval(() => {
            const val = predicate();
            if (val || Date.now() - started >= timeoutMs) {
              clearInterval(id);
              resolve(val || null);
            }
          }, pollIntervalMs);
        });

  function getCurrentConversationId(pathname = window.location.pathname) {
    const appMatch = pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
    if (appMatch) return appMatch[1];
    const gemMatch = pathname.match(/\/gem\/[^/]+\/([a-zA-Z0-9_-]+)/);
    if (gemMatch) return gemMatch[1];
    return null;
  }

  function escapeCssIdent(str) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(str);
    }
    return String(str).replace(/([^\w-])/g, '\\$1');
  }

  function findConversationSidebarItem(convId, { allowActiveFallback = false } = {}) {
    if (convId) {
      const safeId = escapeCssIdent(convId);
      const byDataId = document.querySelector(
        `gem-nav-list-item[data-conversation-id="c_${safeId}"], ` +
        `gem-nav-list-item[data-conversation-id="${safeId}"]`
      );
      if (byDataId) return byDataId;

      const byHref = document.querySelector(`conversations-list a[href*="/${safeId}"]`);
      if (byHref) {
        return byHref.closest('gem-nav-list-item') || byHref.closest('[data-test-id="conversation"]');
      }

      if (!allowActiveFallback || getCurrentConversationId() !== convId) {
        return null;
      }
    }

    const activeLink = document.querySelector(
      'conversations-list a.is-active, conversations-list a[aria-current="page"]'
    );
    return (
      activeLink?.closest('gem-nav-list-item') ||
      activeLink?.closest('[data-test-id="conversation"]') ||
      null
    );
  }

  function getConversationTitleFromItem(item) {
    if (!item) return '';
    const titleEl = item.querySelector('.title-text');
    if (titleEl && titleEl.textContent) {
      const text = titleEl.textContent.trim();
      if (text) return text;
    }
    const link = item.querySelector('a[aria-label]');
    if (link) {
      return (link.getAttribute('aria-label') || '').trim();
    }
    return '';
  }

  function getActiveConversationTitle() {
    const item = findConversationSidebarItem(getCurrentConversationId(), { allowActiveFallback: true });
    return getConversationTitleFromItem(item);
  }

  function stripBranchPrefixes(title) {
    if (!title) return '';
    return title.replace(/^(?:(?:branche|branch)\s*[•:\-–—]\s*)+/i, '').trim();
  }

  // --- Settings ---
  function applySettings(raw) {
    const merged = settingsLib && typeof settingsLib.mergeSettings === 'function'
      ? settingsLib.mergeSettings(raw)
      : null;
    if (merged && typeof merged === 'object') {
      forkSettings.quickForkEnabled = merged.modules?.quickForkEnabled !== false;
      forkSettings.autoRenameModal = merged.fork?.autoRenameModal !== false;
      forkSettings.hideResponseActions = Boolean(merged.fork?.hideResponseActions);
      forkSettings.foldersEnabled = merged.modules?.foldersEnabled !== false;
    } else if (raw && typeof raw === 'object') {
      forkSettings.quickForkEnabled = raw.modules?.quickForkEnabled !== false;
      forkSettings.autoRenameModal = raw.fork?.autoRenameModal !== false;
      forkSettings.hideResponseActions = Boolean(raw.fork?.hideResponseActions);
      forkSettings.foldersEnabled = raw.modules?.foldersEnabled !== false;
    }

    if (document.documentElement) {
      document.documentElement.setAttribute(
        'data-gem-hide-response-actions',
        forkSettings.quickForkEnabled && forkSettings.hideResponseActions ? 'true' : 'false'
      );
    }

    if (!forkSettings.quickForkEnabled) {
      lastRightClicked = null;
      hideContextMenu();
    }
  }

  // --- Custom Minimal Right-Click Menu ---
  function findModelResponseFromTarget(target) {
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest('model-response');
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

    const copySelectionBtn = contextMenuEl.querySelector('#gem-ctx-copy-selection-action');
    copySelectionBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const textToCopy = lastRightClicked?.selectedText || '';
      hideContextMenu();
      triggerCopySelection(textToCopy);
    });

    const copyBtn = contextMenuEl.querySelector('#gem-ctx-copy-action');
    copyBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideContextMenu();
      triggerCopyResponse();
    });

    const retryBtn = contextMenuEl.querySelector('#gem-ctx-retry-action');
    retryBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideContextMenu();
      triggerRetryResponse();
    });

    const actionBtn = contextMenuEl.querySelector('#gem-fork-ctx-action');
    actionBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideContextMenu();
      triggerQuickFork();
    });

    contextMenuEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    return contextMenuEl;
  }

  function positionFloatingMenu(menu, clientX, clientY) {
    menu.classList.remove('visible');
    menu.style.left = `${clientX}px`;
    menu.style.top = `${clientY}px`;
    menu.style.display = 'block';

    const rect = menu.getBoundingClientRect();
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    const left = Math.min(Math.max(margin, clientX), maxLeft);
    const top = Math.min(Math.max(margin, clientY), maxTop);

    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;

    requestAnimationFrame(() => {
      menu.classList.add('visible');
    });
  }

  function showContextMenu(clientX, clientY) {
    hideConvContextMenu();
    const folderCtx = document.getElementById('gem-folder-context-menu');
    if (folderCtx) {
      folderCtx.classList.remove('visible');
      folderCtx.style.display = 'none';
    }
    const menu = ensureContextMenuDom();
    const copySelBtn = menu.querySelector('#gem-ctx-copy-selection-action');
    const copyLabel = menu.querySelector('#gem-ctx-copy-label');
    const hasSelection = Boolean(lastRightClicked?.selectedText);

    if (copySelBtn) {
      copySelBtn.style.display = hasSelection ? 'flex' : 'none';
    }
    if (copyLabel) {
      copyLabel.textContent = hasSelection ? 'Copy response' : 'Copy';
    }

    positionFloatingMenu(menu, clientX, clientY);
    isContextMenuOpen = true;
  }

  function hideContextMenu() {
    isContextMenuOpen = false;
    if (contextMenuEl) {
      contextMenuEl.classList.remove('visible');
      contextMenuEl.style.display = 'none';
    }
  }

  // --- Custom Right-Click Menu for Conversations (Folders & Native List) ---
  function findConversationTarget(target) {
    if (!target || typeof target.closest !== 'function') return null;

    // 1) Conversation inside custom Folders section
    const folderItem = target.closest('#gem-folders-section .gem-folder-item');
    if (folderItem) {
      const convId = folderItem.dataset.convId || '';
      if (!convId) return null;
      const title =
        folderItem.dataset.convTitle ||
        folderItem.querySelector('.gem-folder-item-title')?.textContent?.trim() ||
        '';
      return {
        convId,
        title,
        isFolderItem: true
      };
    }

    // 2) Native conversation row in Gemini's sidebar conversations-list
    const nativeRow = target.closest(
      'conversations-list gem-nav-list-item, conversations-list [data-test-id="conversation"]'
    );
    if (nativeRow) {
      let convId = '';
      const rawDataId = nativeRow.getAttribute('data-conversation-id') || '';
      if (rawDataId) {
        convId = rawDataId.replace(/^c_/, '');
      }
      if (!convId) {
        const link = nativeRow.matches('a[href]') ? nativeRow : nativeRow.querySelector('a[href]');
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
      const title = getConversationTitleFromItem(nativeRow);
      return {
        convId,
        title,
        isFolderItem: false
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

    const renameBtn = convContextMenuEl.querySelector('#gem-conv-ctx-rename');
    renameBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const conv = lastRightClickedConv;
      hideConvContextMenu();
      if (!conv || !conv.convId) return;
      const liveItem = findConversationSidebarItem(conv.convId);
      const currentTitle = (liveItem && getConversationTitleFromItem(liveItem)) || conv.title || '';
      openRenameModal({
        convId: conv.convId,
        currentTitle,
        sourceTitle: '',
        mode: 'rename'
      });
    });

    const deleteBtn = convContextMenuEl.querySelector('#gem-conv-ctx-delete');
    deleteBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const conv = lastRightClickedConv;
      hideConvContextMenu();
      if (!conv || !conv.convId) return;
      triggerDeleteConversation(conv);
    });

    convContextMenuEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    return convContextMenuEl;
  }

  function showConvContextMenu(clientX, clientY) {
    hideContextMenu();
    for (const id of ['gem-folder-picker', 'gem-folder-context-menu']) {
      const other = document.getElementById(id);
      if (other) {
        other.classList.remove('visible');
        other.style.display = 'none';
      }
    }

    const menu = ensureConvContextMenuDom();
    positionFloatingMenu(menu, clientX, clientY);
    isConvContextMenuOpen = true;
  }

  function hideConvContextMenu() {
    isConvContextMenuOpen = false;
    if (convContextMenuEl) {
      convContextMenuEl.classList.remove('visible');
      convContextMenuEl.style.display = 'none';
    }
  }

  function onContextMenu(e) {
    // Allow Shift+Right-Click to always open the browser's native menu
    if (e.shiftKey) {
      hideContextMenu();
      hideConvContextMenu();
      return;
    }

    // 1) Right-click on a conversation (gated by Folders for folder items, and Quick Fork for native list)
    if (!e.target?.closest?.('input, textarea')) {
      const convTarget = findConversationTarget(e.target);
      if (convTarget) {
        const allowConvMenu = convTarget.isFolderItem
          ? forkSettings.foldersEnabled
          : forkSettings.quickForkEnabled;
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

    if (!forkSettings.quickForkEnabled) {
      lastRightClicked = null;
      hideContextMenu();
      return;
    }

    // Allow right-clicking native links/media/inputs to use the browser's native menu
    if (e.target?.closest?.('a[href], img, video, audio, input, textarea')) {
      hideContextMenu();
      return;
    }

    const modelResponse = findModelResponseFromTarget(e.target);
    if (modelResponse) {
      e.preventDefault();
      e.stopPropagation();
      const turnContainer = modelResponse.closest('.conversation-container');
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

  function onDismissContextMenu() {
    if (isContextMenuOpen) hideContextMenu();
    if (isConvContextMenuOpen) hideConvContextMenu();
  }

  document.addEventListener('contextmenu', onContextMenu, true);
  document.addEventListener('pointerdown', onDocumentPointerDown, true);
  document.addEventListener('scroll', onDismissContextMenu, { capture: true, passive: true });
  window.addEventListener('blur', onDismissContextMenu);
  window.addEventListener('resize', onDismissContextMenu);

  // --- Response Action Discovery (Copy / Retry / More Menu / Branch) ---
  function getResponseActionsContainer(modelResponse) {
    if (!modelResponse) return null;
    return (
      modelResponse.querySelector('message-actions') ||
      modelResponse.querySelector('.response-footer') ||
      modelResponse.querySelector('.response-container-footer') ||
      modelResponse.querySelector('.actions-container-v2') ||
      modelResponse.querySelector('.buttons-container-v2') ||
      null
    );
  }

  function isInsideResponseContent(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(el.closest('.markdown, message-content, code-block, pre'));
  }

  function resolveClickableButton(el) {
    if (!el) return null;
    if (el.matches('button')) return el;
    const inner = el.querySelector('button');
    return inner || el;
  }

  function getMatIconName(el) {
    if (!el) return '';
    return (
      el.getAttribute('fonticon') ||
      el.getAttribute('data-mat-icon-name') ||
      el.textContent ||
      ''
    )
      .trim()
      .toLowerCase();
  }

  function getControlLabelText(el) {
    if (!el) return '';
    const parentHost = el.closest('gem-icon-button, copy-button, regenerate-button, redo-button');
    const parts = [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.getAttribute('mattooltip'),
      el.getAttribute('data-test-id'),
      parentHost?.getAttribute('aria-label'),
      parentHost?.getAttribute('title'),
      parentHost?.getAttribute('mattooltip'),
      parentHost?.getAttribute('data-test-id')
    ];
    return parts.filter(Boolean).join(' ').trim();
  }

  function findMoreMenuControl(modelResponse) {
    if (!modelResponse) return null;
    const actionsRoot = getResponseActionsContainer(modelResponse) || modelResponse;
    const host =
      actionsRoot.querySelector('gem-icon-button[data-test-id="more-menu-button"]') ||
      actionsRoot.querySelector('[data-test-id="more-menu-button"]') ||
      modelResponse.querySelector('gem-icon-button[data-test-id="more-menu-button"]') ||
      modelResponse.querySelector('[data-test-id="more-menu-button"]');
    if (!host) return null;
    const button = resolveClickableButton(host);
    if (!button) return null;
    return { host, button };
  }

  function findResponseCopyButton(modelResponse) {
    if (!modelResponse) return null;
    const actionsRoot = getResponseActionsContainer(modelResponse);
    const roots = actionsRoot ? [actionsRoot, modelResponse] : [modelResponse];

    const directSelectors = [
      'copy-button button[data-test-id="copy-button"]',
      'gem-icon-button[data-test-id="copy-button"] button',
      'button[data-test-id="copy-button"]',
      '[data-test-id="copy-button"]',
      'copy-button button'
    ];

    for (const root of roots) {
      const requireOutsideContent = root === modelResponse;
      for (const sel of directSelectors) {
        const candidates = root.querySelectorAll(sel);
        for (const candidate of candidates) {
          if (requireOutsideContent && isInsideResponseContent(candidate)) continue;
          const btn = resolveClickableButton(candidate);
          if (btn) return btn;
        }
      }

      const icons = root.querySelectorAll('mat-icon');
      for (const icon of icons) {
        if (requireOutsideContent && isInsideResponseContent(icon)) continue;
        const name = getMatIconName(icon);
        if (name === 'content_copy' || name === 'copy_all') {
          const btn = resolveClickableButton(icon.closest('button, gem-icon-button, copy-button'));
          if (btn) return btn;
        }
      }

      const buttons = root.querySelectorAll('button, gem-icon-button');
      for (const el of buttons) {
        if (requireOutsideContent && isInsideResponseContent(el)) continue;
        const label = getControlLabelText(el);
        if (/\b(copy|copier|kopieren|copiar|copia)\b/i.test(label)) {
          const btn = resolveClickableButton(el);
          if (btn) return btn;
        }
      }
    }

    return null;
  }

  function findResponseRetryControl(modelResponse) {
    if (!modelResponse) return null;
    const actionsRoot = getResponseActionsContainer(modelResponse);
    const roots = actionsRoot ? [actionsRoot, modelResponse] : [modelResponse];

    const directSelectors = [
      'regenerate-button button',
      'redo-button button',
      'response-regenerate-button button',
      'gem-icon-button[data-test-id="regenerate-button"]',
      'button[data-test-id="regenerate-button"]',
      'gem-icon-button[data-test-id="redo-button"]',
      'button[data-test-id="redo-button"]',
      'gem-icon-button[data-test-id="retry-button"]',
      'button[data-test-id="retry-button"]',
      'gem-icon-button[data-test-id="regenerate-menu-button"]',
      'button[data-test-id="regenerate-menu-button"]',
      'gem-icon-button[data-test-id="redo-menu-button"]',
      'button[data-test-id="redo-menu-button"]',
      '[data-test-id*="regenerate" i]',
      '[data-test-id*="redo" i]',
      '[data-test-id*="retry" i]'
    ];

    for (const root of roots) {
      const requireOutsideContent = root === modelResponse;
      for (const sel of directSelectors) {
        const candidates = root.querySelectorAll(sel);
        for (const candidate of candidates) {
          if (requireOutsideContent && isInsideResponseContent(candidate)) continue;
          const host =
            candidate.closest('gem-icon-button, regenerate-button, redo-button') || candidate;
          const button = resolveClickableButton(host);
          if (button) return { host, button };
        }
      }

      const icons = root.querySelectorAll('mat-icon');
      for (const icon of icons) {
        if (requireOutsideContent && isInsideResponseContent(icon)) continue;
        const name = getMatIconName(icon);
        if (
          name === 'refresh' ||
          name === 'autorenew' ||
          name === 'replay' ||
          name === 'cached' ||
          name === 'restart_alt' ||
          name === 'sync'
        ) {
          const host = icon.closest('gem-icon-button, regenerate-button, redo-button, button');
          const button = resolveClickableButton(host);
          if (button) return { host, button };
        }
      }

      const buttons = root.querySelectorAll('button, gem-icon-button');
      for (const el of buttons) {
        if (requireOutsideContent && isInsideResponseContent(el)) continue;
        const testId = (el.getAttribute('data-test-id') || '').toLowerCase();
        if (testId === 'more-menu-button' || testId === 'copy-button') continue;
        const label = getControlLabelText(el);
        if (
          /\b(redo|retry|regenerate|try again|r[ée]essayer|reg[ée]n[ée]rer|refaire|recommencer|autre r[ée]ponse|erneut|reintentar|riprova)\b/i.test(
            label
          )
        ) {
          const host = el.closest('gem-icon-button, regenerate-button, redo-button') || el;
          const button = resolveClickableButton(host);
          if (button) return { host, button };
        }
      }
    }

    return null;
  }

  function isMenuContainerOpen(el) {
    if (!el) return false;
    if (el.getAttribute('data-visible') === 'false') return false;
    if (el.getAttribute('data-visible') === 'true') return true;
    try {
      if (typeof el.matches === 'function' && el.matches(':popover-open')) return true;
    } catch (_) {}
    if (el.querySelector && el.querySelector('gem-menu[data-visible="true"]')) return true;
    if (el.closest && el.closest('.cdk-overlay-container')) return true;
    return false;
  }

  function findRetryMenuItem(controlledMenuId, modelResponse) {
    const containers = [];
    if (controlledMenuId) {
      const controlled = document.getElementById(controlledMenuId);
      if (controlled && isMenuContainerOpen(controlled)) containers.push(controlled);
    }
    if (modelResponse) {
      modelResponse
        .querySelectorAll('.cdk-overlay-popover, gem-menu[data-visible="true"]')
        .forEach((el) => {
          if (isMenuContainerOpen(el)) containers.push(el);
        });
    }
    document
      .querySelectorAll(
        'gem-menu[data-visible="true"], .cdk-overlay-popover, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]'
      )
      .forEach((el) => {
        if (isMenuContainerOpen(el)) containers.push(el);
      });

    const seen = new Set();
    const menuItems = [];
    for (const container of containers) {
      const items = container.querySelectorAll(
        'gem-menu-item, [role="menuitem"], button.mat-mdc-menu-item'
      );
      for (const item of items) {
        if (seen.has(item)) continue;
        seen.add(item);
        if (item.getAttribute('aria-disabled') === 'true' || item.disabled) continue;
        menuItems.push(item);
      }
    }

    if (menuItems.length === 0) return null;

    const getItemLabel = (item) => {
      const labelEl = item.querySelector('.label, .mat-mdc-menu-item-text');
      const raw = (labelEl?.textContent || item.textContent || item.getAttribute('aria-label') || '')
        .replace(/\s+/g, ' ')
        .trim();
      return raw;
    };

    const isSubmenuTrigger = (item) =>
      item.getAttribute('aria-haspopup') === 'true' ||
      item.getAttribute('aria-haspopup') === 'menu';

    // Priority 1: Explicit test-id or value for plain retry/regenerate
    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      const testId = (item.getAttribute('data-test-id') || '').toLowerCase();
      const val = (item.getAttribute('value') || '').toLowerCase();
      if (
        testId === 'regenerate-button' ||
        testId === 'retry-button' ||
        testId === 'redo-button' ||
        testId === 'try-again-button' ||
        val === 'regenerate' ||
        val === 'retry' ||
        val === 'redo' ||
        val === 'try_again'
      ) {
        return item;
      }
    }

    // Priority 2: Exact retry label ("Try again", "Réessayer", "Regenerate", etc.)
    const exactRetryRe =
      /^(try again|retry|regenerate|redo|regenerate draft|try again without changes|r[ée]essayer|reg[ée]n[ée]rer|refaire|recommencer|r[ée]essayer sans modification|erneut versuchen|volver a intentar|riprova)$/i;
    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      const label = getItemLabel(item);
      if (exactRetryRe.test(label)) {
        return item;
      }
    }

    // Priority 3: Menu item with refresh/replay icon (excluding submenu triggers)
    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      const icons = item.querySelectorAll('mat-icon');
      for (const icon of icons) {
        const name = getMatIconName(icon);
        if (name === 'refresh' || name === 'replay' || name === 'autorenew' || name === 'restart_alt') {
          return item;
        }
      }
    }

    // Priority 4: Partial retry label match (non-submenu)
    const partialRetryRe = /^(try again|retry|regenerate|redo|r[ée]essayer|reg[ée]n[ée]rer)\b/i;
    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      const label = getItemLabel(item);
      if (partialRetryRe.test(label)) {
        return item;
      }
    }

    return null;
  }

  async function writeTextToClipboardFallback(text, html = null) {
    if (html && navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([text], { type: 'text/plain' }),
            'text/html': new Blob([html], { type: 'text/html' })
          })
        ]);
        return true;
      } catch (_) {}
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {}
    }

    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      textarea.remove();
      return copied;
    } catch (_) {
      return false;
    }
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
    if (!forkSettings.quickForkEnabled) return;

    const modelResponse = resolveTargetModelResponse();
    if (!modelResponse) {
      showToast('Right-click directly on a Gemini response to copy.', { variant: 'error' });
      return;
    }

    const nativeCopyBtn = findResponseCopyButton(modelResponse);
    if (nativeCopyBtn && !nativeCopyBtn.disabled && nativeCopyBtn.getAttribute('aria-disabled') !== 'true') {
      // Gemini's native copy button already displays its own "Copied" snackbar — avoid duplicate toasts
      nativeCopyBtn.click();
      return;
    }

    const contentEl =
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
    if (!forkSettings.quickForkEnabled) return;
    if (isForkingInProgress) return;

    const modelResponse = resolveTargetModelResponse();
    if (!modelResponse) {
      showToast('Right-click directly on a Gemini response to retry.', { variant: 'error' });
      return;
    }

    isForkingInProgress = true;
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

        // Wait for a dropdown menu item (longer if known menu trigger, short check for direct buttons)
        const retryMenuItem = await waitForCondition(
          () => findRetryMenuItem(controlledMenuId, modelResponse),
          hasMenuPopup ? 2000 : 320,
          35,
          { root: getOverlayRoot(), attributes: true, attributeFilter: ['data-visible', 'aria-expanded'] }
        );

        if (retryMenuItem) {
          const clickTarget = retryMenuItem.querySelector('gem-menu-item-content') || retryMenuItem;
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

        // Direct retry button without a menu: the click itself triggered regeneration
        showToast('Retrying response…', { variant: 'info', duration: 1800 });
        await sleep(60);
        return;
      }

      // Fallback: check inside the three-dots more menu
      const moreControl = findMoreMenuControl(modelResponse);
      if (!moreControl) {
        showToast('Retry is not available on this response.', { variant: 'error' });
        return;
      }

      const { host: moreMenuHost, button: moreMenuBtn } = moreControl;
      const controlledMenuId = moreMenuHost.getAttribute('aria-controls');
      const wasAlreadyExpanded = moreMenuHost.getAttribute('aria-expanded') === 'true';

      if (!wasAlreadyExpanded) {
        moreMenuBtn.click();
      }

      const retryMenuItem = await waitForCondition(
        () => findRetryMenuItem(controlledMenuId, modelResponse),
        1200,
        35,
        { root: getOverlayRoot(), attributes: true, attributeFilter: ['data-visible', 'aria-expanded'] }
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
      isForkingInProgress = false;
    }
  }

  // --- Branch / Fork Trigger ---
  function findBranchButton(controlledMenuId, modelResponse) {
    const selectors = [
      'gem-menu-item[data-test-id="branch-button"]',
      '[data-test-id="branch-button"]',
      'gem-menu-item[value="branch"]',
      '[role="menuitem"][value="branch"]'
    ].join(', ');

    if (controlledMenuId) {
      const menuEl = document.getElementById(controlledMenuId);
      if (menuEl) {
        const found = menuEl.querySelector(selectors);
        if (found) return found;
      }
    }

    if (modelResponse) {
      const localPopover = modelResponse.querySelector(
        '.cdk-overlay-popover, gem-menu[data-visible="true"]'
      );
      if (localPopover) {
        const found = localPopover.querySelector(selectors);
        if (found) return found;
      }
    }

    const containers = document.querySelectorAll(
      'gem-menu[data-visible="true"], .cdk-overlay-popover, .cdk-overlay-container'
    );
    for (const container of containers) {
      const found = container.querySelector(selectors);
      if (found) return found;
    }

    const menuItems = document.querySelectorAll(
      'gem-menu[data-visible="true"] gem-menu-item, .cdk-overlay-popover [role="menuitem"], .cdk-overlay-container [role="menuitem"]'
    );
    for (const item of menuItems) {
      if (
        item.querySelector(
          'mat-icon[fonticon="arrow_split"], mat-icon[data-mat-icon-name="arrow_split"]'
        )
      ) {
        return item;
      }
    }

    return null;
  }

  function resolveTargetModelResponse() {
    if (lastRightClicked && Date.now() - lastRightClicked.timestamp <= 60000) {
      const ref = lastRightClicked.modelResponseRef;
      const el = ref && typeof ref.deref === 'function' ? ref.deref() : ref;
      if (el && el.isConnected) {
        return el;
      }

      if (lastRightClicked.turnId) {
        const turnEl = document.getElementById(lastRightClicked.turnId);
        const recovered = turnEl?.querySelector('model-response');
        if (recovered) return recovered;
      }
    }

    return null;
  }

  async function triggerQuickFork() {
    if (!forkSettings.quickForkEnabled) return;
    if (isForkingInProgress) return;

    const modelResponse = resolveTargetModelResponse();
    if (!modelResponse) {
      showToast('Right-click directly on a Gemini response to fork.', { variant: 'error' });
      return;
    }

    const moreControl = findMoreMenuControl(modelResponse);
    if (!moreControl) {
      showToast('Fork option is not available on this response yet.', { variant: 'error' });
      return;
    }

    const { host: moreMenuHost, button: moreMenuBtn } = moreControl;

    isForkingInProgress = true;
    const controlledMenuId = moreMenuHost.getAttribute('aria-controls');
    const wasAlreadyExpanded = moreMenuHost.getAttribute('aria-expanded') === 'true';

    const sourceConvId = getCurrentConversationId();
    const sourceTitle = getActiveConversationTitle();

    document.documentElement.classList.add('gem-fork-hide-overlays');
    try {
      if (!wasAlreadyExpanded) {
        moreMenuBtn.click();
      }

      const branchBtn = await waitForCondition(
        () => findBranchButton(controlledMenuId, modelResponse),
        2500,
        35,
        { root: getOverlayRoot(), attributes: true, attributeFilter: ['data-visible', 'aria-expanded'] }
      );

      if (!branchBtn) {
        if (moreMenuHost.getAttribute('aria-expanded') === 'true') {
          moreMenuBtn.click();
        }
        showToast('Fork option not found for this response.', { variant: 'error' });
        return;
      }

      let pendingFork = null;
      if (forkSettings.autoRenameModal) {
        pendingFork = {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          sourceConvId,
          sourceTitle,
          accountIndex: getActiveAccountIndex(),
          createdAt: Date.now()
        };

        await new Promise((resolve) => {
          getPendingForkStorage().set({ [PENDING_FORK_KEY]: pendingFork }, resolve);
        });
      }

      showToast('Forking conversation…', { persistent: true, variant: 'loading' });

      const clickTarget = branchBtn.querySelector('gem-menu-item-content') || branchBtn;
      clickTarget.click();

      if (pendingFork) {
        startWatchingForForkCompletion(pendingFork);
      } else {
        if (toastHideTimerId) clearTimeout(toastHideTimerId);
        toastHideTimerId = setTimeout(() => {
          toastHideTimerId = null;
          hideToast();
        }, 1800);
      }

      await sleep(80);
    } catch (err) {
      console.error('[Customizer for Gemini] Quick fork failed:', err);
      showToast('Failed to trigger fork.', { variant: 'error' });
    } finally {
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      isForkingInProgress = false;
    }
  }

  // --- Fork Completion Watcher ---
  function stopActiveWatch() {
    if (activeWatchCleanup) {
      activeWatchCleanup();
      activeWatchCleanup = null;
    }
    activeWatchPendingId = null;
  }

  function startWatchingForForkCompletion(pending) {
    if (!pending || !pending.id) return;
    if (handledForkIds.has(pending.id)) return;
    if (activeWatchPendingId === pending.id) return;

    stopActiveWatch();
    activeWatchPendingId = pending.id;

    let stopped = false;
    let finishing = false;
    const startedAt = Date.now();

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (unsubWatchNav) unsubWatchNav();
      if (expireTimerId) clearTimeout(expireTimerId);
      if (activeWatchPendingId === pending.id) {
        activeWatchPendingId = null;
      }
    };
    activeWatchCleanup = cleanup;

    const finalizeFork = async (newConvId) => {
      if (finishing || stopped || tornDown) return;
      finishing = true;
      cleanup();

      const settleStart = Date.now();
      let sidebarItem = null;
      while (Date.now() - settleStart < 3800 && !tornDown) {
        sidebarItem = findConversationSidebarItem(newConvId, { allowActiveFallback: true });
        const hasResponses = Boolean(document.querySelector('model-response'));
        if (sidebarItem && (hasResponses || Date.now() - settleStart > 1200)) {
          break;
        }
        if (!isSidebarOpen() && hasResponses && Date.now() - settleStart > 500) {
          break;
        }
        await sleep(160);
      }
      if (tornDown) return;

      const pendingArea = getPendingForkStorage();
      const stillPending = await new Promise((resolve) => {
        pendingArea.get([PENDING_FORK_KEY], (res) => {
          resolve(Boolean(!chrome.runtime.lastError && res?.[PENDING_FORK_KEY]?.id === pending.id));
        });
      });

      if (!stillPending || handledForkIds.has(pending.id)) {
        hideToast();
        return;
      }

      handledForkIds.add(pending.id);
      pendingArea.remove([PENDING_FORK_KEY]);
      hideToast();

      const liveSidebarItem =
        sidebarItem || findConversationSidebarItem(newConvId, { allowActiveFallback: true });
      const liveTitle = getConversationTitleFromItem(liveSidebarItem);
      const currentTitle = liveTitle || pending.sourceTitle || '';

      openRenameModal({
        convId: newConvId,
        currentTitle,
        sourceTitle: pending.sourceTitle || '',
        hasLiveTitle: Boolean(liveTitle)
      });
    };

    const checkForkReady = () => {
      if (stopped || finishing || tornDown) return;

      if (Date.now() - startedAt > WATCH_TIMEOUT_MS || Date.now() - pending.createdAt > PENDING_FORK_TTL_MS) {
        cleanup();
        const pendingArea = getPendingForkStorage();
        pendingArea.get([PENDING_FORK_KEY], (res) => {
          if (res?.[PENDING_FORK_KEY]?.id === pending.id) {
            pendingArea.remove([PENDING_FORK_KEY]);
          }
        });
        hideToast();
        return;
      }

      const currentConvId = getCurrentConversationId();
      const hasBtParam = new URLSearchParams(window.location.search).has('bt');

      if (currentConvId && currentConvId !== pending.sourceConvId && !hasBtParam) {
        finalizeFork(currentConvId);
      }
    };

    const unsubWatchNav = onSpaNavigate(checkForkReady, 350);
    const remainingMs = Math.max(
      500,
      Math.min(WATCH_TIMEOUT_MS, PENDING_FORK_TTL_MS - (Date.now() - pending.createdAt))
    );
    const expireTimerId = setTimeout(checkForkReady, remainingMs + 50);
    checkForkReady();
  }

  function initializeForker() {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      if (tornDown || chrome.runtime.lastError) return;
      applySettings(res?.[STORAGE_KEY]);
      if (!forkSettings.quickForkEnabled || !forkSettings.autoRenameModal) return;

      const pendingArea = getPendingForkStorage();
      pendingArea.get([PENDING_FORK_KEY], (pRes) => {
        if (tornDown || chrome.runtime.lastError) return;
        const pending = pRes?.[PENDING_FORK_KEY];
        if (!pending || !pending.id) return;

        if (Date.now() - pending.createdAt > PENDING_FORK_TTL_MS) {
          pendingArea.remove([PENDING_FORK_KEY]);
          return;
        }

        if (pending.accountIndex && pending.accountIndex !== getActiveAccountIndex()) {
          return;
        }

        startWatchingForForkCompletion(pending);
      });
    });
  }

  // --- Automated Conversation Rename in Gemini ---
  function findOpenSidebarButton() {
    const selectors = [
      'chat-app-side-nav-menu-button button[data-test-id="side-nav-sparkle-button"]',
      'side-nav-sparkle-button button',
      'button[data-test-id="side-nav-menu-button"]',
      'button[aria-label*="Ouvrir la barre latérale" i]',
      'button[aria-label*="Open sidebar" i]',
      'button[aria-label*="Main menu" i]',
      'button[aria-label*="Menu principal" i]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) return btn;
    }
    const icon = document.querySelector(
      'mat-icon[fonticon="side_nav_expand"], mat-icon[fonticon="menu"]'
    );
    const btn = icon?.closest('button');
    if (btn && btn.offsetParent !== null) return btn;
    return null;
  }

  function findCloseSidebarButton() {
    const selectors = [
      'gem-icon-button.close-sidenav-button button',
      'button[aria-label*="Fermer la barre latérale" i]',
      'button[aria-label*="Close sidebar" i]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) return btn;
    }
    return null;
  }

  function findConversationMenuItem({ testIdSelector, iconNames, labelRegex }) {
    const containers = document.querySelectorAll(
      '.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"], .cdk-overlay-popover [role="menu"], gem-menu[data-visible="true"]'
    );
    for (const container of containers) {
      if (!isMenuContainerOpen(container)) continue;
      const byTestId = container.querySelector(testIdSelector);
      if (byTestId) return byTestId;

      const items = container.querySelectorAll(
        '[role="menuitem"], button.mat-mdc-menu-item, gem-menu-item'
      );
      for (const item of items) {
        const iconName = getMatIconName(item);
        if (iconName && iconNames.includes(iconName)) {
          return item;
        }
        const label = `${item.textContent || ''} ${item.getAttribute('aria-label') || ''}`.trim();
        if (labelRegex.test(label)) {
          return item;
        }
      }
    }
    return null;
  }

  function findRenameMenuItem() {
    return findConversationMenuItem({
      testIdSelector: '[data-test-id="rename-button"], [data-test-id*="rename" i]',
      iconNames: ['edit', 'drive_file_rename_outline', 'edit_square'],
      labelRegex: /\b(rename|renommer|umbenennen|renombrar|rinomina|renomear|名前を変更)\b/i
    });
  }

  function findDeleteMenuItem() {
    return findConversationMenuItem({
      testIdSelector: '[data-test-id="delete-button"], [data-test-id*="delete" i]',
      iconNames: ['delete', 'delete_outline', 'delete_forever'],
      labelRegex: /\b(delete|supprimer|löschen|eliminar|elimina|excluir|削除)\b/i
    });
  }

  async function openConversationActionsMenu(convId, { allowActiveFallback = false } = {}) {
    let openedSidebarTemporarily = false;
    let convItem = findConversationSidebarItem(convId, { allowActiveFallback });

    if (!convItem || (allowActiveFallback && !isSidebarOpen())) {
      if (!isSidebarOpen()) {
        const openBtn = findOpenSidebarButton();
        if (openBtn) {
          openBtn.click();
          openedSidebarTemporarily = true;
          await sleep(220);
        }
      }
      convItem = await waitForCondition(
        () => findConversationSidebarItem(convId, { allowActiveFallback }),
        allowActiveFallback ? 3500 : 2500,
        80,
        { root: getSidebarRoot() }
      );
    }

    if (!convItem) {
      return { ok: false, notFound: true, openedSidebarTemporarily };
    }

    convItem.scrollIntoView({ block: 'nearest' });
    convItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    convItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await sleep(40);

    const actionsHost = convItem.querySelector('[data-test-id="actions-menu-button"]');
    const actionsBtn = actionsHost
      ? actionsHost.matches('button')
        ? actionsHost
        : actionsHost.querySelector('button')
      : convItem.querySelector('button.mat-mdc-menu-trigger, button[aria-haspopup="menu"]');

    if (!actionsBtn) {
      return { ok: false, error: 'Could not open conversation options menu.', openedSidebarTemporarily };
    }

    return { ok: true, convItem, actionsBtn, openedSidebarTemporarily };
  }

  function stopDeleteConfirmationWatch() {
    if (activeDeleteCleanup) {
      activeDeleteCleanup();
      activeDeleteCleanup = null;
    }
  }

  function watchNativeDeleteConfirmation(convIdToWatch) {
    stopDeleteConfirmationWatch();
    let cleaned = false;
    let confirmed = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.removeEventListener('click', onConfirmClick, true);
      clearTimeout(timeoutId);
      if (activeDeleteCleanup === cleanup) activeDeleteCleanup = null;
    };
    activeDeleteCleanup = cleanup;

    const onConfirmClick = (e) => {
      const btn = e.target?.closest?.('button, [role="button"]');
      if (!btn) return;
      const dialog = btn.closest('mat-dialog-container, [role="dialog"], [aria-modal="true"], dialog[open]');
      if (!dialog || dialog.id === 'gem-usage-modal' || dialog.id === 'gem-fork-rename-modal') return;
      const label = (btn.textContent || btn.getAttribute('aria-label') || '').trim();
      if (/^(cancel|annuler|abbrechen|cancelar|annulla|close|fermer)$/i.test(label)) {
        cleanup();
        return;
      }
      confirmed = true;
      cleanup();
      // Only check sidebar removal after user explicitly confirmed deletion in Gemini's dialog
      waitForCondition(
        () => {
          const list = document.querySelector('conversations-list');
          if (!list || !list.isConnected) return false;
          return !findConversationSidebarItem(convIdToWatch);
        },
        6000,
        250,
        { root: getSidebarRoot() }
      ).then((deleted) => {
        if (!tornDown && confirmed && deleted) {
          window.dispatchEvent(
            new CustomEvent('gem-conv-deleted', { detail: { convId: convIdToWatch } })
          );
        }
      });
    };

    document.addEventListener('click', onConfirmClick, true);
    const timeoutId = setTimeout(cleanup, 30000);
  }

  async function triggerDeleteConversation(conv) {
    if (!conv || !conv.convId || isForkingInProgress) return;
    isForkingInProgress = true;

    try {
      const opened = await openConversationActionsMenu(conv.convId, { allowActiveFallback: false });
      if (!opened.ok) {
        showToast(
          opened.notFound
            ? 'Scroll to this conversation in Conversations first to delete it.'
            : opened.error,
          { variant: opened.notFound ? 'warning' : 'error', duration: 3200 }
        );
        return;
      }

      document.documentElement.classList.add('gem-fork-hide-overlays');
      opened.actionsBtn.click();

      const deleteMenuItem = await waitForCondition(() => findDeleteMenuItem(), 2500, 40, {
        root: getOverlayRoot(),
        attributes: true,
        attributeFilter: ['data-visible']
      });

      if (!deleteMenuItem) {
        document.documentElement.classList.remove('gem-fork-hide-overlays');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        showToast('Could not find the Delete option in Gemini’s menu.', { variant: 'error' });
        return;
      }

      deleteMenuItem.click();
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      watchNativeDeleteConfirmation(conv.convId);
    } catch (err) {
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      console.error('[Customizer for Gemini] Delete automation error:', err);
      showToast('Unexpected error while opening delete dialog.', { variant: 'error' });
    } finally {
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      isForkingInProgress = false;
    }
  }

  function findNativeRenameDialog(convItem) {
    const dialogs = document.querySelectorAll(
      'mat-dialog-container, [role="dialog"], [aria-modal="true"], dialog[open], edit-title-dialog'
    );
    for (const dialog of dialogs) {
      if (dialog.id === 'gem-usage-modal' || dialog.id === 'gem-fork-rename-modal') continue;
      if (dialog.closest('#gem-usage-modal-backdrop, #gem-fork-rename-backdrop')) continue;
      const input = dialog.querySelector(
        'input[data-test-id="edit-title-input"], input[type="text"], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]), textarea'
      );
      if (input) {
        return { dialog, input, isInline: false };
      }
    }

    if (convItem && convItem.isConnected) {
      const inlineInput = convItem.querySelector(
        'input[type="text"], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea'
      );
      if (inlineInput) {
        return { dialog: convItem, input: inlineInput, isInline: true };
      }
    }

    return null;
  }

  function setNativeInputValue(input, value) {
    input.focus();
    const proto =
      input.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        data: value,
        inputType: 'insertReplacementText'
      })
    );
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
  }

  function findDialogConfirmButton(dialog) {
    const byTestId = dialog.querySelector(
      '[data-test-id="save-button"], [data-test-id="rename-confirm-button"], [data-test-id="confirm-button"]'
    );
    if (byTestId) {
      return byTestId.matches('button') ? byTestId : byTestId.querySelector('button') || byTestId;
    }

    const submitBtn = dialog.querySelector('button[type="submit"]');
    if (submitBtn) return submitBtn;

    const isCancelText = (txt) =>
      /\b(cancel|annuler|close|fermer|abbrechen|cancelar|annulla)\b/i.test(txt);

    const buttons = Array.from(dialog.querySelectorAll('button')).filter((b) => {
      const label = `${b.textContent || ''} ${b.getAttribute('aria-label') || ''}`.trim();
      return !b.classList.contains('close-button') && !isCancelText(label);
    });

    for (const btn of buttons) {
      const label = `${btn.textContent || ''} ${btn.getAttribute('aria-label') || ''}`.trim();
      if (
        /\b(rename|renommer|save|enregistrer|confirm|confirmer|ok|valider|speichern|guardar|salva)\b/i.test(
          label
        )
      ) {
        return btn;
      }
    }

    const actionButtons = Array.from(
      dialog.querySelectorAll(
        'mat-dialog-actions button, .mat-mdc-dialog-actions button, .dialog-actions button'
      )
    ).filter((b) => {
      const label = `${b.textContent || ''} ${b.getAttribute('aria-label') || ''}`.trim();
      return !isCancelText(label);
    });

    if (actionButtons.length > 0) {
      return actionButtons[actionButtons.length - 1];
    }

    return buttons.length > 0 ? buttons[buttons.length - 1] : null;
  }

  async function renameConversationInGemini(convId, newTitle) {
    if (!convId || isForkingInProgress) {
      return { ok: false, error: 'Another action is currently in progress.' };
    }
    isForkingInProgress = true;
    let openedSidebarTemporarily = false;
    let keepOverlayVisibleOnExit = false;

    try {
      const opened = await openConversationActionsMenu(convId, { allowActiveFallback: true });
      openedSidebarTemporarily = opened.openedSidebarTemporarily;
      if (!opened.ok) {
        return {
          ok: false,
          error: opened.notFound
            ? 'Could not locate this conversation in the sidebar.'
            : opened.error
        };
      }

      const { convItem, actionsBtn } = opened;
      document.documentElement.classList.add('gem-fork-hide-overlays');
      actionsBtn.click();

      const renameMenuItem = await waitForCondition(() => findRenameMenuItem(), 2500, 40, {
        root: getOverlayRoot(),
        attributes: true,
        attributeFilter: ['data-visible']
      });
      if (!renameMenuItem) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { ok: false, error: 'Could not find the Rename option in Gemini’s menu.' };
      }

      renameMenuItem.click();

      const dialogRef = await waitForCondition(() => findNativeRenameDialog(convItem), 2500, 40, {
        root: getOverlayRoot()
      });
      if (!dialogRef) {
        return { ok: false, error: 'Gemini’s rename dialog did not open.' };
      }

      const { dialog, input, isInline } = dialogRef;
      setNativeInputValue(input, newTitle);
      await sleep(80);

      let confirmBtn = isInline ? null : findDialogConfirmButton(dialog);
      const isBtnDisabled = (btn) =>
        Boolean(btn && (btn.disabled || btn.getAttribute('aria-disabled') === 'true'));

      if (isBtnDisabled(confirmBtn)) {
        await waitForCondition(() => !isBtnDisabled(confirmBtn), 500, 30, {
          root: confirmBtn,
          attributes: true,
          attributeFilter: ['disabled', 'aria-disabled']
        });
      }

      if (confirmBtn && !isBtnDisabled(confirmBtn)) {
        confirmBtn.click();
      } else {
        input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true
          })
        );
        const form = input.closest('form');
        if (form) {
          form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        }
      }

      const closed = await waitForCondition(
        () => (isInline ? !document.body.contains(input) : !document.body.contains(dialog)),
        2200,
        50,
        { root: isInline ? convItem : getOverlayRoot() }
      );

      if (!closed) {
        keepOverlayVisibleOnExit = true;
        document.documentElement.classList.remove('gem-fork-hide-overlays');
        input.focus();
        return { ok: false, fallbackDialogOpen: true };
      }

      return { ok: true };
    } catch (err) {
      console.error('[Customizer for Gemini] Rename automation error:', err);
      return { ok: false, error: 'Unexpected error while renaming conversation.' };
    } finally {
      if (!keepOverlayVisibleOnExit) {
        document.documentElement.classList.remove('gem-fork-hide-overlays');
      }
      isForkingInProgress = false;
      if (openedSidebarTemporarily && !keepOverlayVisibleOnExit) {
        await sleep(180);
        const closeBtn = findCloseSidebarButton();
        if (closeBtn) closeBtn.click();
      }
    }
  }

  // --- Custom Rename Modal ---
  function ensureRenameModalDom() {
    let backdrop = document.getElementById('gem-fork-rename-backdrop');
    if (backdrop) return backdrop;

    backdrop = document.createElement('div');
    backdrop.id = 'gem-fork-rename-backdrop';
    backdrop.innerHTML = `
      <div id="gem-fork-rename-modal" role="dialog" aria-modal="true" aria-labelledby="gem-fork-modal-title">
        <div class="gem-modal-header">
          <div class="gem-fork-modal-title-group">
            <svg class="gem-fork-modal-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="6" cy="6" r="3"></circle>
              <circle cx="18" cy="6" r="3"></circle>
              <circle cx="12" cy="18" r="3"></circle>
              <path d="M6 9v1a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V9"></path>
              <line x1="12" y1="14" x2="12" y2="15"></line>
            </svg>
            <span class="gem-modal-title" id="gem-fork-modal-title">Rename forked conversation</span>
          </div>
          <button class="gem-modal-close-btn" id="gem-fork-modal-close" type="button" title="Close (Esc)" aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>

        <p class="gem-fork-modal-subtitle" id="gem-fork-modal-subtitle"></p>

        <form id="gem-fork-rename-form">
          <input
            type="text"
            id="gem-fork-rename-input"
            class="gem-fork-rename-input"
            placeholder="Enter a name for this branch…"
            autocomplete="off"
            spellcheck="true"
            maxlength="200"
          />
          <div class="gem-fork-modal-error" id="gem-fork-modal-error" role="alert"></div>
          <div class="gem-modal-footer-actions">
            <button class="gem-modal-btn gem-modal-btn-secondary" id="gem-fork-skip-btn" type="button">
              Keep default
            </button>
            <button class="gem-modal-btn gem-modal-btn-primary" id="gem-fork-save-btn" type="submit">
              Rename
            </button>
          </div>
        </form>
      </div>
    `;

    document.body.appendChild(backdrop);

    const modal = backdrop.querySelector('#gem-fork-rename-modal');
    const closeBtn = backdrop.querySelector('#gem-fork-modal-close');
    const skipBtn = backdrop.querySelector('#gem-fork-skip-btn');
    const form = backdrop.querySelector('#gem-fork-rename-form');
    const input = backdrop.querySelector('#gem-fork-rename-input');

    // Prevent Gemini's own keyboard listeners from stealing input keys (Escape is handled by capture-phase onGlobalKeyDown)
    modal.addEventListener('keydown', (e) => {
      e.stopPropagation();
    });

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !renameModalState?.submitting) {
        closeRenameModal();
      }
    });

    closeBtn.addEventListener('click', () => closeRenameModal());
    skipBtn.addEventListener('click', () => closeRenameModal());

    input.addEventListener('input', () => {
      const saveBtn = document.getElementById('gem-fork-save-btn');
      const errorEl = document.getElementById('gem-fork-modal-error');
      if (saveBtn) {
        saveBtn.disabled = !input.value.trim();
      }
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.remove('visible');
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!renameModalState || renameModalState.submitting) return;

      const newTitle = input.value.trim();
      if (!newTitle) {
        input.focus();
        return;
      }

      if (
        renameModalState.hasLiveTitle &&
        renameModalState.currentTitle &&
        newTitle === renameModalState.currentTitle.trim()
      ) {
        closeRenameModal();
        return;
      }

      renameModalState.submitting = true;
      setRenameModalSubmitting(true);

      const result = await renameConversationInGemini(renameModalState.convId, newTitle);

      if (!renameModalState) return;
      renameModalState.submitting = false;
      setRenameModalSubmitting(false);

      if (result.ok) {
        const renamedConvId = renameModalState.convId;
        closeRenameModal();
        window.dispatchEvent(
          new CustomEvent('gem-conv-renamed', {
            detail: { convId: renamedConvId, newTitle }
          })
        );
        showToast(`Renamed to “${newTitle}”`, { variant: 'success', duration: 2400 });
        return;
      }

      if (result.fallbackDialogOpen) {
        closeRenameModal();
        return;
      }

      const errorEl = document.getElementById('gem-fork-modal-error');
      if (errorEl) {
        errorEl.textContent = result.error || 'Could not rename automatically. Please try again.';
        errorEl.classList.add('visible');
      }
      input.focus();
    });

    return backdrop;
  }

  function setRenameModalSubmitting(isSubmitting) {
    const input = document.getElementById('gem-fork-rename-input');
    const saveBtn = document.getElementById('gem-fork-save-btn');
    const skipBtn = document.getElementById('gem-fork-skip-btn');
    const closeBtn = document.getElementById('gem-fork-modal-close');

    if (input) input.disabled = isSubmitting;
    if (skipBtn) skipBtn.disabled = isSubmitting;
    if (closeBtn) closeBtn.disabled = isSubmitting;
    if (saveBtn) {
      saveBtn.disabled = isSubmitting;
      saveBtn.textContent = isSubmitting ? 'Renaming…' : 'Rename';
    }
  }

  function closeRenameModal() {
    const backdrop = document.getElementById('gem-fork-rename-backdrop');
    if (backdrop) {
      backdrop.classList.remove('active');
    }
    renameModalState = null;
  }

  function openRenameModal({ convId, currentTitle, sourceTitle, mode = 'fork', hasLiveTitle = true }) {
    const backdrop = ensureRenameModalDom();
    const titleEl = backdrop.querySelector('#gem-fork-modal-title');
    const subtitleEl = backdrop.querySelector('#gem-fork-modal-subtitle');
    const input = backdrop.querySelector('#gem-fork-rename-input');
    const skipBtn = backdrop.querySelector('#gem-fork-skip-btn');
    const saveBtn = backdrop.querySelector('#gem-fork-save-btn');
    const errorEl = backdrop.querySelector('#gem-fork-modal-error');

    const isRenameMode = mode === 'rename';
    const initialValue = isRenameMode
      ? currentTitle || ''
      : stripBranchPrefixes(currentTitle) ||
        stripBranchPrefixes(sourceTitle) ||
        currentTitle ||
        '';

    renameModalState = {
      convId,
      currentTitle: currentTitle || '',
      hasLiveTitle,
      mode,
      submitting: false
    };

    if (titleEl) {
      titleEl.textContent = isRenameMode ? 'Rename conversation' : 'Rename forked conversation';
    }
    if (skipBtn) {
      skipBtn.textContent = isRenameMode ? 'Cancel' : 'Keep default';
    }
    if (input) {
      input.placeholder = isRenameMode
        ? 'Enter a new name for this conversation…'
        : 'Enter a name for this branch…';
    }

    if (currentTitle) {
      subtitleEl.textContent = isRenameMode
        ? `Current title: ${currentTitle}`
        : `Default title: ${currentTitle}`;
      subtitleEl.style.display = 'block';
    } else {
      subtitleEl.textContent = isRenameMode
        ? 'Enter a new name for this conversation.'
        : 'Give your new forked conversation a clear name.';
      subtitleEl.style.display = 'block';
    }

    errorEl.textContent = '';
    errorEl.classList.remove('visible');
    setRenameModalSubmitting(false);

    input.value = initialValue;
    saveBtn.disabled = !initialValue.trim();

    backdrop.classList.add('active');

    if (focusTimerId) clearTimeout(focusTimerId);
    focusTimerId = setTimeout(() => {
      focusTimerId = null;
      if (tornDown) return;
      input.focus();
      input.select();
    }, 30);
  }

  // --- Chrome Listeners ---
  function onRuntimeMessage(message, sender, sendResponse) {
    if (!message || !message.action) return;

    if (message.action === 'TRIGGER_QUICK_FORK') {
      triggerQuickFork();
      sendResponse({ ok: true });
      return;
    }

    if (message.action === 'APPLY_CUSTOMIZER_SETTINGS') {
      applySettings(message.settings);
    }
  }

  function onStorageChanged(changes, areaName) {
    if (areaName === 'local' && changes[STORAGE_KEY]) {
      applySettings(changes[STORAGE_KEY].newValue);
    }

    if ((areaName === 'session' || areaName === 'local') && changes[PENDING_FORK_KEY]) {
      const nextVal = changes[PENDING_FORK_KEY].newValue;
      if (!nextVal && activeWatchPendingId) {
        stopActiveWatch();
        hideToast();
      }
    }
  }

  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  chrome.storage.onChanged.addListener(onStorageChanged);

  // --- Global Escape Handler ---
  function onGlobalKeyDown(e) {
    if (e.key !== 'Escape') return;
    if (isContextMenuOpen || isConvContextMenuOpen) {
      e.preventDefault();
      e.stopPropagation();
      hideContextMenu();
      hideConvContextMenu();
      return;
    }
    if (renameModalState && !renameModalState.submitting) {
      e.preventDefault();
      e.stopPropagation();
      closeRenameModal();
    }
  }

  document.addEventListener('keydown', onGlobalKeyDown, true);
  unsubscribeSpaNav = onSpaNavigate(() => {
    stopDeleteConfirmationWatch();
    lastRightClicked = null;
    lastRightClickedConv = null;
    hideContextMenu();
    hideConvContextMenu();
  }, 2000);

  window.__gemForkerTeardown = () => {
    tornDown = true;
    stopActiveWatch();
    stopDeleteConfirmationWatch();
    closeRenameModal();
    if (focusTimerId) clearTimeout(focusTimerId);
    if (toastHideTimerId) clearTimeout(toastHideTimerId);
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    lastRightClicked = null;
    lastRightClickedConv = null;
    document.removeEventListener('contextmenu', onContextMenu, true);
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('scroll', onDismissContextMenu, true);
    window.removeEventListener('blur', onDismissContextMenu);
    window.removeEventListener('resize', onDismissContextMenu);
    document.removeEventListener('keydown', onGlobalKeyDown, true);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    chrome.storage.onChanged.removeListener(onStorageChanged);
    hideContextMenu();
    hideConvContextMenu();
    if (contextMenuEl) contextMenuEl.remove();
    if (convContextMenuEl) convContextMenuEl.remove();
    const renameBackdrop = document.getElementById('gem-fork-rename-backdrop');
    if (renameBackdrop) renameBackdrop.remove();
  };

  // --- Init ---
  log('forker.js v9 initialized on', window.location.href);
  initializeForker();
})();
