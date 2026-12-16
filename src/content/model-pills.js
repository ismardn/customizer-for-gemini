(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const PILLS_VERSION = 7;
  if (globalRoot.GeminiModelPills && globalRoot.GeminiModelPills.version >= PILLS_VERSION) {
    return;
  }

  function createQuickPillsController({
    matcher,
    modelDom,
    waitForCondition,
    isTornDown,
    isOperationRunning,
    isChatRoutePathname,
    getSwitcherSettings,
    getCachedCatalog,
    getActiveModelInfo,
    applyTargetModel,
    onModeMenuOpened = null,
    onActiveModelSynced = null,
    topBarWaitTimeoutMs = 3000
  }) {
    const { normalizeCatalogOptions, resolvePillTargetModel, doesPillMatchModel, doesPillMatchLevel } =
      matcher;
    const { findModeSwitcherButton, getComposerWaitRoot } = modelDom;

    const resolvedTopBarWaitMs =
      typeof topBarWaitTimeoutMs === 'number' && topBarWaitTimeoutMs >= 0
        ? topBarWaitTimeoutMs
        : 3000;

    let quickPillsSyncTimer = null;
    let navSyncTimers = [];
    let menuOpenSyncTimer = null;
    let modeButtonWaitGen = 0;
    let topBarWaitGen = 0;
    let topBarWaitActive = false;
    let modeButtonObserver = null;
    let hostParentObserver = null;
    let observedModeButton = null;
    let observedModeTarget = null;
    let observedHostParent = null;
    let switchingPillId = null;

    function findLiveModeButton() {
      return findModeSwitcherButton({ includeDisabled: true });
    }

    function clearNavSyncTimers() {
      for (const id of navSyncTimers) {
        clearTimeout(id);
      }
      navSyncTimers = [];
    }

    function shouldShow() {
      const settings = getSwitcherSettings();
      return (
        !isTornDown() &&
        settings.enabled &&
        settings.quickPillsEnabled &&
        Array.isArray(settings.quickPills) &&
        settings.quickPills.length > 0 &&
        isChatRoutePathname(window.location.pathname)
      );
    }

    function findTopBarMountTarget() {
      const dom = globalRoot.GeminiDomAdapter;
      if (dom?.getTopBarDockTarget) {
        return dom.getTopBarDockTarget(document);
      }
      const legacy =
        document.querySelector('.top-bar-actions .right-section') ||
        document.querySelector('.top-bar-actions .center-section') ||
        document.querySelector('.top-bar-actions');
      if (legacy) return legacy;

      const chatContainer = document.querySelector('[data-test-id="chat-container"]') || document;
      const actionBtn = chatContainer.querySelector?.(
        'button[data-test-id="temp-chat-button"], button[data-test-id="conversation-actions-menu-icon-button"]'
      );
      return actionBtn && actionBtn.parentElement && actionBtn.parentElement !== document.body
        ? actionBtn.parentElement
        : null;
    }

    function mountBarElement(bar, { allowBodyFallback = false } = {}) {
      if (!bar) return false;
      const topBarTarget = findTopBarMountTarget();
      if (topBarTarget) {
        bar.classList.add('is-topbar-docked');
        if (bar.parentElement !== topBarTarget) {
          topBarTarget.prepend(bar);
        }
        return true;
      }
      if (!allowBodyFallback) {
        return false;
      }
      bar.classList.remove('is-topbar-docked');
      if (document.body && bar.parentElement !== document.body) {
        document.body.appendChild(bar);
      }
      return Boolean(bar.parentElement);
    }

    function waitForTopBarAndRender() {
      if (!shouldShow() || topBarWaitActive) return;
      const myGen = ++topBarWaitGen;
      topBarWaitActive = true;
      waitForCondition(
        () => (isTornDown() || myGen !== topBarWaitGen ? '__abort__' : findTopBarMountTarget()),
        resolvedTopBarWaitMs,
        80,
        {
          root: document.body || document.documentElement
        }
      ).then((found) => {
        if (myGen === topBarWaitGen) {
          topBarWaitActive = false;
        }
        if (isTornDown() || myGen !== topBarWaitGen || found === '__abort__') return;
        if (!shouldShow()) return;
        render({ allowBodyFallback: !found });
      });
    }

    function disconnectModeObservers() {
      if (modeButtonObserver) {
        modeButtonObserver.disconnect();
        modeButtonObserver = null;
      }
      if (hostParentObserver) {
        hostParentObserver.disconnect();
        hostParentObserver = null;
      }
      observedModeButton = null;
      observedModeTarget = null;
      observedHostParent = null;
    }

    function teardownObservers() {
      modeButtonWaitGen++;
      topBarWaitGen++;
      topBarWaitActive = false;
      if (quickPillsSyncTimer) {
        clearTimeout(quickPillsSyncTimer);
        quickPillsSyncTimer = null;
      }
      clearNavSyncTimers();
      if (menuOpenSyncTimer) {
        clearTimeout(menuOpenSyncTimer);
        menuOpenSyncTimer = null;
      }
      disconnectModeObservers();
    }

    function remove() {
      teardownObservers();
      const existing = document.getElementById('gem-quick-model-pills');
      if (existing) existing.remove();
    }

    function scheduleMenuOpenedPassiveSync() {
      if (typeof onModeMenuOpened !== 'function' || isTornDown() || isOperationRunning()) return;
      if (menuOpenSyncTimer) clearTimeout(menuOpenSyncTimer);
      menuOpenSyncTimer = setTimeout(() => {
        menuOpenSyncTimer = null;
        if (isTornDown() || isOperationRunning()) return;
        try {
          onModeMenuOpened();
        } catch (_) {}
      }, 70);
    }

    function attachModeButtonObserver() {
      if (!shouldShow()) return false;
      const modeBtn = findLiveModeButton();
      if (!modeBtn) return false;

      const switcherHost =
        typeof modeBtn.closest === 'function' ? modeBtn.closest('bard-mode-switcher') : null;
      const observeTarget = switcherHost || modeBtn;
      const hostParent = observeTarget.parentElement || null;
      const canObserveParent =
        Boolean(hostParent) &&
        hostParent !== document.body &&
        hostParent !== document.documentElement &&
        String(hostParent.tagName || '').toUpperCase() !== 'MAIN';

      if (
        observedModeButton === modeBtn &&
        observedModeTarget === observeTarget &&
        modeBtn.isConnected !== false &&
        modeButtonObserver
      ) {
        return true;
      }

      disconnectModeObservers();

      observedModeButton = modeBtn;
      observedModeTarget = observeTarget;
      modeButtonObserver = new MutationObserver(() => {
        if (isTornDown()) return;
        const currentBtn = findLiveModeButton();
        if (!currentBtn || currentBtn !== observedModeButton || observedModeButton.isConnected === false) {
          if (!attachModeButtonObserver()) {
            ensureModeButtonObservedOnce(6000);
          }
        }
        if (currentBtn && currentBtn.getAttribute('aria-expanded') === 'true' && !isOperationRunning()) {
          scheduleMenuOpenedPassiveSync();
        }
        scheduleActiveSync(80);
      });
      modeButtonObserver.observe(observeTarget, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'disabled', 'aria-disabled', 'aria-expanded', 'data-popup-open']
      });

      if (canObserveParent) {
        observedHostParent = hostParent;
        hostParentObserver = new MutationObserver(() => {
          if (isTornDown()) return;
          const currentBtn = findLiveModeButton();
          if (!currentBtn || currentBtn !== observedModeButton || observedModeButton?.isConnected === false) {
            if (!attachModeButtonObserver()) {
              ensureModeButtonObservedOnce(6000);
            }
            scheduleActiveSync(100);
          }
        });
        hostParentObserver.observe(hostParent, {
          childList: true,
          subtree: false
        });
      }

      return true;
    }

    // One-shot waiter (no permanent setInterval): waits until <bard-mode-switcher> mounts once,
    // attaches MutationObserver to the button/host, then disconnects completely for 0 idle CPU usage.
    function ensureModeButtonObservedOnce(timeoutMs = 8000) {
      if (!shouldShow()) return;
      const liveBtn = findLiveModeButton();
      if (
        liveBtn &&
        observedModeButton === liveBtn &&
        observedModeButton.isConnected !== false &&
        modeButtonObserver
      ) {
        return;
      }
      if (attachModeButtonObserver()) {
        const bar = document.getElementById('gem-quick-model-pills');
        if (bar) mountBarElement(bar);
        updateActiveState();
        return;
      }
      const myGen = ++modeButtonWaitGen;
      waitForCondition(
        () => (isTornDown() || myGen !== modeButtonWaitGen ? '__abort__' : findLiveModeButton()),
        timeoutMs,
        150,
        {
          root: getComposerWaitRoot()
        }
      ).then((found) => {
        if (isTornDown() || myGen !== modeButtonWaitGen || !found || found === '__abort__') return;
        if (!shouldShow()) return;
        attachModeButtonObserver();
        const bar = document.getElementById('gem-quick-model-pills');
        if (bar) {
          mountBarElement(bar);
        } else {
          render();
          return;
        }
        updateActiveState();
      });
    }

    function runActiveSyncNow() {
      if (!shouldShow()) return;
      const bar = document.getElementById('gem-quick-model-pills');
      if (!bar || !bar.isConnected) {
        render();
        return;
      }
      mountBarElement(bar);
      if (!attachModeButtonObserver()) {
        ensureModeButtonObservedOnce(4000);
      }
      updateActiveState();
      if (typeof onActiveModelSynced === 'function' && !isOperationRunning()) {
        try {
          onActiveModelSynced();
        } catch (_) {}
      }
    }

    function scheduleActiveSync(delayMs = 120) {
      if (!shouldShow()) return;
      if (quickPillsSyncTimer) clearTimeout(quickPillsSyncTimer);
      quickPillsSyncTimer = setTimeout(() => {
        quickPillsSyncTimer = null;
        runActiveSyncNow();
      }, delayMs);
    }

    function scheduleNavigationSync(delays = [350, 1100]) {
      if (!shouldShow()) return;
      clearNavSyncTimers();
      for (const delayMs of delays) {
        const id = setTimeout(() => {
          navSyncTimers = navSyncTimers.filter((t) => t !== id);
          runActiveSyncNow();
        }, delayMs);
        navSyncTimers.push(id);
      }
    }

    function updateActiveState() {
      const bar = document.getElementById('gem-quick-model-pills');
      if (!bar) return;

      const pills = getSwitcherSettings().quickPills || [];
      const activeInfo = getActiveModelInfo();
      const catalogOpts = normalizeCatalogOptions(getCachedCatalog()?.models);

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
      if (!pill || !pill.model || isOperationRunning()) return;
      switchingPillId = pill.id;
      updateActiveState();
      try {
        await applyTargetModel({
          modelQuery: pill.model,
          levelQuery: pill.thinkingLevel || '',
          source: 'quick-pill'
        });
      } finally {
        switchingPillId = null;
        updateActiveState();
        scheduleNavigationSync([300, 900]);
      }
    }

    function render({ allowBodyFallback = false } = {}) {
      if (!shouldShow()) {
        remove();
        return;
      }

      if (!document.body) {
        document.addEventListener(
          'DOMContentLoaded',
          () => {
            if (!isTornDown()) render();
          },
          { once: true }
        );
        return;
      }

      const topBarTarget = findTopBarMountTarget();
      if (!topBarTarget && !allowBodyFallback) {
        waitForTopBarAndRender();
        return;
      }

      topBarWaitGen++;
      topBarWaitActive = false;

      let bar = document.getElementById('gem-quick-model-pills');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'gem-quick-model-pills';
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', 'Quick model switcher');
      }
      mountBarElement(bar, { allowBodyFallback });

      const catalogOpts = normalizeCatalogOptions(getCachedCatalog()?.models);
      const pills = getSwitcherSettings().quickPills || [];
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

      ensureModeButtonObservedOnce(8000);
      updateActiveState();
    }

    function onTabVisible() {
      if (!shouldShow()) return;
      const bar = document.getElementById('gem-quick-model-pills');
      if (!bar || !bar.isConnected) {
        render();
      } else {
        mountBarElement(bar);
        if (!attachModeButtonObserver()) {
          ensureModeButtonObservedOnce(4000);
        }
        updateActiveState();
      }
    }

    return {
      shouldShow,
      render,
      remove,
      updateActiveState,
      scheduleActiveSync,
      scheduleNavigationSync,
      ensureModeButtonObservedOnce,
      onTabVisible,
      teardown: remove
    };
  }

  globalRoot.GeminiModelPills = {
    version: PILLS_VERSION,
    createQuickPillsController
  };
})();
