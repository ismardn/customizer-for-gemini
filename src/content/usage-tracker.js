(() => {
  'use strict';

  if (window.self !== window.top) return;
  const CONTENT_VERSION = 17;
  if (window.__gemContentVersion >= CONTENT_VERSION) return;
  if (typeof window.__gemContentTeardown === 'function') {
    try {
      window.__gemContentTeardown();
    } catch (_) {}
  }
  window.__gemContentVersion = CONTENT_VERSION;

  const utils = window.GeminiCustomizerUtils;
  const modalLib = window.GeminiUsageModal;
  const dom = window.GeminiDomAdapter || null;
  if (!utils || !modalLib) return;
  const {
    getActiveAccountIndex,
    isNavigationSidebarOpen,
    getQuotaStatusClass,
    formatToEnglishDateString,
    calculateResetEpochMs,
    formatRemainingTime,
    calculateElapsedPercentage5h,
    debounce,
    onSpaNavigate,
    normalizeModelKey
  } = utils;

  let activeAccountIndex = getActiveAccountIndex();
  let latestUsageData = null;
  let isExtractionInProgress = false;
  let isPromptGenerating = false;
  let promptStartModelInfo = null;
  let lastPromptCompletionTimestamp = 0;
  let isUsageTrackerEnabled = true;
  let cachedModelPromptThresholds = {};

  let countdownIntervalId = null;
  let mountHealthIntervalId = null;
  let sidebarClassObserver = null;
  let promptObserver = null;
  let observedInputContainer = null;
  let promptEvalTimer = null;
  let mountDebounceTimer = null;
  let resetRefreshTimeoutId = null;
  let exactResetTimerId = null;
  let sidebarSpinTimer = null;
  let unsubscribeSpaNav = null;
  let sidebarSyncRafId = null;
  let bootRefreshTimerId = null;
  let tornDown = false;

  let lastResetRefreshAttemptTime = 0;
  let resetRefreshRetryCount = 0;
  let lastResetRetryWindowKey = null;
  const RESET_RETRY_BACKOFF_MS = [15000, 30000, 60000, 120000, 180000];
  const STALE_AUTO_REFRESH_MS = 60 * 60 * 1000;

  function isMessageForActiveAccount(incomingMessage) {
    const rawAcc =
      incomingMessage.accountIndex !== undefined && incomingMessage.accountIndex !== null
        ? String(incomingMessage.accountIndex)
        : incomingMessage.data?.accountIndex !== undefined &&
            incomingMessage.data?.accountIndex !== null
          ? String(incomingMessage.data.accountIndex)
          : null;
    return rawAcc === null || rawAcc === String(activeAccountIndex);
  }

  function getActiveModelInfoForQuota() {
    if (
      window.GeminiModelSwitcher &&
      typeof window.GeminiModelSwitcher.getActiveModelInfo === 'function'
    ) {
      try {
        const info = window.GeminiModelSwitcher.getActiveModelInfo();
        if (info && (info.modelSlug || info.buttonLabel || info.label)) {
          return info;
        }
      } catch (_) {}
    }
    const modeBtn = document.querySelector(
      dom?.MODE_SWITCHER_BTN_SELECTOR ||
        'button[data-test-id="bard-mode-menu-button"], ' +
          'bard-mode-switcher button[data-test-id="bard-mode-menu-button"], ' +
          'bard-mode-switcher button[aria-haspopup="menu"]'
    );
    const label = String(
      dom?.extractVisibleText ? dom.extractVisibleText(modeBtn) : modeBtn?.textContent || ''
    )
      .replace(/\s+/g, ' ')
      .trim();
    if (!label) return null;
    return {
      modelSlug: normalizeModelKey(label),
      label,
      buttonLabel: label
    };
  }

  function ensureCircleTooltipMounted() {
    let tooltip = document.getElementById('gem-circle-tooltip');
    if (!tooltip) {
      tooltip = document.createElement('div');
      tooltip.className = 'gem-usage-circle-tooltip';
      tooltip.id = 'gem-circle-tooltip';
      tooltip.setAttribute('role', 'tooltip');
      tooltip.innerHTML = `
        <div id="gem-tooltip-pct">5h Usage: --%</div>
        <div id="gem-tooltip-countdown">Reset: --</div>
      `;
    }
    if (document.body && tooltip.parentElement !== document.body) {
      document.body.appendChild(tooltip);
    }
    return tooltip;
  }

  function showCircleTooltip(anchorEl) {
    if (tornDown || !isUsageTrackerEnabled || !anchorEl || !anchorEl.isConnected) return;
    const tooltip = ensureCircleTooltipMounted();
    if (!tooltip) return;
    const rect =
      typeof anchorEl.getBoundingClientRect === 'function' ? anchorEl.getBoundingClientRect() : null;
    if (rect && (rect.width > 0 || rect.height > 0)) {
      tooltip.style.left = `${Math.round(rect.right + 10)}px`;
      tooltip.style.top = `${Math.round(rect.top + rect.height / 2)}px`;
    }
    tooltip.classList.add('visible');
  }

  function hideCircleTooltip() {
    const tooltip = document.getElementById('gem-circle-tooltip');
    if (tooltip) {
      tooltip.classList.remove('visible');
    }
  }

  function synchronizeSidebarWidgetVisibility() {
    const sidebarBarWidget = document.getElementById('gem-usage-sidebar-widget');
    const collapsedCircleWidget = document.getElementById('gem-usage-circle-widget');
    const root = document.documentElement;

    if (!isUsageTrackerEnabled) {
      hideCircleTooltip();
      if (root) root.removeAttribute('data-gem-sidebar-open');
      if (sidebarBarWidget && sidebarBarWidget.style.display !== 'none') {
        sidebarBarWidget.style.setProperty('display', 'none', 'important');
      }
      if (collapsedCircleWidget && collapsedCircleWidget.style.display !== 'none') {
        collapsedCircleWidget.style.setProperty('display', 'none', 'important');
      }
      return;
    }

    const sidebarOpenState = isNavigationSidebarOpen();
    if (sidebarOpenState) {
      hideCircleTooltip();
    }
    if (root) {
      const nextAttr = sidebarOpenState ? 'true' : 'false';
      if (root.getAttribute('data-gem-sidebar-open') !== nextAttr) {
        root.setAttribute('data-gem-sidebar-open', nextAttr);
      }
    }

    if (sidebarBarWidget) {
      const targetDisplay = sidebarOpenState ? 'block' : 'none';
      if (sidebarBarWidget.style.display !== targetDisplay) {
        sidebarBarWidget.style.setProperty('display', targetDisplay, 'important');
      }
    }

    if (collapsedCircleWidget) {
      const targetDisplay = sidebarOpenState ? 'none' : 'inline-flex';
      if (collapsedCircleWidget.style.display !== targetDisplay) {
        collapsedCircleWidget.style.setProperty('display', targetDisplay, 'important');
      }
    }
  }

  function setSidebarRefreshSpinning(isSpinning) {
    const refreshBtn = document.getElementById('gem-sidebar-refresh-btn');
    if (sidebarSpinTimer) {
      clearTimeout(sidebarSpinTimer);
      sidebarSpinTimer = null;
    }
    if (!refreshBtn) return;
    if (isSpinning) {
      refreshBtn.classList.add('spinning');
      sidebarSpinTimer = setTimeout(() => {
        sidebarSpinTimer = null;
        refreshBtn.classList.remove('spinning');
      }, 18000);
    } else {
      refreshBtn.classList.remove('spinning');
    }
  }

  function requestUsageRefresh({ force = false, isReset = false, trigger = '' } = {}) {
    if (isExtractionInProgress && !force) return;
    activeAccountIndex = getActiveAccountIndex();

    if (force) {
      isExtractionInProgress = true;
      setSidebarRefreshSpinning(true);
      usageModal.setRefreshSpinning(true);
    }

    try {
      chrome.runtime.sendMessage(
        {
          action: 'REQUEST_USAGE_REFRESH',
          accountIndex: activeAccountIndex,
          force,
          isReset,
          trigger: trigger || (force ? 'manual' : isReset ? 'content_reset' : 'content')
        },
        (response) => {
          const runtimeErr = chrome.runtime.lastError;
          if (runtimeErr || !response || !response.started) {
            isExtractionInProgress = false;
            setSidebarRefreshSpinning(false);
            usageModal.setRefreshSpinning(false);
            if (force && typeof utils.showToast === 'function') {
              const errMsg =
                typeof utils.formatUsageRefreshError === 'function'
                  ? utils.formatUsageRefreshError(runtimeErr ? 'fetch_error' : response?.reason)
                  : 'Could not refresh Gemini quota.';
              utils.showToast(errMsg, { variant: 'error', duration: 3500 });
            }
          } else if (response.mode === 'fetch') {
            // Silent fetch completes and broadcasts SYNC_USAGE_DATA before sendResponse fires
            isExtractionInProgress = false;
            setSidebarRefreshSpinning(false);
            usageModal.setRefreshSpinning(false);
          } else {
            isExtractionInProgress = true;
            setSidebarRefreshSpinning(true);
            usageModal.setRefreshSpinning(true);
          }
        }
      );
    } catch (_) {
      isExtractionInProgress = false;
      setSidebarRefreshSpinning(false);
      usageModal.setRefreshSpinning(false);
    }
  }

  const usageModal = modalLib.createUsageModalController({
    utils,
    getActiveAccountIndexValue: () => activeAccountIndex,
    getLatestUsageData: () => latestUsageData,
    getIsExtractionInProgress: () => isExtractionInProgress,
    getCachedModelPromptThresholds: () => cachedModelPromptThresholds,
    setCachedModelPromptThresholds: (next) => {
      cachedModelPromptThresholds = next || {};
    },
    getActiveModelInfoForQuota,
    requestUsageRefresh,
    isTornDown: () => tornDown
  });

  function resolveQuotaMountTargets() {
    if (dom?.getSidebarQuotaMount) {
      return dom.getSidebarQuotaMount(document);
    }
    const sideNav = document.querySelector('[data-test-id="side-nav"]');
    if (sideNav) {
      const mainNav = sideNav.querySelector('nav');
      if (mainNav && mainNav.parentElement) {
        return {
          mode: 'island',
          sidebarContainer: mainNav.parentElement,
          beforeNode: mainNav,
          circleContainer: mainNav.parentElement,
          circleBeforeNode: mainNav
        };
      }
      return {
        mode: 'island',
        sidebarContainer: sideNav,
        beforeNode: null,
        circleContainer: sideNav,
        circleBeforeNode: null
      };
    }

    const sidebarContainer =
      document.querySelector('.sidenav-with-history-container .top-action-list') ||
      document.querySelector('.sidenav-with-history-container .overflow-container') ||
      document.querySelector('.sidenav-with-history-container');
    const menuButtonContainer = document.querySelector('.side-nav-menu-button');

    if (!sidebarContainer && !menuButtonContainer) return null;
    return {
      mode: 'legacy',
      sidebarContainer: sidebarContainer || null,
      beforeNode: null,
      circleContainer: menuButtonContainer || null,
      circleBeforeNode: null
    };
  }

  function mountWidgetsToDOM() {
    const mount = resolveQuotaMountTargets();
    if (!mount) {
      return false;
    }
    const { mode, sidebarContainer, beforeNode, circleContainer, circleBeforeNode } = mount;

    let sidebarBarWidget = document.getElementById('gem-usage-sidebar-widget');
    if (!sidebarBarWidget) {
      sidebarBarWidget = document.createElement('div');
      sidebarBarWidget.id = 'gem-usage-sidebar-widget';
      sidebarBarWidget.title = 'Click for Gemini quota details';
      sidebarBarWidget.innerHTML = `
        <div class="gem-usage-bar-row">
          <span class="gem-usage-pct-text status-green" id="gem-sidebar-pct-text">--%</span>
          <div class="gem-usage-progress-track">
            <div class="gem-usage-progress-fill status-green" id="gem-sidebar-progress-fill" style="width: 0%;"></div>
            <div class="gem-usage-time-marker" id="gem-sidebar-cur-marker" title="Time elapsed"></div>
          </div>
          <button class="gem-usage-sidebar-refresh-btn" id="gem-sidebar-refresh-btn" type="button" title="Refresh quotas" aria-label="Refresh quotas">
            <svg viewBox="0 0 24 24" class="gem-usage-refresh-icon" aria-hidden="true">
              <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-1.19"/>
            </svg>
          </button>
        </div>
        <div class="gem-usage-info-row">
          <span class="gem-usage-time-text" id="gem-sidebar-time-text">⏱ Loading...</span>
          <span class="gem-usage-clock-text" id="gem-sidebar-clock-text"></span>
        </div>
      `;

      const sidebarRefreshBtn = sidebarBarWidget.querySelector('#gem-sidebar-refresh-btn');
      if (sidebarRefreshBtn) {
        sidebarRefreshBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          event.preventDefault();
          requestUsageRefresh({ force: true });
        });
      }

      sidebarBarWidget.addEventListener('click', (event) => {
        if (event.target.closest('#gem-sidebar-refresh-btn')) return;
        event.stopPropagation();
        usageModal.open();
      });
    }

    if (sidebarContainer && !sidebarContainer.contains(sidebarBarWidget)) {
      if (mode === 'island' && beforeNode && beforeNode.parentElement === sidebarContainer) {
        sidebarContainer.insertBefore(sidebarBarWidget, beforeNode);
      } else {
        sidebarContainer.prepend(sidebarBarWidget);
      }
    }

    ensureCircleTooltipMounted();

    let collapsedCircleWidget = document.getElementById('gem-usage-circle-widget');
    if (!collapsedCircleWidget) {
      collapsedCircleWidget = document.createElement('button');
      collapsedCircleWidget.type = 'button';
      collapsedCircleWidget.id = 'gem-usage-circle-widget';
      collapsedCircleWidget.setAttribute('aria-label', 'Gemini quota details');
      collapsedCircleWidget.innerHTML = `
        <svg class="gem-usage-svg-ring" viewBox="0 0 28 28" aria-hidden="true">
          <circle class="gem-usage-svg-bg-circle" cx="14" cy="14" r="11"></circle>
          <circle class="gem-usage-svg-bar-circle status-green" id="gem-circle-bar" cx="14" cy="14" r="11"
                  stroke-dasharray="69.11" stroke-dashoffset="69.11"></circle>
        </svg>
        <span class="gem-usage-circle-label" id="gem-circle-label">--</span>
      `;

      const blockRailExpandEvent = (event) => {
        if (typeof event.stopPropagation === 'function') event.stopPropagation();
        if (typeof event.stopImmediatePropagation === 'function') {
          event.stopImmediatePropagation();
        }
        if (typeof event.preventDefault === 'function') event.preventDefault();
      };

      collapsedCircleWidget.addEventListener('pointerdown', blockRailExpandEvent);
      collapsedCircleWidget.addEventListener('mousedown', blockRailExpandEvent);
      collapsedCircleWidget.addEventListener('pointerup', blockRailExpandEvent);
      collapsedCircleWidget.addEventListener('mouseup', blockRailExpandEvent);
      collapsedCircleWidget.addEventListener('click', (event) => {
        blockRailExpandEvent(event);
        hideCircleTooltip();
        usageModal.open();
      });

      const onCircleHoverStart = () => {
        if (latestUsageData) {
          renderUsageInterface();
        } else {
          loadPersistedUsageData();
        }
        showCircleTooltip(collapsedCircleWidget);
      };

      collapsedCircleWidget.addEventListener('mouseenter', onCircleHoverStart);
      collapsedCircleWidget.addEventListener('focus', onCircleHoverStart);
      collapsedCircleWidget.addEventListener('mouseleave', hideCircleTooltip);
      collapsedCircleWidget.addEventListener('blur', hideCircleTooltip);
    }

    if (circleContainer && !circleContainer.contains(collapsedCircleWidget)) {
      if (mode === 'island' && circleBeforeNode && circleBeforeNode.parentElement === circleContainer) {
        circleContainer.insertBefore(collapsedCircleWidget, circleBeforeNode);
      } else {
        circleContainer.appendChild(collapsedCircleWidget);
      }
    }

    usageModal.ensureCreated();
    synchronizeSidebarWidgetVisibility();

    if (latestUsageData) {
      renderUsageInterface();
    }
    return true;
  }

  function renderUsageInterface() {
    const currentMetrics = latestUsageData?.current || null;
    const hasCurrent =
      currentMetrics &&
      typeof currentMetrics.percentage === 'number' &&
      !isNaN(currentMetrics.percentage);
    const currentPercentage = hasCurrent ? Math.round(currentMetrics.percentage) : 0;
    const currentPctString = hasCurrent ? `${currentPercentage}%` : '--%';
    const currentStatusClass = getQuotaStatusClass(currentPercentage);
    const countdownFormattedString = formatRemainingTime(currentMetrics);
    const clockFormattedString = currentMetrics?.resetTime
      ? formatToEnglishDateString(currentMetrics.resetTime)
      : '';

    const percentageTextElement = document.getElementById('gem-sidebar-pct-text');
    if (percentageTextElement) {
      if (percentageTextElement.textContent !== currentPctString) {
        percentageTextElement.textContent = currentPctString;
      }
      const nextPctCls = `gem-usage-pct-text ${currentStatusClass}`;
      if (percentageTextElement.className !== nextPctCls) {
        percentageTextElement.className = nextPctCls;
      }
    }

    const progressFillElement = document.getElementById('gem-sidebar-progress-fill');
    if (progressFillElement) {
      const targetWidth = `${currentPercentage}%`;
      if (progressFillElement.style.width !== targetWidth) {
        progressFillElement.style.width = targetWidth;
      }
      const nextFillCls = `gem-usage-progress-fill ${currentStatusClass}`;
      if (progressFillElement.className !== nextFillCls) {
        progressFillElement.className = nextFillCls;
      }
    }

    const elapsed5hPct = calculateElapsedPercentage5h(currentMetrics);
    const sidebarMarker = document.getElementById('gem-sidebar-cur-marker');
    if (sidebarMarker) {
      if (elapsed5hPct !== null) {
        sidebarMarker.style.left = `${elapsed5hPct}%`;
        sidebarMarker.style.display = 'block';
        const pacingText = hasCurrent
          ? currentPercentage > elapsed5hPct
            ? ' • High burn rate'
            : ' • Pacing on track'
          : '';
        sidebarMarker.title = `Time elapsed: ${elapsed5hPct}%${pacingText}`;
      } else {
        sidebarMarker.style.display = 'none';
      }
    }

    const timeTextElement = document.getElementById('gem-sidebar-time-text');
    const targetTimeText = `⏱ ${countdownFormattedString}`;
    if (timeTextElement && timeTextElement.textContent !== targetTimeText) {
      timeTextElement.textContent = targetTimeText;
    }

    const clockTextElement = document.getElementById('gem-sidebar-clock-text');
    if (clockTextElement && clockTextElement.textContent !== clockFormattedString) {
      clockTextElement.textContent = clockFormattedString;
    }

    const targetCircleLabel = hasCurrent ? `${currentPercentage}` : '--';
    const circleLabelElement = document.getElementById('gem-circle-label');
    if (circleLabelElement && circleLabelElement.textContent !== targetCircleLabel) {
      circleLabelElement.textContent = targetCircleLabel;
    }

    const circumferenceConstant = 69.11;
    const strokeOffset = String(
      circumferenceConstant - (currentPercentage / 100) * circumferenceConstant
    );
    const targetBarClass = `gem-usage-svg-bar-circle ${currentStatusClass}`;
    const circleBarElement = document.getElementById('gem-circle-bar');
    if (circleBarElement) {
      if (circleBarElement.style.strokeDashoffset !== strokeOffset) {
        circleBarElement.style.strokeDashoffset = strokeOffset;
      }
      if (circleBarElement.getAttribute('class') !== targetBarClass) {
        circleBarElement.setAttribute('class', targetBarClass);
      }
    }

    const targetTooltipPct = `5h Usage: ${currentPctString}`;
    const tooltipPctElement = document.getElementById('gem-tooltip-pct');
    if (tooltipPctElement && tooltipPctElement.textContent !== targetTooltipPct) {
      tooltipPctElement.textContent = targetTooltipPct;
    }

    const clockSuffix = clockFormattedString ? ` (${clockFormattedString})` : '';
    const targetCountdownText = `Reset: ${countdownFormattedString}${clockSuffix}`;
    const tooltipCountdownElement = document.getElementById('gem-tooltip-countdown');
    if (tooltipCountdownElement && tooltipCountdownElement.textContent !== targetCountdownText) {
      tooltipCountdownElement.textContent = targetCountdownText;
    }

    if (usageModal.isOpen()) {
      usageModal.updateDataFields();
    }
  }

  // --- Scoped Prompt Completion Observer ---
  function hasComposerIconNamed(scope, names) {
    if (!scope || typeof scope.querySelectorAll !== 'function') return false;
    const buttons = scope.querySelectorAll('button');
    for (const btn of buttons) {
      if (btn.getAttribute?.('data-test-id') === 'bard-mode-menu-button') continue;
      const iconName = dom?.getIconName
        ? dom.getIconName(btn)
        : (() => {
            const sp = btn.querySelector?.('span[aria-hidden="true"]');
            return (sp?.textContent || '').trim().toLowerCase();
          })();
      if (iconName && names.has(iconName)) return true;
    }
    return false;
  }

  const STOP_ICON_NAMES = new Set(['stop', 'stop_circle', 'square']);
  const READY_ICON_NAMES = new Set(['mic', 'arrow_upward', 'send', 'graphic_eq']);

  function evaluatePromptButtonState() {
    if (!isUsageTrackerEnabled) return;
    const scope =
      observedInputContainer && observedInputContainer.isConnected
        ? observedInputContainer
        : dom?.getComposerDock?.() ||
          document.querySelector('[data-chat-composer-dock], input-container') ||
          document;

    const stopIcon =
      scope.querySelector(
        'mat-icon[data-mat-icon-name="stop"], mat-icon[fonticon="stop"], button[aria-label*="Stop" i], button[aria-label*="Arrêter" i]'
      ) || hasComposerIconNamed(scope, STOP_ICON_NAMES);

    if (stopIcon) {
      if (!isPromptGenerating) {
        promptStartModelInfo = getActiveModelInfoForQuota();
      }
      isPromptGenerating = true;
      return;
    }

    if (isPromptGenerating) {
      const readyIcon =
        scope.querySelector(
          'mat-icon[data-mat-icon-name="mic"], mat-icon[fonticon="mic"], mat-icon[data-mat-icon-name="arrow_upward"], mat-icon[fonticon="arrow_upward"], button[aria-label*="Microphone" i], button[aria-label*="Micro" i], button[aria-label*="Dicter" i], button[aria-label*="Dictate" i], button[aria-label*="Envoyer" i], button[aria-label*="Send" i]'
        ) || hasComposerIconNamed(scope, READY_ICON_NAMES);

      if (readyIcon) {
        isPromptGenerating = false;
        const completedModelInfo = promptStartModelInfo || getActiveModelInfoForQuota();
        promptStartModelInfo = null;
        const now = Date.now();
        if (now - lastPromptCompletionTimestamp > 2500) {
          lastPromptCompletionTimestamp = now;
          onPromptSuccessfullyCompleted(completedModelInfo);
        }
      }
    }
  }

  function schedulePromptStateEvaluation() {
    if (!isUsageTrackerEnabled) return;
    if (promptEvalTimer) return;
    promptEvalTimer = setTimeout(() => {
      promptEvalTimer = null;
      evaluatePromptButtonState();
    }, 250);
  }

  function isEditorOnlyMutation(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return false;
    for (const m of mutations) {
      const target = m?.target;
      const el = target?.nodeType === 1 ? target : target?.parentElement;
      if (
        !el ||
        typeof el.closest !== 'function' ||
        !el.closest('[contenteditable="true"], textarea, .ql-editor, rich-textarea')
      ) {
        return false;
      }
    }
    return true;
  }

  function onPromptContainerMutations(mutations) {
    if (isEditorOnlyMutation(mutations)) return;
    schedulePromptStateEvaluation();
  }

  function attachPromptObserver() {
    const inputContainer =
      dom?.getComposerDock?.() ||
      document.querySelector('[data-chat-composer-dock], input-container');
    if (!inputContainer) return;
    if (observedInputContainer === inputContainer && promptObserver) return;

    if (promptObserver) {
      promptObserver.disconnect();
      promptObserver = null;
    }

    observedInputContainer = inputContainer;
    promptObserver = new MutationObserver(onPromptContainerMutations);
    promptObserver.observe(inputContainer, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-mat-icon-name', 'fonticon', 'aria-label', 'disabled']
    });
  }

  function teardownIfContextInvalidated(err) {
    if (tornDown) return;
    const msg = String(err?.message || err || '');
    if (/Extension context invalidated/i.test(msg)) {
      try {
        window.__gemContentTeardown?.();
      } catch (_) {}
    }
  }

  function safeStorageLocalGet(keys, cb) {
    if (tornDown) return false;
    try {
      chrome.storage.local.get(keys, (res) => {
        if (tornDown) return;
        try {
          if (chrome.runtime.lastError || !res) return;
        } catch (err) {
          teardownIfContextInvalidated(err);
          return;
        }
        cb(res);
      });
      return true;
    } catch (err) {
      teardownIfContextInvalidated(err);
      return false;
    }
  }

  function onPromptSuccessfullyCompleted(modelInfo = null) {
    if (!isUsageTrackerEnabled || tornDown) return;
    const resolvedModelInfo = modelInfo || getActiveModelInfoForQuota();
    try {
      chrome.runtime.sendMessage(
        {
          action: 'INCREMENT_PROMPT_COUNTER',
          accountIndex: getActiveAccountIndex(),
          modelInfo: resolvedModelInfo
        },
        (res) => {
          try {
            if (tornDown || chrome.runtime.lastError || !res) return;
          } catch (err) {
            teardownIfContextInvalidated(err);
            return;
          }
          const hasOverrides = Object.keys(cachedModelPromptThresholds || {}).length > 0;
          const modelLabel =
            resolvedModelInfo?.sublabel ||
            resolvedModelInfo?.label ||
            resolvedModelInfo?.buttonLabel ||
            res.matchedKey ||
            '';
          usageModal.updatePromptProgress(
            typeof res.progress === 'number' ? res.progress : 0,
            res.threshold || 0,
            {
              hasOverrides,
              isOverride: Boolean(res.isOverride),
              modelLabel
            }
          );
        }
      );
    } catch (err) {
      teardownIfContextInvalidated(err);
    }
  }

  // --- Lightweight Sidebar & Navigation Observers ---
  function scheduleSyncAndMount() {
    if (!isUsageTrackerEnabled || tornDown) return;
    if (mountDebounceTimer) return;
    mountDebounceTimer = setTimeout(() => {
      mountDebounceTimer = null;
      if (!isUsageTrackerEnabled || tornDown) return;
      mountWidgetsToDOM();
      synchronizeSidebarWidgetVisibility();
      attachSidebarClassObserver();
      attachPromptObserver();
    }, 90);
  }

  function scheduleSidebarVisibilitySync() {
    if (sidebarSyncRafId !== null) return;
    sidebarSyncRafId = requestAnimationFrame(() => {
      sidebarSyncRafId = null;
      if (!tornDown) synchronizeSidebarWidgetVisibility();
    });
  }

  function attachSidebarClassObserver() {
    if (!isUsageTrackerEnabled) return;
    const chatApp = document.querySelector('chat-app');
    if (!chatApp) return;

    if (sidebarClassObserver) {
      sidebarClassObserver.disconnect();
    }

    sidebarClassObserver = new MutationObserver(() => {
      scheduleSidebarVisibilitySync();
    });

    sidebarClassObserver.observe(chatApp, {
      attributes: true,
      attributeFilter: ['class']
    });

    const bardSidenav = document.querySelector('bard-sidenav');
    if (bardSidenav) {
      sidebarClassObserver.observe(bardSidenav, {
        attributes: true,
        attributeFilter: ['class']
      });
    }

    const sideNav = document.querySelector('[data-test-id="side-nav"]');
    if (sideNav) {
      sidebarClassObserver.observe(sideNav, {
        attributes: true,
        attributeFilter: ['data-collapsed', 'class']
      });
    }

    const histContainer = document.querySelector('.sidenav-with-history-container');
    if (histContainer) {
      sidebarClassObserver.observe(histContainer, {
        attributes: true,
        attributeFilter: ['class']
      });
    }
  }

  function handleRouteChange() {
    const detectedAccount = getActiveAccountIndex();
    if (detectedAccount !== activeAccountIndex) {
      activeAccountIndex = detectedAccount;
      isExtractionInProgress = false;
      setSidebarRefreshSpinning(false);
      usageModal.setRefreshSpinning(false);
      loadPersistedUsageData();
      if (isUsageTrackerEnabled) {
        requestUsageRefresh({ force: false, trigger: 'account_switch' });
      }
    }
    scheduleSyncAndMount();
  }

  function verifyMountsHealth() {
    if (document.hidden || !isUsageTrackerEnabled) return;

    const sidebarWidget = document.getElementById('gem-usage-sidebar-widget');
    const circleWidget = document.getElementById('gem-usage-circle-widget');
    if (!sidebarWidget?.isConnected || !circleWidget?.isConnected) {
      mountWidgetsToDOM();
      attachSidebarClassObserver();
    }
    if (!observedInputContainer || !observedInputContainer.isConnected) {
      attachPromptObserver();
    }
  }

  function onDocumentClick(mouseClickEvent) {
    const sidebarToggleButton = mouseClickEvent.target?.closest?.(
      dom?.SIDEBAR_TOGGLE_SELECTOR ||
        '[data-test-id="side-nav-open-button"], [data-test-id="side-nav-close-button"], button[aria-label*="barre latérale" i], button[aria-label*="sidebar" i], button[aria-label*="sidenav" i], .close-sidenav-button, .side-nav-sparkle-button, [data-test-id="side-nav-sparkle-button"], [data-test-id="side-nav-menu-button"]'
    );
    if (sidebarToggleButton) {
      setTimeout(scheduleSyncAndMount, 60);
      setTimeout(scheduleSyncAndMount, 240);
      setTimeout(scheduleSyncAndMount, 440);
    }
  }

  const onWindowResize = debounce(() => {
    hideCircleTooltip();
    synchronizeSidebarWidgetVisibility();
  }, 120);

  function checkIfResetRefreshNeeded() {
    if (!isUsageTrackerEnabled) return;
    if (!latestUsageData || !latestUsageData.current) return;
    if (isExtractionInProgress) return;

    const currentMetrics = latestUsageData.current;
    const hasUsage = typeof currentMetrics.percentage === 'number' && currentMetrics.percentage > 0;

    if (!hasUsage) {
      resetRefreshRetryCount = 0;
      lastResetRetryWindowKey = null;
      return;
    }

    const countdownText = formatRemainingTime(currentMetrics);
    if (countdownText !== 'Ready to reset') {
      resetRefreshRetryCount = 0;
      lastResetRetryWindowKey = null;
      return;
    }

    const windowKey = String(currentMetrics.resetsAtEpochMs || currentMetrics.resetTime || '');
    if (windowKey !== lastResetRetryWindowKey) {
      lastResetRetryWindowKey = windowKey;
      resetRefreshRetryCount = 0;
      lastResetRefreshAttemptTime = 0;
    }

    if (resetRefreshRetryCount >= RESET_RETRY_BACKOFF_MS.length) return;
    const minDelayMs = RESET_RETRY_BACKOFF_MS[resetRefreshRetryCount];
    const now = Date.now();
    if (lastResetRefreshAttemptTime > 0 && now - lastResetRefreshAttemptTime < minDelayMs) return;

    lastResetRefreshAttemptTime = now;
    resetRefreshRetryCount++;

    if (resetRefreshTimeoutId) clearTimeout(resetRefreshTimeoutId);
    resetRefreshTimeoutId = setTimeout(() => {
      resetRefreshTimeoutId = null;
      requestUsageRefresh({ force: false, isReset: true, trigger: 'content_reset' });
    }, 1500);
  }

  function scheduleExactResetCheck(usageData) {
    if (exactResetTimerId) {
      clearTimeout(exactResetTimerId);
      exactResetTimerId = null;
    }
    if (!isUsageTrackerEnabled || tornDown) return;
    const cur = usageData?.current;
    if (!cur || typeof cur.percentage !== 'number' || cur.percentage <= 0) return;
    const epochMs = typeof calculateResetEpochMs === 'function' ? calculateResetEpochMs(cur) : null;
    if (!epochMs) return;
    const diffMs = epochMs - Date.now();
    if (diffMs <= 0) {
      checkIfResetRefreshNeeded();
      return;
    }
    if (diffMs <= 120000) {
      exactResetTimerId = setTimeout(() => {
        exactResetTimerId = null;
        if (tornDown || !isUsageTrackerEnabled) return;
        renderUsageInterface();
        checkIfResetRefreshNeeded();
      }, diffMs + 1500);
    }
  }

  function loadPersistedUsageData() {
    activeAccountIndex = getActiveAccountIndex();
    const accountKey = `usage_${activeAccountIndex}`;
    const keys = [
      'promptRefreshThreshold',
      'promptCounter',
      'promptProgress',
      'promptCounterByAccount',
      'promptProgressByAccount',
      'customizerSettings',
      accountKey
    ];

    safeStorageLocalGet(keys, (storageResult) => {
      let savedData = storageResult[accountKey] || null;
      if (savedData) {
        const timestamp = savedData.timestamp || 0;
        const ageMs = Date.now() - timestamp;
        if (ageMs > 5 * 3600 * 1000) {
          savedData = {
            ...savedData,
            current: {
              percentage: 0,
              resetTime: '',
              resetsAtEpochMs: null
            }
          };
        }
        latestUsageData = savedData;
        renderUsageInterface();
        scheduleExactResetCheck(savedData);
      } else {
        latestUsageData = null;
        renderUsageInterface();
      }

      usageModal.refreshPromptProgressFromStorage(storageResult);
    });
  }

  function startUsageTrackerRuntime() {
    if (!isUsageTrackerEnabled || tornDown) return;
    loadPersistedUsageData();
    mountWidgetsToDOM();
    attachSidebarClassObserver();
    attachPromptObserver();

    if (!countdownIntervalId) {
      countdownIntervalId = setInterval(() => {
        if (!document.hidden && isUsageTrackerEnabled && latestUsageData) {
          renderUsageInterface();
          checkIfResetRefreshNeeded();
        }
      }, 15000);
    }

    if (!mountHealthIntervalId) {
      mountHealthIntervalId = setInterval(verifyMountsHealth, 4000);
    }
  }

  function stopUsageTrackerRuntime() {
    usageModal.dismiss();
    isExtractionInProgress = false;
    isPromptGenerating = false;
    promptStartModelInfo = null;
    setSidebarRefreshSpinning(false);
    usageModal.setRefreshSpinning(false);
    if (countdownIntervalId) {
      clearInterval(countdownIntervalId);
      countdownIntervalId = null;
    }
    if (mountHealthIntervalId) {
      clearInterval(mountHealthIntervalId);
      mountHealthIntervalId = null;
    }
    if (bootRefreshTimerId) {
      clearTimeout(bootRefreshTimerId);
      bootRefreshTimerId = null;
    }
    if (promptEvalTimer) {
      clearTimeout(promptEvalTimer);
      promptEvalTimer = null;
    }
    if (mountDebounceTimer) {
      clearTimeout(mountDebounceTimer);
      mountDebounceTimer = null;
    }
    if (resetRefreshTimeoutId) {
      clearTimeout(resetRefreshTimeoutId);
      resetRefreshTimeoutId = null;
    }
    if (exactResetTimerId) {
      clearTimeout(exactResetTimerId);
      exactResetTimerId = null;
    }
    if (sidebarSpinTimer) {
      clearTimeout(sidebarSpinTimer);
      sidebarSpinTimer = null;
    }
    if (sidebarSyncRafId !== null) {
      cancelAnimationFrame(sidebarSyncRafId);
      sidebarSyncRafId = null;
    }
    if (sidebarClassObserver) {
      sidebarClassObserver.disconnect();
      sidebarClassObserver = null;
    }
    if (promptObserver) {
      promptObserver.disconnect();
      promptObserver = null;
      observedInputContainer = null;
    }
    synchronizeSidebarWidgetVisibility();
  }

  function scheduleInitialOrStaleRefresh(storageResult = null, delayMs = 3000) {
    const evaluate = (res) => {
      if (tornDown || !isUsageTrackerEnabled || !res) return;
      const accountKey = `usage_${activeAccountIndex}`;
      const savedAccountUsage = res[accountKey] || null;
      const savedTs = savedAccountUsage?.timestamp || 0;
      const ageMs = savedTs ? Date.now() - savedTs : Infinity;
      const refreshIntervalMin = parseInt(res.refreshInterval, 10) || 0;
      const intervalStaleMs =
        refreshIntervalMin > 0
          ? Math.min(refreshIntervalMin * 60 * 1000, STALE_AUTO_REFRESH_MS)
          : STALE_AUTO_REFRESH_MS;

      const isAlreadyReadyToReset = Boolean(
        savedAccountUsage?.current &&
          savedAccountUsage.current.percentage > 0 &&
          formatRemainingTime(savedAccountUsage.current) === 'Ready to reset'
      );
      if (isAlreadyReadyToReset) return;

      if (!savedAccountUsage || ageMs >= intervalStaleMs) {
        if (bootRefreshTimerId) {
          clearTimeout(bootRefreshTimerId);
          bootRefreshTimerId = null;
        }
        bootRefreshTimerId = setTimeout(() => {
          bootRefreshTimerId = null;
          if (!tornDown && isUsageTrackerEnabled) {
            requestUsageRefresh({ force: false, trigger: 'boot' });
          }
        }, delayMs);
      }
    };

    if (storageResult) {
      evaluate(storageResult);
      return;
    }
    const accountKey = `usage_${activeAccountIndex}`;
    safeStorageLocalGet(['refreshInterval', accountKey], (res) => {
      evaluate(res);
    });
  }

  function onStorageChanged(changes, areaName) {
    if (areaName !== 'local') return;

    if (changes.customizerSettings) {
      const nextSettings = changes.customizerSettings.newValue;
      const quotaCfg = nextSettings?.quota || {};
      cachedModelPromptThresholds =
        quotaCfg.perModelOverridesEnabled === false ? {} : quotaCfg.modelPromptThresholds || {};
      const nextEnabled = nextSettings?.modules?.usageTrackerEnabled !== false;
      if (nextEnabled !== isUsageTrackerEnabled) {
        isUsageTrackerEnabled = nextEnabled;
        if (!isUsageTrackerEnabled) {
          stopUsageTrackerRuntime();
        } else {
          startUsageTrackerRuntime();
          scheduleInitialOrStaleRefresh(null, 500);
        }
      }
    }

    if (!isUsageTrackerEnabled) return;

    const currentAccountKey = `usage_${activeAccountIndex}`;
    if (changes[currentAccountKey]) {
      loadPersistedUsageData();
    }

    if (
      changes.refreshInterval ||
      changes.promptCounter ||
      changes.promptProgress ||
      changes.promptCounterByAccount ||
      changes.promptProgressByAccount ||
      changes.promptRefreshThreshold ||
      changes.customizerSettings
    ) {
      usageModal.syncFromStorage();
    }
  }

  function onRuntimeMessage(incomingMessage) {
    if (!incomingMessage || !incomingMessage.action) return;

    if (incomingMessage.action === 'SYNC_USAGE_DATA' && incomingMessage.data) {
      if (!isMessageForActiveAccount(incomingMessage)) return;
      latestUsageData = incomingMessage.data;
      isExtractionInProgress = false;
      setSidebarRefreshSpinning(false);
      usageModal.setRefreshSpinning(false);
      renderUsageInterface();
      scheduleExactResetCheck(latestUsageData);
      return;
    }

    if (incomingMessage.action === 'USAGE_REFRESH_STARTED') {
      if (!isMessageForActiveAccount(incomingMessage)) return;
      isExtractionInProgress = true;
      setSidebarRefreshSpinning(true);
      usageModal.setRefreshSpinning(true);
      return;
    }

    if (incomingMessage.action === 'USAGE_REFRESH_ENDED') {
      if (!isMessageForActiveAccount(incomingMessage)) return;
      isExtractionInProgress = false;
      setSidebarRefreshSpinning(false);
      usageModal.setRefreshSpinning(false);
    }
  }

  function onVisibilityChange() {
    if (document.hidden || !isUsageTrackerEnabled || tornDown) return;
    if (latestUsageData) {
      renderUsageInterface();
      const isReadyToReset = Boolean(
        latestUsageData.current &&
          latestUsageData.current.percentage > 0 &&
          formatRemainingTime(latestUsageData.current) === 'Ready to reset'
      );
      if (isReadyToReset) {
        checkIfResetRefreshNeeded();
        return;
      }
      const ageMs = latestUsageData.timestamp ? Date.now() - latestUsageData.timestamp : Infinity;
      if (!isExtractionInProgress && ageMs >= STALE_AUTO_REFRESH_MS) {
        requestUsageRefresh({ force: false, trigger: 'stale_focus' });
      }
    } else if (!isExtractionInProgress) {
      scheduleInitialOrStaleRefresh(null, 500);
    }
  }

  if (typeof document.dispatchEvent === 'function' && typeof Event === 'function') {
    try {
      document.dispatchEvent(new Event('gem-ext-usage-teardown'));
    } catch (_) {}
  }
  const onSupersededTeardown = () => {
    try {
      window.__gemContentTeardown?.();
    } catch (_) {}
  };
  document.addEventListener('gem-ext-usage-teardown', onSupersededTeardown, { once: true });

  chrome.storage.onChanged.addListener(onStorageChanged);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('keydown', usageModal.onKeyDown);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('resize', onWindowResize);
  unsubscribeSpaNav = onSpaNavigate(handleRouteChange, 2500);

  window.__gemContentTeardown = () => {
    tornDown = true;
    stopUsageTrackerRuntime();
    usageModal.teardown();
    document.getElementById('gem-usage-sidebar-widget')?.remove();
    document.getElementById('gem-usage-circle-widget')?.remove();
    document.getElementById('gem-circle-tooltip')?.remove();
    document.documentElement?.removeAttribute('data-gem-sidebar-open');
    if (onWindowResize.cancel) onWindowResize.cancel();
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    try {
      chrome.storage.onChanged.removeListener(onStorageChanged);
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch (_) {}
    document.removeEventListener('gem-ext-usage-teardown', onSupersededTeardown);
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('keydown', usageModal.onKeyDown);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onWindowResize);
  };

  function initializeApplication() {
    activeAccountIndex = getActiveAccountIndex();
    const accountKey = `usage_${activeAccountIndex}`;
    safeStorageLocalGet(
      ['customizerSettings', 'refreshInterval', accountKey],
      (storageResult) => {
        isUsageTrackerEnabled =
          storageResult.customizerSettings?.modules?.usageTrackerEnabled !== false;

        if (!isUsageTrackerEnabled) {
          synchronizeSidebarWidgetVisibility();
          return;
        }

        startUsageTrackerRuntime();
        scheduleInitialOrStaleRefresh(storageResult, 3000);
      }
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeApplication, { once: true });
  } else {
    initializeApplication();
  }
})();
