(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiPopupQuota) return;

  function initPopupQuota(ctx) {
    const { utils, ensureQuotaSettings, saveSettings, resolveActivePopupAccount } = ctx;

    const accountIndicatorElement = document.getElementById('popup-acc');
    const currentPercentageTagElement = document.getElementById('popup-cur-tag');
    const currentProgressFillElement = document.getElementById('popup-cur-fill');
    const currentCountdownElement = document.getElementById('popup-countdown');
    const currentResetClockElement = document.getElementById('popup-reset-clock');
    const weeklyPercentageTagElement = document.getElementById('popup-week-tag');
    const weeklyProgressFillElement = document.getElementById('popup-week-fill');
    const weeklyResetElement = document.getElementById('popup-week-reset');
    const refreshButtonElement = document.getElementById('popup-refresh-btn');
    const refreshStatusElement = document.getElementById('popup-refresh-status');
    const intervalSelectElement = document.getElementById('popup-interval-select');
    const promptRowElement = document.getElementById('popup-prompt-row');
    const promptLabelElement = document.getElementById('popup-prompt-label');
    const promptSelectElement = document.getElementById('popup-prompt-select');
    const quotaPerModelEnabledEl = document.getElementById('quota-per-model-enabled');
    const quotaOverridesBodyEl = document.getElementById('quota-overrides-body');
    const quotaModelsScanBtn = document.getElementById('quota-models-scan-btn');
    const quotaModelOverridesListEl = document.getElementById('quota-model-overrides-list');

    const formatToEnglishDateString = utils.formatToEnglishDateString;
    const getQuotaStatusClass = utils.getQuotaStatusClass;
    const formatCountdown = utils.formatRemainingTime;
    const calculateElapsedPercentage5h = utils.calculateElapsedPercentage5h;
    const calculateElapsedPercentageWeekly = utils.calculateElapsedPercentageWeekly;
    const normalizeModelKey = utils.normalizeModelKey;

    let cachedUsageMetrics = null;
    let cachedActiveAccount = '0';
    let isPopupRefreshing = false;
    let lastPopupResetRefreshTime = 0;
    let refreshSpinTimeoutId = null;
    let refreshStatusTimerId = null;

    function setRefreshStatus(message = '', isError = false) {
      if (refreshStatusTimerId) {
        clearTimeout(refreshStatusTimerId);
        refreshStatusTimerId = null;
      }
      if (!refreshStatusElement) return;
      const text = String(message || '').trim();
      refreshStatusElement.textContent = text;
      refreshStatusElement.classList.toggle('visible', Boolean(text));
      refreshStatusElement.classList.toggle('is-error', Boolean(text && isError));
      if (text) {
        refreshStatusTimerId = setTimeout(() => {
          refreshStatusTimerId = null;
          refreshStatusElement.textContent = '';
          refreshStatusElement.classList.remove('visible', 'is-error');
        }, 5000);
      }
    }

    function setRefreshSpinning(isSpinning) {
      if (refreshSpinTimeoutId) {
        clearTimeout(refreshSpinTimeoutId);
        refreshSpinTimeoutId = null;
      }
      isPopupRefreshing = isSpinning;
      refreshButtonElement.classList.toggle('spinning', isSpinning);
      if (isSpinning) {
        // Safety fallback in case the background tab fails silently or times out
        refreshSpinTimeoutId = setTimeout(() => {
          refreshSpinTimeoutId = null;
          isPopupRefreshing = false;
          refreshButtonElement.classList.remove('spinning');
          loadLatestUsageData();
        }, 18000);
      }
    }

    function renderQuotaBar({
      metrics,
      pctTagEl,
      fillEl,
      markerId,
      elapsedFn,
      resetEl,
      countdownEl = null
    }) {
      const hasPct = metrics && typeof metrics.percentage === 'number' && !isNaN(metrics.percentage);
      const pct = hasPct ? Math.round(metrics.percentage) : 0;
      const statusClass = getQuotaStatusClass(pct);
      pctTagEl.textContent = hasPct ? `${pct}%` : '--%';
      pctTagEl.className = `pct-tag ${statusClass}`;
      fillEl.style.width = `${pct}%`;
      fillEl.className = `progress-fill ${statusClass}`;
      if (countdownEl) {
        countdownEl.textContent = metrics ? formatCountdown(metrics) : '--';
      }
      resetEl.textContent = metrics ? formatToEnglishDateString(metrics.resetTime) || '--' : '--';

      const marker = document.getElementById(markerId);
      if (marker) {
        const elapsed = metrics ? elapsedFn(metrics) : null;
        if (elapsed !== null) {
          marker.style.left = `${elapsed}%`;
          marker.style.display = 'block';
          const pacingText = hasPct
            ? pct > elapsed
              ? ' • High burn rate'
              : ' • Pacing on track'
            : '';
          marker.title = `Time elapsed: ${elapsed}%${pacingText}`;
        } else {
          marker.style.display = 'none';
        }
      }
    }

    function renderMetrics(usageMetrics, activeAccountIndex) {
      ctx.activeAccountForUrl = activeAccountIndex || '0';
      accountIndicatorElement.textContent = `u/${ctx.activeAccountForUrl}`;
      ctx.modules.models?.updateUrlPreview();

      renderQuotaBar({
        metrics: usageMetrics?.current || null,
        pctTagEl: currentPercentageTagElement,
        fillEl: currentProgressFillElement,
        markerId: 'popup-cur-marker',
        elapsedFn: calculateElapsedPercentage5h,
        resetEl: currentResetClockElement,
        countdownEl: currentCountdownElement
      });

      renderQuotaBar({
        metrics: usageMetrics?.weekly || null,
        pctTagEl: weeklyPercentageTagElement,
        fillEl: weeklyProgressFillElement,
        markerId: 'popup-week-marker',
        elapsedFn: calculateElapsedPercentageWeekly,
        resetEl: weeklyResetElement
      });
    }

    function checkPopupResetRefresh(currentMetrics) {
      if (!currentMetrics || isPopupRefreshing) return;
      const hasUsage = typeof currentMetrics.percentage === 'number' && currentMetrics.percentage > 0;
      if (!hasUsage) return;

      if (formatCountdown(currentMetrics) === 'Ready to reset') {
        const now = Date.now();
        if (now - lastPopupResetRefreshTime < 15000) return;
        lastPopupResetRefreshTime = now;
        setRefreshSpinning(true);
        chrome.runtime.sendMessage(
          {
            action: 'REQUEST_USAGE_REFRESH',
            accountIndex: ctx.activeAccountForUrl,
            force: false,
            isReset: true,
            trigger: 'popup_reset'
          },
          (resp) => {
            if (chrome.runtime.lastError || !resp || !resp.started || resp.mode === 'fetch') {
              setRefreshSpinning(false);
            }
          }
        );
      }
    }

    function loadLatestUsageData({ stopSpinner = false } = {}) {
      if (stopSpinner && isPopupRefreshing) {
        setRefreshSpinning(false);
      }
      resolveActivePopupAccount((activeAccount) => {
        const accountKey = `usage_${activeAccount}`;
        chrome.storage.local.get([accountKey], (accItems) => {
          if (chrome.runtime.lastError) return;
          let metrics = accItems?.[accountKey] || null;
          if (metrics) {
            const timestamp = metrics.timestamp || 0;
            if (Date.now() - timestamp > 5 * 3600 * 1000) {
              metrics = {
                ...metrics,
                current: { percentage: 0, resetTime: '', resetsAtEpochMs: null }
              };
            }
          }
          cachedUsageMetrics = metrics;
          cachedActiveAccount = activeAccount;
          renderMetrics(metrics, activeAccount);
          checkPopupResetRefresh(metrics?.current);
        });
      });
    }

    function renderQuotaModelOverridesUI() {
      const quotaCfg = ensureQuotaSettings();
      const perModelEnabled = Boolean(quotaCfg.perModelOverridesEnabled);
      const overrides = quotaCfg.modelPromptThresholds || {};

      if (quotaPerModelEnabledEl) {
        quotaPerModelEnabledEl.checked = perModelEnabled;
      }
      if (quotaOverridesBodyEl) {
        quotaOverridesBodyEl.style.display = perModelEnabled ? 'block' : 'none';
      }
      if (promptLabelElement) {
        promptLabelElement.textContent = perModelEnabled
          ? 'Fallback (other models):'
          : 'Auto-refresh prompts:';
      }

      const catalogModels = Array.isArray(ctx.discoveredCatalog?.models)
        ? ctx.discoveredCatalog.models
        : [];
      const rows = [];
      const seenKeys = new Set();

      for (const m of catalogModels) {
        const key = normalizeModelKey(m.slug || m.modeId || m.label);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        rows.push({ key, displayName: m.displayName || m.label || key });
      }

      for (const key of Object.keys(overrides)) {
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        rows.push({
          key,
          displayName: ctx.modules.models?.getShortModelDisplayName(key) || key
        });
      }

      const allOverridden =
        perModelEnabled &&
        rows.length > 0 &&
        rows.every((item) => Object.prototype.hasOwnProperty.call(overrides, item.key));
      if (promptRowElement) {
        promptRowElement.classList.toggle('is-muted', allOverridden);
        promptRowElement.title = allOverridden
          ? 'All detected models have custom rules below — this fallback only applies to new/unknown models.'
          : '';
      }

      if (!quotaModelOverridesListEl || !perModelEnabled) return;

      const globalRaw = parseInt(promptSelectElement?.value ?? '3', 10);
      const globalVal = isNaN(globalRaw) ? 3 : globalRaw;
      const defaultLabel = globalVal > 0 ? `Fallback (every ${globalVal})` : 'Fallback (disabled)';

      quotaModelOverridesListEl.textContent = '';

      if (rows.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'quota-override-empty';
        empty.textContent = 'Open a Gemini tab and click Scan to configure per-model frequencies.';
        quotaModelOverridesListEl.appendChild(empty);
        return;
      }

      const presetChoices = [1, 2, 3, 4, 5, 8, 10, 15, 20];

      for (const item of rows) {
        const hasOverride = Object.prototype.hasOwnProperty.call(overrides, item.key);
        const currentVal = hasOverride ? overrides[item.key] : '';

        const row = document.createElement('div');
        row.className = `quota-override-row${hasOverride ? ' is-overridden' : ''}`;

        const nameEl = document.createElement('span');
        nameEl.className = 'quota-override-name';
        nameEl.textContent = item.displayName;
        nameEl.title = `${item.displayName} (${item.key})`;
        row.appendChild(nameEl);

        const selectEl = document.createElement('select');
        selectEl.className = 'compact-select';
        selectEl.setAttribute('aria-label', `Auto-refresh prompts for ${item.displayName}`);

        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = defaultLabel;
        selectEl.appendChild(defOpt);

        const choices = [...presetChoices];
        if (
          hasOverride &&
          typeof currentVal === 'number' &&
          currentVal > 0 &&
          !choices.includes(currentVal)
        ) {
          choices.push(currentVal);
          choices.sort((a, b) => a - b);
        }

        for (const n of choices) {
          const opt = document.createElement('option');
          opt.value = String(n);
          opt.textContent = n === 1 ? 'Every 1 prompt' : `Every ${n} prompts`;
          selectEl.appendChild(opt);
        }

        const disOpt = document.createElement('option');
        disOpt.value = '0';
        disOpt.textContent = 'Disabled';
        selectEl.appendChild(disOpt);

        selectEl.value = hasOverride ? String(currentVal) : '';

        selectEl.addEventListener('change', () => {
          const map = ensureQuotaSettings().modelPromptThresholds;
          if (selectEl.value === '') {
            delete map[item.key];
          } else {
            const parsed = parseInt(selectEl.value, 10);
            if (!isNaN(parsed) && parsed >= 0 && parsed <= 1000) {
              map[item.key] = parsed;
            }
          }
          renderQuotaModelOverridesUI();
          saveSettings(true);
        });

        row.appendChild(selectEl);
        quotaModelOverridesListEl.appendChild(row);
      }
    }

    intervalSelectElement.addEventListener('change', (e) => {
      chrome.runtime.sendMessage(
        { action: 'SET_REFRESH_INTERVAL', minutes: parseInt(e.target.value, 10) },
        () => {
          void chrome.runtime.lastError;
        }
      );
    });

    promptSelectElement.addEventListener('change', (e) => {
      renderQuotaModelOverridesUI();
      chrome.runtime.sendMessage(
        { action: 'SET_PROMPT_THRESHOLD', threshold: parseInt(e.target.value, 10) },
        () => {
          void chrome.runtime.lastError;
        }
      );
    });

    // Honor actual FORCE_REFRESH response instead of stopping spinner blindly after 2.5s
    refreshButtonElement.addEventListener('click', () => {
      setRefreshStatus('');
      setRefreshSpinning(true);
      chrome.runtime.sendMessage(
        { action: 'FORCE_REFRESH', accountIndex: ctx.activeAccountForUrl },
        (resp) => {
          const runtimeErr = chrome.runtime.lastError;
          if (runtimeErr || !resp || !resp.started) {
            setRefreshSpinning(false);
            const errMsg =
              typeof utils.formatUsageRefreshError === 'function'
                ? utils.formatUsageRefreshError(runtimeErr ? 'fetch_error' : resp?.reason)
                : 'Could not refresh Gemini quota.';
            setRefreshStatus(errMsg, true);
            loadLatestUsageData();
          } else if (resp.mode === 'fetch') {
            // Silent fetch completed before callback; always stop spinner even if storage.onChanged raced ahead
            setRefreshSpinning(false);
            setRefreshStatus('');
            loadLatestUsageData();
          }
        }
      );
    });

    quotaPerModelEnabledEl?.addEventListener('change', () => {
      ensureQuotaSettings().perModelOverridesEnabled = Boolean(quotaPerModelEnabledEl.checked);
      renderQuotaModelOverridesUI();
      saveSettings(true);
    });

    quotaModelsScanBtn?.addEventListener('click', () => {
      ctx.modules.models?.scanModelsFromActiveTab(false, quotaModelsScanBtn);
    });

    const api = {
      intervalSelectElement,
      promptSelectElement,
      loadLatestUsageData,
      renderQuotaModelOverridesUI,
      tickCountdown() {
        if (cachedUsageMetrics) {
          renderMetrics(cachedUsageMetrics, cachedActiveAccount);
          checkPopupResetRefresh(cachedUsageMetrics.current);
        }
      },
      onUsageStorageChanged() {
        loadLatestUsageData({ stopSpinner: true });
      }
    };
    ctx.modules.quota = api;
    return api;
  }

  globalRoot.GeminiPopupQuota = {
    initPopupQuota
  };
})();
