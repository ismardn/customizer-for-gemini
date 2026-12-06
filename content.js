(() => {
  'use strict';

  if (window.self !== window.top) return;
  const CONTENT_VERSION = 7;
  if (window.__gemContentVersion >= CONTENT_VERSION) return;
  if (typeof window.__gemContentTeardown === 'function') {
    try {
      window.__gemContentTeardown();
    } catch (_) {}
  }
  window.__gemContentVersion = CONTENT_VERSION;

  const utils = window.GeminiCustomizerUtils;
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
  const isNavigationSidebarOpen = utils ? utils.isNavigationSidebarOpen : () => false;
  const getQuotaStatusClass = utils ? utils.getQuotaStatusClass : () => 'status-green';
  const formatToEnglishDateString = utils ? utils.formatToEnglishDateString : (s) => String(s || '');
  const formatRemainingTime = utils ? utils.formatRemainingTime : () => '--';
  const calculateElapsedPercentage5h = utils ? utils.calculateElapsedPercentage5h : () => null;
  const calculateElapsedPercentageWeekly = utils ? utils.calculateElapsedPercentageWeekly : () => null;
  const debounce = utils ? utils.debounce : (fn) => fn;
  const onSpaNavigate = utils ? utils.onSpaNavigate : () => () => {};
  const normalizeModelKey =
    utils && typeof utils.normalizeModelKey === 'function'
      ? utils.normalizeModelKey
      : (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const resolveModelPromptThreshold =
    utils && typeof utils.resolveModelPromptThreshold === 'function'
      ? utils.resolveModelPromptThreshold
      : (_m, _map, g) => ({ threshold: parseInt(g, 10) || 3, isOverride: false, matchedKey: null });
  const formatPromptProgressSummary =
    utils && typeof utils.formatPromptProgressSummary === 'function'
      ? utils.formatPromptProgressSummary
      : (p, t) => (t <= 0 ? 'Disabled' : `${Math.round((p || 0) * t)} / ${t}`);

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
  let sidebarSpinTimer = null;
  let modalSpinTimer = null;
  let unsubscribeSpaNav = null;
  let sidebarSyncRafId = null;
  let bootRefreshTimerId = null;
  let tornDown = false;

  let lastResetRefreshAttemptTime = 0;
  let resetRefreshRetryCount = 0;
  let lastResetRetryWindowKey = null;
  const RESET_RETRY_BACKOFF_MS = [15000, 30000, 60000, 120000, 180000];

  function synchronizeSidebarWidgetVisibility() {
    const sidebarBarWidget = document.getElementById('gem-usage-sidebar-widget');
    const collapsedCircleWidget = document.getElementById('gem-usage-circle-widget');
    const root = document.documentElement;

    if (!isUsageTrackerEnabled) {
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

  function setModalRefreshSpinning(isSpinning) {
    const refreshBtn = document.getElementById('gem-modal-refresh-btn');
    if (modalSpinTimer) {
      clearTimeout(modalSpinTimer);
      modalSpinTimer = null;
    }
    if (!refreshBtn) return;
    if (isSpinning) {
      refreshBtn.classList.add('spinning');
      modalSpinTimer = setTimeout(() => {
        modalSpinTimer = null;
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
      setModalRefreshSpinning(true);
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
          if (chrome.runtime.lastError || !response || !response.started) {
            isExtractionInProgress = false;
            setSidebarRefreshSpinning(false);
            setModalRefreshSpinning(false);
          } else {
            isExtractionInProgress = true;
            setSidebarRefreshSpinning(true);
            setModalRefreshSpinning(true);
          }
        }
      );
    } catch (_) {
      isExtractionInProgress = false;
      setSidebarRefreshSpinning(false);
      setModalRefreshSpinning(false);
    }
  }

  function mountWidgetsToDOM() {
    const sidebarContainer =
      document.querySelector('.sidenav-with-history-container .top-action-list') ||
      document.querySelector('.sidenav-with-history-container .overflow-container') ||
      document.querySelector('.sidenav-with-history-container');
    const menuButtonContainer = document.querySelector('.side-nav-menu-button');

    if (!sidebarContainer && !menuButtonContainer) {
      return false;
    }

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
        openUsageDetailsModal();
      });
    }

    if (sidebarContainer && !sidebarContainer.contains(sidebarBarWidget)) {
      sidebarContainer.prepend(sidebarBarWidget);
    }

    let collapsedCircleWidget = document.getElementById('gem-usage-circle-widget');
    if (!collapsedCircleWidget) {
      collapsedCircleWidget = document.createElement('div');
      collapsedCircleWidget.id = 'gem-usage-circle-widget';
      collapsedCircleWidget.innerHTML = `
        <svg class="gem-usage-svg-ring" viewBox="0 0 28 28" aria-hidden="true">
          <circle class="gem-usage-svg-bg-circle" cx="14" cy="14" r="11"></circle>
          <circle class="gem-usage-svg-bar-circle status-green" id="gem-circle-bar" cx="14" cy="14" r="11"
                  stroke-dasharray="69.11" stroke-dashoffset="69.11"></circle>
        </svg>
        <span class="gem-usage-circle-label" id="gem-circle-label">--</span>
        <div class="gem-usage-circle-tooltip" id="gem-circle-tooltip">
          <div id="gem-tooltip-pct">5h Usage: --%</div>
          <div id="gem-tooltip-countdown">Reset: --</div>
        </div>
      `;

      collapsedCircleWidget.addEventListener('click', () => {
        openUsageDetailsModal();
      });

      collapsedCircleWidget.addEventListener('mouseenter', () => {
        if (latestUsageData) {
          renderUsageInterface();
        } else {
          loadPersistedUsageData();
        }
      });
    }

    if (menuButtonContainer && !menuButtonContainer.contains(collapsedCircleWidget)) {
      menuButtonContainer.appendChild(collapsedCircleWidget);
    }

    ensureDetailsModalCreated();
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

    const modalBackdrop = document.getElementById('gem-usage-modal-backdrop');
    if (modalBackdrop && modalBackdrop.classList.contains('active')) {
      updateModalDataFields();
    }
  }

  function ensureDetailsModalCreated() {
    if (document.getElementById('gem-usage-modal-backdrop')) return;

    const modalBackdropElement = document.createElement('div');
    modalBackdropElement.id = 'gem-usage-modal-backdrop';
    modalBackdropElement.innerHTML = `
      <div id="gem-usage-modal" role="dialog" aria-modal="true" aria-labelledby="gem-usage-modal-title">
        <div class="gem-modal-header">
          <div class="gem-modal-title" id="gem-usage-modal-title">Usage Quotas</div>
          <button class="gem-modal-close-btn" id="gem-modal-close-btn" type="button" title="Close" aria-label="Close">✕</button>
        </div>

        <div class="gem-modal-card">
          <div class="gem-modal-card-title">
            <span>Rolling Window (5 Hours)</span>
            <span class="gem-usage-pct-text status-green" id="gem-modal-cur-badge">--%</span>
          </div>
          <div class="gem-usage-progress-track" style="margin-bottom:8px;">
            <div class="gem-usage-progress-fill status-green" id="gem-modal-cur-fill" style="width:0%;"></div>
            <div class="gem-usage-time-marker" id="gem-modal-cur-marker" title="Time elapsed"></div>
          </div>
          <div class="gem-modal-row">
            <span>Time remaining:</span>
            <strong id="gem-modal-cur-countdown">--</strong>
          </div>
          <div class="gem-modal-row">
            <span>Reset time:</span>
            <span id="gem-modal-cur-reset">--</span>
          </div>
        </div>

        <div class="gem-modal-card">
          <div class="gem-modal-card-title">
            <span>Weekly Limit</span>
            <span class="gem-usage-pct-text status-green" id="gem-modal-week-badge">--%</span>
          </div>
          <div class="gem-usage-progress-track" style="margin-bottom:8px;">
            <div class="gem-usage-progress-fill status-green" id="gem-modal-week-fill" style="width:0%;"></div>
            <div class="gem-usage-time-marker" id="gem-modal-week-marker" title="Time elapsed"></div>
          </div>
          <div class="gem-modal-row">
            <span>Resets on:</span>
            <span id="gem-modal-week-reset">--</span>
          </div>
        </div>

        <div class="gem-modal-card">
          <div class="gem-modal-row">
            <span>Active account:</span>
            <strong id="gem-modal-acc">/u/0</strong>
          </div>
          <div class="gem-modal-row gem-modal-row-center">
            <span>Refresh frequency:</span>
            <select id="gem-modal-interval-select" class="gem-modal-select">
              <option value="5">Every 5 minutes</option>
              <option value="10">Every 10 minutes</option>
              <option value="15">Every 15 minutes</option>
              <option value="30">Every 30 minutes</option>
              <option value="60">Every 60 minutes</option>
              <option value="0">Disabled (default)</option>
            </select>
          </div>
          <div class="gem-modal-row gem-modal-row-center">
            <span>Auto-refresh prompts:</span>
            <select id="gem-modal-prompt-select" class="gem-modal-select">
              <option value="1">Every 1 prompt</option>
              <option value="2">Every 2 prompts</option>
              <option value="3">Every 3 prompts (default)</option>
              <option value="5">Every 5 prompts</option>
              <option value="10">Every 10 prompts</option>
              <option value="0">Disabled</option>
            </select>
          </div>
          <div class="gem-modal-row gem-modal-row-center gem-modal-row-muted">
            <span>Prompt progress:</span>
            <strong id="gem-modal-prompt-progress">0 / 3</strong>
          </div>
        </div>

        <div class="gem-modal-footer-actions">
          <button class="gem-modal-btn gem-modal-btn-primary" id="gem-modal-refresh-btn" type="button">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-1.19"/>
            </svg>
            <span>Refresh now</span>
          </button>
        </div>
      </div>
    `;

    const accEl = modalBackdropElement.querySelector('#gem-modal-acc');
    if (accEl) accEl.textContent = `/u/${activeAccountIndex}`;

    modalBackdropElement.addEventListener('click', (event) => {
      if (event.target === modalBackdropElement) dismissUsageDetailsModal();
    });

    modalBackdropElement
      .querySelector('#gem-modal-close-btn')
      .addEventListener('click', dismissUsageDetailsModal);

    modalBackdropElement.querySelector('#gem-modal-refresh-btn').addEventListener('click', () => {
      requestUsageRefresh({ force: true });
    });

    const intervalSelectElement = modalBackdropElement.querySelector('#gem-modal-interval-select');
    const promptSelectElement = modalBackdropElement.querySelector('#gem-modal-prompt-select');

    chrome.storage.local.get(
      ['refreshInterval', 'promptRefreshThreshold', 'promptCounter', 'promptProgress', 'customizerSettings'],
      (storageResult) => {
        if (chrome.runtime.lastError) return;
        intervalSelectElement.value =
          storageResult.refreshInterval !== undefined ? String(storageResult.refreshInterval) : '0';

        const threshold =
          storageResult.promptRefreshThreshold !== undefined
            ? parseInt(storageResult.promptRefreshThreshold, 10)
            : 3;
        cachedModelPromptThresholds =
          storageResult.customizerSettings?.quota?.modelPromptThresholds || {};
        promptSelectElement.value = String(threshold);
        refreshModalPromptProgressFromStorage(storageResult);
      }
    );

    intervalSelectElement.addEventListener('change', (changeEvent) => {
      chrome.runtime.sendMessage({
        action: 'SET_REFRESH_INTERVAL',
        minutes: parseInt(changeEvent.target.value, 10)
      });
    });

    promptSelectElement.addEventListener('change', (changeEvent) => {
      const thresholdVal = parseInt(changeEvent.target.value, 10);
      chrome.runtime.sendMessage({
        action: 'SET_PROMPT_THRESHOLD',
        threshold: thresholdVal
      });
      chrome.storage.local.get(['promptCounter', 'promptProgress', 'customizerSettings'], (res) => {
        if (!chrome.runtime.lastError) {
          refreshModalPromptProgressFromStorage({
            ...res,
            promptRefreshThreshold: thresholdVal
          });
        }
      });
    });

    document.body.appendChild(modalBackdropElement);
  }

  function syncModalQuotaSelects(refreshInterval, promptRefreshThreshold) {
    const intervalEl = document.getElementById('gem-modal-interval-select');
    if (intervalEl && refreshInterval !== undefined) {
      const targetVal = String(refreshInterval);
      if (intervalEl.value !== targetVal) {
        intervalEl.value = targetVal;
      }
    }
    const promptEl = document.getElementById('gem-modal-prompt-select');
    if (promptEl && promptRefreshThreshold !== undefined) {
      const targetVal = String(promptRefreshThreshold);
      if (promptEl.value !== targetVal) {
        promptEl.value = targetVal;
      }
    }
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
      'bard-mode-switcher button[data-test-id="bard-mode-menu-button"], ' +
        'button[data-test-id="bard-mode-menu-button"], ' +
        'bard-mode-switcher button[aria-haspopup="menu"]'
    );
    const label = String(modeBtn?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!label) return null;
    return {
      modelSlug: normalizeModelKey(label),
      label,
      buttonLabel: label
    };
  }

  function updateModalPromptProgress(progress, effectiveThreshold, options = {}) {
    const progressEl = document.getElementById('gem-modal-prompt-progress');
    if (!progressEl) return;
    const hasOverrides = Boolean(options.hasOverrides);
    progressEl.textContent = formatPromptProgressSummary(progress, effectiveThreshold, hasOverrides);
    if (options.isOverride && options.modelLabel) {
      progressEl.title =
        effectiveThreshold > 0
          ? `Per-model rule for ${options.modelLabel}: every ${effectiveThreshold} prompt${effectiveThreshold === 1 ? '' : 's'} (weighted cumulative)`
          : `Auto-refresh disabled for ${options.modelLabel}`;
    } else if (hasOverrides) {
      progressEl.title = 'Weighted cumulative progress across models';
    } else {
      progressEl.title = '';
    }
  }

  function refreshModalPromptProgressFromStorage(storageResult) {
    if (!storageResult) return;
    const overrides =
      storageResult.customizerSettings?.quota?.modelPromptThresholds ||
      cachedModelPromptThresholds ||
      {};
    cachedModelPromptThresholds = overrides;
    const rawGlobal =
      storageResult.promptRefreshThreshold !== undefined
        ? parseInt(storageResult.promptRefreshThreshold, 10)
        : 3;
    const globalThreshold = isNaN(rawGlobal) ? 3 : rawGlobal;
    const activeModel = getActiveModelInfoForQuota();
    const resolved = resolveModelPromptThreshold(activeModel, overrides, globalThreshold);
    const hasOverrides = Object.keys(overrides).length > 0;
    let progress = 0;
    if (
      typeof storageResult.promptProgress === 'number' &&
      Number.isFinite(storageResult.promptProgress)
    ) {
      progress = storageResult.promptProgress;
    } else if (storageResult.promptCounter > 0 && globalThreshold > 0) {
      progress = Math.min(0.999999, storageResult.promptCounter / globalThreshold);
    }
    const modelLabel =
      activeModel?.sublabel || activeModel?.label || activeModel?.buttonLabel || resolved.matchedKey || '';
    updateModalPromptProgress(progress, resolved.threshold, {
      hasOverrides,
      isOverride: resolved.isOverride,
      modelLabel
    });
  }

  function openUsageDetailsModal() {
    ensureDetailsModalCreated();
    updateModalDataFields();
    if (isExtractionInProgress) {
      setModalRefreshSpinning(true);
    }
    document.getElementById('gem-usage-modal-backdrop')?.classList.add('active');
  }

  function dismissUsageDetailsModal() {
    document.getElementById('gem-usage-modal-backdrop')?.classList.remove('active');
  }

  function updateModalDataFields() {
    const backdropElement = document.getElementById('gem-usage-modal-backdrop');
    if (!backdropElement) return;

    const currentMetrics = latestUsageData?.current;
    const weeklyMetrics = latestUsageData?.weekly;

    const hasCurrent =
      currentMetrics &&
      typeof currentMetrics.percentage === 'number' &&
      !isNaN(currentMetrics.percentage);
    const currentPercentage = hasCurrent ? Math.round(currentMetrics.percentage) : 0;
    const currentStatusClass = getQuotaStatusClass(currentPercentage);

    const currentBadgeElement = backdropElement.querySelector('#gem-modal-cur-badge');
    if (currentBadgeElement) {
      currentBadgeElement.textContent = hasCurrent ? `${currentPercentage}%` : '--%';
      currentBadgeElement.className = `gem-usage-pct-text ${currentStatusClass}`;
    }

    const currentFillElement = backdropElement.querySelector('#gem-modal-cur-fill');
    if (currentFillElement) {
      currentFillElement.style.width = `${currentPercentage}%`;
      currentFillElement.className = `gem-usage-progress-fill ${currentStatusClass}`;
    }

    const curMarkerElement = backdropElement.querySelector('#gem-modal-cur-marker');
    if (curMarkerElement) {
      const elapsed5hPct = calculateElapsedPercentage5h(currentMetrics);
      if (elapsed5hPct !== null) {
        curMarkerElement.style.left = `${elapsed5hPct}%`;
        curMarkerElement.style.display = 'block';
        const pacingText = hasCurrent
          ? currentPercentage > elapsed5hPct
            ? ' • High burn rate'
            : ' • Pacing on track'
          : '';
        curMarkerElement.title = `Time elapsed: ${elapsed5hPct}%${pacingText}`;
      } else {
        curMarkerElement.style.display = 'none';
      }
    }

    const currentCountdownElement = backdropElement.querySelector('#gem-modal-cur-countdown');
    if (currentCountdownElement) {
      currentCountdownElement.textContent = formatRemainingTime(currentMetrics);
    }

    const currentResetElement = backdropElement.querySelector('#gem-modal-cur-reset');
    if (currentResetElement) {
      currentResetElement.textContent = formatToEnglishDateString(currentMetrics?.resetTime) || '--';
    }

    const hasWeekly =
      weeklyMetrics &&
      typeof weeklyMetrics.percentage === 'number' &&
      !isNaN(weeklyMetrics.percentage);
    const weeklyPercentage = hasWeekly ? Math.round(weeklyMetrics.percentage) : 0;
    const weeklyStatusClass = getQuotaStatusClass(weeklyPercentage);

    const weeklyBadgeElement = backdropElement.querySelector('#gem-modal-week-badge');
    if (weeklyBadgeElement) {
      weeklyBadgeElement.textContent = hasWeekly ? `${weeklyPercentage}%` : '--%';
      weeklyBadgeElement.className = `gem-usage-pct-text ${weeklyStatusClass}`;
    }

    const weeklyFillElement = backdropElement.querySelector('#gem-modal-week-fill');
    if (weeklyFillElement) {
      weeklyFillElement.style.width = `${weeklyPercentage}%`;
      weeklyFillElement.className = `gem-usage-progress-fill ${weeklyStatusClass}`;
    }

    const weekMarkerElement = backdropElement.querySelector('#gem-modal-week-marker');
    if (weekMarkerElement) {
      const elapsedWeekPct = calculateElapsedPercentageWeekly(weeklyMetrics);
      if (elapsedWeekPct !== null) {
        weekMarkerElement.style.left = `${elapsedWeekPct}%`;
        weekMarkerElement.style.display = 'block';
        const pacingText = hasWeekly
          ? weeklyPercentage > elapsedWeekPct
            ? ' • High burn rate'
            : ' • Pacing on track'
          : '';
        weekMarkerElement.title = `Time elapsed: ${elapsedWeekPct}%${pacingText}`;
      } else {
        weekMarkerElement.style.display = 'none';
      }
    }

    const weeklyResetElement = backdropElement.querySelector('#gem-modal-week-reset');
    if (weeklyResetElement) {
      weeklyResetElement.textContent = formatToEnglishDateString(weeklyMetrics?.resetTime) || '--';
    }

    const accountIndicatorElement = backdropElement.querySelector('#gem-modal-acc');
    if (accountIndicatorElement) {
      accountIndicatorElement.textContent = `/u/${activeAccountIndex}`;
    }

    chrome.storage.local.get(
      ['refreshInterval', 'promptCounter', 'promptProgress', 'promptRefreshThreshold', 'customizerSettings'],
      (res) => {
        if (chrome.runtime.lastError) return;
        const intervalVal = res.refreshInterval !== undefined ? parseInt(res.refreshInterval, 10) : 0;
        const threshold =
          res.promptRefreshThreshold !== undefined ? parseInt(res.promptRefreshThreshold, 10) : 3;
        syncModalQuotaSelects(
          isNaN(intervalVal) ? 0 : intervalVal,
          isNaN(threshold) ? 3 : threshold
        );
        refreshModalPromptProgressFromStorage(res);
      }
    );
  }

  // --- Scoped Prompt Completion Observer (Zero streaming CPU overhead) ---
  function evaluatePromptButtonState() {
    if (!isUsageTrackerEnabled) return;
    const scope =
      observedInputContainer && observedInputContainer.isConnected
        ? observedInputContainer
        : document.querySelector('input-container') || document;

    const stopIcon = scope.querySelector(
      'mat-icon[data-mat-icon-name="stop"], mat-icon[fonticon="stop"], button[aria-label*="Stop"], button[aria-label*="Arrêter"]'
    );

    if (stopIcon) {
      if (!isPromptGenerating) {
        promptStartModelInfo = getActiveModelInfoForQuota();
      }
      isPromptGenerating = true;
      return;
    }

    if (isPromptGenerating) {
      const readyIcon = scope.querySelector(
        'mat-icon[data-mat-icon-name="mic"], mat-icon[fonticon="mic"], mat-icon[data-mat-icon-name="arrow_upward"], mat-icon[fonticon="arrow_upward"], button[aria-label*="Microphone"], button[aria-label*="Micro"], button[aria-label*="Envoyer"], button[aria-label*="Send"]'
      );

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

  function attachPromptObserver() {
    const inputContainer = document.querySelector('input-container');
    if (!inputContainer) return;
    if (observedInputContainer === inputContainer && promptObserver) return;

    if (promptObserver) {
      promptObserver.disconnect();
      promptObserver = null;
    }

    observedInputContainer = inputContainer;
    promptObserver = new MutationObserver(schedulePromptStateEvaluation);
    promptObserver.observe(inputContainer, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-mat-icon-name', 'fonticon', 'aria-label', 'disabled']
    });
  }

  function onPromptSuccessfullyCompleted(modelInfo = null) {
    if (!isUsageTrackerEnabled) return;
    const resolvedModelInfo = modelInfo || getActiveModelInfoForQuota();
    chrome.runtime.sendMessage(
      {
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: getActiveAccountIndex(),
        modelInfo: resolvedModelInfo
      },
      (res) => {
        if (chrome.runtime.lastError || !res) return;
        const hasOverrides = Object.keys(cachedModelPromptThresholds || {}).length > 0;
        const modelLabel =
          resolvedModelInfo?.sublabel ||
          resolvedModelInfo?.label ||
          resolvedModelInfo?.buttonLabel ||
          res.matchedKey ||
          '';
        updateModalPromptProgress(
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
      'button[aria-label*="barre latérale"], button[aria-label*="sidenav"], .close-sidenav-button, .side-nav-sparkle-button, [data-test-id="side-nav-sparkle-button"]'
    );
    if (sidebarToggleButton) {
      setTimeout(scheduleSyncAndMount, 60);
      setTimeout(scheduleSyncAndMount, 240);
      setTimeout(scheduleSyncAndMount, 440);
    }
  }

  const onWindowResize = debounce(() => {
    synchronizeSidebarWidgetVisibility();
  }, 120);

  function onModalKeyDown(keyboardEvent) {
    if (keyboardEvent.key !== 'Escape') return;
    const backdrop = document.getElementById('gem-usage-modal-backdrop');
    if (backdrop && backdrop.classList.contains('active')) {
      dismissUsageDetailsModal();
    }
  }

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

  function loadPersistedUsageData() {
    activeAccountIndex = getActiveAccountIndex();
    const accountKey = `usage_${activeAccountIndex}`;
    const keys = [
      'promptRefreshThreshold',
      'promptCounter',
      'promptProgress',
      'customizerSettings',
      accountKey
    ];

    chrome.storage.local.get(keys, (storageResult) => {
      if (tornDown || chrome.runtime.lastError || !storageResult) return;

      // Strict per-account lookup: never show /u/0 data under /u/1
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
        checkIfResetRefreshNeeded();
      } else {
        latestUsageData = null;
        renderUsageInterface();
      }

      refreshModalPromptProgressFromStorage(storageResult);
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
    dismissUsageDetailsModal();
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

  function onStorageChanged(changes, areaName) {
    if (areaName !== 'local') return;

    if (changes.customizerSettings) {
      const nextSettings = changes.customizerSettings.newValue;
      cachedModelPromptThresholds = nextSettings?.quota?.modelPromptThresholds || {};
      const nextEnabled = nextSettings?.modules?.usageTrackerEnabled !== false;
      if (nextEnabled !== isUsageTrackerEnabled) {
        isUsageTrackerEnabled = nextEnabled;
        if (!isUsageTrackerEnabled) {
          stopUsageTrackerRuntime();
        } else {
          startUsageTrackerRuntime();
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
      changes.promptRefreshThreshold ||
      changes.customizerSettings
    ) {
      chrome.storage.local.get(
        [
          'refreshInterval',
          'promptCounter',
          'promptProgress',
          'promptRefreshThreshold',
          'customizerSettings'
        ],
        (res) => {
          if (tornDown || chrome.runtime.lastError) return;
          const intervalVal =
            res.refreshInterval !== undefined ? parseInt(res.refreshInterval, 10) : 0;
          const threshold =
            res.promptRefreshThreshold !== undefined
              ? parseInt(res.promptRefreshThreshold, 10)
              : 3;
          syncModalQuotaSelects(
            isNaN(intervalVal) ? 0 : intervalVal,
            isNaN(threshold) ? 3 : threshold
          );
          refreshModalPromptProgressFromStorage(res);
        }
      );
    }
  }

  function onRuntimeMessage(incomingMessage) {
    if (!incomingMessage || !incomingMessage.action) return;

    if (incomingMessage.action === 'SYNC_USAGE_DATA' && incomingMessage.data) {
      const msgAcc =
        incomingMessage.accountIndex !== undefined
          ? String(incomingMessage.accountIndex)
          : incomingMessage.data.accountIndex !== undefined
            ? String(incomingMessage.data.accountIndex)
            : null;
      if (msgAcc !== null && msgAcc !== String(activeAccountIndex)) {
        return;
      }
      latestUsageData = incomingMessage.data;
      isExtractionInProgress = false;
      setSidebarRefreshSpinning(false);
      setModalRefreshSpinning(false);
      renderUsageInterface();
      return;
    }

    if (incomingMessage.action === 'USAGE_REFRESH_STARTED') {
      isExtractionInProgress = true;
      setSidebarRefreshSpinning(true);
      setModalRefreshSpinning(true);
      return;
    }

    if (incomingMessage.action === 'USAGE_REFRESH_ENDED') {
      isExtractionInProgress = false;
      setSidebarRefreshSpinning(false);
      setModalRefreshSpinning(false);
    }
  }

  function onVisibilityChange() {
    if (!document.hidden && isUsageTrackerEnabled && latestUsageData) {
      renderUsageInterface();
      checkIfResetRefreshNeeded();
    }
  }

  chrome.storage.onChanged.addListener(onStorageChanged);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  document.addEventListener('click', onDocumentClick, true);
  document.addEventListener('keydown', onModalKeyDown);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('resize', onWindowResize);
  unsubscribeSpaNav = onSpaNavigate(handleRouteChange, 2500);

  window.__gemContentTeardown = () => {
    tornDown = true;
    stopUsageTrackerRuntime();
    if (promptEvalTimer) clearTimeout(promptEvalTimer);
    if (mountDebounceTimer) clearTimeout(mountDebounceTimer);
    if (resetRefreshTimeoutId) clearTimeout(resetRefreshTimeoutId);
    if (sidebarSpinTimer) clearTimeout(sidebarSpinTimer);
    if (modalSpinTimer) clearTimeout(modalSpinTimer);
    if (sidebarSyncRafId !== null) cancelAnimationFrame(sidebarSyncRafId);
    if (onWindowResize.cancel) onWindowResize.cancel();
    if (unsubscribeSpaNav) unsubscribeSpaNav();
    chrome.storage.onChanged.removeListener(onStorageChanged);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('keydown', onModalKeyDown);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onWindowResize);
  };

  function initializeApplication() {
    activeAccountIndex = getActiveAccountIndex();
    const accountKey = `usage_${activeAccountIndex}`;
    chrome.storage.local.get(
      ['customizerSettings', 'refreshInterval', accountKey],
      (storageResult) => {
        if (tornDown || chrome.runtime.lastError || !storageResult) return;
        isUsageTrackerEnabled =
          storageResult.customizerSettings?.modules?.usageTrackerEnabled !== false;

        if (!isUsageTrackerEnabled) {
          synchronizeSidebarWidgetVisibility();
          return;
        }

        startUsageTrackerRuntime();

        // Avoid spawning a background /usage tab on every new Gemini tab open:
        // Only auto-refresh on boot if account data is missing, > 5h stale, or exceeds configured refreshInterval.
        const savedAccountUsage = storageResult[accountKey] || null;
        const savedTs = savedAccountUsage?.timestamp || 0;
        const ageMs = savedTs ? Date.now() - savedTs : Infinity;
        const refreshIntervalMin = parseInt(storageResult.refreshInterval, 10) || 0;
        const intervalStaleMs =
          refreshIntervalMin > 0 ? refreshIntervalMin * 60 * 1000 : 5 * 3600 * 1000;

        if (!savedAccountUsage || ageMs >= intervalStaleMs) {
          bootRefreshTimerId = setTimeout(() => {
            bootRefreshTimerId = null;
            if (!tornDown && isUsageTrackerEnabled) {
              requestUsageRefresh({ force: false, trigger: 'boot' });
            }
          }, 3000);
        }
      }
    );
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeApplication, { once: true });
  } else {
    initializeApplication();
  }
})();
