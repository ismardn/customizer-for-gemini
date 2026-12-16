(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const bg = globalRoot.GeminiBgHelpers;
  if (!bg) return;

  const {
    getLocalStorage,
    setLocalStorage,
    getSessionState,
    setSessionState,
    resolveTargetAccountIndex
  } = bg;

  const DEV_QUOTA_STATS_KEY = 'gem_dev_quota_stats';
  const DEV_QUOTA_SIM_KEY = 'gem_dev_quota_sim';
  const DEV_FLAG_PATH = 'dev/dev-mode.local.json';
  const MAX_DEV_QUOTA_EVENTS = 40;

  let devStatsQueue = Promise.resolve();
  let devFlagPromise = null;

  function isDevModeEnabled() {
    if (devFlagPromise) return devFlagPromise;
    devFlagPromise = (async () => {
      try {
        if (typeof fetch !== 'function' || !chrome.runtime?.getURL) {
          return false;
        }
        const res = await fetch(chrome.runtime.getURL(DEV_FLAG_PATH), { cache: 'no-store' });
        if (!res || !res.ok) return false;
        const data = await res.json();
        return Boolean(data && data.enabled === true);
      } catch (_) {
        return false;
      }
    })();
    return devFlagPromise;
  }

  function createEmptyDevQuotaStats() {
    return {
      startedAt: Date.now(),
      realRequests: 0,
      simulatedRequests: 0,
      blockedCount: 0,
      byTrigger: {},
      byReason: {},
      events: []
    };
  }

  const VALID_RESPONSE_MODES = new Set(['ok', 'http_503', 'auth_redirect', 'parse_error']);

  function createDefaultSimConfig() {
    return {
      enabled: false,
      currentPct: 45,
      weeklyPct: 18,
      incrementPerPrompt: 10,
      incrementPerRefresh: 0,
      resetAtEpochMs: null,
      weeklyResetAtEpochMs: null,
      staleResetRemaining: 0,
      latencyMs: 200,
      responseMode: 'ok',
      weeklyResetText: 'Monday at 09:00'
    };
  }

  const FIVE_HOURS_MS = 5 * 3600 * 1000;

  function advanceAnchored5hWindow(prevResetMs, now) {
    if (typeof prevResetMs !== 'number' || !Number.isFinite(prevResetMs)) {
      return now + FIVE_HOURS_MS;
    }
    let next = prevResetMs;
    while (next <= now) {
      next += FIVE_HOURS_MS;
    }
    return next;
  }

  function resolveWeeklyResetEpochMs(sim, now) {
    if (
      typeof sim?.weeklyResetAtEpochMs === 'number' &&
      Number.isFinite(sim.weeklyResetAtEpochMs) &&
      sim.weeklyResetAtEpochMs > now
    ) {
      return sim.weeklyResetAtEpochMs;
    }
    // Deterministic next Monday at 09:00 local time (mirrors Google's 7-day rolling window)
    const d = new Date(now);
    const daysUntilMon = (8 - d.getDay()) % 7 || 7;
    d.setDate(d.getDate() + daysUntilMon);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  }

  function buildSimulatedUsageHtml({
    currentPct = 0,
    resetAtEpochMs = null,
    weeklyPct = 18,
    weeklyResetAtEpochMs = null
  }) {
    const fiveHourlyPool = {
      poolType: 'GXU_FIVE_HOURLY',
      remainingCredits: String(Math.max(0, Math.round((100 - currentPct) * 24)))
    };
    // Mirror Google proto3 JSON behavior: 0% omits percentageUsed; no active window omits gxu
    if (currentPct > 0) {
      fiveHourlyPool.percentageUsed = Math.round((currentPct / 100) * 10000) / 10000;
    }
    if (typeof resetAtEpochMs === 'number' && Number.isFinite(resetAtEpochMs)) {
      fiveHourlyPool.gxu = { windowRefreshesAt: new Date(resetAtEpochMs).toISOString() };
    }

    const weeklyPool = {
      poolType: 'GXU_WEEKLY',
      remainingCredits: String(Math.max(0, Math.round((100 - weeklyPct) * 480)))
    };
    if (weeklyPct > 0) {
      weeklyPool.percentageUsed = Math.round((weeklyPct / 100) * 10000) / 10000;
    }
    if (typeof weeklyResetAtEpochMs === 'number' && Number.isFinite(weeklyResetAtEpochMs)) {
      weeklyPool.gxu = { windowRefreshesAt: new Date(weeklyResetAtEpochMs).toISOString() };
    }

    const innerJson = JSON.stringify({
      getUsageInfo: {
        subscriptionTier: 'TIER1',
        pools: [fiveHourlyPool, weeklyPool],
        useOverageAiCredits: false
      }
    });
    // Single-escaped inside a <script> string, identical to real gemini.google.com/u/X/usage HTML
    const escapedInScript = JSON.stringify(innerJson).slice(1, -1);
    return `<!doctype html><html><head><title>Gemini Usage (Mock)</title></head><body><script>window.__GEM_MOCK_USAGE__="${escapedInScript}";</script></body></html>`;
  }

  function waitWithAbort(ms, signal) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        reject(err);
        return;
      }
      const timer = setTimeout(() => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        clearTimeout(timer);
        const err = new Error('The operation was aborted.');
        err.name = 'AbortError';
        reject(err);
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  function recordDevQuotaEvent({
    trigger = 'unknown',
    outcome = 'blocked',
    reason = '',
    accountIndex = '0',
    simulated = false,
    note = ''
  } = {}) {
    const job = async () => {
      if (!(await isDevModeEnabled())) return;
      const res = await getLocalStorage([DEV_QUOTA_STATS_KEY]);
      const stats =
        res[DEV_QUOTA_STATS_KEY] && typeof res[DEV_QUOTA_STATS_KEY] === 'object'
          ? res[DEV_QUOTA_STATS_KEY]
          : createEmptyDevQuotaStats();

      if (!stats.byTrigger || typeof stats.byTrigger !== 'object') stats.byTrigger = {};
      if (!stats.byReason || typeof stats.byReason !== 'object') stats.byReason = {};
      if (!Array.isArray(stats.events)) stats.events = [];

      if (outcome === 'started') {
        if (simulated) {
          stats.simulatedRequests = (stats.simulatedRequests || 0) + 1;
        } else {
          stats.realRequests = (stats.realRequests || 0) + 1;
        }
        stats.byTrigger[trigger] = (stats.byTrigger[trigger] || 0) + 1;
      } else {
        stats.blockedCount = (stats.blockedCount || 0) + 1;
        const reasonKey = reason || outcome || 'unknown';
        stats.byReason[reasonKey] = (stats.byReason[reasonKey] || 0) + 1;
      }

      stats.events.unshift({
        ts: Date.now(),
        trigger,
        outcome,
        reason: reason || '',
        accountIndex: String(accountIndex ?? '0'),
        simulated: Boolean(simulated),
        note: note ? String(note).slice(0, 120) : ''
      });
      if (stats.events.length > MAX_DEV_QUOTA_EVENTS) {
        stats.events.length = MAX_DEV_QUOTA_EVENTS;
      }

      await setLocalStorage({ [DEV_QUOTA_STATS_KEY]: stats });
    };

    const p = devStatsQueue.then(job, job);
    devStatsQueue = p.catch(() => {});
    return p;
  }

  /**
   * Simulates server-side quota consumption whenever a prompt completes (without pushing to UI).
   * Gemini UI only observes the updated server percentage on its next real /usage refresh.
   */
  async function applySimulatedPromptConsumption(now = Date.now()) {
    if (!(await isDevModeEnabled())) return null;
    const local = await getLocalStorage([DEV_QUOTA_SIM_KEY]);
    const sim = local[DEV_QUOTA_SIM_KEY];
    if (!sim || !sim.enabled) return null;

    const inc = Number.isFinite(Number(sim.incrementPerPrompt))
      ? Math.min(100, Math.max(0, Math.round(Number(sim.incrementPerPrompt))))
      : 0;
    if (inc <= 0) return sim;

    let currentPct = Number.isFinite(Number(sim.currentPct))
      ? Math.min(100, Math.max(0, Math.round(Number(sim.currentPct))))
      : 0;
    let resetAtEpochMs =
      typeof sim.resetAtEpochMs === 'number' && Number.isFinite(sim.resetAtEpochMs)
        ? sim.resetAtEpochMs
        : null;
    const staleRemaining = Number.isFinite(Number(sim.staleResetRemaining))
      ? Math.max(0, Math.round(Number(sim.staleResetRemaining)))
      : 0;

    // If the previous window already expired (and isn't in stale-lag mode), advance to the next anchored 5h slot
    if (resetAtEpochMs !== null && resetAtEpochMs <= now && staleRemaining === 0) {
      currentPct = 0;
      resetAtEpochMs = advanceAnchored5hWindow(resetAtEpochMs, now);
    }

    currentPct = Math.min(100, currentPct + inc);
    if (currentPct > 0 && resetAtEpochMs === null) {
      resetAtEpochMs = now + FIVE_HOURS_MS;
    }

    const nextSim = {
      ...sim,
      currentPct,
      resetAtEpochMs
    };
    await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
    return nextSim;
  }

  function buildSimulatedUsageStep(rawSim, targetAccount, now) {
    const sim = rawSim && typeof rawSim === 'object' ? { ...rawSim } : {};
    let currentPct = Number.isFinite(Number(sim.currentPct))
      ? Math.min(100, Math.max(0, Math.round(Number(sim.currentPct))))
      : 0;
    const weeklyPct = Number.isFinite(Number(sim.weeklyPct))
      ? Math.min(100, Math.max(0, Math.round(Number(sim.weeklyPct))))
      : 18;
    const incrementPerRefresh = Number.isFinite(Number(sim.incrementPerRefresh))
      ? Math.min(100, Math.max(0, Math.round(Number(sim.incrementPerRefresh))))
      : 0;
    let resetAtEpochMs =
      typeof sim.resetAtEpochMs === 'number' && Number.isFinite(sim.resetAtEpochMs)
        ? sim.resetAtEpochMs
        : null;
    let staleResetRemaining = Number.isFinite(Number(sim.staleResetRemaining))
      ? Math.max(0, Math.round(Number(sim.staleResetRemaining)))
      : 0;

    let stepNote = '';
    if (resetAtEpochMs !== null && resetAtEpochMs <= now) {
      if (staleResetRemaining > 0) {
        staleResetRemaining--;
        stepNote = `stale reset (${staleResetRemaining} left)`;
      } else {
        currentPct = 0;
        resetAtEpochMs = advanceAnchored5hWindow(resetAtEpochMs, now);
        stepNote = 'window reset -> 0% (+5h)';
      }
    } else {
      if (incrementPerRefresh > 0) {
        currentPct = Math.min(100, currentPct + incrementPerRefresh);
      }
      if (currentPct > 0 && resetAtEpochMs === null) {
        resetAtEpochMs = now + FIVE_HOURS_MS;
      }
      stepNote = `${currentPct}%`;
    }

    const weeklyResetAtEpochMs = resolveWeeklyResetEpochMs(sim, now);
    const nextSim = {
      ...sim,
      currentPct,
      weeklyPct,
      incrementPerRefresh,
      resetAtEpochMs,
      weeklyResetAtEpochMs,
      staleResetRemaining
    };

    const html = buildSimulatedUsageHtml({
      currentPct,
      resetAtEpochMs,
      weeklyPct,
      weeklyResetAtEpochMs
    });

    return { html, nextSim, stepNote };
  }

  /**
   * Drop-in mock replacement for fetch('https://gemini.google.com/u/X/usage').
   * Runs through the exact same fetchUsageSilently -> parseUsageInfoFromHtml -> commitUsageData pipeline
   * as real Google /usage requests.
   */
  async function fetchSimulatedUsageResponse(rawSim, targetAccount, now, signal) {
    const usageUrl = `https://gemini.google.com/u/${targetAccount}/usage`;
    const latencyMs = Number.isFinite(Number(rawSim?.latencyMs))
      ? Math.min(3000, Math.max(0, Math.round(Number(rawSim.latencyMs))))
      : 200;

    await waitWithAbort(latencyMs, signal);

    const mode = VALID_RESPONSE_MODES.has(rawSim?.responseMode) ? rawSim.responseMode : 'ok';

    if (mode === 'http_503') {
      return {
        response: {
          ok: false,
          status: 503,
          url: usageUrl,
          async text() {
            return 'Service Unavailable (Mock)';
          }
        },
        stepNote: 'mock 503'
      };
    }

    if (mode === 'auth_redirect') {
      return {
        response: {
          ok: true,
          status: 200,
          url: 'https://accounts.google.com/ServiceLogin',
          async text() {
            return '<html><body>Sign in (Mock)</body></html>';
          }
        },
        stepNote: 'mock auth redirect'
      };
    }

    if (mode === 'parse_error') {
      return {
        response: {
          ok: true,
          status: 200,
          url: usageUrl,
          async text() {
            return '<!doctype html><html><body>Unexpected layout without getUsageInfo</body></html>';
          }
        },
        stepNote: 'mock parse error'
      };
    }

    const { html, nextSim, stepNote } = buildSimulatedUsageStep(rawSim, targetAccount, now);
    await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });

    return {
      response: {
        ok: true,
        status: 200,
        url: usageUrl,
        async text() {
          return html;
        }
      },
      stepNote
    };
  }

  async function handleDevLabMessage(
    message,
    { commitUsageData, handleIncrementPromptCounter, handleDeferredPromptRefresh }
  ) {
    if (!(await isDevModeEnabled())) {
      return { ok: false, error: 'dev_only' };
    }

    if (message.action === 'DEV_QUOTA_LAB_GET_STATE') {
      const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
      const usageKey = `usage_${activeAccount}`;
      const local = await getLocalStorage([
        DEV_QUOTA_STATS_KEY,
        DEV_QUOTA_SIM_KEY,
        usageKey,
        'promptProgress',
        'promptCounter',
        'promptProgressByAccount',
        'promptCounterByAccount',
        'promptRefreshThreshold',
        'refreshInterval',
        'discoveredGeminiModels',
        'customizerSettings',
        'last_updated',
        'last_updated_by_account'
      ]);
      const session = await getSessionState();
      const perAccountLastUpdated =
        local.last_updated_by_account &&
        typeof local.last_updated_by_account === 'object' &&
        typeof local.last_updated_by_account[activeAccount] === 'number'
          ? local.last_updated_by_account[activeAccount]
          : local.last_updated || 0;
      const perAccountSessionTs =
        session.lastExtractionByAccount &&
        typeof session.lastExtractionByAccount === 'object' &&
        typeof session.lastExtractionByAccount[activeAccount] === 'number'
          ? session.lastExtractionByAccount[activeAccount]
          : session.lastExtractionTimestamp || 0;
      return {
        ok: true,
        isDev: true,
        activeAccount,
        usage: local[usageKey] || null,
        stats: local[DEV_QUOTA_STATS_KEY] || createEmptyDevQuotaStats(),
        sim: {
          ...createDefaultSimConfig(),
          ...(local[DEV_QUOTA_SIM_KEY] && typeof local[DEV_QUOTA_SIM_KEY] === 'object'
            ? local[DEV_QUOTA_SIM_KEY]
            : {})
        },
        promptProgress:
          typeof local.promptProgressByAccount?.[activeAccount] === 'number'
            ? local.promptProgressByAccount[activeAccount]
            : typeof local.promptProgress === 'number'
              ? local.promptProgress
              : 0,
        promptCounter:
          typeof local.promptCounterByAccount?.[activeAccount] === 'number'
            ? local.promptCounterByAccount[activeAccount]
            : local.promptCounter || 0,
        promptRefreshThreshold:
          local.promptRefreshThreshold !== undefined ? local.promptRefreshThreshold : 3,
        refreshInterval: local.refreshInterval !== undefined ? local.refreshInterval : 0,
        discoveredModels: local.discoveredGeminiModels?.models || [],
        modelPromptThresholds:
          local.customizerSettings?.quota?.perModelOverridesEnabled === false
            ? {}
            : local.customizerSettings?.quota?.modelPromptThresholds || {},
        lastUpdated: perAccountLastUpdated,
        session: {
          ...session,
          lastExtractionTimestamp: perAccountSessionTs
        }
      };
    }

    // Updates ONLY the Mock Google /usage Server state — never injects directly into Gemini UI.
    if (message.action === 'DEV_QUOTA_LAB_SET_SIM') {
      const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
      const usageKey = `usage_${activeAccount}`;
      const local = await getLocalStorage([DEV_QUOTA_SIM_KEY, usageKey]);
      const prevSim = {
        ...createDefaultSimConfig(),
        ...(local[DEV_QUOTA_SIM_KEY] && typeof local[DEV_QUOTA_SIM_KEY] === 'object'
          ? local[DEV_QUOTA_SIM_KEY]
          : {})
      };
      const patch = message.sim && typeof message.sim === 'object' ? { ...message.sim } : {};
      const clearCooldown = Boolean(patch.clearCooldown);
      delete patch.clearCooldown;

      if (patch.currentPct !== undefined) {
        patch.currentPct = Math.min(100, Math.max(0, Math.round(Number(patch.currentPct) || 0)));
      }
      if (patch.weeklyPct !== undefined) {
        patch.weeklyPct = Math.min(100, Math.max(0, Math.round(Number(patch.weeklyPct) || 0)));
      }
      if (patch.incrementPerPrompt !== undefined) {
        patch.incrementPerPrompt = Math.min(
          100,
          Math.max(0, Math.round(Number(patch.incrementPerPrompt) || 0))
        );
      }
      if (patch.incrementPerRefresh !== undefined) {
        patch.incrementPerRefresh = Math.min(
          100,
          Math.max(0, Math.round(Number(patch.incrementPerRefresh) || 0))
        );
      }
      if (patch.staleResetRemaining !== undefined) {
        patch.staleResetRemaining = Math.max(0, Math.round(Number(patch.staleResetRemaining) || 0));
      }
      if (patch.latencyMs !== undefined) {
        patch.latencyMs = Math.min(3000, Math.max(0, Math.round(Number(patch.latencyMs) || 0)));
      }
      if (patch.resetAtEpochMs !== undefined && patch.resetAtEpochMs !== null) {
        const parsed = Number(patch.resetAtEpochMs);
        patch.resetAtEpochMs = Number.isFinite(parsed) ? parsed : null;
      }
      if (patch.weeklyResetAtEpochMs !== undefined && patch.weeklyResetAtEpochMs !== null) {
        const parsed = Number(patch.weeklyResetAtEpochMs);
        patch.weeklyResetAtEpochMs = Number.isFinite(parsed) ? parsed : null;
      }
      if (patch.responseMode !== undefined) {
        patch.responseMode = VALID_RESPONSE_MODES.has(patch.responseMode)
          ? patch.responseMode
          : 'ok';
      }

      const nextSim = { ...prevSim, ...patch };

      if (!prevSim.enabled && nextSim.enabled) {
        nextSim.backupAccount = activeAccount;
        nextSim.backupUsage = local[usageKey] || null;
        await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
      } else if (prevSim.enabled && !nextSim.enabled) {
        const restoreAccount = prevSim.backupAccount || activeAccount;
        const restoredUsage = prevSim.backupUsage || null;
        delete nextSim.backupUsage;
        delete nextSim.backupAccount;
        await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
        if (restoredUsage) {
          await commitUsageData(restoredUsage, restoreAccount, null);
        }
      } else {
        await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });
      }

      if (clearCooldown) {
        await setLocalStorage({ last_updated: 0, last_updated_by_account: {} });
        await setSessionState({
          extractionLockUntil: 0,
          lastExtractionTimestamp: 0,
          lastExtractionByAccount: {}
        });
      }

      return { ok: true, sim: nextSim };
    }

    if (message.action === 'DEV_QUOTA_LAB_SIMULATE_PROMPT') {
      const result = await handleIncrementPromptCounter(
        message.accountIndex ?? null,
        message.modelInfo || null
      );
      return { ok: true, result };
    }

    if (message.action === 'DEV_QUOTA_LAB_RESET_STATS') {
      const shouldResetStats =
        message.resetStats !== undefined
          ? Boolean(message.resetStats)
          : !message.clearCooldown && !message.resetPromptProgress;
      const updates = {};
      let statsOut = null;

      if (shouldResetStats) {
        statsOut = createEmptyDevQuotaStats();
        updates[DEV_QUOTA_STATS_KEY] = statsOut;
      }
      if (message.resetPromptProgress) {
        updates.promptProgress = 0;
        updates.promptCounter = 0;
        updates.promptProgressByAccount = {};
        updates.promptCounterByAccount = {};
      }
      if (message.clearCooldown) {
        updates.last_updated = 0;
        updates.last_updated_by_account = {};
        await setSessionState({
          extractionLockUntil: 0,
          lastExtractionTimestamp: 0,
          lastExtractionByAccount: {},
          staleResetRetryByAccount: {},
          lastNewWindowAttemptByAccount: {}
        });
      }
      if (Object.keys(updates).length > 0) {
        await setLocalStorage(updates);
      }
      if (message.clearCooldown && !message.resetPromptProgress && typeof handleDeferredPromptRefresh === 'function') {
        const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
        await handleDeferredPromptRefresh(activeAccount);
      }
      if (!statsOut) {
        const current = await getLocalStorage([DEV_QUOTA_STATS_KEY]);
        statsOut = current[DEV_QUOTA_STATS_KEY] || createEmptyDevQuotaStats();
      }
      return { ok: true, stats: statsOut };
    }

    return { ok: false, error: 'unknown_lab_action' };
  }

  globalRoot.GeminiDevQuotaLab = {
    DEV_QUOTA_SIM_KEY,
    isDevModeEnabled,
    recordDevQuotaEvent,
    applySimulatedPromptConsumption,
    buildSimulatedUsageHtml,
    buildSimulatedUsageStep,
    fetchSimulatedUsageResponse,
    handleDevLabMessage
  };
})();
