(() => {
  'use strict';

  if (window.self !== window.top) return;
  const MODEL_SWITCHER_VERSION = 24;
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
    normalizeCatalogOptions,
    parseButtonModelAndLevel
  } = matcher;

  const {
    getOverlayWaitRoot,
    getComposerWaitRoot,
    captureEditableFocus,
    restoreEditableFocus,
    findModeSwitcherButton,
    isNativeDialogOpen,
    getCurrentButtonParts,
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
    isModeSwitcherTriggerTarget,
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
  const tabLevelByModel = new Map();
  const modelSupportsThinking = new Map();
  let pendingUserSwitch = null;
  let initialBootComplete = false;
  let isOperationRunning = false;
  let operationDonePromise = Promise.resolve();
  let resolveOperationDone = null;
  let lastAppliedRouteSignature = null;
  let lastObservedHref = window.location.href;
  let lastObservedPathname = window.location.pathname;
  let unsubscribeSpaNav = null;
  let userSwitchVerifyTimer = null;
  let triggerMenuSyncTimer = null;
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

  function getModelStateKey(modelOpt) {
    if (!modelOpt) return '';
    return String(modelOpt.modeId || modelOpt.slug || '').trim().toLowerCase();
  }

  function readButtonParts(modeBtn) {
    if (!modeBtn) return { fullLabel: '', primary: '', secondary: '' };
    if (typeof getCurrentButtonParts === 'function') {
      return getCurrentButtonParts(modeBtn);
    }
    const label = getCurrentButtonLabel(modeBtn);
    return { fullLabel: label, primary: label, secondary: '' };
  }

  function normalizeLevelRecord(levelOpt) {
    if (!levelOpt) return null;
    const slug = levelOpt.slug || levelOpt.canonical || '';
    const label = levelOpt.label || '';
    if (!slug && !label) return null;
    return {
      slug: slug || slugify(label),
      canonical: levelOpt.canonical || matcher.getCanonicalLevelKey(slug || label) || null,
      label: label || slug
    };
  }

  function recordModelThinkingCapability(modelOpt, supportsThinking) {
    const key = getModelStateKey(modelOpt);
    if (!key || typeof supportsThinking !== 'boolean') return;
    modelSupportsThinking.set(key, supportsThinking);
    if (!supportsThinking) {
      tabLevelByModel.delete(key);
    }
  }

  function recordModelThinkingLevel(modelOpt, levelOpt) {
    const key = getModelStateKey(modelOpt);
    if (!key) return;
    const normalized = normalizeLevelRecord(levelOpt);
    if (normalized) {
      modelSupportsThinking.set(key, true);
      tabLevelByModel.set(key, normalized);
    } else if (modelOpt?.slug === 'auto' || modelSupportsThinking.get(key) === false) {
      tabLevelByModel.delete(key);
    }
  }

  function getRememberedLevelForModel(modelOpt) {
    if (!modelOpt || modelOpt.slug === 'auto') return null;
    const key = getModelStateKey(modelOpt);
    if (key && modelSupportsThinking.get(key) === false) return null;
    if (modelOpt.supportsThinkingLevel === false) return null;

    if (key && tabLevelByModel.has(key)) {
      return tabLevelByModel.get(key);
    }
    if (key && cachedCatalog?.levelByModel?.[key]) {
      return cachedCatalog.levelByModel[key];
    }

    // Only reuse global cached thinkingLevels.selected when that catalog snapshot
    // was actually captured while THIS model was selected (never bleed across models).
    const catalogMatch = Array.isArray(cachedCatalog?.models)
      ? cachedCatalog.models.find(
          (m) =>
            (modelOpt.modeId && m.modeId && m.modeId === modelOpt.modeId) ||
            (modelOpt.slug && m.slug && m.slug === modelOpt.slug)
        )
      : null;
    if (catalogMatch?.supportsThinkingLevel === false) return null;
    if (catalogMatch?.selected) {
      return cachedCatalog?.thinkingLevels?.find((t) => t.selected) || null;
    }

    return null;
  }

  function armPendingUserSwitch(prevBtnLabel, durationMs = 800) {
    pendingUserSwitch = {
      prevBtnLabelNorm: normalizeText(prevBtnLabel || ''),
      expiresAt: Date.now() + durationMs
    };
  }

  // --- Persist Discovered Catalog ---
  function saveCatalogToStorage(models, thinkingLevels, buttonLabel, extra = {}) {
    const prevLevelByModel =
      cachedCatalog?.levelByModel && typeof cachedCatalog.levelByModel === 'object'
        ? { ...cachedCatalog.levelByModel }
        : {};
    const prevModelsByKey = new Map();
    for (const prevModel of cachedCatalog?.models || []) {
      const k = getModelStateKey(prevModel);
      if (k) prevModelsByKey.set(k, prevModel);
    }

    const activeModelForMeta =
      extra.activeModel || (models || []).find((m) => m.selected && !m.isLocked) || null;
    if (activeModelForMeta) {
      const activeKey = getModelStateKey(activeModelForMeta);
      if (typeof extra.supportsThinkingLevel === 'boolean') {
        recordModelThinkingCapability(activeModelForMeta, extra.supportsThinkingLevel);
      }
      if (extra.activeLevel !== undefined) {
        const normalized = normalizeLevelRecord(extra.activeLevel);
        if (activeKey) {
          if (normalized) {
            prevLevelByModel[activeKey] = normalized;
            recordModelThinkingLevel(activeModelForMeta, normalized);
          } else if (
            activeModelForMeta.slug === 'auto' ||
            extra.supportsThinkingLevel === false ||
            modelSupportsThinking.get(activeKey) === false
          ) {
            delete prevLevelByModel[activeKey];
          }
        }
      }
    }

    const payload = {
      updatedAt: Date.now(),
      accountIndex: getActiveAccountIndex(),
      currentButtonLabel: buttonLabel || '',
      models: (models || [])
        .filter((m) => !m.isLocked)
        .map((m) => {
          const k = getModelStateKey(m);
          const knownSupport = modelSupportsThinking.has(k)
            ? modelSupportsThinking.get(k)
            : typeof m.supportsThinkingLevel === 'boolean'
              ? m.supportsThinkingLevel
              : typeof prevModelsByKey.get(k)?.supportsThinkingLevel === 'boolean'
                ? prevModelsByKey.get(k).supportsThinkingLevel
                : undefined;
          const entry = {
            modeId: m.modeId,
            label: m.label,
            sublabel: m.sublabel,
            displayName: m.displayName,
            slug: m.slug,
            selected: m.selected
          };
          if (typeof knownSupport === 'boolean') {
            entry.supportsThinkingLevel = knownSupport;
          }
          return entry;
        }),
      thinkingLevels: (thinkingLevels || []).map((t) => ({
        label: t.label,
        sublabel: t.sublabel,
        slug: t.slug,
        canonical: t.canonical || null,
        selected: t.selected
      })),
      levelByModel: prevLevelByModel
    };

    cachedCatalog = payload;

    try {
      chrome.storage.local.set({ [CATALOG_STORAGE_KEY]: payload });
    } catch (_) {}

    return payload;
  }

  function matchButtonLabelToCatalog(buttonInput) {
    if (!cachedCatalog || !Array.isArray(cachedCatalog.models)) return null;
    const catalogOpts = normalizeCatalogOptions(cachedCatalog.models);
    const parsed = parseButtonModelAndLevel(buttonInput, catalogOpts);
    return parsed.matchedModel || null;
  }

  // --- Active Model Resolution ---
  function getActiveModelInfo() {
    const modeBtn = findModeSwitcherButton({ includeDisabled: true });
    const btnParts = readButtonParts(modeBtn);
    const liveBtnLabel = btnParts.fullLabel;
    const catalogOpts = normalizeCatalogOptions(cachedCatalog?.models);

    if (pendingUserSwitch) {
      const liveNorm = normalizeText(liveBtnLabel);
      if (Date.now() >= pendingUserSwitch.expiresAt) {
        pendingUserSwitch = null;
      } else if (liveNorm && pendingUserSwitch.prevBtnLabelNorm && liveNorm !== pendingUserSwitch.prevBtnLabelNorm) {
        pendingUserSwitch = null;
      } else {
        return {
          modelSlug: activeModelState.modelSlug || '',
          modelModeId: activeModelState.modelModeId || '',
          label: activeModelState.modelLabel || '',
          sublabel: activeModelState.modelSublabel || '',
          levelSlug: activeModelState.levelSlug || '',
          levelLabel: activeModelState.levelLabel || '',
          buttonLabel: activeModelState.buttonLabel || liveBtnLabel || ''
        };
      }
    }

    if (liveBtnLabel) {
      const parsed = parseButtonModelAndLevel(btnParts, catalogOpts);
      const matchedFromLive = parsed.matchedModel;
      const liveLevelOpt = parsed.levelCanonical
        ? {
            slug: parsed.levelCanonical,
            canonical: parsed.levelCanonical,
            label: parsed.levelText
          }
        : null;

      if (matchedFromLive) {
        const sameAsCurrent =
          activeModelState.modelSlug &&
          (matchedFromLive.slug === activeModelState.modelSlug ||
            (matchedFromLive.modeId && matchedFromLive.modeId === activeModelState.modelModeId));
        if (!sameAsCurrent) {
          const resolvedLevel = liveLevelOpt || getRememberedLevelForModel(matchedFromLive);
          if (liveLevelOpt) {
            recordModelThinkingLevel(matchedFromLive, liveLevelOpt);
          }
          updateActiveModelState({
            modelOpt: matchedFromLive,
            levelOpt: resolvedLevel,
            buttonLabel: liveBtnLabel
          });
        } else {
          activeModelState.buttonLabel = liveBtnLabel;
          if (liveLevelOpt) {
            if (activeModelState.levelSlug !== liveLevelOpt.slug) {
              activeModelState.levelSlug = liveLevelOpt.slug;
              activeModelState.levelLabel = liveLevelOpt.label;
            }
            recordModelThinkingLevel(matchedFromLive, liveLevelOpt);
          }
        }
      } else {
        const modelText = parsed.modelText || liveBtnLabel;
        const nextSlug = slugify(stripLeadingNumber(normalizeText(modelText)) || modelText);
        const liveNorm = normalizeText(liveBtnLabel);
        const prevBtnNorm = normalizeText(activeModelState.buttonLabel || '');
        const modelTextNorm = normalizeText(modelText);
        const matchesActiveWithoutBtnLabel =
          !prevBtnNorm &&
          Boolean(activeModelState.modelSlug) &&
          (nextSlug === activeModelState.modelSlug ||
            (activeModelState.modelLabel && modelTextNorm === normalizeText(activeModelState.modelLabel)) ||
            (activeModelState.modelSublabel && modelTextNorm === normalizeText(activeModelState.modelSublabel)));

        const hasChanged =
          !activeModelState.modelSlug ||
          (prevBtnNorm && prevBtnNorm !== liveNorm) ||
          (!prevBtnNorm && !matchesActiveWithoutBtnLabel) ||
          Boolean(liveLevelOpt && activeModelState.levelSlug !== liveLevelOpt.slug);

        if (hasChanged) {
          activeModelState.buttonLabel = liveBtnLabel;
          if (!matchesActiveWithoutBtnLabel) {
            activeModelState.modelSlug = nextSlug;
            activeModelState.modelLabel = modelText;
            activeModelState.modelSublabel = '';
            activeModelState.modelModeId = '';
          }
          activeModelState.levelSlug = liveLevelOpt ? liveLevelOpt.slug : '';
          activeModelState.levelLabel = liveLevelOpt ? liveLevelOpt.label : '';
        }
      }
    } else if (!activeModelState.modelSlug && catalogOpts.length > 0) {
      const selectedModel = catalogOpts.find((m) => m.selected);
      if (selectedModel) {
        const selectedLevel = getRememberedLevelForModel(selectedModel);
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

  function syncActiveStateFromOpenMenu() {
    if (tornDown || isOperationRunning || !switcherSettings.enabled) return false;
    const modeBtn = findModeSwitcherButton({ includeDisabled: true });
    if (!modeBtn) return false;
    const modeMenu = findOpenModeMenu(modeBtn);
    if (!modeMenu) return false;

    const models = extractModeItems(modeMenu);
    const selectedModel = models.find((m) => m.selected && !m.isLocked) || null;
    if (!selectedModel) return false;

    const thinkingTrigger = findThinkingTrigger(modeMenu);
    const supportsThinking = Boolean(thinkingTrigger);
    let liveLevel = thinkingTrigger ? readThinkingLevelFromTrigger(thinkingTrigger) : null;
    if (!liveLevel && thinkingTrigger) {
      const controlledSubmenu = getControlledThinkingSubmenu(modeMenu);
      if (controlledSubmenu) {
        const subItems = extractThinkingItems(controlledSubmenu);
        liveLevel = subItems.find((t) => t.selected) || null;
      }
    }

    pendingUserSwitch = null;
    const btnLabel = getCurrentButtonLabel(modeBtn);
    recordModelThinkingCapability(selectedModel, supportsThinking);
    recordModelThinkingLevel(selectedModel, liveLevel);

    const levelsToPersist = (cachedCatalog?.thinkingLevels || []).map((t) => ({
      ...t,
      selected: liveLevel
        ? (t.canonical && liveLevel.canonical && t.canonical === liveLevel.canonical) ||
          t.slug === liveLevel.slug ||
          t.label === liveLevel.label
        : false
    }));

    saveCatalogToStorage(models, levelsToPersist, btnLabel, {
      activeModel: selectedModel,
      activeLevel: liveLevel,
      supportsThinkingLevel: supportsThinking
    });
    updateActiveModelState({
      modelOpt: selectedModel,
      levelOpt: liveLevel,
      buttonLabel: btnLabel
    });
    quickPills.updateActiveState();
    return true;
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
      const selectedModel = models.find((m) => m.selected && !m.isLocked) || null;
      const supportsThinking = Boolean(thinkingTrigger);
      const catalog = saveCatalogToStorage(models, thinkingLevels, btnLabel, {
        activeModel: selectedModel,
        activeLevel: supportsThinking ? selectedLevel : null,
        supportsThinkingLevel: supportsThinking
      });
      await closeModeMenu(modeBtn, { thinkingTrigger, modeMenu, submenu: openedSubmenu });

      if (selectedModel) {
        pendingUserSwitch = null;
        updateActiveModelState({
          modelOpt: selectedModel,
          levelOpt: supportsThinking ? selectedLevel : null,
          buttonLabel: btnLabel
        });
        quickPills.updateActiveState();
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
    if (source === 'manual' || source === 'url' || source === 'quick-pill') {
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
      const initialBtnLabel = getCurrentButtonLabel(modeBtn);
      const resolveLiveModeBtn = () =>
        (modeBtn && modeBtn.isConnected !== false
          ? modeBtn
          : findModeSwitcherButton({ includeDisabled: true }) || modeBtn);

      if (resolvedModelQuery) {
        const match = findBestModel(resolvedModelQuery, modelOptions);
        if (!match) {
          saveCatalogToStorage(
            modelOptions,
            cachedCatalog?.thinkingLevels || [],
            getCurrentButtonLabel(resolveLiveModeBtn())
          );
          await closeModeMenu(modeBtn);
          if (source === 'url' || source === 'manual') {
            showToast(`Model “${resolvedModelQuery}” not found`, 'error', 3000);
          }
          return { ok: false, error: `Model "${resolvedModelQuery}" not found.` };
        }

        chosenModel = match.option;
        if (!chosenModel.selected) {
          const prevBtnLabel = getCurrentButtonLabel(resolveLiveModeBtn());
          clickMenuItem(chosenModel.el);
          modelChanged = true;
          await waitForCondition(
            () => {
              const live = resolveLiveModeBtn();
              return !findOpenModeMenu(live) || getCurrentButtonLabel(live) !== prevBtnLabel;
            },
            900,
            16,
            {
              root: modeBtn.closest('bard-mode-switcher') || getOverlayWaitRoot(),
              attributes: true,
              attributeFilter: ['data-visible', 'aria-expanded']
            }
          );
          // If the menu closed before Angular updated the picker button text, wait briefly for the label repaint.
          const afterCloseBtn = resolveLiveModeBtn();
          if (prevBtnLabel && getCurrentButtonLabel(afterCloseBtn) === prevBtnLabel) {
            await waitForCondition(
              () => {
                const live = resolveLiveModeBtn();
                return Boolean(getCurrentButtonLabel(live)) && getCurrentButtonLabel(live) !== prevBtnLabel;
              },
              320,
              20,
              {
                root: afterCloseBtn?.closest?.('bard-mode-switcher') || getComposerWaitRoot()
              }
            );
          }
          const refreshedAfterSwitch = findModeSwitcherButton({ includeDisabled: true });
          if (refreshedAfterSwitch) modeBtn = refreshedAfterSwitch;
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
      let observedTriggerLevel = null;
      let observedSupportsThinking = null;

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
          observedSupportsThinking = Boolean(thinkingTrigger);
          if (thinkingTrigger) {
            const currentTriggerLevel = readThinkingLevelFromTrigger(thinkingTrigger);
            observedTriggerLevel = currentTriggerLevel;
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
      } else if (!modelChanged && modeMenu && findOpenModeMenu(modeBtn)) {
        // Menu is already open for the currently selected model: passively read its real thinking capability/level.
        const liveTrigger = findThinkingTrigger(modeMenu);
        observedSupportsThinking = Boolean(liveTrigger);
        observedTriggerLevel = liveTrigger ? readThinkingLevelFromTrigger(liveTrigger) : null;
      }

      periodicGuard.dismissCompactPeriodicPickerIfOpen();
      await closeModeMenu(modeBtn, { thinkingTrigger, modeMenu, submenu: openedSubmenu });

      const finalModeBtn = findModeSwitcherButton({ includeDisabled: true }) || modeBtn;
      const finalBtnParts = readButtonParts(finalModeBtn);
      const btnLabel = finalBtnParts.fullLabel;

      if (chosenModel) {
        modelOptions.forEach((m) => {
          m.selected =
            m.el === chosenModel.el ||
            (Boolean(chosenModel.modeId) && m.modeId === chosenModel.modeId) ||
            (!chosenModel.modeId && Boolean(chosenModel.slug) && m.slug === chosenModel.slug);
        });
      }

      const parsedFinalBtn = btnLabel
        ? parseButtonModelAndLevel(finalBtnParts, normalizeCatalogOptions(modelOptions))
        : null;
      const btnParsedLevel = parsedFinalBtn?.levelCanonical
        ? {
            slug: parsedFinalBtn.levelCanonical,
            canonical: parsedFinalBtn.levelCanonical,
            label: parsedFinalBtn.levelText
          }
        : null;

      let activeLevel = null;
      if (chosenLevel) {
        activeLevel = chosenLevel;
      } else if (observedSupportsThinking === false || chosenModel?.slug === 'auto') {
        activeLevel = null;
      } else if (observedTriggerLevel) {
        activeLevel = observedTriggerLevel;
      } else if (btnParsedLevel) {
        activeLevel = btnParsedLevel;
      } else if (chosenModel) {
        activeLevel = getRememberedLevelForModel(chosenModel);
      }

      const levelsToPersist =
        discoveredLevels.length > 0
          ? discoveredLevels
          : (cachedCatalog?.thinkingLevels || []).map((t) => ({ ...t }));
      if (activeLevel && levelsToPersist.length > 0) {
        levelsToPersist.forEach((t) => {
          t.selected =
            (t.canonical && activeLevel.canonical && t.canonical === activeLevel.canonical) ||
            t.slug === activeLevel.slug ||
            t.label === activeLevel.label;
        });
      }

      const catalog = saveCatalogToStorage(modelOptions, levelsToPersist, btnLabel, {
        activeModel: chosenModel,
        activeLevel,
        supportsThinkingLevel:
          typeof observedSupportsThinking === 'boolean'
            ? observedSupportsThinking
            : chosenLevel
              ? true
              : undefined
      });

      if (chosenModel) {
        if (
          (modelChanged || levelChanged) &&
          initialBtnLabel &&
          normalizeText(btnLabel) === normalizeText(initialBtnLabel)
        ) {
          armPendingUserSwitch(initialBtnLabel, 650);
        } else {
          pendingUserSwitch = null;
        }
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
    applyTargetModel,
    onModeMenuOpened: syncActiveStateFromOpenMenu
  });

  // --- Live Active Model Tracking ---
  function onUserModeMenuClick(e) {
    if (isOperationRunning || !switcherSettings.enabled) return;

    const menuItem = e.target?.closest?.('gem-menu-item[role="menuitemradio"]');
    if (!menuItem || !isModeSwitcherMenuItem(menuItem)) {
      if (
        typeof isModeSwitcherTriggerTarget === 'function' &&
        isModeSwitcherTriggerTarget(e.target)
      ) {
        if (triggerMenuSyncTimer) clearTimeout(triggerMenuSyncTimer);
        triggerMenuSyncTimer = setTimeout(() => {
          triggerMenuSyncTimer = null;
          syncActiveStateFromOpenMenu();
        }, 120);
      }
      return;
    }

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

    const modeBtn = findModeSwitcherButton({ includeDisabled: true });
    const btnLabel = getCurrentButtonLabel(modeBtn);
    const openModeMenuEl = findOpenModeMenu(modeBtn);
    const controlledSubmenuEl = getControlledThinkingSubmenu(openModeMenuEl);
    const parsedAsThinking = parseThinkingItem(menuItem);
    const isThinkingSubmenuItem =
      Boolean(menuItem.closest('.submenu-container')) ||
      Boolean(controlledSubmenuEl && controlledSubmenuEl.contains(menuItem)) ||
      Boolean(
        openModeMenuEl &&
          !openModeMenuEl.contains(menuItem) &&
          !menuItem.getAttribute('data-mode-id') &&
          parsedAsThinking.canonical
      );

    if (isThinkingSubmenuItem) {
      const clickedLevel = parsedAsThinking;
      const modeMenu = openModeMenuEl || findOpenModeMenu(modeBtn);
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
        activeModel = matchButtonLabelToCatalog(readButtonParts(modeBtn));
      }

      if (activeModel && clickedLevel.slug) {
        recordModelThinkingLevel(activeModel, clickedLevel);
        armPendingUserSwitch(btnLabel, 650);
        updateActiveModelState({
          modelOpt: activeModel,
          levelOpt: clickedLevel,
          buttonLabel: btnLabel
        });
        quickPills.updateActiveState();
        if (cachedCatalog) {
          if (Array.isArray(cachedCatalog.thinkingLevels)) {
            cachedCatalog.thinkingLevels.forEach((t) => {
              t.selected =
                (t.canonical && clickedLevel.canonical && t.canonical === clickedLevel.canonical) ||
                t.slug === clickedLevel.slug ||
                t.label === clickedLevel.label;
            });
          }
          const activeKey = getModelStateKey(activeModel);
          if (activeKey) {
            cachedCatalog.levelByModel = {
              ...(cachedCatalog.levelByModel || {}),
              [activeKey]: normalizeLevelRecord(clickedLevel)
            };
          }
          try {
            chrome.storage.local.set({ [CATALOG_STORAGE_KEY]: cachedCatalog });
          } catch (_) {}
        }
        quickPills.scheduleActiveSync(400);
      }
      return;
    }

    const modeMenu =
      menuItem.closest('gem-menu[data-test-id="gem-mode-menu"], gem-menu') ||
      openModeMenuEl ||
      findOpenModeMenu(modeBtn);
    if (!modeMenu) return;

    const allModels = extractModeItems(modeMenu);
    const clickedModel = allModels.find((m) => m.el === menuItem);
    if (!clickedModel || clickedModel.isLocked) return;

    // Preserve the PREVIOUS model's live thinking state from the currently open menu before switching away.
    const prevSelectedModel = allModels.find((m) => m.selected && !m.isLocked && m.el !== menuItem);
    const liveTriggerBeforeSwitch = findThinkingTrigger(modeMenu);
    if (prevSelectedModel) {
      recordModelThinkingCapability(prevSelectedModel, Boolean(liveTriggerBeforeSwitch));
      if (liveTriggerBeforeSwitch) {
        const prevLevel = readThinkingLevelFromTrigger(liveTriggerBeforeSwitch);
        if (prevLevel) recordModelThinkingLevel(prevSelectedModel, prevLevel);
      }
    }

    // Do NOT blindly inherit the previous model's thinking level onto the newly clicked model.
    const optimisticLevel = clickedModel.selected
      ? liveTriggerBeforeSwitch
        ? readThinkingLevelFromTrigger(liveTriggerBeforeSwitch)
        : null
      : getRememberedLevelForModel(clickedModel);

    // Arm short grace window before updateActiveState() so the not-yet-updated DOM button label
    // in capture phase cannot immediately overwrite our optimistic switch back to the old model.
    armPendingUserSwitch(btnLabel, 800);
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
      const latestBtn = findModeSwitcherButton({ includeDisabled: true });
      const latestLabel = getCurrentButtonLabel(latestBtn);
      if (latestLabel && normalizeText(latestLabel) !== normalizeText(btnLabel)) {
        pendingUserSwitch = null;
        activeModelState.buttonLabel = latestLabel;
      }
      saveCatalogToStorage(allModels, cachedCatalog?.thinkingLevels || [], latestLabel || btnLabel, {
        activeModel: clickedModel,
        activeLevel: optimisticLevel
      });
      quickPills.updateActiveState();
      quickPills.scheduleActiveSync(550);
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
      const parsed = parseButtonModelAndLevel(cleanLive, []);
      const modelQuery = parsed.modelText || cleanLive;
      if (matcher.scoreModelMatch(modelQuery, { ...expectedModelOpt, isLocked: false }) >= 500) {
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
    if (!findNewChatControlFromTarget(e.target)) return;
    quickPills.scheduleNavigationSync([350, 1100]);
    if (!switcherSettings.defaultModel && !switcherSettings.defaultThinkingLevel) return;
    scheduleNewChatDefaultApply(300);
  }

  window.GeminiModelSwitcher = {
    getActiveModelInfo
  };

  function handleSpaNavigation({ href, pathname, prevPathname }) {
    if (!initialBootComplete) return;
    lastObservedHref = href;
    lastObservedPathname = pathname;
    pendingUserSwitch = null;
    quickPills.render();
    periodicGuard.attachObserver();
    quickPills.scheduleNavigationSync([350, 1100]);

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
    if (triggerMenuSyncTimer) clearTimeout(triggerMenuSyncTimer);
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
          quickPills.scheduleNavigationSync([400, 1200]);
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
