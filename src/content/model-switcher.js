(() => {
  'use strict';

  if (window.self !== window.top) return;
  const MODEL_SWITCHER_VERSION = 23;
  if (window.__gemModelSwitcherVersion >= MODEL_SWITCHER_VERSION) return;
  if (typeof window.__gemModelSwitcherTeardown === 'function') {
    try {
      window.__gemModelSwitcherTeardown();
    } catch (_) {}
  }
  window.__gemModelSwitcherVersion = MODEL_SWITCHER_VERSION;

  const settingsLib = window.GeminiCustomizerSettings;
  const utils = window.GeminiCustomizerUtils;
  const matcher = window.GeminiModelMatcher;
  const modelDom = window.GeminiModelDom;
  const modelPillsLib = window.GeminiModelPills;
  if (!matcher || !modelDom || !modelPillsLib) return;

  const STORAGE_KEY = settingsLib ? settingsLib.STORAGE_KEY : 'customizerSettings';
  const CATALOG_STORAGE_KEY = 'discoveredGeminiModels';

  const {
    cleanText,
    normalizeText,
    slugify,
    stripLeadingNumber,
    buildModelUrlParam,
    findBestModel,
    scoreThinkingLevelMatch,
    findBestThinkingLevel,
    splitModelAndLevelQuery,
    normalizeCatalogOptions
  } = matcher;

  const {
    getOverlayWaitRoot,
    getComposerWaitRoot,
    captureEditableFocus,
    restoreEditableFocus,
    findModeSwitcherButton,
    isNativeDialogOpen,
    getCurrentButtonLabel,
    findOpenModeMenu,
    extractModeItems,
    findThinkingTrigger,
    readThinkingLevelFromTrigger,
    parseThinkingItem,
    extractThinkingItems,
    clickMenuItem,
    getControlledThinkingSubmenu,
    isModeSwitcherMenuItem,
    openModeMenu: openModeMenuBase,
    closeModeMenu,
    openThinkingSubmenu,
    createPeriodicPickerGuard
  } = modelDom;

  const initialLocationState = (utils && typeof utils.getInitialLocationState === 'function'
    ? utils.getInitialLocationState()
    : null) || {
    href: window.location.href,
    pathname: window.location.pathname,
    search: window.location.search,
    capturedAt: Date.now()
  };

  let switcherSettings = {
    enabled: true,
    defaultModel: '',
    defaultThinkingLevel: '',
    showToast: true,
    disableLongPressEasterEgg: true,
    quickPillsEnabled: false,
    quickPills: []
  };

  let activeModelState = {
    modelSlug: '',
    modelModeId: '',
    modelLabel: '',
    modelSublabel: '',
    levelSlug: '',
    levelLabel: '',
    buttonLabel: ''
  };

  let cachedCatalog = null;
  let initialBootComplete = false;
  let isOperationRunning = false;
  let operationDonePromise = Promise.resolve();
  let resolveOperationDone = null;
  let lastAppliedRouteSignature = null;
  let lastObservedHref = window.location.href;
  let lastObservedPathname = window.location.pathname;
  let unsubscribeSpaNav = null;
  let userSwitchVerifyTimer = null;
  let newChatApplyTimer = null;
  let defaultVerifyTimer = null;
  let bootTimeoutId = null;
  let lastUserMenuItemClickTs = 0;
  let lastManualSwitchTs = 0;
  let tornDown = false;

  function cancelDefaultVerifyTimer() {
    if (defaultVerifyTimer) {
      clearTimeout(defaultVerifyTimer);
      defaultVerifyTimer = null;
    }
  }

  function beginOperationLock() {
    isOperationRunning = true;
    operationDonePromise = new Promise((resolve) => {
      resolveOperationDone = resolve;
    });
  }

  function endOperationLock() {
    isOperationRunning = false;
    const done = resolveOperationDone;
    resolveOperationDone = null;
    if (done) done();
  }

  function waitForOperationLock(timeoutMs = 3000) {
    if (!isOperationRunning) return Promise.resolve(true);
    return Promise.race([
      operationDonePromise.then(() => !isOperationRunning),
      sleep(timeoutMs).then(() => !isOperationRunning)
    ]);
  }

  const log = utils ? utils.log : () => {};
  const sleep = utils ? utils.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
  const onSpaNavigate = utils ? utils.onSpaNavigate : () => () => {};
  const sharedShowToast = utils ? utils.showToast : () => {};
  const waitForCondition = utils.waitForCondition;
  const findNewChatControlFromTarget = utils
    ? utils.findNewChatControlFromTarget
    : () => null;

  function isNewChatPathname(pathname = window.location.pathname) {
    return /^\/(?:u\/\d+\/)?(?:app\/?)?$/.test(pathname);
  }

  function isChatRoutePathname(pathname = window.location.pathname) {
    if (
      /^\/(?:u\/\d+\/)?(?:usage|faq|updates|privacy|terms|help|extensions|saved-info|settings)(?:\/|$)/i.test(
        pathname
      )
    ) {
      return false;
    }
    return (
      /^\/(?:u\/\d+\/)?(?:app|gem)(?:\/|$)/i.test(pathname) ||
      /^\/(?:u\/\d+\/)?$/.test(pathname)
    );
  }

  const periodicGuard = createPeriodicPickerGuard({
    isEnabled: () => Boolean(switcherSettings.enabled && switcherSettings.disableLongPressEasterEgg),
    isOperationRunning: () => isOperationRunning,
    isTornDown: () => tornDown,
    getLastUserMenuClickTs: () => lastUserMenuItemClickTs
  });

  function openModeMenu(modeBtn) {
    return openModeMenuBase(modeBtn, {
      onBeforeOpen: (durationMs) => periodicGuard.armPeriodicAudioMute(durationMs),
      onWaitTick: () => periodicGuard.dismissCompactPeriodicPickerIfOpen()
    });
  }

  function updateActiveModelState({ modelOpt = null, levelOpt = null, buttonLabel = '' } = {}) {
    if (modelOpt) {
      activeModelState.modelSlug = modelOpt.slug || '';
      activeModelState.modelModeId = modelOpt.modeId || '';
      activeModelState.modelLabel = modelOpt.label || '';
      activeModelState.modelSublabel = modelOpt.sublabel || '';
    }
    if (levelOpt !== undefined) {
      if (levelOpt) {
        activeModelState.levelSlug = levelOpt.slug || levelOpt.canonical || '';
        activeModelState.levelLabel = levelOpt.label || '';
      } else {
        activeModelState.levelSlug = '';
        activeModelState.levelLabel = '';
      }
    }
    if (buttonLabel) {
      activeModelState.buttonLabel = buttonLabel;
    }
    return buildModelUrlParam(activeModelState.modelSlug, activeModelState.levelSlug);
  }

  function stripModelUrlParams() {
    try {
      const url = new URL(window.location.href);
      let changed = false;
      for (const key of ['model', 'mode', 'thinking', 'level']) {
        if (url.searchParams.has(key)) {
          url.searchParams.delete(key);
          changed = true;
        }
      }
      if (changed) {
        window.history.replaceState(window.history.state, '', url.toString());
        lastObservedHref = window.location.href;
        lastObservedPathname = window.location.pathname;
      }
      return changed;
    } catch (err) {
      console.warn('[Customizer for Gemini] Failed to clean ?model= URL param:', err);
      return false;
    }
  }

  function getUrlModelParams(search = window.location.search) {
    const params = new URLSearchParams(search || '');
    const rawModel = (params.get('model') || params.get('mode') || '').trim();
    const rawLevel = (params.get('thinking') || params.get('level') || '').trim();
    return {
      model: rawModel,
      level: rawLevel,
      hasParams: Boolean(rawModel || rawLevel)
    };
  }

  function showToast(message, variant = 'info', duration = 2400) {
    if (!switcherSettings.showToast && variant !== 'error') return;
    sharedShowToast(message, { variant, duration });
  }

  // --- Persist Discovered Catalog ---
  function saveCatalogToStorage(models, thinkingLevels, buttonLabel) {
    const payload = {
      updatedAt: Date.now(),
      accountIndex: getActiveAccountIndex(),
      currentButtonLabel: buttonLabel || '',
      models: (models || [])
        .filter((m) => !m.isLocked)
        .map((m) => ({
          modeId: m.modeId,
          label: m.label,
          sublabel: m.sublabel,
          displayName: m.displayName,
          slug: m.slug,
          selected: m.selected
        })),
      thinkingLevels: (thinkingLevels || []).map((t) => ({
        label: t.label,
        sublabel: t.sublabel,
        slug: t.slug,
        canonical: t.canonical || null,
        selected: t.selected
      }))
    };

    cachedCatalog = payload;

    try {
      chrome.storage.local.set({ [CATALOG_STORAGE_KEY]: payload });
    } catch (_) {}

    return payload;
  }

  function matchButtonLabelToCatalog(buttonLabel) {
    const cleanBtn = cleanText(buttonLabel);
    if (!cleanBtn || !cachedCatalog || !Array.isArray(cachedCatalog.models)) return null;
    if (!normalizeText(cleanBtn)) return null;

    const catalogOpts = normalizeCatalogOptions(cachedCatalog.models);
    const match = findBestModel(cleanBtn, catalogOpts);
    return match && match.score >= 500 ? match.option : null;
  }

  // --- Active Model Resolution ---
  function getActiveModelInfo() {
    const modeBtn = findModeSwitcherButton();
    const liveBtnLabel = getCurrentButtonLabel(modeBtn);
    const catalogOpts = normalizeCatalogOptions(cachedCatalog?.models);

    if (liveBtnLabel) {
      const matchedFromLive = matchButtonLabelToCatalog(liveBtnLabel);
      if (matchedFromLive) {
        const sameAsCurrent =
          activeModelState.modelSlug &&
          (matchedFromLive.slug === activeModelState.modelSlug ||
            (matchedFromLive.modeId && matchedFromLive.modeId === activeModelState.modelModeId));
        if (!sameAsCurrent) {
          const fallbackSelectedLevel =
            matchedFromLive.slug === 'auto'
              ? null
              : cachedCatalog?.thinkingLevels?.find((t) => t.selected) || null;
          updateActiveModelState({
            modelOpt: matchedFromLive,
            levelOpt: fallbackSelectedLevel,
            buttonLabel: liveBtnLabel
          });
        } else {
          activeModelState.buttonLabel = liveBtnLabel;
        }
      } else if (
        !activeModelState.modelSlug ||
        (activeModelState.buttonLabel &&
          normalizeText(activeModelState.buttonLabel) !== normalizeText(liveBtnLabel))
      ) {
        activeModelState.buttonLabel = liveBtnLabel;
        activeModelState.modelSlug = slugify(
          stripLeadingNumber(normalizeText(liveBtnLabel)) || liveBtnLabel
        );
        activeModelState.modelLabel = liveBtnLabel;
        activeModelState.modelSublabel = '';
        activeModelState.modelModeId = '';
        activeModelState.levelSlug = '';
        activeModelState.levelLabel = '';
      }
    } else if (!activeModelState.modelSlug && catalogOpts.length > 0) {
      const selectedModel = catalogOpts.find((m) => m.selected);
      if (selectedModel) {
        const selectedLevel =
          selectedModel.slug === 'auto'
            ? null
            : cachedCatalog?.thinkingLevels?.find((t) => t.selected) || null;
        updateActiveModelState({
          modelOpt: selectedModel,
          levelOpt: selectedLevel,
          buttonLabel: cachedCatalog?.currentButtonLabel || ''
        });
      }
    }

    return {
      modelSlug: activeModelState.modelSlug || '',
      modelModeId: activeModelState.modelModeId || '',
      label: activeModelState.modelLabel || '',
      sublabel: activeModelState.modelSublabel || '',
      levelSlug: activeModelState.levelSlug || '',
      levelLabel: activeModelState.levelLabel || '',
      buttonLabel: liveBtnLabel || activeModelState.buttonLabel || ''
    };
  }

  // --- Core Actions: Scan & Switch ---
  async function scanAvailableModels(options = {}) {
    const { silent = false, restoreFocus = false } = options;

    if (isOperationRunning) {
      return { ok: false, error: 'Model switcher is busy.' };
    }

    const modeBtn = await waitForCondition(
      () => findModeSwitcherButton(),
      silent ? 2500 : 4000,
      80,
      {
        root: getComposerWaitRoot()
      }
    );
    if (!modeBtn) {
      return { ok: false, error: 'Model picker not found on this Gemini page.' };
    }

    if (
      silent &&
      (isNativeDialogOpen() ||
        modeBtn.getAttribute('aria-expanded') === 'true' ||
        findOpenModeMenu(modeBtn))
    ) {
      return { ok: false, skipped: true };
    }

    const prevFocus = restoreFocus ? captureEditableFocus() : null;
    beginOperationLock();
    periodicGuard.armPeriodicAudioMute(2000);
    periodicGuard.attachObserver();
    document.documentElement.classList.add('gem-model-hide-overlays');
    try {
      const modeMenu = await openModeMenu(modeBtn);
      if (!modeMenu) {
        return { ok: false, error: 'Could not open Gemini model menu.' };
      }

      const models = extractModeItems(modeMenu);
      let thinkingLevels = [];
      let selectedLevel = null;

      const thinkingTrigger = findThinkingTrigger(modeMenu);
      let openedSubmenu = null;
      if (thinkingTrigger) {
        const triggerLevel = readThinkingLevelFromTrigger(thinkingTrigger);
        if (silent && triggerLevel && cachedCatalog?.thinkingLevels?.length > 0) {
          selectedLevel = triggerLevel;
          thinkingLevels = cachedCatalog.thinkingLevels.map((t) => ({
            ...t,
            selected:
              (t.canonical && t.canonical === triggerLevel.canonical) ||
              t.slug === triggerLevel.slug
          }));
        } else {
          openedSubmenu = await openThinkingSubmenu(thinkingTrigger, modeMenu);
          if (openedSubmenu) {
            thinkingLevels = extractThinkingItems(openedSubmenu);
            selectedLevel = thinkingLevels.find((t) => t.selected) || triggerLevel || null;
          } else if (triggerLevel) {
            selectedLevel = triggerLevel;
          }
        }
      }

      const btnLabel = getCurrentButtonLabel(modeBtn);
      const catalog = saveCatalogToStorage(models, thinkingLevels, btnLabel);
      await closeModeMenu(modeBtn, { thinkingTrigger, modeMenu, submenu: openedSubmenu });

      const selectedModel = models.find((m) => m.selected && !m.isLocked) || null;
      if (selectedModel) {
        updateActiveModelState({
          modelOpt: selectedModel,
          levelOpt: selectedLevel,
          buttonLabel: btnLabel
        });
      }

      return { ok: true, catalog };
    } catch (err) {
      console.error('[Customizer for Gemini] Model scan error:', err);
      return { ok: false, error: 'Failed to scan models.' };
    } finally {
      document.documentElement.classList.remove('gem-model-hide-overlays');
      endOperationLock();
      if (restoreFocus && prevFocus) {
        restoreEditableFocus(prevFocus);
      }
    }
  }

  async function applyTargetModel({ modelQuery = '', levelQuery = '', source = 'url' }) {
    if (!modelQuery && !levelQuery) return { ok: true, skipped: true };
    if (source === 'manual' || source === 'url') {
      lastManualSwitchTs = Date.now();
      cancelDefaultVerifyTimer();
    }
    if (isOperationRunning) {
      await waitForOperationLock(3000);
      if (isOperationRunning) return { ok: false, error: 'Model switcher busy.' };
    }

    let modeBtn = await waitForCondition(() => findModeSwitcherButton(), 8000, 100, {
      root: getComposerWaitRoot()
    });
    if (!modeBtn) {
      return { ok: false, error: 'Model selector button not found.' };
    }

    if (source === 'default' && !getCurrentButtonLabel(modeBtn)) {
      await waitForCondition(
        () => {
          const liveBtn =
            modeBtn.isConnected === false ? findModeSwitcherButton() || modeBtn : modeBtn;
          return Boolean(getCurrentButtonLabel(liveBtn));
        },
        1200,
        50,
        { root: getComposerWaitRoot() }
      );
      const refreshedBtn = findModeSwitcherButton();
      if (refreshedBtn) modeBtn = refreshedBtn;
    }

    const prevFocus = captureEditableFocus();

    if (source === 'default') {
      const userHasTyped = Boolean(
        prevFocus && (prevFocus.value || prevFocus.innerText || '').trim().length > 0
      );
      if (userHasTyped) {
        return { ok: true, skipped: true, reason: 'user_typed' };
      }
      const hasOpenUi =
        isNativeDialogOpen() ||
        modeBtn.getAttribute('aria-expanded') === 'true' ||
        Boolean(findOpenModeMenu(modeBtn)) ||
        Boolean(
          document.querySelector(
            '.cdk-overlay-container [role="menu"], .cdk-overlay-popover[data-visible="true"] [role="menu"], gem-menu[data-visible="true"]'
          )
        );
      if (hasOpenUi) {
        return { ok: true, skipped: true, reason: 'open_ui' };
      }
    }

    beginOperationLock();
    periodicGuard.armPeriodicAudioMute(2400);
    periodicGuard.attachObserver();
    document.documentElement.classList.add('gem-model-hide-overlays');

    try {
      let modeMenu = await openModeMenu(modeBtn);
      if (!modeMenu && source === 'default') {
        await sleep(220);
        const refreshedBtn = findModeSwitcherButton();
        if (refreshedBtn) modeBtn = refreshedBtn;
        modeMenu = await openModeMenu(modeBtn);
      }
      if (!modeMenu) {
        return { ok: false, error: 'Could not open model menu.' };
      }

      let modelOptions = extractModeItems(modeMenu);
      if (modelOptions.length === 0) {
        await waitForCondition(() => extractModeItems(modeMenu).length > 0, 400, 20, {
          root: modeMenu
        });
        modelOptions = extractModeItems(modeMenu);
      }
      const { modelQuery: resolvedModelQuery, levelQuery: resolvedLevelQuery } =
        splitModelAndLevelQuery(modelQuery, levelQuery, modelOptions);

      let chosenModel = null;
      let modelChanged = false;

      if (resolvedModelQuery) {
        const match = findBestModel(resolvedModelQuery, modelOptions);
        if (!match) {
          saveCatalogToStorage(
            modelOptions,
            cachedCatalog?.thinkingLevels || [],
            getCurrentButtonLabel(modeBtn)
          );
          await closeModeMenu(modeBtn);
          if (source === 'url' || source === 'manual') {
            showToast(`Model “${resolvedModelQuery}” not found`, 'error', 3000);
          }
          return { ok: false, error: `Model "${resolvedModelQuery}" not found.` };
        }

        chosenModel = match.option;
        if (!chosenModel.selected) {
          const prevBtnLabel = getCurrentButtonLabel(modeBtn);
          clickMenuItem(chosenModel.el);
          modelChanged = true;
          await waitForCondition(
            () => !findOpenModeMenu(modeBtn) || getCurrentButtonLabel(modeBtn) !== prevBtnLabel,
            900,
            16,
            {
              root: modeBtn.closest('bard-mode-switcher') || getOverlayWaitRoot(),
              attributes: true,
              attributeFilter: ['data-visible', 'aria-expanded']
            }
          );
          if (resolvedLevelQuery) {
            await sleep(50);
          }
        }
      } else {
        chosenModel = modelOptions.find((m) => m.selected && !m.isLocked) || null;
      }

      let chosenLevel = null;
      let levelChanged = false;
      let discoveredLevels = [];
      let thinkingTrigger = null;
      let openedSubmenu = null;

      if (resolvedLevelQuery) {
        modeMenu = findOpenModeMenu(modeBtn);
        if (!modeMenu) {
          modeMenu = await openModeMenu(modeBtn);
          if (modeMenu) {
            modelOptions = extractModeItems(modeMenu);
          }
        }

        if (modeMenu) {
          thinkingTrigger = await waitForCondition(
            () => findThinkingTrigger(modeMenu),
            500,
            16,
            { root: modeMenu }
          );

          if (!thinkingTrigger && !findOpenModeMenu(modeBtn)) {
            modeMenu = await openModeMenu(modeBtn);
            if (modeMenu) {
              modelOptions = extractModeItems(modeMenu);
              thinkingTrigger = await waitForCondition(
                () => findThinkingTrigger(modeMenu),
                500,
                16,
                { root: modeMenu }
              );
            }
          }
          if (thinkingTrigger) {
            const currentTriggerLevel = readThinkingLevelFromTrigger(thinkingTrigger);
            if (
              currentTriggerLevel &&
              scoreThinkingLevelMatch(resolvedLevelQuery, currentTriggerLevel) >= 900
            ) {
              chosenLevel = currentTriggerLevel;
            } else {
              openedSubmenu = await openThinkingSubmenu(thinkingTrigger, modeMenu);
              if (openedSubmenu) {
                discoveredLevels = extractThinkingItems(openedSubmenu);
                const levelMatch = findBestThinkingLevel(resolvedLevelQuery, discoveredLevels);
                if (levelMatch) {
                  chosenLevel = levelMatch.option;
                  if (!chosenLevel.selected) {
                    clickMenuItem(chosenLevel.el);
                    levelChanged = true;
                    await waitForCondition(() => !findOpenModeMenu(modeBtn), 240, 16, {
                      root: modeBtn.closest('bard-mode-switcher') || getOverlayWaitRoot(),
                      attributes: true,
                      attributeFilter: ['data-visible', 'aria-expanded']
                    });
                  }
                } else if (source === 'url' || source === 'manual') {
                  showToast(`Thinking level “${resolvedLevelQuery}” not found`, 'error', 2800);
                }
              }
            }
          }
        }
      }

      periodicGuard.dismissCompactPeriodicPickerIfOpen();
      await closeModeMenu(modeBtn, { thinkingTrigger, modeMenu, submenu: openedSubmenu });

      if (chosenModel) {
        modelOptions.forEach((m) => {
          m.selected = m.modeId === chosenModel.modeId;
        });
      }
      const levelsToPersist =
        discoveredLevels.length > 0 ? discoveredLevels : cachedCatalog?.thinkingLevels || [];
      const activeLevel = chosenLevel || levelsToPersist.find((t) => t.selected) || null;
      if (activeLevel && discoveredLevels.length > 0) {
        discoveredLevels.forEach((t) => {
          t.selected = t.slug === activeLevel.slug || t.label === activeLevel.label;
        });
      }
      const btnLabel = getCurrentButtonLabel(modeBtn);
      const catalog = saveCatalogToStorage(modelOptions, levelsToPersist, btnLabel);

      if (chosenModel) {
        updateActiveModelState({
          modelOpt: chosenModel,
          levelOpt: activeLevel,
          buttonLabel: btnLabel
        });
      }
      quickPills.updateActiveState();

      if (modelChanged || levelChanged || source === 'manual') {
        const modelLabel = chosenModel
          ? chosenModel.sublabel && chosenModel.labelNorm !== 'auto'
            ? chosenModel.sublabel
            : chosenModel.label
          : btnLabel;
        const summary = activeLevel ? `${modelLabel} • ${activeLevel.label}` : modelLabel;
        showToast(`Model: ${summary}`, 'success', 2200);
      }

      log('model-switcher applied:', {
        source,
        requested: { modelQuery, levelQuery },
        chosenModel: chosenModel?.slug || null,
        chosenLevel: activeLevel?.slug || null,
        modelChanged,
        levelChanged
      });

      return { ok: true, modelChanged, levelChanged, catalog, chosenModel, btnLabel };
    } catch (err) {
      console.error('[Customizer for Gemini] Failed to apply model:', err);
      return { ok: false, error: 'Failed to switch model.' };
    } finally {
      periodicGuard.armPeriodicAudioMute(1200);
      periodicGuard.dismissCompactPeriodicPickerIfOpen();
      document.documentElement.classList.remove('gem-model-hide-overlays');
      endOperationLock();
      if (prevFocus) {
        restoreEditableFocus(prevFocus);
      }
    }
  }

  const quickPills = modelPillsLib.createQuickPillsController({
    matcher,
    modelDom,
    waitForCondition,
    isTornDown: () => tornDown,
    isOperationRunning: () => isOperationRunning,
    isChatRoutePathname,
    getSwitcherSettings: () => switcherSettings,
    getCachedCatalog: () => cachedCatalog,
    getActiveModelInfo,
    applyTargetModel
  });

  // --- Live Active Model Tracking ---
  function onUserModeMenuClick(e) {
    if (isOperationRunning || !switcherSettings.enabled) return;

    const menuItem = e.target?.closest?.('gem-menu-item[role="menuitemradio"]');
    if (!menuItem || !isModeSwitcherMenuItem(menuItem)) return;

    const isLocked =
      /^upsell_/i.test(menuItem.getAttribute('data-mode-id') || '') ||
      menuItem.getAttribute('aria-disabled') === 'true' ||
      Boolean(
        menuItem.querySelector('mat-icon[fonticon="lock"], mat-icon[data-mat-icon-name="lock"]')
      );
    if (isLocked) return;

    periodicGuard.armPeriodicAudioMute(1800);
    lastUserMenuItemClickTs = Date.now();
    cancelDefaultVerifyTimer();
    periodicGuard.attachObserver();

    const modeBtn = findModeSwitcherButton();
    const btnLabel = getCurrentButtonLabel(modeBtn);
    const openModeMenuEl = findOpenModeMenu(modeBtn);
    const controlledSubmenuEl = getControlledThinkingSubmenu(openModeMenuEl);
    const isThinkingSubmenuItem =
      Boolean(menuItem.closest('.submenu-container')) ||
      Boolean(controlledSubmenuEl && controlledSubmenuEl.contains(menuItem));

    if (isThinkingSubmenuItem) {
      const clickedLevel = parseThinkingItem(menuItem);
      const modeMenu = findOpenModeMenu(modeBtn);
      let activeModel = null;
      if (modeMenu) {
        const models = extractModeItems(modeMenu);
        activeModel = models.find((m) => m.selected && !m.isLocked) || null;
      }
      if (!activeModel && activeModelState.modelSlug) {
        activeModel = {
          slug: activeModelState.modelSlug,
          modeId: activeModelState.modelModeId,
          label: activeModelState.modelLabel,
          sublabel: activeModelState.modelSublabel
        };
      }
      if (!activeModel) {
        activeModel = matchButtonLabelToCatalog(btnLabel);
      }

      if (activeModel && clickedLevel.slug) {
        updateActiveModelState({
          modelOpt: activeModel,
          levelOpt: clickedLevel,
          buttonLabel: btnLabel
        });
        quickPills.updateActiveState();
        if (cachedCatalog && Array.isArray(cachedCatalog.thinkingLevels)) {
          cachedCatalog.thinkingLevels.forEach((t) => {
            t.selected = t.slug === clickedLevel.slug || t.label === clickedLevel.label;
          });
          try {
            chrome.storage.local.set({ [CATALOG_STORAGE_KEY]: cachedCatalog });
          } catch (_) {}
        }
      }
      return;
    }

    const modeMenu =
      menuItem.closest('gem-menu[data-test-id="gem-mode-menu"], gem-menu') ||
      findOpenModeMenu(modeBtn);
    if (!modeMenu) return;

    const allModels = extractModeItems(modeMenu);
    const clickedModel = allModels.find((m) => m.el === menuItem);
    if (!clickedModel || clickedModel.isLocked) return;

    const isAuto = clickedModel.slug === 'auto';
    const triggerLevel = !isAuto
      ? readThinkingLevelFromTrigger(findThinkingTrigger(modeMenu))
      : null;
    const optimisticLevel = isAuto
      ? null
      : triggerLevel ||
        (activeModelState.levelSlug
          ? { slug: activeModelState.levelSlug, label: activeModelState.levelLabel }
          : null);

    updateActiveModelState({
      modelOpt: clickedModel,
      levelOpt: optimisticLevel,
      buttonLabel: ''
    });
    quickPills.updateActiveState();

    allModels.forEach((m) => {
      m.selected = m.el === menuItem;
    });

    if (userSwitchVerifyTimer) clearTimeout(userSwitchVerifyTimer);
    userSwitchVerifyTimer = setTimeout(() => {
      userSwitchVerifyTimer = null;
      if (tornDown) return;
      const latestBtn = findModeSwitcherButton();
      const latestLabel = getCurrentButtonLabel(latestBtn) || btnLabel;
      if (latestLabel) {
        activeModelState.buttonLabel = latestLabel;
      }
      saveCatalogToStorage(allModels, cachedCatalog?.thinkingLevels || [], latestLabel);
      quickPills.updateActiveState();
    }, 360);
  }

  // --- Route & Lifecycle Orchestration ---
  async function evaluateAndApplyForCurrentRoute(isInitialBoot = false, prevPathname = null) {
    if (!switcherSettings.enabled) return;
    if (!isChatRoutePathname(window.location.pathname)) return;

    let urlParams = getUrlModelParams(window.location.search);

    if (isInitialBoot && !urlParams.hasParams) {
      const initialParams = getUrlModelParams(initialLocationState.search);
      if (initialParams.hasParams && Date.now() - initialLocationState.capturedAt < 10000) {
        urlParams = initialParams;
      }
    }

    if (urlParams.hasParams) {
      stripModelUrlParams();
      const sig = `url|${window.location.pathname}|${urlParams.model}|${urlParams.level}`;
      if (lastAppliedRouteSignature === sig) return;
      lastAppliedRouteSignature = sig;
      await applyTargetModel({
        modelQuery: urlParams.model,
        levelQuery: urlParams.level,
        source: 'url'
      });
      return;
    }

    const hasDefault = Boolean(
      switcherSettings.defaultModel || switcherSettings.defaultThinkingLevel
    );
    const enteredNewChat =
      isNewChatPathname(window.location.pathname) &&
      (isInitialBoot || prevPathname !== window.location.pathname);

    if (hasDefault && enteredNewChat) {
      await applyDefaultModelForNewChat({ allowVerifyRetry: true });
    }
  }

  function doesButtonLabelMatchExpected(liveBtnLabel, expectedModelOpt, expectedBtnLabel) {
    const cleanLive = cleanText(liveBtnLabel);
    if (!cleanLive) return true;
    if (expectedBtnLabel && normalizeText(cleanLive) === normalizeText(expectedBtnLabel)) {
      return true;
    }
    if (expectedModelOpt) {
      const matched = matchButtonLabelToCatalog(cleanLive);
      if (matched) {
        if (expectedModelOpt.modeId && matched.modeId === expectedModelOpt.modeId) return true;
        if (expectedModelOpt.slug && matched.slug === expectedModelOpt.slug) return true;
        return false;
      }
      if (matcher.scoreModelMatch(cleanLive, { ...expectedModelOpt, isLocked: false }) >= 500) {
        return true;
      }
    }
    return false;
  }

  async function applyDefaultModelForNewChat({ allowVerifyRetry = true } = {}) {
    if (tornDown || !switcherSettings.enabled) return;
    if (!switcherSettings.defaultModel && !switcherSettings.defaultThinkingLevel) return;
    if (!isNewChatPathname(window.location.pathname)) return;

    const sig = `default|${window.location.pathname}|${switcherSettings.defaultModel}|${switcherSettings.defaultThinkingLevel}`;
    if (allowVerifyRetry && lastAppliedRouteSignature === sig) return;

    cancelDefaultVerifyTimer();
    const attemptStartedAt = Date.now();
    const result = await applyTargetModel({
      modelQuery: switcherSettings.defaultModel,
      levelQuery: switcherSettings.defaultThinkingLevel,
      source: 'default'
    });

    if (tornDown || !isNewChatPathname(window.location.pathname)) return;

    if (result?.ok && !result.skipped) {
      lastAppliedRouteSignature = sig;
    }

    if (!allowVerifyRetry || result?.reason === 'user_typed') return;

    const verifyDelayMs = result?.ok && !result.skipped ? 750 : 650;
    const expectedModel = result?.chosenModel || null;
    const expectedBtnLabel = result?.btnLabel || '';

    defaultVerifyTimer = setTimeout(async () => {
      defaultVerifyTimer = null;
      if (tornDown || !switcherSettings.enabled || isOperationRunning) return;
      if (!isNewChatPathname(window.location.pathname)) return;
      if (lastUserMenuItemClickTs >= attemptStartedAt || lastManualSwitchTs >= attemptStartedAt) {
        return;
      }
      const prevFocus = captureEditableFocus();
      if (prevFocus && (prevFocus.value || prevFocus.innerText || '').trim().length > 0) {
        return;
      }

      const needsRetry =
        !result?.ok ||
        result?.skipped ||
        (Boolean(expectedModel || expectedBtnLabel) &&
          !doesButtonLabelMatchExpected(
            getCurrentButtonLabel(findModeSwitcherButton()),
            expectedModel,
            expectedBtnLabel
          ));

      if (!needsRetry) return;

      lastAppliedRouteSignature = null;
      await applyDefaultModelForNewChat({ allowVerifyRetry: false });
    }, verifyDelayMs);
  }

  function scheduleNewChatDefaultApply(delayMs = 260) {
    if (!switcherSettings.enabled) return;
    if (!switcherSettings.defaultModel && !switcherSettings.defaultThinkingLevel) return;
    if (newChatApplyTimer) clearTimeout(newChatApplyTimer);
    cancelDefaultVerifyTimer();
    lastAppliedRouteSignature = null;
    newChatApplyTimer = setTimeout(() => {
      newChatApplyTimer = null;
      if (!switcherSettings.enabled || !isNewChatPathname(window.location.pathname)) return;
      stripModelUrlParams();
      applyDefaultModelForNewChat({ allowVerifyRetry: true });
    }, delayMs);
  }

  function onNewChatSameTabClick(e) {
    if (!initialBootComplete || !switcherSettings.enabled) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (!switcherSettings.defaultModel && !switcherSettings.defaultThinkingLevel) return;
    if (!findNewChatControlFromTarget(e.target)) return;
    scheduleNewChatDefaultApply(300);
  }

  window.GeminiModelSwitcher = {
    getActiveModelInfo
  };

  function handleSpaNavigation({ href, pathname, prevPathname }) {
    if (!initialBootComplete) return;
    lastObservedHref = href;
    lastObservedPathname = pathname;
    quickPills.render();
    periodicGuard.attachObserver();
    quickPills.scheduleActiveSync(450);

    if (isNewChatPathname(pathname) && prevPathname !== pathname) {
      lastAppliedRouteSignature = null;
      const urlParams = getUrlModelParams(window.location.search);
      if (
        !urlParams.hasParams &&
        switcherSettings.enabled &&
        (switcherSettings.defaultModel || switcherSettings.defaultThinkingLevel)
      ) {
        scheduleNewChatDefaultApply(260);
        return;
      }
    } else if (!isNewChatPathname(pathname)) {
      cancelDefaultVerifyTimer();
    }
    evaluateAndApplyForCurrentRoute(false, prevPathname);
  }

  function startRouteWatcher() {
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    unsubscribeSpaNav = onSpaNavigate(handleSpaNavigation, 1500);
  }

  function onVisibilityChange() {
    if (document.hidden || !initialBootComplete) return;
    if (window.location.href !== lastObservedHref) {
      handleSpaNavigation({
        href: window.location.href,
        pathname: window.location.pathname,
        prevPathname: lastObservedPathname
      });
      return;
    }
    quickPills.onTabVisible();
  }

  periodicGuard.attachListeners();
  document.addEventListener('click', onUserModeMenuClick, true);
  document.addEventListener('click', onNewChatSameTabClick, true);
  document.addEventListener('visibilitychange', onVisibilityChange);

  // --- Settings Sync ---
  function applySettings(raw) {
    const merged =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(raw)
        : null;
    const src = merged && typeof merged === 'object' ? merged : raw && typeof raw === 'object' ? raw : null;

    if (src) {
      switcherSettings.enabled = src.modules?.modelSwitcherEnabled !== false;
      switcherSettings.defaultModel = src.modelSwitcher?.defaultModel || '';
      switcherSettings.defaultThinkingLevel = src.modelSwitcher?.defaultThinkingLevel || '';
      switcherSettings.showToast = src.modelSwitcher?.showToast !== false;
      switcherSettings.disableLongPressEasterEgg =
        src.modelSwitcher?.disableLongPressEasterEgg !== false;
      switcherSettings.quickPillsEnabled = Boolean(src.modelSwitcher?.quickPillsEnabled);
      switcherSettings.quickPills = Array.isArray(src.modelSwitcher?.quickPills)
        ? src.modelSwitcher.quickPills
        : [];
    }

    periodicGuard.syncDisablePeriodicAttr();
    periodicGuard.attachObserver();
    quickPills.render();
  }

  function onRuntimeMessage(message, sender, sendResponse) {
    if (!message || !message.action) return;

    if (message.action === 'APPLY_CUSTOMIZER_SETTINGS') {
      applySettings(message.settings);
      return;
    }

    if (message.action === 'SCAN_GEMINI_MODELS') {
      scanAvailableModels({ silent: false, restoreFocus: false }).then((result) =>
        sendResponse(result)
      );
      return true;
    }

    if (message.action === 'APPLY_MODEL_NOW') {
      applyTargetModel({
        modelQuery: message.modelQuery || '',
        levelQuery: message.levelQuery || '',
        source: 'manual'
      }).then((result) => sendResponse(result));
      return true;
    }
  }

  function onStorageChanged(changes, areaName) {
    if (areaName !== 'local') return;
    if (changes[CATALOG_STORAGE_KEY]) {
      cachedCatalog = changes[CATALOG_STORAGE_KEY].newValue || null;
      quickPills.updateActiveState();
    }
    if (changes[STORAGE_KEY]) {
      applySettings(changes[STORAGE_KEY].newValue);
    }
  }

  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  chrome.storage.onChanged.addListener(onStorageChanged);

  window.__gemModelSwitcherTeardown = () => {
    tornDown = true;
    periodicGuard.teardownObserver();
    periodicGuard.detachListeners();
    quickPills.teardown();
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    if (bootTimeoutId) clearTimeout(bootTimeoutId);
    if (userSwitchVerifyTimer) clearTimeout(userSwitchVerifyTimer);
    if (newChatApplyTimer) clearTimeout(newChatApplyTimer);
    cancelDefaultVerifyTimer();
    document.removeEventListener('click', onUserModeMenuClick, true);
    document.removeEventListener('click', onNewChatSameTabClick, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    chrome.storage.onChanged.removeListener(onStorageChanged);
  };

  log(`model-switcher.js v${MODEL_SWITCHER_VERSION} initialized on`, window.location.href);

  chrome.storage.local.get([STORAGE_KEY, CATALOG_STORAGE_KEY], (res) => {
    if (tornDown) return;
    if (!chrome.runtime.lastError && res) {
      if (res[CATALOG_STORAGE_KEY]) {
        cachedCatalog = res[CATALOG_STORAGE_KEY];
      }
      applySettings(res[STORAGE_KEY]);
    }
    bootTimeoutId = setTimeout(async () => {
      bootTimeoutId = null;
      if (tornDown) return;
      const bootPathname = window.location.pathname;
      try {
        await evaluateAndApplyForCurrentRoute(true, null);
      } finally {
        if (!tornDown) {
          initialBootComplete = true;
          lastObservedHref = window.location.href;
          lastObservedPathname = window.location.pathname;
          quickPills.render();
          periodicGuard.attachObserver();
          quickPills.scheduleActiveSync(500);
          startRouteWatcher();
          if (
            window.location.pathname !== bootPathname &&
            isNewChatPathname(window.location.pathname) &&
            switcherSettings.enabled &&
            (switcherSettings.defaultModel || switcherSettings.defaultThinkingLevel)
          ) {
            scheduleNewChatDefaultApply(200);
          }
        }
      }
    }, 300);
  });
})();
