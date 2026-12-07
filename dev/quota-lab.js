document.addEventListener('DOMContentLoaded', () => {
  const utils = window.GeminiCustomizerUtils;

  const modeBadge = document.getElementById('lab-mode-badge');
  const accBadge = document.getElementById('lab-acc-badge');
  const prodWarning = document.getElementById('lab-prod-warning');
  const simEnabledToggle = document.getElementById('sim-enabled-toggle');
  const syncBadge = document.getElementById('lab-sync-badge');

  // Gemini UI (Extension Cache) display
  const liveUpdatedAt = document.getElementById('live-updated-at');
  const live5hPct = document.getElementById('live-5h-pct');
  const live5hFill = document.getElementById('live-5h-fill');
  const live5hCountdown = document.getElementById('live-5h-countdown');
  const live5hClock = document.getElementById('live-5h-clock');
  const liveWeekPct = document.getElementById('live-week-pct');
  const liveWeekFill = document.getElementById('live-week-fill');
  const liveWeekReset = document.getElementById('live-week-reset');

  // Mock Google /usage Server display
  const mockServerPanel = document.getElementById('mock-server-panel');
  const mockServerMeta = document.getElementById('mock-server-meta');
  const mock5hPct = document.getElementById('mock-5h-pct');
  const mock5hFill = document.getElementById('mock-5h-fill');
  const mock5hCountdown = document.getElementById('mock-5h-countdown');
  const mock5hClock = document.getElementById('mock-5h-clock');
  const mockWeekPct = document.getElementById('mock-week-pct');
  const mockWeekFill = document.getElementById('mock-week-fill');
  const mockWeekReset = document.getElementById('mock-week-reset');

  // Mock Server parameter controls
  const sim5hInput = document.getElementById('sim-5h-pct');
  const simWeekInput = document.getElementById('sim-week-pct');
  const simResetOffsetSelect = document.getElementById('sim-reset-offset');
  const simIncrementPromptSelect = document.getElementById('sim-increment-prompt');
  const simStaleInput = document.getElementById('sim-stale-count');
  const simLatencyInput = document.getElementById('sim-latency');
  const simResponseModeSelect = document.getElementById('sim-response-mode');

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
  let formInitialized = false;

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

  function formatClockHHMM(epochMs) {
    if (utils && typeof utils.formatClockHHMM === 'function') {
      return utils.formatClockHHMM(epochMs);
    }
    if (!epochMs || !Number.isFinite(epochMs)) return '';
    const d = new Date(epochMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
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
    if (h > 0) return `${h}h ${m}m ${String(s).padStart(2, '0')}s left`;
    if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s left`;
    return `${s}s left`;
  }

  function buildMockCurrentMetrics(sim) {
    if (!sim) return null;
    const epochMs =
      typeof sim.resetAtEpochMs === 'number' && Number.isFinite(sim.resetAtEpochMs)
        ? sim.resetAtEpochMs
        : null;
    return {
      percentage: typeof sim.currentPct === 'number' ? sim.currentPct : 0,
      resetTime: epochMs ? formatClockHHMM(epochMs) : '',
      resetsAtEpochMs: epochMs
    };
  }

  function updateLiveTickingDisplays() {
    if (!currentState || !currentState.ok) return;
    const cur = currentState.usage?.current || null;
    live5hCountdown.textContent = cur ? formatLiveCountdownWithSeconds(cur) : '--';

    const mockCur = buildMockCurrentMetrics(currentState.sim);
    mock5hCountdown.textContent = mockCur ? formatLiveCountdownWithSeconds(mockCur) : '--';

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

    if (typeof currentState.promptProgress === 'number' && currentState.promptProgress >= 0.999) {
      const modelInfo = getSelectedSimulatedModelInfo();
      const resolved = utils.resolveModelPromptThreshold(
        modelInfo,
        currentState.modelPromptThresholds || {},
        currentState.promptRefreshThreshold
      );
      const hasOverrides = Object.keys(currentState.modelPromptThresholds || {}).length > 0;
      const baseSummary = utils.formatPromptProgressSummary(
        currentState.promptProgress,
        resolved.threshold,
        hasOverrides
      );
      promptProgressBadge.textContent =
        coolLeftSec > 0 ? `${baseSummary} · queued (${coolLeftSec}s)` : `${baseSummary} · refreshing…`;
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

    const incPerPrompt = currentState.sim?.enabled
      ? Number(currentState.sim.incrementPerPrompt || 0)
      : 0;
    const serverNote = incPerPrompt > 0 ? ` · Mock server +${incPerPrompt}%/prompt` : '';

    if (resolved.threshold <= 0) {
      simModelRuleInfo.textContent = (resolved.isOverride
        ? `Override (${resolved.matchedKey}): auto-refresh disabled`
        : 'Global default: auto-refresh disabled') + serverNote;
    } else if (resolved.isOverride) {
      const weightPct = Math.round((100 / resolved.threshold) * 10) / 10;
      simModelRuleInfo.textContent = `Override (${resolved.matchedKey}): every ${resolved.threshold} prompts (+${weightPct}% progress)${serverNote}`;
    } else {
      const weightPct = Math.round((100 / resolved.threshold) * 10) / 10;
      simModelRuleInfo.textContent = `Global default: every ${resolved.threshold} prompts (+${weightPct}% progress)${serverNote}`;
    }
  }

  function renderState(state) {
    currentState = state;
    if (!state || !state.ok) {
      prodWarning.style.display = 'block';
      return;
    }
    prodWarning.style.display = 'none';

    const sim = state.sim || {};
    const isSim = Boolean(sim.enabled);
    modeBadge.textContent = isSim ? 'MOCK SERVER ON' : 'LIVE (GOOGLE)';
    modeBadge.className = `mode-badge ${isSim ? 'is-sim' : 'is-live'}`;
    accBadge.textContent = `u/${state.activeAccount || '0'}`;
    simEnabledToggle.checked = isSim;

    // 1. Gemini UI (Extension Cached Quota)
    const usage = state.usage;
    liveUpdatedAt.textContent = usage?.timestamp ? `Fetched: ${formatTimeHMS(usage.timestamp)}` : 'Fetched: --';

    const cur = usage?.current || null;
    const hasCur = cur && typeof cur.percentage === 'number' && !isNaN(cur.percentage);
    const curPct = hasCur ? Math.round(cur.percentage) : 0;
    const curCls = utils.getQuotaStatusClass(curPct);
    live5hPct.textContent = hasCur ? `${curPct}%` : '--%';
    live5hFill.style.width = `${curPct}%`;
    live5hFill.className = `fill ${curCls}`;
    live5hCountdown.textContent = cur ? formatLiveCountdownWithSeconds(cur) : '--';
    live5hClock.textContent = cur?.resetTime ? `At ${cur.resetTime}` : '--';

    const wk = usage?.weekly || null;
    const hasWk = wk && typeof wk.percentage === 'number' && !isNaN(wk.percentage);
    const wkPct = hasWk ? Math.round(wk.percentage) : 0;
    const wkCls = utils.getQuotaStatusClass(wkPct);
    liveWeekPct.textContent = hasWk ? `${wkPct}%` : '--%';
    liveWeekFill.style.width = `${wkPct}%`;
    liveWeekFill.className = `fill ${wkCls}`;
    liveWeekReset.textContent = wk?.resetTime ? `Resets ${wk.resetTime}` : '--';

    // 2. Mock Google /usage Server state
    mockServerPanel.className = `state-panel is-mock ${isSim ? 'is-active' : 'is-inactive'}`;
    const metaParts = [];
    if (!isSim) {
      metaParts.push('Inactive');
    } else {
      const respMode = sim.responseMode || 'ok';
      if (respMode !== 'ok') {
        metaParts.push(respMode.toUpperCase());
      }
      const inc = Number(sim.incrementPerPrompt || 0);
      metaParts.push(inc > 0 ? `+${inc}%/prompt` : 'Static');
      if (sim.staleResetRemaining > 0) {
        metaParts.push(`${sim.staleResetRemaining} stale`);
      }
    }
    mockServerMeta.textContent = metaParts.join(' · ');

    const mockCur = buildMockCurrentMetrics(sim);
    const mCurPct = Math.round(mockCur.percentage || 0);
    const mCurCls = utils.getQuotaStatusClass(mCurPct);
    mock5hPct.textContent = `${mCurPct}%`;
    mock5hFill.style.width = `${mCurPct}%`;
    mock5hFill.className = `fill ${mCurCls}`;
    mock5hCountdown.textContent = formatLiveCountdownWithSeconds(mockCur);
    mock5hClock.textContent = mockCur.resetTime ? `At ${mockCur.resetTime}` : '--';

    const mWkPct = Math.round(Number(sim.weeklyPct ?? 18));
    const mWkCls = utils.getQuotaStatusClass(mWkPct);
    mockWeekPct.textContent = `${mWkPct}%`;
    mockWeekFill.style.width = `${mWkPct}%`;
    mockWeekFill.className = `fill ${mWkCls}`;
    mockWeekReset.textContent = sim.weeklyResetText ? `Resets ${sim.weeklyResetText}` : '--';

    // Sync badge: compare Gemini UI cache vs Mock Server
    if (!isSim) {
      syncBadge.textContent = 'LIVE GOOGLE';
      syncBadge.className = 'sync-pill is-idle';
    } else {
      const uiReset = cur?.resetsAtEpochMs || null;
      const mockReset = mockCur.resetsAtEpochMs || null;
      const resetDiffers =
        (uiReset === null) !== (mockReset === null) ||
        (uiReset !== null && mockReset !== null && Math.abs(uiReset - mockReset) > 2000);
      const isExpiredReady =
        mockReset !== null && mockReset <= Date.now() && Number(sim.staleResetRemaining || 0) === 0;
      const inSync = hasCur && curPct === mCurPct && hasWk && wkPct === mWkPct && !resetDiffers && !isExpiredReady;
      if (inSync) {
        syncBadge.textContent = 'IN SYNC';
        syncBadge.className = 'sync-pill is-synced';
      } else {
        syncBadge.textContent = 'PENDING PULL';
        syncBadge.className = 'sync-pill is-pending';
      }
    }

    // Sync simulator controls on initial load (and keep passive dropdowns aligned without clobbering edits)
    if (state.sim) {
      if (!formInitialized) {
        sim5hInput.value = String(mCurPct);
        simWeekInput.value = String(mWkPct);
        formInitialized = true;
      }
      if (document.activeElement !== simIncrementPromptSelect && state.sim.incrementPerPrompt !== undefined) {
        const valStr = String(state.sim.incrementPerPrompt);
        if (Array.from(simIncrementPromptSelect.options).some((o) => o.value === valStr)) {
          simIncrementPromptSelect.value = valStr;
        }
      }
      if (document.activeElement !== simStaleInput && state.sim.staleResetRemaining !== undefined) {
        simStaleInput.value = String(state.sim.staleResetRemaining);
      }
      if (document.activeElement !== simLatencyInput && state.sim.latencyMs !== undefined) {
        simLatencyInput.value = String(state.sim.latencyMs);
      }
      if (
        simResponseModeSelect &&
        document.activeElement !== simResponseModeSelect &&
        state.sim.responseMode
      ) {
        simResponseModeSelect.value = state.sim.responseMode;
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

    if (typeof currentState.promptProgress === 'number' && currentState.promptProgress >= 0.999) {
      const modelInfo = getSelectedSimulatedModelInfo();
      const resolved = utils.resolveModelPromptThreshold(
        modelInfo,
        currentState.modelPromptThresholds || {},
        currentState.promptRefreshThreshold
      );
      const hasOverrides = Object.keys(currentState.modelPromptThresholds || {}).length > 0;
      const baseSummary = utils.formatPromptProgressSummary(
        currentState.promptProgress,
        resolved.threshold,
        hasOverrides
      );
      promptProgressBadge.textContent =
        coolLeftSec > 0 ? `${baseSummary} · queued (${coolLeftSec}s)` : `${baseSummary} · refreshing…`;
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

  function computeResetEpochFromSelect() {
    const val = simResetOffsetSelect.value;
    if (val === 'none') return null;
    const sec = parseInt(val, 10);
    if (isNaN(sec)) return null;
    return Date.now() + sec * 1000;
  }

  simEnabledToggle.addEventListener('change', async () => {
    const simPatch = {
      enabled: simEnabledToggle.checked,
      incrementPerPrompt: parseInt(simIncrementPromptSelect.value, 10) || 0,
      incrementPerRefresh: 0,
      staleResetRemaining: parseInt(simStaleInput.value, 10) || 0,
      latencyMs: parseInt(simLatencyInput.value, 10) || 0,
      responseMode: simResponseModeSelect ? simResponseModeSelect.value : 'ok'
    };
    await sendLabMessage({ action: 'DEV_QUOTA_LAB_SET_SIM', sim: simPatch });
    await refreshState();
  });

  // Persist per-prompt increment & latency immediately when changed
  simIncrementPromptSelect.addEventListener('change', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: {
        incrementPerPrompt: parseInt(simIncrementPromptSelect.value, 10) || 0,
        incrementPerRefresh: 0
      }
    });
    await refreshState();
  });

  simLatencyInput.addEventListener('change', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: {
        latencyMs: parseInt(simLatencyInput.value, 10) || 0
      }
    });
    await refreshState();
  });

  if (simResponseModeSelect) {
    simResponseModeSelect.addEventListener('change', async () => {
      await sendLabMessage({
        action: 'DEV_QUOTA_LAB_SET_SIM',
        sim: {
          responseMode: simResponseModeSelect.value
        }
      });
      await refreshState();
    });
  }

  // Stages custom Mock /usage Server values — NEVER injects into Gemini UI
  simApplyBtn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: {
        enabled: true,
        currentPct: parseInt(sim5hInput.value, 10) || 0,
        weeklyPct: parseInt(simWeekInput.value, 10) || 0,
        resetAtEpochMs: computeResetEpochFromSelect(),
        incrementPerPrompt: parseInt(simIncrementPromptSelect.value, 10) || 0,
        incrementPerRefresh: 0,
        staleResetRemaining: parseInt(simStaleInput.value, 10) || 0,
        latencyMs: parseInt(simLatencyInput.value, 10) || 0,
        responseMode: simResponseModeSelect ? simResponseModeSelect.value : 'ok',
        clearCooldown: true
      }
    });
    await refreshState();
  });

  // 1-Click Mock Server Scenarios — NEVER injects into Gemini UI
  document.querySelectorAll('[data-scenario]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const now = Date.now();
      const name = btn.getAttribute('data-scenario');
      let sim = null;
      let offsetVal = '7200';
      if (name === 'normal') {
        sim = { currentPct: 65, weeklyPct: 24, resetAtEpochMs: now + 2 * 3600 * 1000, staleResetRemaining: 0 };
        offsetVal = '7200';
      } else if (name === 'near-reset') {
        sim = { currentPct: 85, weeklyPct: 32, resetAtEpochMs: now + 25 * 1000, staleResetRemaining: 0 };
        offsetVal = '25';
      } else if (name === 'limit-hit') {
        sim = { currentPct: 100, weeklyPct: 48, resetAtEpochMs: now + 25 * 1000, staleResetRemaining: 0 };
        offsetVal = '25';
      } else if (name === 'stale-reset') {
        sim = { currentPct: 100, weeklyPct: 52, resetAtEpochMs: now - 15 * 1000, staleResetRemaining: 2 };
        offsetVal = '-30';
      } else if (name === 'expired-now') {
        sim = { currentPct: 92, weeklyPct: 40, resetAtEpochMs: now - 5 * 1000, staleResetRemaining: 0 };
        offsetVal = '-30';
      } else if (name === 'fresh-zero') {
        sim = { currentPct: 0, weeklyPct: 18, resetAtEpochMs: null, staleResetRemaining: 0 };
        offsetVal = 'none';
      }
      if (!sim) return;

      sim5hInput.value = String(sim.currentPct);
      simWeekInput.value = String(sim.weeklyPct);
      simStaleInput.value = String(sim.staleResetRemaining);
      simResetOffsetSelect.value = offsetVal;

      await sendLabMessage({
        action: 'DEV_QUOTA_LAB_SET_SIM',
        sim: {
          ...sim,
          enabled: true,
          incrementPerPrompt: parseInt(simIncrementPromptSelect.value, 10) || 0,
          incrementPerRefresh: 0,
          latencyMs: parseInt(simLatencyInput.value, 10) || 0,
          responseMode: 'ok',
          clearCooldown: true
        }
      });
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
    const waitMs = Math.max(350, (currentState?.sim?.latencyMs || 200) + 150);
    setTimeout(refreshState, waitMs);
  });

  simRefreshForceBtn.addEventListener('click', async () => {
    await sendLabMessage({ action: 'FORCE_REFRESH' });
    const waitMs = Math.max(350, (currentState?.sim?.latencyMs || 200) + 150);
    setTimeout(refreshState, waitMs);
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
    const waitMs = Math.max(260, (currentState?.sim?.latencyMs || 200) + 120);
    setTimeout(refreshState, waitMs);
  });

  clearCooldownBtn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_RESET_STATS',
      resetStats: false,
      clearCooldown: true
    });
    await refreshState();
  });

  resetProgressBtn.addEventListener('click', async () => {
    await sendLabMessage({
      action: 'DEV_QUOTA_LAB_RESET_STATS',
      resetStats: false,
      resetPromptProgress: true
    });
    await refreshState();
  });

  resetStatsBtn.addEventListener('click', async () => {
    await sendLabMessage({ action: 'DEV_QUOTA_LAB_RESET_STATS', resetStats: true });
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
