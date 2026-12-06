document.addEventListener('DOMContentLoaded', () => {
  const utils = window.GeminiCustomizerUtils;

  const modeBadge = document.getElementById('lab-mode-badge');
  const accBadge = document.getElementById('lab-acc-badge');
  const prodWarning = document.getElementById('lab-prod-warning');
  const simEnabledToggle = document.getElementById('sim-enabled-toggle');

  const liveUpdatedAt = document.getElementById('live-updated-at');
  const live5hPct = document.getElementById('live-5h-pct');
  const live5hFill = document.getElementById('live-5h-fill');
  const live5hCountdown = document.getElementById('live-5h-countdown');
  const live5hClock = document.getElementById('live-5h-clock');
  const liveWeekPct = document.getElementById('live-week-pct');
  const liveWeekFill = document.getElementById('live-week-fill');
  const liveWeekReset = document.getElementById('live-week-reset');

  const sim5hInput = document.getElementById('sim-5h-pct');
  const simWeekInput = document.getElementById('sim-week-pct');
  const simResetOffsetSelect = document.getElementById('sim-reset-offset');
  const simIncrementSelect = document.getElementById('sim-increment');
  const simStaleInput = document.getElementById('sim-stale-count');
  const simLatencyInput = document.getElementById('sim-latency');

  const simApplyBtn = document.getElementById('sim-apply-btn');
  const simRefreshNormalBtn = document.getElementById('sim-refresh-normal-btn');
  const simRefreshForceBtn = document.getElementById('sim-refresh-force-btn');

  const simModelSelect = document.getElementById('sim-model-select');
  const simModelCustom = document.getElementById('sim-model-custom');
  const simPrompt1Btn = document.getElementById('sim-prompt-1-btn');
  const simModelRuleInfo = document.getElementById('sim-model-rule-info');
  const promptProgressBadge = document.getElementById('prompt-progress-badge');

  const statRealCount = document.getElementById('stat-real-count');
  const statSimCount = document.getElementById('stat-sim-count');
  const statBlockedCount = document.getElementById('stat-blocked-count');
  const statCooldownStatus = document.getElementById('stat-cooldown-status');
  const statTriggersList = document.getElementById('stat-triggers-list');
  const statReasonsList = document.getElementById('stat-reasons-list');
  const eventLogEl = document.getElementById('lab-event-log');

  const clearCooldownBtn = document.getElementById('lab-clear-cooldown-btn');
  const resetProgressBtn = document.getElementById('lab-reset-progress-btn');
  const resetStatsBtn = document.getElementById('lab-reset-stats-btn');
  const refreshStateBtn = document.getElementById('lab-refresh-state-btn');

  let currentState = null;

  function sendLabMessage(payload) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false });
      });
    });
  }

  function formatTimeHMS(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  }

  function formatLiveCountdownWithSeconds(currentMetrics) {
    if (!currentMetrics) return '--';
    const epochMs = utils.calculateResetEpochMs(currentMetrics);
    if (!epochMs) return utils.formatRemainingTime(currentMetrics);
    const diffMs = epochMs - Date.now();
    if (diffMs <= 0) {
      return typeof currentMetrics.percentage === 'number' && currentMetrics.percentage <= 0
        ? '--'
        : 'Ready to reset (0s)';
    }
    const totalSec = Math.ceil(diffMs / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    if (h > 0) return `${h}h ${m}m ${String(s).padStart(2, '0')}s remaining`;
    if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s remaining`;
    return `${s}s remaining`;
  }

  function updateLiveTickingDisplays() {
    if (!currentState || !currentState.ok) return;
    const cur = currentState.usage?.current || null;
    live5hCountdown.textContent = cur ? formatLiveCountdownWithSeconds(cur) : '--';

    const now = Date.now();
    const lockLeftSec = Math.max(0, Math.ceil(((currentState.session?.extractionLockUntil || 0) - now) / 1000));
    const lastTs = Math.max(currentState.session?.lastExtractionTimestamp || 0, currentState.lastUpdated || 0);
    const coolLeftSec = Math.max(0, Math.ceil((lastTs + 60000 - now) / 1000));
    if (lockLeftSec > 0) {
      statCooldownStatus.textContent = `Locked (${lockLeftSec}s)`;
    } else if (coolLeftSec > 0) {
      statCooldownStatus.textContent = `Cooldown (${coolLeftSec}s)`;
    } else {
      statCooldownStatus.textContent = 'Ready';
    }
  }

  function renderTagList(container, mapObj) {
    container.textContent = '';
    const entries = Object.entries(mapObj || {});
    if (entries.length === 0) {
      const span = document.createElement('span');
      span.className = 'stat-tag-empty';
      span.textContent = 'None yet';
      container.appendChild(span);
      return;
    }
    entries
      .sort((a, b) => b[1] - a[1])
      .forEach(([k, v]) => {
        const tag = document.createElement('span');
        tag.className = 'stat-tag';
        tag.textContent = `${k}: ${v}`;
        container.appendChild(tag);
      });
  }

  function getSelectedSimulatedModelInfo() {
    if (!simModelSelect) return null;
    const val = simModelSelect.value;
    if (val === '__custom__') {
      const raw = (simModelCustom.value || '').trim();
      return raw ? { modelSlug: utils.normalizeModelKey(raw), label: raw, buttonLabel: raw } : null;
    }
    if (!val) return null;
    const found = (currentState?.discoveredModels || []).find(
      (m) => (m.slug || m.modeId) === val
    );
    if (found) {
      return {
        modelSlug: found.slug || '',
        modelModeId: found.modeId || '',
        label: found.label || '',
        sublabel: found.sublabel || '',
        buttonLabel: found.displayName || found.label || ''
      };
    }
    return { modelSlug: val, label: val, buttonLabel: val };
  }

  function renderPromptRulePreview() {
    if (!currentState) return;
    const modelInfo = getSelectedSimulatedModelInfo();
    const resolved = utils.resolveModelPromptThreshold(
      modelInfo,
      currentState.modelPromptThresholds || {},
      currentState.promptRefreshThreshold
    );
    const hasOverrides = Object.keys(currentState.modelPromptThresholds || {}).length > 0;
    const progress = currentState.promptProgress || 0;
    promptProgressBadge.textContent = utils.formatPromptProgressSummary(
      progress,
      resolved.threshold,
      hasOverrides
    );

    if (resolved.threshold <= 0) {
      simModelRuleInfo.textContent = resolved.isOverride
        ? `Override (${resolved.matchedKey}): auto-refresh disabled`
        : 'Global default: auto-refresh disabled';
    } else if (resolved.isOverride) {
      const weightPct = Math.round((100 / resolved.threshold) * 10) / 10;
      simModelRuleInfo.textContent = `Override (${resolved.matchedKey}): every ${resolved.threshold} prompts (+${weightPct}% per prompt)`;
    } else {
      const weightPct = Math.round((100 / resolved.threshold) * 10) / 10;
      simModelRuleInfo.textContent = `Global default: every ${resolved.threshold} prompts (+${weightPct}% per prompt)`;
    }
  }

  function renderState(state) {
    currentState = state;
    if (!state || !state.ok) {
      prodWarning.style.display = 'block';
      return;
    }
    prodWarning.style.display = 'none';

    const isSim = Boolean(state.sim?.enabled);
    modeBadge.textContent = isSim ? 'SIMULATION (DRY-RUN)' : 'LIVE (GOOGLE)';
    modeBadge.className = `mode-badge ${isSim ? 'is-sim' : 'is-live'}`;
    accBadge.textContent = `u/${state.activeAccount || '0'}`;
    simEnabledToggle.checked = isSim;

    // Live quota snapshot
    const usage = state.usage;
    liveUpdatedAt.textContent = usage?.timestamp ? `Updated: ${formatTimeHMS(usage.timestamp)}` : 'Updated: --';

    const cur = usage?.current || null;
    const hasCur = cur && typeof cur.percentage === 'number' && !isNaN(cur.percentage);
    const curPct = hasCur ? Math.round(cur.percentage) : 0;
    const curCls = utils.getQuotaStatusClass(curPct);
    live5hPct.textContent = hasCur ? `${curPct}%` : '--%';
    live5hFill.style.width = `${curPct}%`;
    live5hFill.className = `fill ${curCls}`;
    live5hCountdown.textContent = cur ? formatLiveCountdownWithSeconds(cur) : '--';
    live5hClock.textContent = cur?.resetTime ? `Resets at ${cur.resetTime}` : '--';

    const wk = usage?.weekly || null;
    const hasWk = wk && typeof wk.percentage === 'number' && !isNaN(wk.percentage);
    const wkPct = hasWk ? Math.round(wk.percentage) : 0;
    const wkCls = utils.getQuotaStatusClass(wkPct);
    liveWeekPct.textContent = hasWk ? `${wkPct}%` : '--%';
    liveWeekFill.style.width = `${wkPct}%`;
    liveWeekFill.className = `fill ${wkCls}`;
    liveWeekReset.textContent = wk?.resetTime ? `Resets on ${wk.resetTime}` : '--';

    // Sync simulator controls (without clobbering active focus)
    if (state.sim) {
      if (document.activeElement !== simIncrementSelect && state.sim.incrementPerRefresh !== undefined) {
        simIncrementSelect.value = String(state.sim.incrementPerRefresh);
      }
      if (document.activeElement !== simStaleInput && state.sim.staleResetRemaining !== undefined) {
        simStaleInput.value = String(state.sim.staleResetRemaining);
      }
      if (document.activeElement !== simLatencyInput && state.sim.latencyMs !== undefined) {
        simLatencyInput.value = String(state.sim.latencyMs);
      }
    }

    // Model selector for prompt simulator
    const prevModelVal = simModelSelect.value;
    simModelSelect.textContent = '';
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = 'Default / Unknown model';
    simModelSelect.appendChild(defaultOpt);

    const added = new Set();
    (state.discoveredModels || []).forEach((m) => {
      const key = m.slug || m.modeId;
      if (!key || added.has(key)) return;
      added.add(key);
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = m.displayName || m.label || key;
      simModelSelect.appendChild(opt);
    });
    Object.keys(state.modelPromptThresholds || {}).forEach((key) => {
      if (added.has(key)) return;
      added.add(key);
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = `${key} (override)`;
      simModelSelect.appendChild(opt);
    });
    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = 'Custom model…';
    simModelSelect.appendChild(customOpt);

    if (prevModelVal && Array.from(simModelSelect.options).some((o) => o.value === prevModelVal)) {
      simModelSelect.value = prevModelVal;
    }
    simModelCustom.style.display = simModelSelect.value === '__custom__' ? 'block' : 'none';
    renderPromptRulePreview();

    // Stats
    const stats = state.stats || {};
    statRealCount.textContent = String(stats.realRequests || 0);
    statSimCount.textContent = String(stats.simulatedRequests || 0);
    statBlockedCount.textContent = String(stats.blockedCount || 0);

    const now = Date.now();
    const lockLeftSec = Math.max(0, Math.ceil(((state.session?.extractionLockUntil || 0) - now) / 1000));
    const lastTs = Math.max(state.session?.lastExtractionTimestamp || 0, state.lastUpdated || 0);
    const coolLeftSec = Math.max(0, Math.ceil((lastTs + 60000 - now) / 1000));
    if (lockLeftSec > 0) {
      statCooldownStatus.textContent = `Locked (${lockLeftSec}s)`;
    } else if (coolLeftSec > 0) {
      statCooldownStatus.textContent = `Cooldown (${coolLeftSec}s)`;
    } else {
      statCooldownStatus.textContent = 'Ready';
    }

    renderTagList(statTriggersList, stats.byTrigger);
    renderTagList(statReasonsList, stats.byReason);

    // Event log
    eventLogEl.textContent = '';
    const events = Array.isArray(stats.events) ? stats.events : [];
    if (events.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'stat-tag-empty';
      empty.textContent = 'No extraction events recorded yet.';
      eventLogEl.appendChild(empty);
    } else {
      events.forEach((ev) => {
        const row = document.createElement('div');
        row.className = 'event-row';

        const timeEl = document.createElement('span');
        timeEl.className = 'event-time';
        timeEl.textContent = formatTimeHMS(ev.ts);
        row.appendChild(timeEl);

        const pill = document.createElement('span');
        const isStarted = ev.outcome === 'started';
        pill.className = `event-pill ${isStarted ? (ev.simulated ? 'is-sim' : 'is-real') : 'is-blocked'}`;
        pill.textContent = isStarted ? (ev.simulated ? 'SIM' : 'REAL') : 'BLOCK';
        row.appendChild(pill);

        const trig = document.createElement('span');
        trig.className = 'event-trigger';
        trig.textContent = ev.trigger || 'unknown';
        row.appendChild(trig);

        const detail = document.createElement('span');
        detail.className = 'event-detail';
        detail.textContent = ev.reason || ev.note || `u/${ev.accountIndex || '0'}`;
        row.appendChild(detail);

        eventLogEl.appendChild(row);
      });
    }
  }

  async function refreshState() {
    const resp = await sendLabMessage({ action: 'DEV_QUOTA_LAB_GET_STATE' });
    renderState(resp);
  }

  simEnabledToggle.addEventListener('change', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: {
        enabled: simEnabledToggle.checked,
        incrementPerRefresh: parseInt(simIncrementSelect.value, 10) || 0,
        staleResetRemaining: parseInt(simStaleInput.value, 10) || 0,
        latencyMs: parseInt(simLatencyInput.value, 10) || 200
      }
    });
    await refreshState();
  });

  function computeResetEpochFromSelect() {
    const val = simResetOffsetSelect.value;
    if (val === 'none') return null;
    const sec = parseInt(val, 10);
    if (isNaN(sec)) return null;
    return Date.now() + sec * 1000;
  }

  simApplyBtn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: {
        incrementPerRefresh: parseInt(simIncrementSelect.value, 10) || 0,
        staleResetRemaining: parseInt(simStaleInput.value, 10) || 0,
        latencyMs: parseInt(simLatencyInput.value, 10) || 200
      }
    });
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_PUSH_USAGE',
      payload: {
        currentPct: parseInt(sim5hInput.value, 10) || 0,
        weeklyPct: parseInt(simWeekInput.value, 10) || 0,
        resetAtEpochMs: computeResetEpochFromSelect(),
        staleResetRemaining: parseInt(simStaleInput.value, 10) || 0,
        clearCooldown: true
      }
    });
    await refreshState();
  });

  document.querySelectorAll('[data-scenario]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const now = Date.now();
      const name = btn.getAttribute('data-scenario');
      let payload = null;
      if (name === 'normal') {
        payload = { currentPct: 65, weeklyPct: 24, resetAtEpochMs: now + 2 * 3600 * 1000, staleResetRemaining: 0, clearCooldown: true };
      } else if (name === 'near-reset') {
        payload = { currentPct: 85, weeklyPct: 32, resetAtEpochMs: now + 15 * 1000, staleResetRemaining: 0, clearCooldown: true };
      } else if (name === 'limit-hit') {
        payload = { currentPct: 100, weeklyPct: 48, resetAtEpochMs: now + 20 * 1000, staleResetRemaining: 0, clearCooldown: true };
      } else if (name === 'stale-reset') {
        payload = { currentPct: 100, weeklyPct: 52, resetAtEpochMs: now - 15 * 1000, staleResetRemaining: 2, clearCooldown: true };
      } else if (name === 'expired-now') {
        payload = { currentPct: 92, weeklyPct: 40, resetAtEpochMs: now - 5 * 1000, staleResetRemaining: 0, clearCooldown: true };
      } else if (name === 'fresh-zero') {
        payload = { currentPct: 0, weeklyPct: 18, resetAtEpochMs: null, staleResetRemaining: 0, clearCooldown: true };
      }
      if (!payload) return;
      sim5hInput.value = String(payload.currentPct);
      simWeekInput.value = String(payload.weeklyPct);
      simStaleInput.value = String(payload.staleResetRemaining);
      await sendLabMessage({ action: 'DEV_QUOTA_LAB_PUSH_USAGE', payload });
      await refreshState();
    });
  });

  simRefreshNormalBtn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'REQUEST_USAGE_REFRESH',
      force: false,
      isReset: false,
      trigger: 'lab_normal'
    });
    setTimeout(refreshState, 350);
  });

  simRefreshForceBtn.addEventListener('click', async () => {
    await sendLabMessage({ action: 'FORCE_REFRESH' });
    setTimeout(refreshState, 350);
  });

  simModelSelect.addEventListener('change', () => {
    simModelCustom.style.display = simModelSelect.value === '__custom__' ? 'block' : 'none';
    renderPromptRulePreview();
  });

  simModelCustom.addEventListener('input', renderPromptRulePreview);

  simPrompt1Btn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_SIMULATE_PROMPT',
      modelInfo: getSelectedSimulatedModelInfo()
    });
    setTimeout(refreshState, 260);
  });

  clearCooldownBtn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_RESET_STATS',
      clearCooldown: true
    });
    await refreshState();
  });

  resetProgressBtn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_RESET_STATS',
      resetPromptProgress: true
    });
    await refreshState();
  });

  resetStatsBtn.addEventListener('click', async () => {
    await sendLabMessage({ action: 'DEV_QUOTA_LAB_RESET_STATS' });
    await refreshState();
  });

  refreshStateBtn.addEventListener('click', refreshState);

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (
      changes.gem_dev_quota_stats ||
      changes.gem_dev_quota_sim ||
      changes.promptProgress ||
      changes.promptCounter ||
      changes.customizerSettings ||
      Object.keys(changes).some((k) => k.startsWith('usage_'))
    ) {
      refreshState();
    }
  });

  refreshState();
  setInterval(updateLiveTickingDisplays, 1000);
  setInterval(refreshState, 3000);
});
