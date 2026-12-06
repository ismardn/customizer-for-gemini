(() => {
  'use strict';

  if (window.self !== window.top) return;
  const MODEL_SWITCHER_VERSION = 17;
  if (window.__gemModelSwitcherVersion >= MODEL_SWITCHER_VERSION) return;
  if (typeof window.__gemModelSwitcherTeardown === 'function') {
    try {
      window.__gemModelSwitcherTeardown();
    } catch (_) {}
  }
  window.__gemModelSwitcherVersion = MODEL_SWITCHER_VERSION;

  const settingsLib = window.GeminiCustomizerSettings;
  const utils = window.GeminiCustomizerUtils;
  const STORAGE_KEY = settingsLib ? settingsLib.STORAGE_KEY : 'customizerSettings';
  const CATALOG_STORAGE_KEY = 'discoveredGeminiModels';

  // Use initial URL params captured synchronously at document_start (in utils.js) before any SPA redirect
  const initialLocationState = (utils && typeof utils.getInitialLocationState === 'function'
    ? utils.getInitialLocationState()
    : null) || {
    href: window.location.href,
    pathname: window.location.pathname,
    search: window.location.search,
    capturedAt: Date.now()
  };

  const THINKING_LEVEL_SYNONYMS = {
    low: ['low', 'bas', 'basse', 'faible', 'rapide', 'fast', 'min', 'minimal', 'minimum', 'bajo', 'niedrig'],
    medium: ['medium', 'med', 'mid', 'moyen', 'moyenne', 'equilibre', 'balanced', 'normal', 'medio', 'mittel'],
    high: ['high', 'hi', 'eleve', 'elevee', 'haut', 'haute', 'fort', 'forte', 'pousse', 'tres pousse', 'deep', 'alto', 'hoch'],
    max: ['max', 'maximum', 'maximal', 'ultra', 'extreme'],
    off: ['off', 'none', 'aucun', 'desactive', 'disabled', 'sans', 'no'],
    auto: ['auto', 'dynamique', 'dynamic', 'automatique']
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
  let bootTimeoutId = null;
  let quickPillsSyncTimer = null;
  let quickPillsHealthIntervalId = null;
  let modeButtonObserver = null;
  let observedModeButton = null;
  let periodicPickerObserver = null;
  let observedPeriodicRoots = [];
  let lastPeriodicDismissTs = 0;
  let lastUserMenuItemClickTs = 0;
  let periodicAutoCloseTimer = null;
  let switchingPillId = null;
  let tornDown = false;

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

  function getOverlayWaitRoot() {
    return (
      document.querySelector('.cdk-overlay-container') ||
      document.querySelector('bard-mode-switcher') ||
      document.body
    );
  }

  function getComposerWaitRoot() {
    return (
      document.querySelector('input-container') ||
      document.querySelector('main') ||
      document.body
    );
  }

  // --- Helpers ---
  const log = utils ? utils.log : () => {};
  const sleep = utils ? utils.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
  const onSpaNavigate = utils ? utils.onSpaNavigate : () => () => {};
  const sharedShowToast = utils ? utils.showToast : () => {};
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

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeText(raw) {
    return cleanText(raw)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[_/.,:;+()•–—-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function slugify(raw) {
    return normalizeText(raw).replace(/\s+/g, '_');
  }

  function stripLeadingNumber(normStr) {
    return normStr.replace(/^\d+(?:\s+\d+)?\s+/, '').trim();
  }

  function isNewChatPathname(pathname = window.location.pathname) {
    return /^\/(?:u\/\d+\/)?app\/?$/.test(pathname);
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

  function isEditableElement(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    if (el.isContentEditable) return true;
    const tag = (el.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'INPUT';
  }

  function captureEditableFocus() {
    const active = document.activeElement;
    return isEditableElement(active) ? active : null;
  }

  function restoreEditableFocus(prevEl) {
    if (!prevEl || !prevEl.isConnected) return;
    if (document.activeElement === prevEl) return;
    try {
      prevEl.focus({ preventScroll: true });
    } catch (_) {
      try {
        prevEl.focus();
      } catch (_) {}
    }
  }

  function buildModelUrlParam(modelSlug, levelSlug) {
    const m = slugify(modelSlug || '');
    const l = slugify(levelSlug || '');
    if (m && l) return `${m}_${l}`;
    if (m) return m;
    if (l) return l;
    return '';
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

  function getCanonicalLevelKey(raw) {
    const norm = normalizeText(raw);
    if (!norm) return null;
    for (const [canonical, aliases] of Object.entries(THINKING_LEVEL_SYNONYMS)) {
      if (aliases.includes(norm)) return canonical;
    }
    return null;
  }

  function isKnownThinkingToken(token) {
    return Boolean(getCanonicalLevelKey(token));
  }

  // --- Toast (delegated to shared toast in utils.js) ---
  function showToast(message, variant = 'info', duration = 2400) {
    if (!switcherSettings.showToast && variant !== 'error') return;
    sharedShowToast(message, { variant, duration });
  }

  // --- DOM Discovery for <bard-mode-switcher> ---
  function findModeSwitcherButton() {
    const btn = document.querySelector(
      'bard-mode-switcher button[data-test-id="bard-mode-menu-button"], ' +
      'button[data-test-id="bard-mode-menu-button"], ' +
      'bard-mode-switcher button[aria-haspopup="menu"], ' +
      'bard-mode-switcher button[aria-controls]'
    );
    if (!btn) return null;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return null;
    return btn;
  }

  function isNativeDialogOpen() {
    const dialogs = document.querySelectorAll(
      'mat-dialog-container, [role="dialog"][aria-modal="true"], dialog[open]'
    );
    for (const d of dialogs) {
      if (d.id === 'gem-usage-modal' || d.id === 'gem-fork-rename-modal') continue;
      if (d.closest('#gem-usage-modal-backdrop, #gem-fork-rename-backdrop')) continue;
      return true;
    }
    return false;
  }

  function extractSpacedText(rootEl) {
    if (!rootEl) return '';
    const parts = [];
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (parent.closest('mat-icon, svg, .cdk-visually-hidden')) {
          return NodeFilter.FILTER_REJECT;
        }
        return cleanText(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    let current = walker.nextNode();
    while (current) {
      const txt = cleanText(current.nodeValue);
      if (txt) parts.push(txt);
      current = walker.nextNode();
    }
    return cleanText(parts.join(' '));
  }

  function getCurrentButtonLabel(modeBtn) {
    if (!modeBtn) return '';
    const primary = modeBtn.querySelector(
      '[data-test-id="logo-pill-label-container"], .picker-primary-text'
    );
    const secondary = modeBtn.querySelector('.picker-secondary-text');
    if (primary && secondary && !primary.contains(secondary)) {
      const p = extractSpacedText(primary);
      const s = extractSpacedText(secondary);
      return cleanText([p, s].filter(Boolean).join(' '));
    }
    return extractSpacedText(primary || modeBtn);
  }

  function isElementVisibleMenu(el, triggerBtn = null) {
    if (!el) return false;
    if (el.getAttribute('data-visible') === 'false') return false;
    if (el.getAttribute('data-visible') === 'true') return true;
    try {
      if (typeof el.matches === 'function' && el.matches(':popover-open')) return true;
    } catch (_) {}
    if (el.querySelector && el.querySelector('gem-menu[data-visible="true"]')) return true;
    if (triggerBtn && triggerBtn.getAttribute('aria-expanded') === 'true') {
      return true;
    }
    return false;
  }

  function findOpenModeMenu(modeBtn) {
    const controlledId = modeBtn?.getAttribute('aria-controls');
    if (controlledId) {
      const byId = document.getElementById(controlledId);
      if (
        byId &&
        isElementVisibleMenu(byId, modeBtn) &&
        byId.querySelector('gem-menu-item[role="menuitemradio"]')
      ) {
        return byId;
      }
    }

    const byTestId = document.querySelector(
      'gem-menu[data-test-id="gem-mode-menu"][data-visible="true"], ' +
      '[data-test-id="bard-mode-desktop-gem-menu"] gem-menu[data-visible="true"], ' +
      'bard-mode-switcher gem-menu[data-visible="true"]'
    );
    if (byTestId && byTestId.querySelector('gem-menu-item[role="menuitemradio"]')) {
      return byTestId;
    }

    try {
      const popoverOpen = document.querySelector(
        'bard-mode-switcher gem-menu:popover-open, gem-menu[data-test-id="gem-mode-menu"]:popover-open'
      );
      if (popoverOpen && popoverOpen.querySelector('gem-menu-item[role="menuitemradio"]')) {
        return popoverOpen;
      }
    } catch (_) {}

    return null;
  }

  function extractModeItems(modeMenu) {
    if (!modeMenu) return [];
    let rawItems = Array.from(
      modeMenu.querySelectorAll(':scope > gem-menu-item[role="menuitemradio"]')
    );
    if (rawItems.length === 0) {
      rawItems = Array.from(modeMenu.querySelectorAll('gem-menu-item[role="menuitemradio"]')).filter(
        (el) => !el.closest('.submenu-container')
      );
    }

    const parsed = rawItems.map((el) => {
      const modeId = el.getAttribute('data-mode-id') || el.getAttribute('data-test-id') || '';
      const label = cleanText(el.querySelector('.label')?.textContent || '');
      const sublabel = cleanText(el.querySelector('.sublabel')?.textContent || '');
      const selected =
        el.getAttribute('aria-checked') === 'true' || el.classList.contains('selected');
      const isLocked =
        /^upsell_/i.test(modeId) ||
        Boolean(
          el.querySelector('mat-icon[fonticon="lock"], mat-icon[data-mat-icon-name="lock"]')
        ) ||
        el.getAttribute('aria-disabled') === 'true';

      const subNorm = normalizeText(sublabel);
      const labelNorm = normalizeText(label);
      const subWords = subNorm ? subNorm.split(' ') : [];
      const subLooksLikeModelName =
        Boolean(subNorm) &&
        subWords.length <= 4 &&
        !/['’]/.test(sublabel) &&
        labelNorm !== 'auto';

      const shortBase = subLooksLikeModelName
        ? stripLeadingNumber(subNorm) || subNorm
        : labelNorm;

      const displayName = subLooksLikeModelName
        ? `${sublabel} (${label})`
        : label || sublabel || modeId;

      return {
        el,
        modeId,
        label,
        sublabel,
        labelNorm,
        subNorm,
        shortBase,
        displayName,
        slug: slugify(shortBase || subNorm || labelNorm || modeId),
        selected,
        isLocked
      };
    });

    // Disambiguate duplicate slugs if two unlocked models share the same shortBase
    const slugCounts = new Map();
    for (const item of parsed) {
      if (item.isLocked) continue;
      slugCounts.set(item.slug, (slugCounts.get(item.slug) || 0) + 1);
    }
    for (const item of parsed) {
      if (!item.isLocked && (slugCounts.get(item.slug) || 0) > 1) {
        item.slug = slugify(item.subNorm || item.labelNorm || item.modeId);
      }
    }

    return parsed;
  }

  function findThinkingTrigger(modeMenu) {
    if (!modeMenu) return null;
    const candidates = [
      modeMenu.querySelector(':scope > gem-menu-item[value="thinking_level"]'),
      modeMenu.querySelector('gem-menu-item[value="thinking_level"]')
    ].filter(Boolean);

    for (const el of candidates) {
      if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled')) {
        return null;
      }
      return el;
    }

    const fallback = modeMenu.querySelector(':scope > gem-menu-item[aria-haspopup="true"]');
    if (
      fallback &&
      fallback.getAttribute('aria-disabled') !== 'true' &&
      !fallback.hasAttribute('disabled')
    ) {
      return fallback;
    }
    return null;
  }

  function readThinkingLevelFromTrigger(thinkingTrigger) {
    if (!thinkingTrigger) return null;
    const subText = cleanText(thinkingTrigger.querySelector('.sublabel')?.textContent || '');
    if (!subText) return null;
    const canonical = getCanonicalLevelKey(subText);
    if (canonical) {
      return {
        label: subText,
        sublabel: '',
        labelNorm: normalizeText(subText),
        subNorm: '',
        canonical,
        slug: canonical,
        selected: true
      };
    }
    return null;
  }

  function findOpenThinkingSubmenu(thinkingTrigger, modeMenu, requireVisible = false) {
    const controlledId = thinkingTrigger?.getAttribute('aria-controls');
    if (controlledId) {
      const byId = document.getElementById(controlledId);
      if (
        byId &&
        byId.querySelector('gem-menu-item[role="menuitemradio"]') &&
        (!requireVisible || isElementVisibleMenu(byId, thinkingTrigger))
      ) {
        return byId;
      }
    }
    const visibleContainer = (modeMenu || document).querySelector(
      '.submenu-container gem-menu[data-visible="true"]'
    );
    if (visibleContainer && visibleContainer.querySelector('gem-menu-item[role="menuitemradio"]')) {
      return visibleContainer;
    }
    if (!requireVisible) {
      const anyContainer = (modeMenu || document).querySelector('.submenu-container gem-menu');
      if (anyContainer && anyContainer.querySelector('gem-menu-item[role="menuitemradio"]')) {
        return anyContainer;
      }
    }
    return null;
  }

  function parseThinkingItem(el) {
    const label = cleanText(el.querySelector('.label')?.textContent || '');
    const sublabel = cleanText(el.querySelector('.sublabel')?.textContent || '');
    const labelNorm = normalizeText(label);
    const subNorm = normalizeText(sublabel);
    const canonical = getCanonicalLevelKey(labelNorm) || getCanonicalLevelKey(subNorm);
    const selected =
      el.getAttribute('aria-checked') === 'true' || el.classList.contains('selected');
    return {
      el,
      label,
      sublabel,
      labelNorm,
      subNorm,
      canonical,
      slug: canonical || slugify(labelNorm || subNorm),
      selected
    };
  }

  function extractThinkingItems(submenuEl) {
    if (!submenuEl) return [];
    const rawItems = Array.from(submenuEl.querySelectorAll('gem-menu-item[role="menuitemradio"]'));
    return rawItems.map(parseThinkingItem);
  }

  function clickMenuItem(itemEl) {
    if (!itemEl) return;
    const target =
      itemEl.querySelector('button') ||
      itemEl.querySelector('gem-menu-item-content') ||
      itemEl;
    target.click();
  }

  function isPeriodicGuardEnabled() {
    return Boolean(switcherSettings.enabled && switcherSettings.disableLongPressEasterEgg);
  }

  function syncDisablePeriodicAttr() {
    const root = document.documentElement;
    if (!root) return;
    const enabled = isPeriodicGuardEnabled();
    root.setAttribute('data-gem-disable-periodic', enabled ? 'true' : 'false');
    if (!enabled) {
      root.removeAttribute('data-gem-audio-mute-until');
    }
  }

  function armPeriodicAudioMute(durationMs = 1800) {
    if (!isPeriodicGuardEnabled()) return;
    const root = document.documentElement;
    if (!root) return;
    const nextUntil = Date.now() + durationMs;
    const prevUntil = Number(root.getAttribute('data-gem-audio-mute-until') || 0);
    if (!Number.isFinite(prevUntil) || nextUntil > prevUntil) {
      root.setAttribute('data-gem-audio-mute-until', String(nextUntil));
    }
  }

  function dismissCompactPeriodicPickerIfOpen() {
    if (!isPeriodicGuardEnabled()) return false;
    const picker = document.querySelector(
      'compact-periodic-picker, .periodic-compact-container, .popover-menu.periodic-compact'
    );
    if (!picker) return false;

    armPeriodicAudioMute(1800);

    const now = Date.now();
    if (now - lastPeriodicDismissTs < 120) return true;

    const listViewBtn = document.querySelector(
      'compact-periodic-picker button.list-view-btn, .periodic-compact-container button.list-view-btn'
    );
    if (listViewBtn) {
      lastPeriodicDismissTs = now;
      listViewBtn.click();

      // If Gemini popped open the Periodic Table right after a manual model/thinking-level click,
      // switching back to List View can leave the normal menu open; close it cleanly.
      if (!isOperationRunning && now - lastUserMenuItemClickTs < 900) {
        if (periodicAutoCloseTimer) clearTimeout(periodicAutoCloseTimer);
        periodicAutoCloseTimer = setTimeout(() => {
          periodicAutoCloseTimer = null;
          if (tornDown || isOperationRunning) return;
          const modeBtn = findModeSwitcherButton();
          if (modeBtn && findOpenModeMenu(modeBtn)) {
            closeModeMenu(modeBtn);
          }
        }, 50);
      }
      return true;
    }

    return false;
  }

  function teardownPeriodicPickerObserver() {
    if (periodicPickerObserver) {
      periodicPickerObserver.disconnect();
      periodicPickerObserver = null;
    }
    observedPeriodicRoots = [];
    if (periodicAutoCloseTimer) {
      clearTimeout(periodicAutoCloseTimer);
      periodicAutoCloseTimer = null;
    }
  }

  function attachPeriodicPickerObserver() {
    if (tornDown || !isPeriodicGuardEnabled()) {
      teardownPeriodicPickerObserver();
      return;
    }

    const targets = [];
    const switcher = document.querySelector('bard-mode-switcher');
    const overlay = document.querySelector('.cdk-overlay-container');
    if (switcher) targets.push(switcher);
    if (overlay && (!switcher || !switcher.contains(overlay))) targets.push(overlay);

    if (targets.length === 0) return;

    const sameTargets =
      periodicPickerObserver &&
      observedPeriodicRoots.length === targets.length &&
      targets.every((el, idx) => observedPeriodicRoots[idx] === el);
    if (sameTargets) return;

    if (periodicPickerObserver) {
      periodicPickerObserver.disconnect();
    }

    observedPeriodicRoots = targets;
    periodicPickerObserver = new MutationObserver(() => {
      dismissCompactPeriodicPickerIfOpen();
    });

    for (const rootEl of targets) {
      periodicPickerObserver.observe(rootEl, {
        childList: true,
        subtree: true
      });
    }

    dismissCompactPeriodicPickerIfOpen();
  }

  async function openModeMenu(modeBtn) {
    if (!modeBtn) return null;
    armPeriodicAudioMute(1800);
    dismissCompactPeriodicPickerIfOpen();
    const already = findOpenModeMenu(modeBtn);
    if (already) return already;

    const hadDialogBefore = isNativeDialogOpen();
    const waitOpts = {
      root: getOverlayWaitRoot(),
      attributes: true,
      attributeFilter: ['data-visible', 'aria-expanded']
    };
    const findMenuOrDismissPeriodic = () => {
      dismissCompactPeriodicPickerIfOpen();
      return findOpenModeMenu(modeBtn);
    };

    // Attempt 1: direct click (never dispatches pointerdown/mousedown, so the Periodic Table
    // long-press listener & sound effect are never triggered)
    modeBtn.click();
    let menu = await waitForCondition(findMenuOrDismissPeriodic, 900, 16, waitOpts);
    if (menu) return menu;

    // If a stray dialog (e.g. easter egg) somehow opened, dismiss it before retrying
    if (!hadDialogBefore && isNativeDialogOpen()) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })
      );
      await sleep(120);
    }

    // Attempt 2: retry after short settle delay in case Angular was still hydrating / closing previous menu
    if (modeBtn.isConnected && !findOpenModeMenu(modeBtn)) {
      await sleep(80);
      armPeriodicAudioMute(1800);
      modeBtn.click();
      menu = await waitForCondition(findMenuOrDismissPeriodic, 1000, 20, waitOpts);
      if (menu) return menu;
    }

    // Attempt 3: keyboard activation fallback (also bypasses pointer long-press handlers)
    if (modeBtn.isConnected && !findOpenModeMenu(modeBtn)) {
      try {
        modeBtn.focus({ preventScroll: true });
      } catch (_) {}
      armPeriodicAudioMute(1800);
      modeBtn.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
      );
      modeBtn.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
      );
      menu = await waitForCondition(findMenuOrDismissPeriodic, 900, 20, waitOpts);
    }

    return menu;
  }

  async function closeModeMenu(modeBtn) {
    if (!modeBtn) return;
    const isStillOpen = () =>
      modeBtn.getAttribute('aria-expanded') === 'true' || Boolean(findOpenModeMenu(modeBtn));

    if (!isStillOpen()) return;

    const closeWaitOpts = {
      root: modeBtn.closest('bard-mode-switcher') || getOverlayWaitRoot(),
      attributes: true,
      attributeFilter: ['data-visible', 'aria-expanded']
    };

    // Prefer click-shield or Escape first so we don't re-trigger long-press listeners on modeBtn
    const shield = document.querySelector('bard-mode-switcher .popover-click-shield');
    if (shield) {
      shield.click();
      await waitForCondition(() => !isStillOpen(), 160, 16, closeWaitOpts);
    }
    if (isStillOpen()) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })
      );
      await waitForCondition(() => !isStillOpen(), 160, 16, closeWaitOpts);
    }
    if (isStillOpen()) {
      modeBtn.click();
      await waitForCondition(() => !isStillOpen(), 160, 16, closeWaitOpts);
    }
  }

  async function openThinkingSubmenu(thinkingTrigger, modeMenu) {
    if (!thinkingTrigger) return null;
    const already = findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true);
    if (already) return already;

    const inner = thinkingTrigger.querySelector('gem-menu-item-content') || thinkingTrigger;
    const subRoot = modeMenu || getOverlayWaitRoot();
    const subWaitOpts = {
      root: subRoot,
      attributes: true,
      attributeFilter: ['data-visible', 'aria-expanded']
    };

    for (const evtName of ['pointerenter', 'pointerover', 'mouseenter', 'mouseover']) {
      const EventCtor =
        evtName.startsWith('pointer') && typeof PointerEvent === 'function'
          ? PointerEvent
          : MouseEvent;
      thinkingTrigger.dispatchEvent(new EventCtor(evtName, { bubbles: true }));
      inner.dispatchEvent(new EventCtor(evtName, { bubbles: true }));
    }

    let submenu = await waitForCondition(
      () => findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true),
      55,
      16,
      subWaitOpts
    );
    if (submenu) return submenu;

    // Fast fallback: focus + click / ArrowRight
    thinkingTrigger.focus();
    inner.click();
    submenu = await waitForCondition(
      () => findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true),
      450,
      16,
      subWaitOpts
    );
    if (submenu) return submenu;

    thinkingTrigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true })
    );
    submenu = await waitForCondition(
      () => findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true),
      450,
      16,
      subWaitOpts
    );
    if (submenu) return submenu;

    return findOpenThinkingSubmenu(thinkingTrigger, modeMenu, false);
  }

  // --- Dynamic Matching Engine ---
  function scoreModelMatch(queryStr, option) {
    if (!queryStr || !option || option.isLocked) return 0;

    const rawTrim = queryStr.trim();
    if (option.modeId && rawTrim.toLowerCase() === option.modeId.toLowerCase()) {
      return 1000;
    }

    const qNorm = normalizeText(queryStr);
    if (!qNorm) return 0;

    if (qNorm === option.subNorm && option.subNorm) return 940;
    if (qNorm === option.labelNorm && option.labelNorm) return 920;
    if (qNorm === option.shortBase && option.shortBase) return 900;
    if (slugify(qNorm) === option.slug && option.slug) return 880;

    const qTokens = qNorm.split(' ').filter(Boolean);
    const subWords = option.subNorm ? option.subNorm.split(' ') : [];
    const labelWords = option.labelNorm ? option.labelNorm.split(' ') : [];
    const combinedWords = [...subWords, ...labelWords];

    if (qTokens.length === 0) return 0;

    const allInSubExact = qTokens.every((t) => subWords.includes(t));
    if (allInSubExact && subWords.length > 0) {
      return 740 + Math.round((qTokens.length / subWords.length) * 60);
    }

    const allInLabelExact = qTokens.every((t) => labelWords.includes(t));
    if (allInLabelExact && labelWords.length > 0) {
      return 680 + Math.round((qTokens.length / labelWords.length) * 60);
    }

    const allInCombinedExact = qTokens.every((t) => combinedWords.includes(t));
    if (allInCombinedExact) {
      return 600 + qTokens.length * 10;
    }

    const allPrefixSub = qTokens.every((t) => subWords.some((w) => w.startsWith(t)));
    if (allPrefixSub && subWords.length > 0) {
      return 500 + Math.round((qTokens.length / subWords.length) * 40);
    }

    const allPrefixCombined = qTokens.every((t) => combinedWords.some((w) => w.startsWith(t)));
    if (allPrefixCombined) {
      return 420 + qTokens.length * 8;
    }

    const allSubstringCombined = qTokens.every(
      (t) => t.length >= 3 && (option.subNorm.includes(t) || option.labelNorm.includes(t))
    );
    if (allSubstringCombined) {
      return 300 + qTokens.length * 5;
    }

    return 0;
  }

  function findBestModel(queryStr, modelOptions) {
    let best = null;
    let bestScore = 0;
    for (const opt of modelOptions) {
      if (opt.isLocked) continue;
      const score = scoreModelMatch(queryStr, opt);
      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }
    return best ? { option: best, score: bestScore } : null;
  }

  function scoreThinkingLevelMatch(levelQuery, levelOpt) {
    if (!levelQuery || !levelOpt) return 0;
    const qNorm = normalizeText(levelQuery);
    if (!qNorm) return 0;

    if (qNorm === levelOpt.labelNorm) return 1000;
    if (slugify(qNorm) === levelOpt.slug) return 960;

    const qCanonical = getCanonicalLevelKey(qNorm);
    if (qCanonical && levelOpt.canonical && qCanonical === levelOpt.canonical) {
      return 920;
    }

    const qTokens = qNorm.split(' ').filter(Boolean);
    const combined = `${levelOpt.labelNorm} ${levelOpt.subNorm}`.trim();
    const combinedWords = combined.split(' ').filter(Boolean);

    if (qTokens.every((t) => combinedWords.includes(t))) {
      return 750;
    }
    if (qTokens.every((t) => combinedWords.some((w) => w.startsWith(t)))) {
      return 550;
    }
    return 0;
  }

  function findBestThinkingLevel(levelQuery, levelOptions) {
    let best = null;
    let bestScore = 0;
    for (const opt of levelOptions) {
      const score = scoreThinkingLevelMatch(levelQuery, opt);
      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }
    return best ? { option: best, score: bestScore } : null;
  }

  function splitModelAndLevelQuery(rawModelQuery, explicitLevelQuery, modelOptions) {
    const cleanModel = cleanText(rawModelQuery);
    const cleanLevel = cleanText(explicitLevelQuery);

    if (cleanLevel) {
      return {
        modelQuery: cleanModel,
        levelQuery: cleanLevel
      };
    }

    const norm = normalizeText(cleanModel);
    if (!norm) return { modelQuery: '', levelQuery: '' };

    const tokens = norm.split(' ').filter(Boolean);
    const fullMatch = findBestModel(norm, modelOptions);

    // Single token: could be a model ("auto", "flash") or a standalone thinking level ("high")
    if (tokens.length === 1) {
      if (fullMatch && fullMatch.score >= 420) {
        return { modelQuery: norm, levelQuery: '' };
      }
      if (isKnownThinkingToken(tokens[0])) {
        return { modelQuery: '', levelQuery: tokens[0] };
      }
      return { modelQuery: norm, levelQuery: '' };
    }

    // Multi-token (e.g., "pro high", "2 5 pro moyen", "pro tres pousse")
    // Try stripping 1 or 2 trailing tokens as potential thinking level
    let bestSplit = null;

    for (const tailLen of [1, 2]) {
      if (tokens.length <= tailLen) continue;
      const head = tokens.slice(0, tokens.length - tailLen).join(' ');
      const tail = tokens.slice(tokens.length - tailLen).join(' ');

      const headMatch = findBestModel(head, modelOptions);
      if (!headMatch) continue;

      const tailIsKnownLevel = isKnownThinkingToken(tail);
      const fullScore = fullMatch ? fullMatch.score : 0;

      // Prefer splitting if tail is a known level OR full string didn't match cleanly while head does
      if (tailIsKnownLevel && headMatch.score >= 420) {
        if (!bestSplit || headMatch.score > bestSplit.headScore) {
          bestSplit = { modelQuery: head, levelQuery: tail, headScore: headMatch.score, known: true };
        }
      } else if (!bestSplit && fullScore < 600 && headMatch.score >= 600) {
        // Dynamic fallback for future unknown thinking-level names (e.g., "pro_turbo")
        bestSplit = { modelQuery: head, levelQuery: tail, headScore: headMatch.score, known: false };
      }
    }

    if (bestSplit) {
      return { modelQuery: bestSplit.modelQuery, levelQuery: bestSplit.levelQuery };
    }

    return { modelQuery: norm, levelQuery: '' };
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
    const btnNorm = normalizeText(cleanBtn);
    if (!btnNorm) return null;

    const catalogOpts = cachedCatalog.models.map((m) => {
      const labelNorm = normalizeText(m.label || '');
      const subNorm = normalizeText(m.sublabel || '');
      const shortBase = stripLeadingNumber(subNorm) || labelNorm;
      return {
        ...m,
        labelNorm,
        subNorm,
        shortBase,
        isLocked: false
      };
    });

    const match = findBestModel(cleanBtn, catalogOpts);
    return match && match.score >= 500 ? match.option : null;
  }

  // --- Core Actions: Scan & Switch ---
  async function scanAvailableModels(options = {}) {
    const { silent = false, restoreFocus = false } = options;

    if (isOperationRunning) {
      return { ok: false, error: 'Model switcher is busy.' };
    }

    const modeBtn = await waitForCondition(() => findModeSwitcherButton(), silent ? 2500 : 4000, 80, {
      root: getComposerWaitRoot()
    });
    if (!modeBtn) {
      return { ok: false, error: 'Model picker not found on this Gemini page.' };
    }

    // Never interfere if the user currently has the model picker or a native dialog (e.g. periodic table) open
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
    armPeriodicAudioMute(2000);
    attachPeriodicPickerObserver();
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
          const submenu = await openThinkingSubmenu(thinkingTrigger, modeMenu);
          if (submenu) {
            thinkingLevels = extractThinkingItems(submenu);
            selectedLevel = thinkingLevels.find((t) => t.selected) || triggerLevel || null;
          } else if (triggerLevel) {
            selectedLevel = triggerLevel;
          }
        }
      }

      const btnLabel = getCurrentButtonLabel(modeBtn);
      const catalog = saveCatalogToStorage(models, thinkingLevels, btnLabel);
      await closeModeMenu(modeBtn);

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
    if (isOperationRunning) {
      await waitForOperationLock(3000);
      if (isOperationRunning) return { ok: false, error: 'Model switcher busy.' };
    }

    const modeBtn = await waitForCondition(() => findModeSwitcherButton(), 8000, 100, {
      root: getComposerWaitRoot()
    });
    if (!modeBtn) {
      return { ok: false, error: 'Model selector button not found.' };
    }

    const prevFocus = captureEditableFocus();

    // For automatic default switching, never interrupt an open menu/dialog or an active user draft
    if (source === 'default') {
      const hasOpenUi =
        isNativeDialogOpen() ||
        modeBtn.getAttribute('aria-expanded') === 'true' ||
        Boolean(findOpenModeMenu(modeBtn)) ||
        Boolean(
          document.querySelector(
            '.cdk-overlay-container [role="menu"], .cdk-overlay-popover[data-visible="true"]'
          )
        );
      const userHasTyped = Boolean(
        prevFocus && ((prevFocus.value || prevFocus.innerText || '').trim().length > 0)
      );
      if (hasOpenUi || userHasTyped) {
        return { ok: true, skipped: true };
      }
    }

    beginOperationLock();
    armPeriodicAudioMute(2400);
    attachPeriodicPickerObserver();
    document.documentElement.classList.add('gem-model-hide-overlays');

    try {
      let modeMenu = await openModeMenu(modeBtn);
      if (!modeMenu) {
        return { ok: false, error: 'Could not open model menu.' };
      }

      let modelOptions = extractModeItems(modeMenu);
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
            () =>
              !findOpenModeMenu(modeBtn) ||
              getCurrentButtonLabel(modeBtn) !== prevBtnLabel,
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

      if (resolvedLevelQuery) {
        modeMenu = findOpenModeMenu(modeBtn);
        if (!modeMenu) {
          modeMenu = await openModeMenu(modeBtn);
          if (modeMenu) {
            modelOptions = extractModeItems(modeMenu);
          }
        }

        if (modeMenu) {
          let thinkingTrigger = await waitForCondition(
            () => findThinkingTrigger(modeMenu),
            350,
            16,
            { root: modeMenu }
          );

          if (!thinkingTrigger && !findOpenModeMenu(modeBtn)) {
            modeMenu = await openModeMenu(modeBtn);
            if (modeMenu) {
              modelOptions = extractModeItems(modeMenu);
              thinkingTrigger = await waitForCondition(
                () => findThinkingTrigger(modeMenu),
                350,
                16,
                { root: modeMenu }
              );
            }
          }
          if (thinkingTrigger) {
            // Fast path: if the thinking trigger already shows the requested level, skip opening submenu
            const currentTriggerLevel = readThinkingLevelFromTrigger(thinkingTrigger);
            if (
              currentTriggerLevel &&
              scoreThinkingLevelMatch(resolvedLevelQuery, currentTriggerLevel) >= 900
            ) {
              chosenLevel = currentTriggerLevel;
            } else {
              const submenu = await openThinkingSubmenu(thinkingTrigger, modeMenu);
              if (submenu) {
                discoveredLevels = extractThinkingItems(submenu);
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

      await closeModeMenu(modeBtn);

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
      updateQuickPillsActiveState();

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

      return {
        ok: true,
        modelChanged,
        levelChanged,
        catalog
      };
    } catch (err) {
      console.error('[Customizer for Gemini] Failed to apply model:', err);
      return { ok: false, error: 'Failed to switch model.' };
    } finally {
      armPeriodicAudioMute(1200);
      dismissCompactPeriodicPickerIfOpen();
      document.documentElement.classList.remove('gem-model-hide-overlays');
      endOperationLock();
      if (prevFocus) {
        restoreEditableFocus(prevFocus);
      }
    }
  }

  // --- Live Active Model Tracking (updates local cache only; never mutates URL) ---
  function getControlledThinkingSubmenu(modeMenu) {
    const trigger = findThinkingTrigger(modeMenu);
    const controlledId = trigger?.getAttribute('aria-controls');
    if (controlledId) {
      return document.getElementById(controlledId);
    }
    return null;
  }

  function isModeSwitcherMenuItem(menuItem) {
    if (!menuItem) return false;
    if (
      menuItem.closest(
        'bard-mode-switcher, [data-test-id="gem-mode-menu"], [data-test-id="bard-mode-desktop-gem-menu"]'
      )
    ) {
      return true;
    }
    const modeBtn = findModeSwitcherButton();
    const controlledId = modeBtn?.getAttribute('aria-controls');
    if (controlledId) {
      const controlled = document.getElementById(controlledId);
      if (controlled && controlled.contains(menuItem)) return true;
      const thinkingSubmenu = getControlledThinkingSubmenu(controlled);
      if (thinkingSubmenu && thinkingSubmenu.contains(menuItem)) return true;
    }
    const openMenu = findOpenModeMenu(modeBtn);
    if (openMenu) {
      if (openMenu.contains(menuItem)) return true;
      const thinkingSubmenu = getControlledThinkingSubmenu(openMenu);
      if (thinkingSubmenu && thinkingSubmenu.contains(menuItem)) return true;
    }
    return false;
  }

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

    armPeriodicAudioMute(1800);
    lastUserMenuItemClickTs = Date.now();
    attachPeriodicPickerObserver();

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
        updateQuickPillsActiveState();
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

    // User clicked a top-level model item
    const modeMenu =
      menuItem.closest('gem-menu[data-test-id="gem-mode-menu"], gem-menu') ||
      findOpenModeMenu(modeBtn);
    if (!modeMenu) return;

    const allModels = extractModeItems(modeMenu);
    const clickedModel = allModels.find((m) => m.el === menuItem);
    if (!clickedModel || clickedModel.isLocked) return;

    const isAuto = clickedModel.slug === 'auto';
    const triggerLevel = !isAuto ? readThinkingLevelFromTrigger(findThinkingTrigger(modeMenu)) : null;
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
    updateQuickPillsActiveState();

    // Update cached catalog selected state in a single write once Gemini updates the button label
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
      updateQuickPillsActiveState();
    }, 360);
  }

  // --- Route & Lifecycle Orchestration ---
  async function evaluateAndApplyForCurrentRoute(isInitialBoot = false, prevPathname = null) {
    if (!switcherSettings.enabled) return;
    if (!isChatRoutePathname(window.location.pathname)) return;

    let urlParams = getUrlModelParams(window.location.search);

    // If initial URL had ?model=... and Gemini stripped it during boot redirect, still honor it once
    if (isInitialBoot && !urlParams.hasParams) {
      const initialParams = getUrlModelParams(initialLocationState.search);
      if (initialParams.hasParams && Date.now() - initialLocationState.capturedAt < 10000) {
        urlParams = initialParams;
      }
    }

    if (urlParams.hasParams) {
      // Consume ?model= once and clean it immediately from the address bar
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

    // No URL param: apply user's configured default model ONLY on New Chat pages (never overwrite existing chats/forks)
    const hasDefault = Boolean(
      switcherSettings.defaultModel || switcherSettings.defaultThinkingLevel
    );
    const enteredNewChat =
      isNewChatPathname(window.location.pathname) &&
      (isInitialBoot || prevPathname !== window.location.pathname);

    if (hasDefault && enteredNewChat) {
      const sig = `default|${window.location.pathname}|${switcherSettings.defaultModel}|${switcherSettings.defaultThinkingLevel}`;
      if (lastAppliedRouteSignature !== sig) {
        lastAppliedRouteSignature = sig;
        await applyTargetModel({
          modelQuery: switcherSettings.defaultModel,
          levelQuery: switcherSettings.defaultThinkingLevel,
          source: 'default'
        });
      }
    }
  }

  function isNewChatClickTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (
      target.closest(
        '[data-test-id="new-chat-button"], side-nav-action-button[data-test-id*="new-chat" i], a[data-test-id*="new-chat" i], button[data-test-id*="new-chat" i]'
      )
    ) {
      return true;
    }
    const sidebarItem = target.closest(
      'bard-sidenav a[href], bard-sidenav button, bard-sidenav side-nav-action-button, .sidenav-with-history-container a[href], .sidenav-with-history-container button'
    );
    if (!sidebarItem || sidebarItem.closest('conversations-list, #gem-folders-section')) {
      return false;
    }
    const href = (
      sidebarItem.getAttribute('href') ||
      sidebarItem.querySelector?.('a[href]')?.getAttribute('href') ||
      ''
    ).toLowerCase();
    if (href && /^(?:https:\/\/gemini\.google\.com)?\/(?:u\/\d+\/)?app\/?$/.test(href)) {
      return true;
    }
    const icon = sidebarItem.querySelector?.('mat-icon');
    const iconName = (
      icon?.getAttribute('fonticon') ||
      icon?.getAttribute('data-mat-icon-name') ||
      ''
    )
      .trim()
      .toLowerCase();
    if (iconName === 'edit_square') return true;
    const ariaNorm = normalizeText(sidebarItem.getAttribute('aria-label') || '');
    const textNorm = normalizeText(sidebarItem.textContent || '');
    return (
      ariaNorm === 'nouvelle discussion' ||
      ariaNorm === 'new chat' ||
      textNorm === 'nouvelle discussion' ||
      textNorm === 'new chat'
    );
  }

  function scheduleNewChatDefaultApply(delayMs = 260) {
    if (!switcherSettings.enabled) return;
    if (!switcherSettings.defaultModel && !switcherSettings.defaultThinkingLevel) return;
    if (newChatApplyTimer) clearTimeout(newChatApplyTimer);
    lastAppliedRouteSignature = null;
    newChatApplyTimer = setTimeout(() => {
      newChatApplyTimer = null;
      if (!switcherSettings.enabled || !isNewChatPathname(window.location.pathname)) return;
      // Strip any stale ?model= query param when starting a fresh chat
      stripModelUrlParams();
      lastAppliedRouteSignature = `default|${window.location.pathname}|${switcherSettings.defaultModel}|${switcherSettings.defaultThinkingLevel}`;
      applyTargetModel({
        modelQuery: switcherSettings.defaultModel,
        levelQuery: switcherSettings.defaultThinkingLevel,
        source: 'default'
      });
    }, delayMs);
  }

  function onNewChatSameTabClick(e) {
    if (!initialBootComplete || !switcherSettings.enabled) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    if (!switcherSettings.defaultModel && !switcherSettings.defaultThinkingLevel) return;
    if (!isNewChatClickTarget(e.target)) return;
    scheduleNewChatDefaultApply(300);
  }

  // --- Active Model Resolution & Floating Quick Switcher Pills ---
  function getCatalogModelOptions() {
    if (!cachedCatalog || !Array.isArray(cachedCatalog.models)) return [];
    return cachedCatalog.models.map((m) => {
      const labelNorm = normalizeText(m.label || '');
      const subNorm = normalizeText(m.sublabel || '');
      const shortBase = stripLeadingNumber(subNorm) || labelNorm;
      return {
        ...m,
        labelNorm,
        subNorm,
        shortBase,
        isLocked: false
      };
    });
  }

  function getActiveModelInfo() {
    const modeBtn = findModeSwitcherButton();
    const liveBtnLabel = getCurrentButtonLabel(modeBtn);
    const catalogOpts = getCatalogModelOptions();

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
        activeModelState.modelSlug = slugify(stripLeadingNumber(normalizeText(liveBtnLabel)) || liveBtnLabel);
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

  function resolvePillTargetModel(pill, catalogOpts) {
    if (!pill || !pill.model) return null;
    if (catalogOpts.length > 0) {
      const match = findBestModel(pill.model, catalogOpts);
      if (match && match.score >= 420) return match.option;
    }
    return null;
  }

  function doesPillMatchModel(pill, activeInfo, catalogOpts) {
    if (!pill || !pill.model || !activeInfo) return false;
    const pillCatalogOpt = resolvePillTargetModel(pill, catalogOpts);

    if (pillCatalogOpt) {
      if (
        activeInfo.modelModeId &&
        pillCatalogOpt.modeId &&
        activeInfo.modelModeId.toLowerCase() === pillCatalogOpt.modeId.toLowerCase()
      ) {
        return true;
      }
      if (
        activeInfo.modelSlug &&
        pillCatalogOpt.slug &&
        activeInfo.modelSlug.toLowerCase() === pillCatalogOpt.slug.toLowerCase()
      ) {
        return true;
      }
    }

    const activeOption = {
      modeId: activeInfo.modelModeId || '',
      label: activeInfo.label || '',
      sublabel: activeInfo.sublabel || '',
      labelNorm: normalizeText(activeInfo.label || activeInfo.buttonLabel || ''),
      subNorm: normalizeText(activeInfo.sublabel || ''),
      shortBase: stripLeadingNumber(normalizeText(activeInfo.sublabel || activeInfo.buttonLabel || '')),
      slug: activeInfo.modelSlug || slugify(activeInfo.buttonLabel || ''),
      isLocked: false
    };

    return scoreModelMatch(pill.model, activeOption) >= 600;
  }

  function doesPillMatchLevel(pill, activeInfo) {
    if (!pill.thinkingLevel) return true;
    const activeLevelRaw = activeInfo.levelSlug || activeInfo.levelLabel || '';
    if (!activeLevelRaw) return false;

    const pillCanonical = getCanonicalLevelKey(pill.thinkingLevel);
    const activeCanonical = getCanonicalLevelKey(activeLevelRaw);
    if (pillCanonical && activeCanonical) {
      return pillCanonical === activeCanonical;
    }
    return slugify(pill.thinkingLevel) === slugify(activeLevelRaw);
  }

  function shouldShowQuickPills() {
    return (
      !tornDown &&
      switcherSettings.enabled &&
      switcherSettings.quickPillsEnabled &&
      Array.isArray(switcherSettings.quickPills) &&
      switcherSettings.quickPills.length > 0 &&
      isChatRoutePathname(window.location.pathname)
    );
  }

  function teardownQuickPillsObservers() {
    if (quickPillsSyncTimer) {
      clearTimeout(quickPillsSyncTimer);
      quickPillsSyncTimer = null;
    }
    if (quickPillsHealthIntervalId) {
      clearInterval(quickPillsHealthIntervalId);
      quickPillsHealthIntervalId = null;
    }
    if (modeButtonObserver) {
      modeButtonObserver.disconnect();
      modeButtonObserver = null;
      observedModeButton = null;
    }
  }

  function removeQuickPillsBar() {
    teardownQuickPillsObservers();
    const existing = document.getElementById('gem-quick-model-pills');
    if (existing) existing.remove();
  }

  function attachModeButtonObserver() {
    if (!shouldShowQuickPills()) return;
    const modeBtn = findModeSwitcherButton();
    if (!modeBtn) return;
    if (observedModeButton === modeBtn && modeButtonObserver) return;

    if (modeButtonObserver) {
      modeButtonObserver.disconnect();
      modeButtonObserver = null;
    }

    observedModeButton = modeBtn;
    modeButtonObserver = new MutationObserver(() => {
      scheduleQuickPillsActiveSync(80);
    });
    modeButtonObserver.observe(modeBtn, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  function scheduleQuickPillsActiveSync(delayMs = 120) {
    if (!shouldShowQuickPills()) return;
    if (quickPillsSyncTimer) clearTimeout(quickPillsSyncTimer);
    quickPillsSyncTimer = setTimeout(() => {
      quickPillsSyncTimer = null;
      if (!shouldShowQuickPills()) return;
      attachModeButtonObserver();
      updateQuickPillsActiveState();
    }, delayMs);
  }

  function updateQuickPillsActiveState() {
    const bar = document.getElementById('gem-quick-model-pills');
    if (!bar) return;

    const pills = switcherSettings.quickPills || [];
    const activeInfo = getActiveModelInfo();
    const catalogOpts = getCatalogModelOptions();

    const matchedWithLevel = new Set();
    const matchedModelOnly = new Set();

    for (const pill of pills) {
      if (!doesPillMatchModel(pill, activeInfo, catalogOpts)) continue;
      if (pill.thinkingLevel) {
        if (doesPillMatchLevel(pill, activeInfo)) {
          matchedWithLevel.add(pill.id);
        }
      } else {
        matchedModelOnly.add(pill.id);
      }
    }

    // Prefer specific (model + level) match over generic model-only pill when both exist
    const activeIds =
      switchingPillId !== null
        ? new Set([switchingPillId])
        : matchedWithLevel.size > 0
          ? matchedWithLevel
          : matchedModelOnly;

    bar.querySelectorAll('.gem-quick-pill').forEach((btn) => {
      const id = btn.getAttribute('data-pill-id');
      const isActive = activeIds.has(id);
      const isLoading = switchingPillId !== null && switchingPillId === id;
      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-loading', isLoading);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  async function onQuickPillClick(pill) {
    if (!pill || !pill.model || isOperationRunning) return;
    switchingPillId = pill.id;
    updateQuickPillsActiveState();
    try {
      await applyTargetModel({
        modelQuery: pill.model,
        levelQuery: pill.thinkingLevel || '',
        source: 'quick-pill'
      });
    } finally {
      switchingPillId = null;
      updateQuickPillsActiveState();
    }
  }

  function renderQuickPillsBar() {
    if (!shouldShowQuickPills()) {
      removeQuickPillsBar();
      return;
    }

    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => {
        if (!tornDown) renderQuickPillsBar();
      }, { once: true });
      return;
    }

    let bar = document.getElementById('gem-quick-model-pills');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'gem-quick-model-pills';
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Quick model switcher');
      document.body.appendChild(bar);
    }

    const catalogOpts = getCatalogModelOptions();
    const pills = switcherSettings.quickPills || [];
    bar.textContent = '';

    for (const pill of pills) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gem-quick-pill';
      btn.setAttribute('data-pill-id', pill.id);
      btn.setAttribute('aria-pressed', 'false');
      if (pill.color && /^#[0-9a-f]{6}$/i.test(pill.color)) {
        btn.style.setProperty('--gem-pill-accent', pill.color);
      }

      const resolvedOpt = resolvePillTargetModel(pill, catalogOpts);
      const modelDisplay = resolvedOpt?.displayName || resolvedOpt?.label || pill.model;
      const levelDisplay = pill.thinkingLevel ? ` • ${pill.thinkingLevel}` : '';
      btn.title = `Switch to ${modelDisplay}${levelDisplay}`;

      const dot = document.createElement('span');
      dot.className = 'gem-quick-pill-dot';
      dot.setAttribute('aria-hidden', 'true');
      btn.appendChild(dot);

      const textSpan = document.createElement('span');
      textSpan.className = 'gem-quick-pill-label';
      textSpan.textContent = pill.label;
      btn.appendChild(textSpan);

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        onQuickPillClick(pill);
      });

      bar.appendChild(btn);
    }

    attachModeButtonObserver();
    updateQuickPillsActiveState();

    if (!quickPillsHealthIntervalId) {
      quickPillsHealthIntervalId = setInterval(() => {
        if (document.hidden || !shouldShowQuickPills()) return;
        if (!document.getElementById('gem-quick-model-pills')) {
          renderQuickPillsBar();
        } else {
          attachModeButtonObserver();
          updateQuickPillsActiveState();
        }
      }, 3500);
    }
  }

  window.GeminiModelSwitcher = {
    getActiveModelInfo
  };

  function handleSpaNavigation({ href, pathname, prevPathname }) {
    if (!initialBootComplete) return;
    lastObservedHref = href;
    lastObservedPathname = pathname;
    renderQuickPillsBar();
    attachPeriodicPickerObserver();
    scheduleQuickPillsActiveSync(450);

    // If user navigated from a conversation to a fresh /app chat, allow re-applying default after Angular settles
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
    }
    evaluateAndApplyForCurrentRoute(false, prevPathname);
  }

  function startRouteWatcher() {
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    unsubscribeSpaNav = onSpaNavigate(handleSpaNavigation, 1500);
  }

  function onVisibilityChange() {
    if (!document.hidden && initialBootComplete && window.location.href !== lastObservedHref) {
      handleSpaNavigation({
        href: window.location.href,
        pathname: window.location.pathname,
        prevPathname: lastObservedPathname
      });
    }
  }

  // --- Block Long-Press Periodic Table Easter Egg on <bard-mode-switcher> ---
  function isModeSwitcherTriggerTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (target.closest('gem-menu, [role="menu"], [role="menuitemradio"], .popover-click-shield')) {
      return false;
    }
    return Boolean(
      target.closest(
        'bard-mode-switcher button[data-test-id="bard-mode-menu-button"], ' +
          'button[data-test-id="bard-mode-menu-button"], ' +
          'bard-mode-switcher button[aria-haspopup="menu"], ' +
          'bard-mode-switcher button[aria-controls], ' +
          'bard-mode-switcher'
      )
    );
  }

  function onModeSwitcherLongPressGuard(e) {
    if (!isPeriodicGuardEnabled()) return;
    if (e.type !== 'touchstart' && e.button !== 0) return;

    // Pre-arm audio mute before Angular handles pointerdown on any mode-switcher menu item
    const menuItem = e.target?.closest?.('gem-menu-item[role="menuitemradio"]');
    if (menuItem && isModeSwitcherMenuItem(menuItem)) {
      armPeriodicAudioMute(1800);
      attachPeriodicPickerObserver();
      return;
    }

    if (!isModeSwitcherTriggerTarget(e.target)) return;
    armPeriodicAudioMute(1800);
    attachPeriodicPickerObserver();
    // Stop pointerdown/mousedown/touchstart before Angular's long-press timer & audio start,
    // while keeping native click generation intact so normal clicking still opens the menu.
    e.stopPropagation();
  }

  function onModeSwitcherKeydownGuard(e) {
    if (!switcherSettings.enabled || !switcherSettings.disableLongPressEasterEgg) return;
    if (!e.isTrusted || !e.repeat) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (!isModeSwitcherTriggerTarget(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  }

  window.addEventListener('pointerdown', onModeSwitcherLongPressGuard, true);
  window.addEventListener('mousedown', onModeSwitcherLongPressGuard, true);
  window.addEventListener('touchstart', onModeSwitcherLongPressGuard, true);
  window.addEventListener('keydown', onModeSwitcherKeydownGuard, true);

  document.addEventListener('click', onUserModeMenuClick, true);
  document.addEventListener('click', onNewChatSameTabClick, true);
  document.addEventListener('visibilitychange', onVisibilityChange);

  // --- Settings Sync ---
  function applySettings(raw) {
    const merged =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(raw)
        : null;

    if (merged && typeof merged === 'object') {
      switcherSettings.enabled = merged.modules?.modelSwitcherEnabled !== false;
      switcherSettings.defaultModel = merged.modelSwitcher?.defaultModel || '';
      switcherSettings.defaultThinkingLevel = merged.modelSwitcher?.defaultThinkingLevel || '';
      switcherSettings.showToast = merged.modelSwitcher?.showToast !== false;
      switcherSettings.disableLongPressEasterEgg =
        merged.modelSwitcher?.disableLongPressEasterEgg !== false;
      switcherSettings.quickPillsEnabled = Boolean(merged.modelSwitcher?.quickPillsEnabled);
      switcherSettings.quickPills = Array.isArray(merged.modelSwitcher?.quickPills)
        ? merged.modelSwitcher.quickPills
        : [];
    } else if (raw && typeof raw === 'object') {
      switcherSettings.enabled = raw.modules?.modelSwitcherEnabled !== false;
      switcherSettings.defaultModel = raw.modelSwitcher?.defaultModel || '';
      switcherSettings.defaultThinkingLevel = raw.modelSwitcher?.defaultThinkingLevel || '';
      switcherSettings.showToast = raw.modelSwitcher?.showToast !== false;
      switcherSettings.disableLongPressEasterEgg =
        raw.modelSwitcher?.disableLongPressEasterEgg !== false;
      switcherSettings.quickPillsEnabled = Boolean(raw.modelSwitcher?.quickPillsEnabled);
      switcherSettings.quickPills = Array.isArray(raw.modelSwitcher?.quickPills)
        ? raw.modelSwitcher.quickPills
        : [];
    }

    syncDisablePeriodicAttr();
    attachPeriodicPickerObserver();
    renderQuickPillsBar();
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
      updateQuickPillsActiveState();
    }
    if (changes[STORAGE_KEY]) {
      applySettings(changes[STORAGE_KEY].newValue);
    }
  }

  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  chrome.storage.onChanged.addListener(onStorageChanged);

  window.__gemModelSwitcherTeardown = () => {
    tornDown = true;
    teardownPeriodicPickerObserver();
    removeQuickPillsBar();
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    if (bootTimeoutId) clearTimeout(bootTimeoutId);
    if (userSwitchVerifyTimer) clearTimeout(userSwitchVerifyTimer);
    if (newChatApplyTimer) clearTimeout(newChatApplyTimer);
    window.removeEventListener('pointerdown', onModeSwitcherLongPressGuard, true);
    window.removeEventListener('mousedown', onModeSwitcherLongPressGuard, true);
    window.removeEventListener('touchstart', onModeSwitcherLongPressGuard, true);
    window.removeEventListener('keydown', onModeSwitcherKeydownGuard, true);
    document.removeEventListener('click', onUserModeMenuClick, true);
    document.removeEventListener('click', onNewChatSameTabClick, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    chrome.storage.onChanged.removeListener(onStorageChanged);
  };

  // --- Init ---
  log('model-switcher.js v17 initialized on', window.location.href);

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
      try {
        await evaluateAndApplyForCurrentRoute(true, null);
      } finally {
        if (!tornDown) {
          initialBootComplete = true;
          lastObservedHref = window.location.href;
          lastObservedPathname = window.location.pathname;
          renderQuickPillsBar();
          attachPeriodicPickerObserver();
          scheduleQuickPillsActiveSync(500);
          startRouteWatcher();
        }
      }
    }, 300);
  });
})();
