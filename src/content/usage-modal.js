(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const MODAL_VERSION = 4;
  if (globalRoot.GeminiUsageModal && globalRoot.GeminiUsageModal.version >= MODAL_VERSION) {
    return;
  }

  function createUsageModalController({
    utils,
    getActiveAccountIndexValue,
    getLatestUsageData,
    getIsExtractionInProgress,
    getCachedModelPromptThresholds,
    setCachedModelPromptThresholds,
    getActiveModelInfoForQuota,
    requestUsageRefresh,
    isTornDown
  }) {
    const {
      getQuotaStatusClass,
      formatToEnglishDateString,
      formatRemainingTime,
      calculateElapsedPercentage5h,
      calculateElapsedPercentageWeekly,
      resolveModelPromptThreshold,
      formatPromptProgressSummary
    } = utils;

    let modalSpinTimer = null;

    function setRefreshSpinning(isSpinning) {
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

    function syncQuotaSelects(refreshInterval, promptRefreshThreshold) {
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

    function updatePromptProgress(progress, effectiveThreshold, options = {}) {
      const progressEl = document.getElementById('gem-modal-prompt-progress');
      const promptEl = document.getElementById('gem-modal-prompt-select');
      const promptLabelEl = document.getElementById('gem-modal-prompt-label');
      const hasOverrides = Boolean(options.hasOverrides);
      const isOverride = Boolean(options.isOverride);
      const modelLabel = options.modelLabel || '';

      if (promptEl) {
        promptEl.disabled = isOverride;
        promptEl.title =
          isOverride && modelLabel
            ? effectiveThreshold > 0
              ? `Overridden by per-model rule for ${modelLabel} (every ${effectiveThreshold} prompt${effectiveThreshold === 1 ? '' : 's'})`
              : `Disabled by per-model rule for ${modelLabel}`
            : '';
      }
      if (promptLabelEl) {
        promptLabelEl.textContent = hasOverrides ? 'Fallback auto-refresh:' : 'Auto-refresh prompts:';
      }

      if (!progressEl) return;
      const summary = formatPromptProgressSummary(progress, effectiveThreshold, hasOverrides);
      progressEl.textContent =
        isOverride && modelLabel ? `${summary} (${modelLabel})` : summary;
      if (isOverride && modelLabel) {
        progressEl.title =
          effectiveThreshold > 0
            ? `Per-model rule for ${modelLabel}: every ${effectiveThreshold} prompt${effectiveThreshold === 1 ? '' : 's'} (weighted cumulative)`
            : `Auto-refresh disabled for ${modelLabel}`;
      } else if (hasOverrides) {
        progressEl.title = 'Weighted cumulative progress across models';
      } else {
        progressEl.title = '';
      }
    }

    function refreshPromptProgressFromStorage(storageResult) {
      if (!storageResult) return;
      const quotaCfg = storageResult.customizerSettings?.quota;
      const overrides =
        quotaCfg !== undefined
          ? quotaCfg?.perModelOverridesEnabled === false
            ? {}
            : quotaCfg?.modelPromptThresholds || {}
          : getCachedModelPromptThresholds() || {};
      setCachedModelPromptThresholds(overrides);
      const rawGlobal =
        storageResult.promptRefreshThreshold !== undefined
          ? parseInt(storageResult.promptRefreshThreshold, 10)
          : 3;
      const globalThreshold = isNaN(rawGlobal) ? 3 : rawGlobal;
      const activeModel = getActiveModelInfoForQuota();
      const resolved = resolveModelPromptThreshold(activeModel, overrides, globalThreshold);
      const hasOverrides = Object.keys(overrides).length > 0;
      const activeAccount = String(getActiveAccountIndexValue() ?? '0');
      const progressByAccount =
        storageResult.promptProgressByAccount &&
        typeof storageResult.promptProgressByAccount === 'object'
          ? storageResult.promptProgressByAccount
          : null;
      const counterByAccount =
        storageResult.promptCounterByAccount &&
        typeof storageResult.promptCounterByAccount === 'object'
          ? storageResult.promptCounterByAccount
          : null;
      const hasProgressMap = Boolean(
        progressByAccount && Object.keys(progressByAccount).length > 0
      );
      let progress = 0;
      if (
        progressByAccount &&
        typeof progressByAccount[activeAccount] === 'number' &&
        Number.isFinite(progressByAccount[activeAccount])
      ) {
        progress = progressByAccount[activeAccount];
      } else if (
        counterByAccount &&
        typeof counterByAccount[activeAccount] === 'number' &&
        counterByAccount[activeAccount] > 0 &&
        globalThreshold > 0
      ) {
        progress = Math.min(0.999999, counterByAccount[activeAccount] / globalThreshold);
      } else if (!hasProgressMap) {
        if (
          typeof storageResult.promptProgress === 'number' &&
          Number.isFinite(storageResult.promptProgress)
        ) {
          progress = storageResult.promptProgress;
        } else if (storageResult.promptCounter > 0 && globalThreshold > 0) {
          progress = Math.min(0.999999, storageResult.promptCounter / globalThreshold);
        }
      }
      const modelLabel =
        activeModel?.sublabel ||
        activeModel?.label ||
        activeModel?.buttonLabel ||
        resolved.matchedKey ||
        '';
      updatePromptProgress(progress, resolved.threshold, {
        hasOverrides,
        isOverride: resolved.isOverride,
        modelLabel
      });
    }

    function teardownIfContextInvalidated(err) {
      if (isTornDown()) return;
      const msg = String(err?.message || err || '');
      if (/Extension context invalidated/i.test(msg)) {
        try {
          window.__gemContentTeardown?.();
        } catch (_) {}
      }
    }

    function safeStorageLocalGet(keys, cb) {
      if (isTornDown()) return false;
      try {
        chrome.storage.local.get(keys, (res) => {
          if (isTornDown()) return;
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

    function safeSendMessage(payload) {
      if (isTornDown()) return false;
      try {
        chrome.runtime.sendMessage(payload);
        return true;
      } catch (err) {
        teardownIfContextInvalidated(err);
        return false;
      }
    }

    function syncFromStorage() {
      safeStorageLocalGet(
        [
          'refreshInterval',
          'promptCounter',
          'promptProgress',
          'promptCounterByAccount',
          'promptProgressByAccount',
          'promptRefreshThreshold',
          'customizerSettings'
        ],
        (res) => {
          const intervalVal =
            res.refreshInterval !== undefined ? parseInt(res.refreshInterval, 10) : 0;
          const threshold =
            res.promptRefreshThreshold !== undefined
              ? parseInt(res.promptRefreshThreshold, 10)
              : 3;
          syncQuotaSelects(
            isNaN(intervalVal) ? 0 : intervalVal,
            isNaN(threshold) ? 3 : threshold
          );
          refreshPromptProgressFromStorage(res);
        }
      );
    }

    function dismiss() {
      document.getElementById('gem-usage-modal-backdrop')?.classList.remove('active');
    }

    function isOpen() {
      const modalBackdrop = document.getElementById('gem-usage-modal-backdrop');
      return Boolean(modalBackdrop && modalBackdrop.classList.contains('active'));
    }

    function ensureCreated() {
      if (document.getElementById('gem-usage-modal-backdrop')) return;

      const modalBackdropElement = document.createElement('div');
      modalBackdropElement.id = 'gem-usage-modal-backdrop';
      modalBackdropElement.setAttribute('data-gem-ext-dialog', 'true');
      modalBackdropElement.innerHTML = `
        <div id="gem-usage-modal" data-gem-ext-dialog="true" role="dialog" aria-modal="true" aria-labelledby="gem-usage-modal-title">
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
              <span id="gem-modal-prompt-label">Auto-refresh prompts:</span>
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
      if (accEl) accEl.textContent = `/u/${getActiveAccountIndexValue()}`;

      modalBackdropElement.addEventListener('click', (event) => {
        if (event.target === modalBackdropElement) dismiss();
      });

      modalBackdropElement.querySelector('#gem-modal-close-btn').addEventListener('click', dismiss);

      modalBackdropElement.querySelector('#gem-modal-refresh-btn').addEventListener('click', () => {
        requestUsageRefresh({ force: true });
      });

      const intervalSelectElement = modalBackdropElement.querySelector('#gem-modal-interval-select');
      const promptSelectElement = modalBackdropElement.querySelector('#gem-modal-prompt-select');

      safeStorageLocalGet(
        [
          'refreshInterval',
          'promptRefreshThreshold',
          'promptCounter',
          'promptProgress',
          'promptCounterByAccount',
          'promptProgressByAccount',
          'customizerSettings'
        ],
        (storageResult) => {
          intervalSelectElement.value =
            storageResult.refreshInterval !== undefined
              ? String(storageResult.refreshInterval)
              : '0';

          const threshold =
            storageResult.promptRefreshThreshold !== undefined
              ? parseInt(storageResult.promptRefreshThreshold, 10)
              : 3;
          const quotaCfg = storageResult.customizerSettings?.quota || {};
          setCachedModelPromptThresholds(
            quotaCfg.perModelOverridesEnabled === false ? {} : quotaCfg.modelPromptThresholds || {}
          );
          promptSelectElement.value = String(threshold);
          refreshPromptProgressFromStorage(storageResult);
        }
      );

      intervalSelectElement.addEventListener('change', (changeEvent) => {
        safeSendMessage({
          action: 'SET_REFRESH_INTERVAL',
          minutes: parseInt(changeEvent.target.value, 10)
        });
      });

      promptSelectElement.addEventListener('change', (changeEvent) => {
        const thresholdVal = parseInt(changeEvent.target.value, 10);
        safeSendMessage({
          action: 'SET_PROMPT_THRESHOLD',
          threshold: thresholdVal
        });
        safeStorageLocalGet(
          [
            'promptCounter',
            'promptProgress',
            'promptCounterByAccount',
            'promptProgressByAccount',
            'customizerSettings'
          ],
          (res) => {
            refreshPromptProgressFromStorage({
              ...res,
              promptRefreshThreshold: thresholdVal
            });
          }
        );
      });

      document.body.appendChild(modalBackdropElement);
    }

    function updateDataFields() {
      const backdropElement = document.getElementById('gem-usage-modal-backdrop');
      if (!backdropElement) return;

      const latestUsageData = getLatestUsageData();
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
        currentResetElement.textContent =
          formatToEnglishDateString(currentMetrics?.resetTime) || '--';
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
        weeklyResetElement.textContent =
          formatToEnglishDateString(weeklyMetrics?.resetTime) || '--';
      }

      const accountIndicatorElement = backdropElement.querySelector('#gem-modal-acc');
      if (accountIndicatorElement) {
        accountIndicatorElement.textContent = `/u/${getActiveAccountIndexValue()}`;
      }
    }

    function open() {
      ensureCreated();
      updateDataFields();
      syncFromStorage();
      if (getIsExtractionInProgress()) {
        setRefreshSpinning(true);
      }
      document.getElementById('gem-usage-modal-backdrop')?.classList.add('active');
    }

    function onKeyDown(keyboardEvent) {
      if (keyboardEvent.key !== 'Escape') return;
      if (isOpen()) {
        keyboardEvent.stopPropagation();
        dismiss();
      }
    }

    function teardown() {
      dismiss();
      if (modalSpinTimer) {
        clearTimeout(modalSpinTimer);
        modalSpinTimer = null;
      }
      document.getElementById('gem-usage-modal-backdrop')?.remove();
    }

    return {
      ensureCreated,
      open,
      dismiss,
      isOpen,
      setRefreshSpinning,
      syncQuotaSelects,
      updatePromptProgress,
      refreshPromptProgressFromStorage,
      syncFromStorage,
      updateDataFields,
      onKeyDown,
      teardown
    };
  }

  globalRoot.GeminiUsageModal = {
    version: MODAL_VERSION,
    createUsageModalController
  };
})();
