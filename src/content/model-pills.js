(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const PILLS_VERSION = 4;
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
    let modeButtonWaitGen = 0;
    let topBarWaitGen = 0;
    let topBarWaitActive = false;
    let modeButtonObserver = null;
    let observedModeButton = null;
    let switchingPillId = null;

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
      return (
        document.querySelector('.top-bar-actions .right-section') ||
        document.querySelector('.top-bar-actions .center-section') ||
        document.querySelector('.top-bar-actions')
      );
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

    function teardownObservers() {
      modeButtonWaitGen++;
      topBarWaitGen++;
      topBarWaitActive = false;
      if (quickPillsSyncTimer) {
        clearTimeout(quickPillsSyncTimer);
        quickPillsSyncTimer = null;
      }
      if (modeButtonObserver) {
        modeButtonObserver.disconnect();
        modeButtonObserver = null;
        observedModeButton = null;
      }
    }

    function remove() {
      teardownObservers();
      const existing = document.getElementById('gem-quick-model-pills');
      if (existing) existing.remove();
    }

    function attachModeButtonObserver() {
      if (!shouldShow()) return false;
      const modeBtn = findModeSwitcherButton();
      if (!modeBtn) return false;
      if (observedModeButton === modeBtn && modeButtonObserver) return true;

      if (modeButtonObserver) {
        modeButtonObserver.disconnect();
        modeButtonObserver = null;
      }

      observedModeButton = modeBtn;
      modeButtonObserver = new MutationObserver(() => {
        scheduleActiveSync(80);
      });
      modeButtonObserver.observe(modeBtn, {
        childList: true,
        subtree: true,
        characterData: true
      });
      return true;
    }

    // One-shot waiter (no permanent setInterval): waits until <bard-mode-switcher> mounts once,
    // attaches MutationObserver to the button, then disconnects completely for 0 idle CPU usage.
    function ensureModeButtonObservedOnce(timeoutMs = 8000) {
      if (!shouldShow()) return;
      if (observedModeButton?.isConnected && modeButtonObserver) return;
      if (attachModeButtonObserver()) {
        const bar = document.getElementById('gem-quick-model-pills');
        if (bar) mountBarElement(bar);
        updateActiveState();
        return;
      }
      const myGen = ++modeButtonWaitGen;
      waitForCondition(
        () => (isTornDown() || myGen !== modeButtonWaitGen ? '__abort__' : findModeSwitcherButton()),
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

    function scheduleActiveSync(delayMs = 120) {
      if (!shouldShow()) return;
      if (quickPillsSyncTimer) clearTimeout(quickPillsSyncTimer);
      quickPillsSyncTimer = setTimeout(() => {
        quickPillsSyncTimer = null;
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
      }, delayMs);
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
        if (!observedModeButton?.isConnected) {
          ensureModeButtonObservedOnce(4000);
        } else {
          updateActiveState();
        }
      }
    }

    return {
      shouldShow,
      render,
      remove,
      updateActiveState,
      scheduleActiveSync,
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
