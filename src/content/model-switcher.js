(() => {
  'use strict';

  if (window.self !== window.top) return;
  const MODEL_SWITCHER_VERSION = 27;
  if (window.__gemModelSwitcherVersion >= MODEL_SWITCHER_VERSION) return;
  if (typeof window.__gemModelSwitcherTeardown === 'function') {
    try {
      window.__gemModelSwitcherTeardown();
    } catch (_) {}
  }
  window.__gemModelSwitcherVersion = MODEL_SWITCHER_VERSION;

  const settingsLib = window.GeminiCustomizerSettings;
  const utils = window.GeminiCustomizerUtils;
  const dom = window.GeminiDomAdapter || null;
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
    extractModeIdFromButton,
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
    blurFocusInsideSwitcher,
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
    routePathname: window.location.pathname,
    modelSlug: '',
    modelModeId: '',
    modelLabel: '',
    modelSublabel: '',
    levelSlug: '',
    levelLabel: '',
    buttonLabel: ''
  };

  let cachedCatalog = null;
  const verifiedLevelByRouteModel = new Map();
  const probeCooldownByRouteModel = new Map();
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
  let defaultGuardObserver = null;
  let defaultGuardTimeoutId = null;
  let defaultGuardDebounceTimer = null;
  let pendingNewChatApplyOnVisible = false;
  let routeEnteredAt = Date.now();
  let silentLevelProbeTimer = null;
  let bootTimeoutId = null;
  let lastUserMenuItemClickTs = 0;
  let lastManualSwitchTs = 0;
  let lastUserEditableKeydownTs = 0;
  let tornDown = false;

  function cancelDefaultGuardObserver() {
    if (defaultGuardObserver) {
      try {
        defaultGuardObserver.disconnect();
      } catch (_) {}
      defaultGuardObserver = null;
    }
    if (defaultGuardTimeoutId) {
      clearTimeout(defaultGuardTimeoutId);
      defaultGuardTimeoutId = null;
    }
    if (defaultGuardDebounceTimer) {
      clearTimeout(defaultGuardDebounceTimer);
      defaultGuardDebounceTimer = null;
    }
  }

  function cancelDefaultVerifyTimer() {
    if (defaultVerifyTimer) {
      clearTimeout(defaultVerifyTimer);
      defaultVerifyTimer = null;
    }
    cancelDefaultGuardObserver();
  }

  function isNewChatDefaultPending() {
    return Boolean(
      newChatApplyTimer ||
        defaultVerifyTimer ||
        defaultGuardObserver ||
        pendingNewChatApplyOnVisible
    );
  }

  function cancelSilentLevelProbeTimer() {
    if (silentLevelProbeTimer) {
      clearTimeout(silentLevelProbeTimer);
      silentLevelProbeTimer = null;
    }
  }

  function resetActiveModelState(pathname = window.location.pathname) {
    activeModelState = {
      routePathname: pathname,
      modelSlug: '',
      modelModeId: '',
      modelLabel: '',
      modelSublabel: '',
      levelSlug: '',
      levelLabel: '',
      buttonLabel: ''
    };
  }

  function isEditableWithTypedText(el) {
    if (!el) return false;
    if (el.classList?.contains?.('ql-blank')) return false;
    return String(el.value || el.innerText || '')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .trim().length > 0;
  }

  function hasVisibleExternalMenu(modeBtn) {
    if (
      isNativeDialogOpen() ||
      modeBtn?.getAttribute?.('aria-expanded') === 'true' ||
      Boolean(findOpenModeMenu(modeBtn))
    ) {
      return true;
    }
    const selector =
      '[data-base-ui-portal] [role="menu"][data-open], .cdk-overlay-container [role="menu"], .cdk-overlay-popover[data-visible="true"] [role="menu"], gem-menu[data-visible="true"]';
    const isMenuVisible = (el) => {
      if (!el) return false;
      if (el.getAttribute?.('data-visible') === 'false') return false;
      if (utils?.isDialogElementVisible && !utils.isDialogElementVisible(el)) return false;
      return true;
    };
    if (typeof document.querySelectorAll === 'function') {
      const menus = Array.from(document.querySelectorAll(selector));
      if (menus.length > 0) {
        return menus.some(isMenuVisible);
      }
    }
    return isMenuVisible(document.querySelector(selector));
  }

  let postOperationFocusCleanup = null;

  function cancelPostOperationFocusDismiss() {
    if (typeof postOperationFocusCleanup === 'function') {
      const fn = postOperationFocusCleanup;
      postOperationFocusCleanup = null;
      fn();
    }
  }

  function armPostOperationFocusDismiss(modeBtn, prevFocus = null) {
    cancelPostOperationFocusDismiss();
    if (tornDown || typeof blurFocusInsideSwitcher !== 'function') return;

    const isSwitcherTarget = (el) => {
      if (!el || el === document.body || el === document.documentElement) return false;
      const liveBtn =
        modeBtn && modeBtn.isConnected !== false
          ? modeBtn
          : findModeSwitcherButton({ includeDisabled: true });
      return Boolean(
        (liveBtn && (el === liveBtn || liveBtn.contains?.(el))) ||
          el.closest?.('bard-mode-switcher, button[data-test-id="bard-mode-menu-button"]')
      );
    };

    const dismissNow = () => {
      if (tornDown || isOperationRunning) return;
      blurFocusInsideSwitcher(modeBtn);
      if (prevFocus) {
        restoreEditableFocus(prevFocus);
      }
    };

    if (
      typeof document.addEventListener !== 'function' ||
      typeof document.removeEventListener !== 'function'
    ) {
      return;
    }

    const onUserInput = () => {
      cancelPostOperationFocusDismiss();
    };

    const onFocusIn = (e) => {
      if (tornDown || isOperationRunning) return;
      if (!isSwitcherTarget(e?.target)) return;
      const schedule =
        typeof queueMicrotask === 'function' ? queueMicrotask : (cb) => setTimeout(cb, 0);
      schedule(dismissNow);
    };

    let rafId = null;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (isSwitcherTarget(document.activeElement)) {
          dismissNow();
        }
      });
    }

    const timerId = setTimeout(() => {
      cancelPostOperationFocusDismiss();
    }, 350);

    document.addEventListener('focusin', onFocusIn, false);
    document.addEventListener('pointerdown', onUserInput, true);
    document.addEventListener('mousedown', onUserInput, true);
    document.addEventListener('touchstart', onUserInput, true);
    document.addEventListener('keydown', onUserInput, true);

    postOperationFocusCleanup = () => {
      clearTimeout(timerId);
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      document.removeEventListener('focusin', onFocusIn, false);
      document.removeEventListener('pointerdown', onUserInput, true);
      document.removeEventListener('mousedown', onUserInput, true);
      document.removeEventListener('touchstart', onUserInput, true);
      document.removeEventListener('keydown', onUserInput, true);
    };
  }

  function beginOperationLock() {
    cancelPostOperationFocusDismiss();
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
    return /^\/(?:u\/\d+(?:\/|$))?(?:app\/?)?$/.test(pathname);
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

  function updateActiveModelState({ modelOpt = null, levelOpt = undefined, buttonLabel = '' } = {}) {
    activeModelState.routePathname = window.location.pathname;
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

  function getRouteModelCacheKey(modelOpt, pathname = window.location.pathname) {
    const modelKey = getModelStateKey(modelOpt);
    if (!modelKey) return '';
    return `${pathname || '/'}|${modelKey}`;
  }

  function recordModelThinkingCapability(modelOpt, supportsThinking) {
    const key = getModelStateKey(modelOpt);
    if (!key || typeof supportsThinking !== 'boolean') return;
    modelSupportsThinking.set(key, supportsThinking);
    if (!supportsThinking) {
      const routeKey = getRouteModelCacheKey(modelOpt);
      if (routeKey) {
        verifiedLevelByRouteModel.set(routeKey, {
          level: null,
          supportsThinking: false,
          verifiedAt: Date.now()
        });
      }
    }
  }

  function recordVerifiedRouteModelLevel(
    modelOpt,
    levelOpt,
    supportsThinking = undefined,
    pathname = window.location.pathname
  ) {
    const key = getModelStateKey(modelOpt);
    if (!key) return;
    const normalized = normalizeLevelRecord(levelOpt);
    const resolvedSupport =
      typeof supportsThinking === 'boolean'
        ? supportsThinking
        : normalized
          ? true
          : modelOpt?.slug === 'auto'
            ? false
            : modelSupportsThinking.get(key);
    if (typeof resolvedSupport === 'boolean') {
      modelSupportsThinking.set(key, resolvedSupport);
    }
    const routeKey = getRouteModelCacheKey(modelOpt, pathname);
    if (!routeKey) return;
    if (normalized || resolvedSupport === false) {
      if (verifiedLevelByRouteModel.size > 120) {
        const oldestKey = verifiedLevelByRouteModel.keys().next().value;
        if (oldestKey) verifiedLevelByRouteModel.delete(oldestKey);
      }
      verifiedLevelByRouteModel.set(routeKey, {
        level: resolvedSupport === false ? null : normalized,
        supportsThinking: Boolean(resolvedSupport),
        verifiedAt: Date.now()
      });
    }
  }

  function getVerifiedLevelForCurrentRoute(modelOpt, pathname = window.location.pathname) {
    if (!modelOpt) return { known: false, level: null };
    if (modelOpt.slug === 'auto') return { known: true, level: null };
    const key = getModelStateKey(modelOpt);
    if (key && modelSupportsThinking.get(key) === false) {
      return { known: true, level: null };
    }
    if (modelOpt.supportsThinkingLevel === false) {
      return { known: true, level: null };
    }
    const routeKey = getRouteModelCacheKey(modelOpt, pathname);
    if (routeKey && verifiedLevelByRouteModel.has(routeKey)) {
      return { known: true, level: verifiedLevelByRouteModel.get(routeKey).level || null };
    }
    return { known: false, level: null };
  }

  function readLiveButtonModeId(modeBtn) {
    return typeof extractModeIdFromButton === 'function' ? extractModeIdFromButton(modeBtn) : '';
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
            recordVerifiedRouteModelLevel(activeModelForMeta, normalized, true);
          } else if (
            activeModelForMeta.slug === 'auto' ||
            extra.supportsThinkingLevel === false ||
            modelSupportsThinking.get(activeKey) === false
          ) {
            delete prevLevelByModel[activeKey];
            recordVerifiedRouteModelLevel(activeModelForMeta, null, false);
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
    const currentPathname = window.location.pathname;
    if (activeModelState.routePathname !== currentPathname) {
      resetActiveModelState(currentPathname);
    }

    const modeBtn = findModeSwitcherButton({ includeDisabled: true });
    const btnParts = readButtonParts(modeBtn);
    const liveBtnLabel = btnParts.fullLabel;
    const liveModeId = readLiveButtonModeId(modeBtn);
    const catalogOpts = normalizeCatalogOptions(cachedCatalog?.models);

    if (pendingUserSwitch) {
      const liveNorm = normalizeText(liveBtnLabel);
      if (Date.now() >= pendingUserSwitch.expiresAt) {
        pendingUserSwitch = null;
      } else if (
        liveNorm &&
        pendingUserSwitch.prevBtnLabelNorm &&
        liveNorm !== pendingUserSwitch.prevBtnLabelNorm
      ) {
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

    if (liveBtnLabel || liveModeId) {
      const parsed = liveBtnLabel
        ? parseButtonModelAndLevel(btnParts, catalogOpts)
        : { matchedModel: null, modelText: '', levelText: '', levelCanonical: null };
      const matchedByModeId = liveModeId
        ? catalogOpts.find((m) => m.modeId && m.modeId.toLowerCase() === liveModeId.toLowerCase()) ||
          null
        : null;
      const matchedFromLive = matchedByModeId || parsed.matchedModel;
      const liveLevelOpt = parsed.levelCanonical
        ? {
            slug: parsed.levelCanonical,
            canonical: parsed.levelCanonical,
            label: parsed.levelText
          }
        : null;

      if (matchedFromLive) {
        const sameAsCurrent =
          activeModelState.routePathname === currentPathname &&
          Boolean(activeModelState.modelSlug || activeModelState.modelModeId) &&
          ((matchedFromLive.modeId &&
            activeModelState.modelModeId &&
            matchedFromLive.modeId.toLowerCase() === activeModelState.modelModeId.toLowerCase()) ||
            (matchedFromLive.slug && matchedFromLive.slug === activeModelState.modelSlug));
        if (!sameAsCurrent) {
          const verified = liveLevelOpt
            ? { known: true, level: liveLevelOpt }
            : getVerifiedLevelForCurrentRoute(matchedFromLive, currentPathname);
          if (liveLevelOpt) {
            recordVerifiedRouteModelLevel(matchedFromLive, liveLevelOpt, true, currentPathname);
          }
          updateActiveModelState({
            modelOpt: matchedFromLive,
            levelOpt: verified.level,
            buttonLabel: liveBtnLabel
          });
        } else {
          activeModelState.buttonLabel = liveBtnLabel;
          if (liveLevelOpt) {
            if (activeModelState.levelSlug !== liveLevelOpt.slug) {
              activeModelState.levelSlug = liveLevelOpt.slug;
              activeModelState.levelLabel = liveLevelOpt.label;
            }
            recordVerifiedRouteModelLevel(matchedFromLive, liveLevelOpt, true, currentPathname);
          } else if (!activeModelState.levelSlug) {
            const verified = getVerifiedLevelForCurrentRoute(matchedFromLive, currentPathname);
            if (verified.known && verified.level) {
              activeModelState.levelSlug = verified.level.slug || verified.level.canonical || '';
              activeModelState.levelLabel = verified.level.label || '';
            }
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
          Boolean(activeModelState.modelSlug || activeModelState.modelModeId) &&
          ((liveModeId &&
            activeModelState.modelModeId &&
            liveModeId.toLowerCase() === activeModelState.modelModeId.toLowerCase()) ||
            nextSlug === activeModelState.modelSlug ||
            (activeModelState.modelLabel && modelTextNorm === normalizeText(activeModelState.modelLabel)) ||
            (activeModelState.modelSublabel && modelTextNorm === normalizeText(activeModelState.modelSublabel)));

        const hasChanged =
          (!activeModelState.modelSlug && !activeModelState.modelModeId) ||
          (liveModeId &&
            activeModelState.modelModeId &&
            liveModeId.toLowerCase() !== activeModelState.modelModeId.toLowerCase()) ||
          (prevBtnNorm && prevBtnNorm !== liveNorm) ||
          (!prevBtnNorm && !matchesActiveWithoutBtnLabel) ||
          Boolean(liveLevelOpt && activeModelState.levelSlug !== liveLevelOpt.slug);

        if (hasChanged) {
          activeModelState.routePathname = currentPathname;
          activeModelState.buttonLabel = liveBtnLabel;
          if (!matchesActiveWithoutBtnLabel) {
            activeModelState.modelSlug = nextSlug;
            activeModelState.modelLabel = modelText;
            activeModelState.modelSublabel = '';
            activeModelState.modelModeId = liveModeId || '';
          } else if (liveModeId && !activeModelState.modelModeId) {
            activeModelState.modelModeId = liveModeId;
          }
          const verified = liveLevelOpt
            ? { known: true, level: liveLevelOpt }
            : getVerifiedLevelForCurrentRoute(
                { modeId: activeModelState.modelModeId, slug: activeModelState.modelSlug },
                currentPathname
              );
          activeModelState.levelSlug = verified.level ? verified.level.slug || verified.level.canonical || '' : '';
          activeModelState.levelLabel = verified.level ? verified.level.label || '' : '';
        }
      }
    } else if (!activeModelState.modelSlug && catalogOpts.length > 0) {
      const selectedModel = catalogOpts.find((m) => m.selected);
      if (selectedModel) {
        const verified = getVerifiedLevelForCurrentRoute(selectedModel, currentPathname);
        updateActiveModelState({
          modelOpt: selectedModel,
          levelOpt: verified.level,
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
    const currentPathname = window.location.pathname;
    recordModelThinkingCapability(selectedModel, supportsThinking);

    const sameSelectedModel =
      activeModelState.routePathname === currentPathname &&
      ((selectedModel.modeId &&
        activeModelState.modelModeId &&
        selectedModel.modeId.toLowerCase() === activeModelState.modelModeId.toLowerCase()) ||
        (selectedModel.slug && selectedModel.slug === activeModelState.modelSlug));

    let nextLevelOpt;
    if (!supportsThinking) {
      nextLevelOpt = null;
      recordVerifiedRouteModelLevel(selectedModel, null, false, currentPathname);
    } else if (liveLevel) {
      nextLevelOpt = liveLevel;
      recordVerifiedRouteModelLevel(selectedModel, liveLevel, true, currentPathname);
    } else if (sameSelectedModel && activeModelState.levelSlug) {
      // Outer menu opened without opening thinking submenu yet -> keep existing verified level
      nextLevelOpt = undefined;
    } else {
      const verified = getVerifiedLevelForCurrentRoute(selectedModel, currentPathname);
      nextLevelOpt = verified.level;
    }

    const effectiveLevelForPersist =
      nextLevelOpt === undefined
        ? activeModelState.levelSlug
          ? { slug: activeModelState.levelSlug, label: activeModelState.levelLabel }
          : null
        : nextLevelOpt;

    const levelsToPersist = (cachedCatalog?.thinkingLevels || []).map((t) => ({
      ...t,
      selected: effectiveLevelForPersist
        ? (t.canonical &&
            effectiveLevelForPersist.canonical &&
            t.canonical === effectiveLevelForPersist.canonical) ||
          t.slug === effectiveLevelForPersist.slug ||
          t.label === effectiveLevelForPersist.label
        : false
    }));

    saveCatalogToStorage(models, levelsToPersist, btnLabel, {
      activeModel: selectedModel,
      activeLevel: liveLevel || (!supportsThinking ? null : undefined),
      supportsThinkingLevel: supportsThinking
    });
    updateActiveModelState({
      modelOpt: selectedModel,
      levelOpt: nextLevelOpt,
      buttonLabel: btnLabel
    });
    quickPills.updateActiveState();
    return true;
  }

  function doesCurrentRouteNeedLevelProbe() {
    if (tornDown || isOperationRunning || isNewChatDefaultPending() || !quickPills.shouldShow()) {
      return false;
    }
    if (typeof document !== 'undefined' && document.hidden) return false;
    const pills = switcherSettings.quickPills || [];
    const hasAnyLevelPill = pills.some((p) => Boolean(p && p.thinkingLevel));
    if (!hasAnyLevelPill) return false;

    const modeBtn = findModeSwitcherButton();
    if (!modeBtn) return false;

    const activeInfo = getActiveModelInfo();
    if (activeInfo.levelSlug) return false;
    if (activeInfo.modelSlug === 'auto') return false;

    const catalogOpts = normalizeCatalogOptions(cachedCatalog?.models);
    const activeKey = getModelStateKey({
      modeId: activeInfo.modelModeId,
      slug: activeInfo.modelSlug
    });
    if (activeKey && modelSupportsThinking.get(activeKey) === false) return false;

    const routeKey = `${window.location.pathname || '/'}|${activeKey || 'unknown'}`;
    if (activeKey && verifiedLevelByRouteModel.has(routeKey)) return false;

    const lastProbeTs = probeCooldownByRouteModel.get(routeKey) || 0;
    if (Date.now() - lastProbeTs < 5000) return false;

    if (catalogOpts.length === 0) return true;

    return pills.some(
      (pill) =>
        Boolean(pill && pill.thinkingLevel) &&
        matcher.doesPillMatchModel(pill, activeInfo, catalogOpts)
    );
  }

  async function probeActiveThinkingLevelIfNeeded() {
    if (!doesCurrentRouteNeedLevelProbe()) return false;

    if (Date.now() - lastUserEditableKeydownTs < 900) {
      scheduleSilentLevelProbe(950);
      return false;
    }

    const modeBtn = findModeSwitcherButton();
    if (!modeBtn) return false;
    if (hasVisibleExternalMenu(modeBtn)) {
      return false;
    }

    const activeInfo = getActiveModelInfo();
    const activeKey = getModelStateKey({
      modeId: activeInfo.modelModeId,
      slug: activeInfo.modelSlug
    });
    const routeKey = `${window.location.pathname || '/'}|${activeKey || 'unknown'}`;
    probeCooldownByRouteModel.set(routeKey, Date.now());

    const res = await scanAvailableModels({ silent: true, restoreFocus: true });
    return Boolean(res?.ok);
  }

  function scheduleSilentLevelProbe(delayMs = 380) {
    if (tornDown || !quickPills.shouldShow()) return;
    cancelSilentLevelProbeTimer();
    silentLevelProbeTimer = setTimeout(() => {
      silentLevelProbeTimer = null;
      probeActiveThinkingLevelIfNeeded();
    }, delayMs);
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
      if (selectedModel) {
        recordVerifiedRouteModelLevel(
          selectedModel,
          supportsThinking ? selectedLevel : null,
          supportsThinking
        );
      }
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
      blurFocusInsideSwitcher?.(modeBtn);
      if (restoreFocus && prevFocus) {
        restoreEditableFocus(prevFocus);
      }
      document.documentElement.classList.remove('gem-model-hide-overlays');
      endOperationLock();
      armPostOperationFocusDismiss(modeBtn, restoreFocus ? prevFocus : null);
    }
  }

  async function applyTargetModel({ modelQuery = '', levelQuery = '', source = 'url' }) {
    if (!modelQuery && !levelQuery) return { ok: true, skipped: true };
    if (source === 'manual' || source === 'url' || source === 'quick-pill') {
      lastManualSwitchTs = Date.now();
      pendingNewChatApplyOnVisible = false;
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
      const userHasTyped = isEditableWithTypedText(prevFocus);
      if (userHasTyped) {
        return { ok: true, skipped: true, reason: 'user_typed' };
      }
      if (hasVisibleExternalMenu(modeBtn)) {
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
              attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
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
            if (findOpenModeMenu(resolveLiveModeBtn())) {
              await waitForCondition(() => !findOpenModeMenu(resolveLiveModeBtn()), 450, 16, {
                root: modeBtn.closest('bard-mode-switcher') || getOverlayWaitRoot(),
                attributes: true,
                attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
              });
            }
            const readyBtn = await waitForCondition(() => findModeSwitcherButton(), 600, 20, {
              root: getComposerWaitRoot()
            });
            if (readyBtn) modeBtn = readyBtn;
            await sleep(80);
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
            800,
            16,
            { root: modeMenu }
          );

          if (!thinkingTrigger && !findOpenModeMenu(modeBtn)) {
            modeMenu = await openModeMenu(modeBtn);
            if (modeMenu) {
              modelOptions = extractModeItems(modeMenu);
              thinkingTrigger = await waitForCondition(
                () => findThinkingTrigger(modeMenu),
                800,
                16,
                { root: modeMenu }
              );
            }
          }
          if (thinkingTrigger) {
            observedSupportsThinking = true;
          } else if (!modelChanged || chosenModel?.slug === 'auto') {
            observedSupportsThinking = false;
          }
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
                      attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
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

      let finalModeBtn = findModeSwitcherButton({ includeDisabled: true }) || modeBtn;
      let finalBtnParts = readButtonParts(finalModeBtn);
      let btnLabel = finalBtnParts.fullLabel;
      let liveFinalModeId = readLiveButtonModeId(finalModeBtn);

      let modelApplied = true;
      if (chosenModel && modelChanged) {
        const hasSignal = Boolean(liveFinalModeId || cleanText(btnLabel));
        if (hasSignal && !doesButtonMatchExpected(finalModeBtn, chosenModel, '', null)) {
          await waitForCondition(
            () => {
              const live = findModeSwitcherButton({ includeDisabled: true }) || modeBtn;
              return doesButtonMatchExpected(live, chosenModel, '', null);
            },
            180,
            20,
            {
              root: finalModeBtn?.closest?.('bard-mode-switcher') || getComposerWaitRoot()
            }
          );
          finalModeBtn = findModeSwitcherButton({ includeDisabled: true }) || modeBtn;
          finalBtnParts = readButtonParts(finalModeBtn);
          btnLabel = finalBtnParts.fullLabel;
          liveFinalModeId = readLiveButtonModeId(finalModeBtn);
          const stillHasSignal = Boolean(liveFinalModeId || cleanText(btnLabel));
          if (stillHasSignal && !doesButtonMatchExpected(finalModeBtn, chosenModel, '', null)) {
            modelApplied = false;
          }
        }
      }

      if (chosenModel && modelApplied) {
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
        activeLevel = getVerifiedLevelForCurrentRoute(chosenModel).level;
      }

      const levelApplied =
        !resolvedLevelQuery ||
        Boolean(chosenLevel) ||
        observedSupportsThinking === false ||
        chosenModel?.slug === 'auto';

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
        activeModel: modelApplied ? chosenModel : null,
        activeLevel: modelApplied ? activeLevel : undefined,
        supportsThinkingLevel:
          modelApplied && typeof observedSupportsThinking === 'boolean'
            ? observedSupportsThinking
            : modelApplied && chosenLevel
              ? true
              : undefined
      });

      if (chosenModel && modelApplied) {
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
      if (
        modelApplied &&
        !activeLevel &&
        chosenModel &&
        observedSupportsThinking !== false &&
        chosenModel.slug !== 'auto'
      ) {
        scheduleSilentLevelProbe(350);
      }

      if (modelApplied && (modelChanged || levelChanged || source === 'manual')) {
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
        levelChanged,
        modelApplied,
        levelApplied
      });

      return {
        ok: true,
        modelChanged: modelApplied ? modelChanged : false,
        levelChanged,
        modelApplied,
        levelApplied,
        catalog,
        chosenModel,
        chosenLevel: activeLevel,
        btnLabel
      };
    } catch (err) {
      console.error('[Customizer for Gemini] Failed to apply model:', err);
      return { ok: false, error: 'Failed to switch model.' };
    } finally {
      periodicGuard.armPeriodicAudioMute(1200);
      periodicGuard.dismissCompactPeriodicPickerIfOpen();
      blurFocusInsideSwitcher?.(modeBtn);
      if (prevFocus) {
        restoreEditableFocus(prevFocus);
      }
      document.documentElement.classList.remove('gem-model-hide-overlays');
      endOperationLock();
      armPostOperationFocusDismiss(modeBtn, prevFocus);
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
    onModeMenuOpened: syncActiveStateFromOpenMenu,
    onActiveModelSynced: () => scheduleSilentLevelProbe(260)
  });

  // --- Live Active Model Tracking ---
  function onUserModeMenuClick(e) {
    if (isOperationRunning || !switcherSettings.enabled) return;

    const menuItem = e.target?.closest?.(
      'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]'
    );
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

    const rawItemModeId = (
      menuItem.getAttribute('data-mode-id') ||
      menuItem.getAttribute('data-test-id') ||
      ''
    ).replace(/^bard-mode-option-/i, '');
    const hasLockIcon = dom?.getAllIconNames
      ? dom.getAllIconNames(menuItem).includes('lock')
      : Boolean(
          menuItem.querySelector('mat-icon[fonticon="lock"], mat-icon[data-mat-icon-name="lock"]')
        );
    const isLocked =
      /^upsell_/i.test(rawItemModeId) ||
      menuItem.getAttribute('aria-disabled') === 'true' ||
      hasLockIcon;
    if (isLocked) return;

    periodicGuard.armPeriodicAudioMute(1800);
    lastUserMenuItemClickTs = Date.now();
    pendingNewChatApplyOnVisible = false;
    cancelDefaultVerifyTimer();
    periodicGuard.attachObserver();

    const modeBtn = findModeSwitcherButton({ includeDisabled: true });
    const btnLabel = getCurrentButtonLabel(modeBtn);
    const openModeMenuEl = findOpenModeMenu(modeBtn);
    const controlledSubmenuEl = getControlledThinkingSubmenu(openModeMenuEl);
    const parsedAsThinking = parseThinkingItem(menuItem);
    const isThinkingSubmenuItem =
      Boolean(menuItem.closest('.submenu-container, [data-nested]')) ||
      Boolean(controlledSubmenuEl && controlledSubmenuEl.contains(menuItem)) ||
      Boolean(
        openModeMenuEl &&
          !openModeMenuEl.contains(menuItem) &&
          !rawItemModeId &&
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
        recordVerifiedRouteModelLevel(activeModel, clickedLevel, true);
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
      menuItem.closest('gem-menu[data-test-id="gem-mode-menu"], gem-menu, [role="menu"]') ||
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
        if (prevLevel) recordVerifiedRouteModelLevel(prevSelectedModel, prevLevel, true);
      }
    }

    // Do NOT blindly inherit the previous model's thinking level onto the newly clicked model.
    const optimisticLevel = clickedModel.selected
      ? liveTriggerBeforeSwitch
        ? readThinkingLevelFromTrigger(liveTriggerBeforeSwitch)
        : null
      : getVerifiedLevelForCurrentRoute(clickedModel).level;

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
      if (!optimisticLevel) {
        scheduleSilentLevelProbe(260);
      }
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
      await applyDefaultModelForNewChat({ retriesRemaining: 2 });
    }
  }

  function doesButtonMatchExpected(
    modeBtnOrLabel,
    expectedModelOpt,
    expectedBtnLabel,
    expectedLevelOpt = null
  ) {
    const isNode = Boolean(modeBtnOrLabel && typeof modeBtnOrLabel === 'object');
    const liveModeId = isNode ? readLiveButtonModeId(modeBtnOrLabel) : '';
    const btnParts = isNode
      ? readButtonParts(modeBtnOrLabel)
      : { fullLabel: cleanText(modeBtnOrLabel), primary: cleanText(modeBtnOrLabel), secondary: '' };
    const cleanLive = cleanText(btnParts.fullLabel);
    const catalogOpts = normalizeCatalogOptions(cachedCatalog?.models);
    const parsed = cleanLive
      ? parseButtonModelAndLevel(btnParts, catalogOpts)
      : { matchedModel: null, modelText: '', levelText: '', levelCanonical: null };

    const doesVisibleLevelMatch = () => {
      if (!expectedLevelOpt || !parsed.levelCanonical) return true;
      const expectedCanonical =
        expectedLevelOpt.canonical ||
        matcher.getCanonicalLevelKey(expectedLevelOpt.slug || expectedLevelOpt.label || '');
      if (expectedCanonical) {
        return parsed.levelCanonical === expectedCanonical;
      }
      return true;
    };

    if (liveModeId && expectedModelOpt?.modeId) {
      if (liveModeId.toLowerCase() !== expectedModelOpt.modeId.toLowerCase()) {
        return false;
      }
      return doesVisibleLevelMatch();
    }
    if (!cleanLive) return false;
    if (expectedModelOpt) {
      const matched = parsed.matchedModel || matchButtonLabelToCatalog(cleanLive);
      if (matched) {
        const sameModel =
          (expectedModelOpt.modeId &&
            matched.modeId &&
            matched.modeId.toLowerCase() === expectedModelOpt.modeId.toLowerCase()) ||
          (expectedModelOpt.slug && matched.slug === expectedModelOpt.slug);
        if (!sameModel) return false;
        return doesVisibleLevelMatch();
      }
      const modelQuery = parsed.modelText || cleanLive;
      if (matcher.scoreModelMatch(modelQuery, { ...expectedModelOpt, isLocked: false }) >= 500) {
        return doesVisibleLevelMatch();
      }
      return false;
    }
    if (expectedBtnLabel && normalizeText(cleanLive) === normalizeText(expectedBtnLabel)) {
      return doesVisibleLevelMatch();
    }
    return false;
  }

  function startDefaultResetGuardObserver({
    attemptStartedAt,
    expectedModel,
    expectedBtnLabel,
    expectedLevel,
    retriesRemaining
  }) {
    cancelDefaultGuardObserver();
    if (
      tornDown ||
      retriesRemaining <= 0 ||
      typeof MutationObserver === 'undefined' ||
      (!expectedModel && !expectedBtnLabel)
    ) {
      return;
    }

    const modeBtn = findModeSwitcherButton({ includeDisabled: true });
    const observeTarget = modeBtn?.closest?.('bard-mode-switcher') || modeBtn;
    if (!observeTarget) return;

    const checkForReset = () => {
      if (tornDown || !switcherSettings.enabled || !isNewChatPathname(window.location.pathname)) {
        cancelDefaultGuardObserver();
        return;
      }
      if (
        lastUserMenuItemClickTs >= attemptStartedAt ||
        lastManualSwitchTs >= attemptStartedAt ||
        isEditableWithTypedText(captureEditableFocus())
      ) {
        cancelDefaultGuardObserver();
        return;
      }
      if (isOperationRunning) return;

      const liveBtn = findModeSwitcherButton({ includeDisabled: true });
      if (!liveBtn) return;
      if (!doesButtonMatchExpected(liveBtn, expectedModel, expectedBtnLabel, expectedLevel)) {
        cancelDefaultVerifyTimer();
        lastAppliedRouteSignature = null;
        applyDefaultModelForNewChat({ retriesRemaining: retriesRemaining - 1 });
      }
    };

    try {
      defaultGuardObserver = new MutationObserver(() => {
        if (tornDown || isOperationRunning) return;
        if (defaultGuardDebounceTimer) clearTimeout(defaultGuardDebounceTimer);
        defaultGuardDebounceTimer = setTimeout(() => {
          defaultGuardDebounceTimer = null;
          checkForReset();
        }, 120);
      });
      defaultGuardObserver.observe(observeTarget, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'jslog', 'disabled', 'aria-disabled']
      });
      defaultGuardTimeoutId = setTimeout(() => {
        cancelDefaultGuardObserver();
      }, 4500);
    } catch (_) {
      cancelDefaultGuardObserver();
    }
  }

  async function applyDefaultModelForNewChat({ retriesRemaining = 2 } = {}) {
    if (tornDown || !switcherSettings.enabled) return;
    if (!switcherSettings.defaultModel && !switcherSettings.defaultThinkingLevel) return;
    if (!isNewChatPathname(window.location.pathname)) return;

    if (typeof document !== 'undefined' && document.hidden) {
      pendingNewChatApplyOnVisible = true;
      lastAppliedRouteSignature = null;
      return;
    }
    pendingNewChatApplyOnVisible = false;

    const sig = `default|${window.location.pathname}|${switcherSettings.defaultModel}|${switcherSettings.defaultThinkingLevel}`;
    if (retriesRemaining >= 2 && lastAppliedRouteSignature === sig) return;

    cancelDefaultVerifyTimer();
    const attemptStartedAt = Date.now();
    const result = await applyTargetModel({
      modelQuery: switcherSettings.defaultModel,
      levelQuery: switcherSettings.defaultThinkingLevel,
      source: 'default'
    });

    if (tornDown || !isNewChatPathname(window.location.pathname)) return;

    const fullyApplied = Boolean(
      result?.ok &&
        !result.skipped &&
        result.modelApplied !== false &&
        result.levelApplied !== false
    );

    if (fullyApplied) {
      lastAppliedRouteSignature = sig;
    }

    if (retriesRemaining <= 0 || result?.reason === 'user_typed') return;

    const expectedModel = result?.chosenModel || null;
    const expectedBtnLabel = fullyApplied ? result?.btnLabel || '' : '';
    const expectedLevel = result?.chosenLevel || null;
    const verifyDelays = fullyApplied ? [700, 1250, 1900] : [550];

    if (fullyApplied) {
      startDefaultResetGuardObserver({
        attemptStartedAt,
        expectedModel,
        expectedBtnLabel,
        expectedLevel,
        retriesRemaining
      });
    }

    const runVerifyStage = (stageIdx) => {
      const delayMs = verifyDelays[stageIdx];
      if (!delayMs) return;
      defaultVerifyTimer = setTimeout(async () => {
        defaultVerifyTimer = null;
        if (tornDown || !switcherSettings.enabled) return;
        if (!isNewChatPathname(window.location.pathname)) return;
        if (isOperationRunning) {
          await waitForOperationLock(3000);
          if (tornDown || !switcherSettings.enabled || isOperationRunning) return;
          if (!isNewChatPathname(window.location.pathname)) return;
        }
        if (lastUserMenuItemClickTs >= attemptStartedAt || lastManualSwitchTs >= attemptStartedAt) {
          cancelDefaultGuardObserver();
          return;
        }
        if (isEditableWithTypedText(captureEditableFocus())) {
          cancelDefaultGuardObserver();
          return;
        }

        const liveBtn = findModeSwitcherButton({ includeDisabled: true });
        const needsRetry =
          !fullyApplied ||
          (Boolean(expectedModel || expectedBtnLabel) &&
            !doesButtonMatchExpected(liveBtn, expectedModel, expectedBtnLabel, expectedLevel));

        if (!needsRetry) {
          if (stageIdx + 1 < verifyDelays.length) {
            runVerifyStage(stageIdx + 1);
          }
          return;
        }

        cancelDefaultGuardObserver();
        lastAppliedRouteSignature = null;
        await applyDefaultModelForNewChat({ retriesRemaining: retriesRemaining - 1 });
      }, delayMs);
    };

    runVerifyStage(0);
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
      applyDefaultModelForNewChat({ retriesRemaining: 2 });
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
    if (prevPathname !== pathname) {
      routeEnteredAt = Date.now();
      resetActiveModelState(pathname);
      cancelSilentLevelProbeTimer();
    }
    quickPills.render();
    periodicGuard.attachObserver();
    quickPills.scheduleNavigationSync([350, 1100]);

    if (isNewChatPathname(pathname) && prevPathname !== pathname) {
      lastAppliedRouteSignature = null;
      pendingNewChatApplyOnVisible = false;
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
      pendingNewChatApplyOnVisible = false;
      cancelDefaultVerifyTimer();
    }
    evaluateAndApplyForCurrentRoute(false, prevPathname);
    scheduleSilentLevelProbe(450);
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
    if (
      switcherSettings.enabled &&
      (switcherSettings.defaultModel || switcherSettings.defaultThinkingLevel) &&
      isNewChatPathname(window.location.pathname)
    ) {
      if (pendingNewChatApplyOnVisible) {
        pendingNewChatApplyOnVisible = false;
        scheduleNewChatDefaultApply(180);
      } else if (
        !lastAppliedRouteSignature &&
        !isOperationRunning &&
        !newChatApplyTimer &&
        !defaultVerifyTimer &&
        lastUserMenuItemClickTs < routeEnteredAt &&
        lastManualSwitchTs < routeEnteredAt &&
        !isEditableWithTypedText(captureEditableFocus())
      ) {
        scheduleNewChatDefaultApply(180);
      }
    }
  }

  function onEditableKeydown(e) {
    const target = e?.target;
    if (
      target &&
      (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
    ) {
      lastUserEditableKeydownTs = Date.now();
    }
  }

  periodicGuard.attachListeners();
  document.addEventListener('click', onUserModeMenuClick, true);
  document.addEventListener('click', onNewChatSameTabClick, true);
  document.addEventListener('keydown', onEditableKeydown, true);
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
    cancelSilentLevelProbeTimer();
    cancelPostOperationFocusDismiss();
    document.removeEventListener('click', onUserModeMenuClick, true);
    document.removeEventListener('click', onNewChatSameTabClick, true);
    document.removeEventListener('keydown', onEditableKeydown, true);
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
          scheduleSilentLevelProbe(380);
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
