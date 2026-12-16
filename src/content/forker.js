(() => {
  'use strict';

  if (window.self !== window.top) return;
  const FORKER_VERSION = 20;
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
  const dom = window.GeminiDomAdapter || null;
  const fUtils = window.GeminiForkerUtils;
  const fMenu = window.GeminiForkerMenu;
  if (!utils || !fUtils || !fMenu) return;

  const STORAGE_KEY = settingsLib ? settingsLib.STORAGE_KEY : 'customizerSettings';
  const PENDING_FORK_KEY = 'pendingForkRename';
  const PENDING_FORK_TTL_MS = 30000;
  const WATCH_TIMEOUT_MS = 25000;

  const {
    log,
    sleep,
    getActiveAccountIndex,
    onSpaNavigate,
    isNavigationSidebarOpen: isSidebarOpen,
    showToast,
    hideToast,
    waitForCondition
  } = utils;
  const isConversationRowPinned =
    typeof utils.isConversationRowPinned === 'function'
      ? utils.isConversationRowPinned
      : () => false;

  const {
    getCurrentConversationId,
    stripBranchPrefixes,
    buildDefaultForkTitle,
    getOverlayRoot,
    getSidebarRoot,
    findConversationSidebarItem,
    getConversationTitleFromItem,
    getActiveConversationTitle,
    findMoreMenuControl,
    findBranchButton,
    findOpenSidebarButton,
    findCloseSidebarButton,
    findCollapsedChatsToggleButton,
    findActiveConversationTopBarActionsButton,
    findRenameMenuItem,
    findDeleteMenuItem,
    findUnpinMenuItem,
    findNativeRenameDialog,
    setNativeInputValue,
    findDialogConfirmButton
  } = fUtils;

  let forkSettings = {
    quickForkEnabled: true,
    autoRenameModal: true,
    nestedTitleMode: 'chain',
    hideResponseActions: false,
    foldersEnabled: true
  };

  let isForkingInProgress = false;
  let activeWatchCleanup = null;
  let activeWatchPendingId = null;
  let activeDeleteCleanup = null;
  let unsubscribeSpaNav = null;
  let focusTimerId = null;
  let toastHideTimerId = null;
  let tornDown = false;
  const handledForkIds = new Set();
  let renameModalState = null;

  function getPendingForkStorage() {
    return chrome.storage && chrome.storage.session ? chrome.storage.session : chrome.storage.local;
  }

  const menuController = fMenu.createForkerMenuController({
    utils,
    fUtils,
    getSettings: () => forkSettings,
    callbacks: {
      isBusy: () => isForkingInProgress,
      setBusy: (val) => {
        isForkingInProgress = Boolean(val);
      },
      onTriggerQuickFork: () => triggerQuickFork(),
      onOpenRenameModal: (opts) => openRenameModal(opts),
      onTriggerUnpinConversation: (conv) => triggerUnpinConversation(conv),
      onTriggerDeleteConversation: (conv) => triggerDeleteConversation(conv)
    }
  });

  function applySettings(raw) {
    const merged =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(raw)
        : null;
    if (merged && typeof merged === 'object') {
      forkSettings.quickForkEnabled = merged.modules?.quickForkEnabled !== false;
      forkSettings.autoRenameModal = merged.fork?.autoRenameModal !== false;
      forkSettings.nestedTitleMode =
        merged.fork?.nestedTitleMode === 'replace' ? 'replace' : 'chain';
      forkSettings.hideResponseActions = Boolean(merged.fork?.hideResponseActions);
      forkSettings.foldersEnabled = merged.modules?.foldersEnabled !== false;
    } else if (raw && typeof raw === 'object') {
      forkSettings.quickForkEnabled = raw.modules?.quickForkEnabled !== false;
      forkSettings.autoRenameModal = raw.fork?.autoRenameModal !== false;
      forkSettings.nestedTitleMode =
        raw.fork?.nestedTitleMode === 'replace' ? 'replace' : 'chain';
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
      menuController.resetTargets();
      menuController.hideContextMenu();
    }
  }

  // --- Quick Fork Trigger ---
  async function triggerQuickFork() {
    if (!forkSettings.quickForkEnabled) return;
    if (isForkingInProgress) return;

    const modelResponse = menuController.resolveTargetModelResponse();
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
        {
          root: getOverlayRoot(),
          attributes: true,
          attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
        }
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
        const hasResponses = Boolean(
          document.querySelector('model-response, [data-test-id="model-response"]')
        );
        if (sidebarItem && (hasResponses || Date.now() - settleStart > 1200)) break;
        if (!isSidebarOpen() && hasResponses && Date.now() - settleStart > 500) break;
        if (
          hasResponses &&
          Date.now() - settleStart > 700 &&
          typeof findActiveConversationTopBarActionsButton === 'function' &&
          findActiveConversationTopBarActionsButton()
        ) {
          break;
        }
        await sleep(160);
      }
      if (tornDown) return;

      const pendingArea = getPendingForkStorage();
      const stillPending = await new Promise((resolve) => {
        pendingArea.get([PENDING_FORK_KEY], (res) => {
          resolve(
            Boolean(!chrome.runtime.lastError && res?.[PENDING_FORK_KEY]?.id === pending.id)
          );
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

      if (
        Date.now() - startedAt > WATCH_TIMEOUT_MS ||
        Date.now() - pending.createdAt > PENDING_FORK_TTL_MS
      ) {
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

  // --- Automated Conversation Rename & Delete in Gemini ---
  async function openConversationActionsMenu(
    convId,
    { allowActiveFallback = false, skipTopBar = false } = {}
  ) {
    let openedSidebarTemporarily = false;
    let expandedChatsToggleBtn = null;
    const canUseTopBar =
      !skipTopBar &&
      allowActiveFallback &&
      typeof findActiveConversationTopBarActionsButton === 'function' &&
      (!convId || getCurrentConversationId() === convId);

    let convItem = findConversationSidebarItem(convId, { allowActiveFallback });

    if (!convItem && canUseTopBar) {
      const topBarBtn = findActiveConversationTopBarActionsButton();
      if (topBarBtn) {
        return {
          ok: true,
          convItem: null,
          actionsBtn: topBarBtn,
          source: 'topbar',
          openedSidebarTemporarily: false,
          expandedChatsToggleBtn: null
        };
      }
    }

    if (!convItem || (allowActiveFallback && !isSidebarOpen())) {
      if (!isSidebarOpen()) {
        const openBtn = findOpenSidebarButton();
        if (openBtn) {
          openBtn.click();
          openedSidebarTemporarily = true;
          await sleep(220);
        }
      }
      convItem = findConversationSidebarItem(convId, { allowActiveFallback });
      if (!convItem && typeof findCollapsedChatsToggleButton === 'function') {
        const collapsedToggle = findCollapsedChatsToggleButton();
        if (collapsedToggle) {
          collapsedToggle.click();
          expandedChatsToggleBtn = collapsedToggle;
          await sleep(220);
        }
      }
      if (!convItem) {
        const found = await waitForCondition(
          () => {
            const row = findConversationSidebarItem(convId, { allowActiveFallback });
            if (row) return { type: 'sidebar', row };
            if (canUseTopBar) {
              const topBtn = findActiveConversationTopBarActionsButton();
              if (topBtn) return { type: 'topbar', btn: topBtn };
            }
            return null;
          },
          allowActiveFallback ? 3500 : 2500,
          80,
          { root: canUseTopBar ? document.body || getSidebarRoot() : getSidebarRoot() }
        );
        if (found?.type === 'topbar') {
          return {
            ok: true,
            convItem: null,
            actionsBtn: found.btn,
            source: 'topbar',
            openedSidebarTemporarily,
            expandedChatsToggleBtn
          };
        }
        convItem = found?.row || null;
      }
    }

    if (!convItem) {
      return { ok: false, notFound: true, openedSidebarTemporarily, expandedChatsToggleBtn };
    }

    convItem.scrollIntoView({ block: 'nearest' });
    convItem.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    convItem.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await sleep(40);

    const actionsBtn =
      (dom?.getConversationActionsButton && dom.getConversationActionsButton(convItem)) ||
      (() => {
        const actionsHost = convItem.querySelector('[data-test-id="actions-menu-button"]');
        return actionsHost
          ? actionsHost.matches('button')
            ? actionsHost
            : actionsHost.querySelector('button')
          : convItem.querySelector('button.mat-mdc-menu-trigger, button[aria-haspopup="menu"]');
      })();

    if (!actionsBtn) {
      return {
        ok: false,
        error: 'Could not open conversation options menu.',
        openedSidebarTemporarily,
        expandedChatsToggleBtn
      };
    }

    return {
      ok: true,
      convItem,
      actionsBtn,
      source: 'sidebar',
      openedSidebarTemporarily,
      expandedChatsToggleBtn
    };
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
      if (!dialog) return;
      if (utils.isExtensionDialog ? utils.isExtensionDialog(dialog) : dialog.hasAttribute?.('data-gem-ext-dialog')) {
        return;
      }
      if (utils.isDialogElementVisible && !utils.isDialogElementVisible(dialog)) return;
      const label = (btn.textContent || btn.getAttribute('aria-label') || '').trim();
      if (/^(cancel|annuler|abbrechen|cancelar|annulla|close|fermer)$/i.test(label)) {
        cleanup();
        return;
      }
      confirmed = true;
      cleanup();
      waitForCondition(
        () => {
          const list = dom?.getConversationsContainer
            ? dom.getConversationsContainer(document)
            : document.querySelector('conversations-list');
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

  async function triggerUnpinConversation(conv) {
    if (!conv || !conv.convId || isForkingInProgress) return;
    isForkingInProgress = true;
    let openedSidebarTemporarily = false;
    let expandedChatsToggleBtn = null;

    try {
      const opened = await openConversationActionsMenu(conv.convId, { allowActiveFallback: false });
      openedSidebarTemporarily = opened.openedSidebarTemporarily;
      expandedChatsToggleBtn = opened.expandedChatsToggleBtn;
      if (!opened.ok) {
        showToast(
          opened.notFound
            ? 'Could not locate this conversation in Conversations to unpin it.'
            : opened.error,
          { variant: opened.notFound ? 'warning' : 'error', duration: 3200 }
        );
        return;
      }

      const rowWasPinned = Boolean(isConversationRowPinned(opened.convItem));
      if (!rowWasPinned) {
        window.dispatchEvent(
          new CustomEvent('gem-conv-unpinned', { detail: { convId: conv.convId } })
        );
        showToast('Conversation is already unpinned.', { variant: 'info', duration: 1800 });
        return;
      }

      document.documentElement.classList.add('gem-fork-hide-overlays');
      opened.actionsBtn.click();

      const unpinMenuItem = await waitForCondition(
        () => findUnpinMenuItem({ assumeRowPinned: rowWasPinned }),
        2500,
        40,
        {
          root: getOverlayRoot(),
          attributes: true,
          attributeFilter: ['data-visible', 'data-open', 'data-popup-open']
        }
      );

      if (!unpinMenuItem) {
        document.documentElement.classList.remove('gem-fork-hide-overlays');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        showToast('Could not find the Unpin option in Gemini’s menu.', { variant: 'error' });
        return;
      }

      const clickTarget = unpinMenuItem.querySelector('gem-menu-item-content') || unpinMenuItem;
      clickTarget.click();
      await sleep(80);
      document.documentElement.classList.remove('gem-fork-hide-overlays');

      const unpinned = await waitForCondition(
        () => {
          const liveRow = findConversationSidebarItem(conv.convId);
          return !liveRow || !isConversationRowPinned(liveRow);
        },
        2500,
        80,
        { root: getSidebarRoot() }
      );

      if (tornDown) return;

      if (unpinned) {
        window.dispatchEvent(
          new CustomEvent('gem-conv-unpinned', { detail: { convId: conv.convId } })
        );
        showToast('Conversation unpinned', { variant: 'success', duration: 2000 });
      } else {
        showToast('Could not confirm unpin. Please try again.', {
          variant: 'warning',
          duration: 2400
        });
      }
    } catch (err) {
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      console.error('[Customizer for Gemini] Unpin automation error:', err);
      showToast('Unexpected error while unpinning conversation.', { variant: 'error' });
    } finally {
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      isForkingInProgress = false;
      if (expandedChatsToggleBtn) {
        await sleep(120);
        if (
          expandedChatsToggleBtn.isConnected &&
          expandedChatsToggleBtn.getAttribute('aria-expanded') === 'true'
        ) {
          expandedChatsToggleBtn.click();
        }
      }
      if (openedSidebarTemporarily) {
        await sleep(180);
        const closeBtn = findCloseSidebarButton();
        if (closeBtn) closeBtn.click();
      }
    }
  }

  async function triggerDeleteConversation(conv) {
    if (!conv || !conv.convId || isForkingInProgress) return;
    isForkingInProgress = true;
    let openedSidebarTemporarily = false;
    let expandedChatsToggleBtn = null;
    let deleteDialogOpened = false;

    try {
      const opened = await openConversationActionsMenu(conv.convId, { allowActiveFallback: false });
      openedSidebarTemporarily = opened.openedSidebarTemporarily;
      expandedChatsToggleBtn = opened.expandedChatsToggleBtn;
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
        attributeFilter: ['data-visible', 'data-open', 'data-popup-open']
      });

      if (!deleteMenuItem) {
        document.documentElement.classList.remove('gem-fork-hide-overlays');
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        showToast('Could not find the Delete option in Gemini’s menu.', { variant: 'error' });
        return;
      }

      deleteMenuItem.click();
      deleteDialogOpened = true;
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      watchNativeDeleteConfirmation(conv.convId);
    } catch (err) {
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      console.error('[Customizer for Gemini] Delete automation error:', err);
      showToast('Unexpected error while opening delete dialog.', { variant: 'error' });
    } finally {
      document.documentElement.classList.remove('gem-fork-hide-overlays');
      isForkingInProgress = false;
      if (!deleteDialogOpened) {
        if (expandedChatsToggleBtn) {
          await sleep(120);
          if (
            expandedChatsToggleBtn.isConnected &&
            expandedChatsToggleBtn.getAttribute('aria-expanded') === 'true'
          ) {
            expandedChatsToggleBtn.click();
          }
        }
        if (openedSidebarTemporarily) {
          await sleep(180);
          const closeBtn = findCloseSidebarButton();
          if (closeBtn) closeBtn.click();
        }
      }
    }
  }

  async function renameConversationInGemini(convId, newTitle) {
    if (!convId || isForkingInProgress) {
      return { ok: false, error: 'Another action is currently in progress.' };
    }
    isForkingInProgress = true;
    let openedSidebarTemporarily = false;
    let expandedChatsToggleBtn = null;
    let keepOverlayVisibleOnExit = false;

    try {
      let opened = await openConversationActionsMenu(convId, { allowActiveFallback: true });
      openedSidebarTemporarily = opened.openedSidebarTemporarily;
      expandedChatsToggleBtn = opened.expandedChatsToggleBtn;
      if (!opened.ok) {
        return {
          ok: false,
          error: opened.notFound
            ? 'Could not locate this conversation in the sidebar.'
            : opened.error
        };
      }

      const openRenameFromActionsBtn = async (btn) => {
        const controlledId = btn.getAttribute?.('aria-controls') || null;
        btn.click();
        return waitForCondition(() => findRenameMenuItem(controlledId), 2500, 40, {
          root: getOverlayRoot(),
          attributes: true,
          attributeFilter: ['data-visible', 'data-open', 'data-popup-open']
        });
      };

      let { convItem, actionsBtn } = opened;
      document.documentElement.classList.add('gem-fork-hide-overlays');
      let renameMenuItem = await openRenameFromActionsBtn(actionsBtn);

      if (!renameMenuItem && opened.source === 'topbar') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await sleep(80);
        const sidebarOpened = await openConversationActionsMenu(convId, {
          allowActiveFallback: true,
          skipTopBar: true
        });
        openedSidebarTemporarily = openedSidebarTemporarily || sidebarOpened.openedSidebarTemporarily;
        expandedChatsToggleBtn = expandedChatsToggleBtn || sidebarOpened.expandedChatsToggleBtn;
        if (sidebarOpened.ok) {
          convItem = sidebarOpened.convItem;
          actionsBtn = sidebarOpened.actionsBtn;
          renameMenuItem = await openRenameFromActionsBtn(actionsBtn);
        }
      }

      if (!renameMenuItem) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { ok: false, error: 'Could not find the Rename option in Gemini’s menu.' };
      }

      const renameClickTarget =
        renameMenuItem.querySelector?.('gem-menu-item-content') || renameMenuItem;
      renameClickTarget.click();

      const dialogRef = await waitForCondition(() => findNativeRenameDialog(convItem), 2500, 40, {
        root: getOverlayRoot()
      });
      if (!dialogRef) {
        return { ok: false, error: 'Gemini’s rename dialog did not open.' };
      }

      const { dialog, input, isInline } = dialogRef;
      setNativeInputValue(input, newTitle);
      await sleep(80);

      const confirmBtn = isInline ? null : findDialogConfirmButton(dialog);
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
      if (expandedChatsToggleBtn && !keepOverlayVisibleOnExit) {
        await sleep(120);
        if (
          expandedChatsToggleBtn.isConnected &&
          expandedChatsToggleBtn.getAttribute('aria-expanded') === 'true'
        ) {
          expandedChatsToggleBtn.click();
        }
      }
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
    backdrop.setAttribute('data-gem-ext-dialog', 'true');
    backdrop.innerHTML = `
      <div id="gem-fork-rename-modal" data-gem-ext-dialog="true" role="dialog" aria-modal="true" aria-labelledby="gem-fork-modal-title">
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
              Cancel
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

    let pointerDownInsideModal = false;

    modal.addEventListener('keydown', (e) => {
      e.stopPropagation();
    });

    backdrop.addEventListener('mousedown', (e) => {
      pointerDownInsideModal = e.target !== backdrop;
    });

    backdrop.addEventListener('click', (e) => {
      const startedInside = pointerDownInsideModal;
      pointerDownInsideModal = false;
      if (!startedInside && e.target === backdrop && !renameModalState?.submitting) {
        dismissRenameModal();
      }
    });

    closeBtn.addEventListener('click', () => dismissRenameModal());
    skipBtn.addEventListener('click', () => closeRenameModal());

    input.addEventListener('input', () => {
      const saveBtn = document.getElementById('gem-fork-save-btn');
      const errorEl = document.getElementById('gem-fork-modal-error');
      const fallbackDefault =
        renameModalState && renameModalState.mode !== 'rename'
          ? renameModalState.defaultTitle || ''
          : '';
      if (saveBtn) saveBtn.disabled = !(input.value.trim() || fallbackDefault);
      if (renameModalState) {
        renameModalState.hadError = false;
      }
      if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.remove('visible');
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!renameModalState || renameModalState.submitting) return;

      const fallbackDefault =
        renameModalState.mode !== 'rename' ? renameModalState.defaultTitle || '' : '';
      const newTitle = input.value.trim() || fallbackDefault;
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

      renameModalState.hadError = true;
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
      const fallbackDefault =
        renameModalState && renameModalState.mode !== 'rename'
          ? renameModalState.defaultTitle || ''
          : '';
      saveBtn.disabled = isSubmitting || !(input?.value?.trim() || fallbackDefault);
      saveBtn.textContent = isSubmitting ? 'Renaming…' : 'Rename';
    }
  }

  function closeRenameModal() {
    const backdrop = document.getElementById('gem-fork-rename-backdrop');
    if (backdrop) backdrop.classList.remove('active');
    renameModalState = null;
  }

  function dismissRenameModal() {
    if (!renameModalState || renameModalState.submitting) return;
    const state = renameModalState;
    closeRenameModal();

    if (state.mode === 'rename' || state.hadError) return;
    const autoTitle = (state.defaultTitle || '').trim();
    if (!autoTitle) return;
    if (state.hasLiveTitle && state.currentTitle && autoTitle === state.currentTitle.trim()) {
      return;
    }

    renameConversationInGemini(state.convId, autoTitle).then((result) => {
      if (tornDown) return;
      if (result.ok) {
        window.dispatchEvent(
          new CustomEvent('gem-conv-renamed', {
            detail: { convId: state.convId, newTitle: autoTitle }
          })
        );
        showToast(`Renamed to “${autoTitle}”`, { variant: 'success', duration: 2400 });
        return;
      }
      if (result.fallbackDialogOpen) return;
      showToast(result.error || 'Could not apply automatic fork title.', {
        variant: 'error',
        duration: 3000
      });
    });
  }

  function openRenameModal({
    convId,
    currentTitle,
    sourceTitle,
    mode = 'fork',
    hasLiveTitle = true
  }) {
    const backdrop = ensureRenameModalDom();
    const titleEl = backdrop.querySelector('#gem-fork-modal-title');
    const subtitleEl = backdrop.querySelector('#gem-fork-modal-subtitle');
    const input = backdrop.querySelector('#gem-fork-rename-input');
    const closeBtn = backdrop.querySelector('#gem-fork-modal-close');
    const skipBtn = backdrop.querySelector('#gem-fork-skip-btn');
    const saveBtn = backdrop.querySelector('#gem-fork-save-btn');
    const errorEl = backdrop.querySelector('#gem-fork-modal-error');

    const isRenameMode = mode === 'rename';
    const defaultForkTitle = isRenameMode
      ? ''
      : typeof buildDefaultForkTitle === 'function'
        ? buildDefaultForkTitle(currentTitle, sourceTitle, {
            nestedMode: forkSettings.nestedTitleMode
          })
        : stripBranchPrefixes(currentTitle) ||
          stripBranchPrefixes(sourceTitle) ||
          currentTitle ||
          '';
    const initialValue = isRenameMode ? currentTitle || '' : defaultForkTitle;

    renameModalState = {
      convId,
      currentTitle: currentTitle || '',
      defaultTitle: defaultForkTitle,
      hasLiveTitle,
      mode,
      submitting: false,
      hadError: false
    };

    if (titleEl) {
      titleEl.textContent = isRenameMode ? 'Rename conversation' : 'Rename forked conversation';
    }
    if (closeBtn) {
      closeBtn.title = isRenameMode ? 'Close (Esc)' : 'Apply default fork title (Esc)';
    }
    if (skipBtn) {
      skipBtn.textContent = 'Cancel';
      skipBtn.style.display = isRenameMode ? '' : 'none';
    }
    if (input) {
      input.placeholder = isRenameMode
        ? 'Enter a new name for this conversation…'
        : defaultForkTitle || 'Enter a name for this branch…';
    }

    if (isRenameMode) {
      subtitleEl.textContent = currentTitle
        ? `Current title: ${currentTitle}`
        : 'Enter a new name for this conversation.';
    } else {
      subtitleEl.textContent = defaultForkTitle
        ? `Default title: ${defaultForkTitle}`
        : 'Give your new forked conversation a clear name.';
    }
    subtitleEl.style.display = 'block';

    errorEl.textContent = '';
    errorEl.classList.remove('visible');

    input.value = initialValue;
    setRenameModalSubmitting(false);

    backdrop.classList.add('active');

    if (focusTimerId) clearTimeout(focusTimerId);
    focusTimerId = setTimeout(() => {
      focusTimerId = null;
      if (tornDown) return;
      input.focus();
      input.select();
    }, 30);
  }

  // --- Chrome Listeners & Lifecycle ---
  function onRuntimeMessage(message) {
    if (!message || !message.action) return;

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

  function onGlobalKeyDown(e) {
    if (e.key !== 'Escape') return;
    if (menuController.isAnyMenuOpen()) {
      e.preventDefault();
      e.stopPropagation();
      menuController.hideContextMenu();
      menuController.hideConvContextMenu();
      return;
    }
    if (renameModalState && !renameModalState.submitting) {
      e.preventDefault();
      e.stopPropagation();
      dismissRenameModal();
    }
  }

  if (typeof document.dispatchEvent === 'function' && typeof Event === 'function') {
    try {
      document.dispatchEvent(new Event('gem-ext-forker-teardown'));
    } catch (_) {}
  }
  const onSupersededForkerTeardown = () => {
    try {
      window.__gemForkerTeardown?.();
    } catch (_) {}
  };
  document.addEventListener('gem-ext-forker-teardown', onSupersededForkerTeardown, { once: true });

  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  chrome.storage.onChanged.addListener(onStorageChanged);
  document.addEventListener('keydown', onGlobalKeyDown, true);
  unsubscribeSpaNav = onSpaNavigate(() => {
    stopDeleteConfirmationWatch();
    menuController.resetTargets();
    menuController.hideContextMenu();
    menuController.hideConvContextMenu();
  }, 2000);

  window.__gemForkerTeardown = () => {
    tornDown = true;
    stopActiveWatch();
    stopDeleteConfirmationWatch();
    closeRenameModal();
    if (focusTimerId) clearTimeout(focusTimerId);
    if (toastHideTimerId) clearTimeout(toastHideTimerId);
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    menuController.destroy();
    document.removeEventListener('gem-ext-forker-teardown', onSupersededForkerTeardown);
    document.removeEventListener('keydown', onGlobalKeyDown, true);
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
      chrome.storage.onChanged.removeListener(onStorageChanged);
    } catch (_) {}
    const renameBackdrop = document.getElementById('gem-fork-rename-backdrop');
    if (renameBackdrop) renameBackdrop.remove();
  };

  log(`forker.js v${FORKER_VERSION} initialized on`, window.location.href);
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

      if (pending.accountIndex && pending.accountIndex !== getActiveAccountIndex()) return;
      startWatchingForForkCompletion(pending);
    });
  });
})();
