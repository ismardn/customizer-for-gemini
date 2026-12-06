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

  function formatClockHHMM(epochMs) {
    if (!epochMs || !Number.isFinite(epochMs)) return '';
    const d = new Date(epochMs);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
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
        resetAtEpochMs = null;
        stepNote = 'window reset -> 0%';
      }
    } else {
      if (incrementPerRefresh > 0) {
        currentPct = Math.min(100, currentPct + incrementPerRefresh);
      }
      if (currentPct > 0 && resetAtEpochMs === null) {
        resetAtEpochMs = now + 5 * 3600 * 1000;
      }
      stepNote = `${currentPct}%`;
    }

    const nextSim = {
      ...sim,
      currentPct,
      weeklyPct,
      incrementPerRefresh,
      resetAtEpochMs,
      staleResetRemaining
    };

    const weeklyResetText =
      typeof sim.weeklyResetText === 'string' && sim.weeklyResetText.trim()
        ? sim.weeklyResetText.trim()
        : 'Monday at 09:00';

    const usageData = {
      timestamp: now,
      accountIndex: String(targetAccount),
      current: {
        percentage: currentPct,
        resetTime: resetAtEpochMs ? formatClockHHMM(resetAtEpochMs) : '',
        resetsAtEpochMs: resetAtEpochMs
      },
      weekly: {
        percentage: weeklyPct,
        resetTime: weeklyResetText
      }
    };

    return { usageData, nextSim, stepNote };
  }

  async function handleDevLabMessage(message, { commitUsageData, handleIncrementPromptCounter }) {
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
        'promptRefreshThreshold',
        'refreshInterval',
        'discoveredGeminiModels',
        'customizerSettings',
        'last_updated'
      ]);
      const session = await getSessionState();
      return {
        ok: true,
        isDev: true,
        activeAccount,
        usage: local[usageKey] || null,
        stats: local[DEV_QUOTA_STATS_KEY] || createEmptyDevQuotaStats(),
        sim: local[DEV_QUOTA_SIM_KEY] || {
          enabled: false,
          currentPct: 45,
          weeklyPct: 18,
          incrementPerRefresh: 10,
          resetAtEpochMs: null,
          staleResetRemaining: 0,
          latencyMs: 200,
          weeklyResetText: 'Monday at 09:00'
        },
        promptProgress: typeof local.promptProgress === 'number' ? local.promptProgress : 0,
        promptCounter: local.promptCounter || 0,
        promptRefreshThreshold:
          local.promptRefreshThreshold !== undefined ? local.promptRefreshThreshold : 3,
        refreshInterval: local.refreshInterval !== undefined ? local.refreshInterval : 0,
        discoveredModels: local.discoveredGeminiModels?.models || [],
        modelPromptThresholds: local.customizerSettings?.quota?.modelPromptThresholds || {},
        lastUpdated: local.last_updated || 0,
        session
      };
    }

    if (message.action === 'DEV_QUOTA_LAB_SET_SIM') {
      const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
      const usageKey = `usage_${activeAccount}`;
      const local = await getLocalStorage([DEV_QUOTA_SIM_KEY, usageKey]);
      const prevSim = local[DEV_QUOTA_SIM_KEY] || { enabled: false };
      const patch = message.sim && typeof message.sim === 'object' ? message.sim : {};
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

      return { ok: true, sim: nextSim };
    }

    if (message.action === 'DEV_QUOTA_LAB_PUSH_USAGE') {
      const activeAccount = await resolveTargetAccountIndex(message.accountIndex ?? null);
      const now = Date.now();
      const cfg = message.payload && typeof message.payload === 'object' ? message.payload : {};
      const currentPct = Math.min(100, Math.max(0, Math.round(Number(cfg.currentPct) || 0)));
      const weeklyPct = Math.min(100, Math.max(0, Math.round(Number(cfg.weeklyPct) || 0)));
      const resetAtEpochMs =
        typeof cfg.resetAtEpochMs === 'number' && Number.isFinite(cfg.resetAtEpochMs)
          ? cfg.resetAtEpochMs
          : null;
      const usageData = {
        timestamp: now,
        accountIndex: activeAccount,
        current: {
          percentage: currentPct,
          resetTime: resetAtEpochMs ? formatClockHHMM(resetAtEpochMs) : '',
          resetsAtEpochMs: resetAtEpochMs
        },
        weekly: {
          percentage: weeklyPct,
          resetTime:
            typeof cfg.weeklyResetText === 'string' && cfg.weeklyResetText.trim()
              ? cfg.weeklyResetText.trim()
              : 'Monday at 09:00'
        }
      };

      const local = await getLocalStorage([DEV_QUOTA_SIM_KEY, `usage_${activeAccount}`]);
      const prevSim = local[DEV_QUOTA_SIM_KEY] || { enabled: false };
      const nextSim = {
        ...prevSim,
        enabled: true,
        currentPct,
        weeklyPct,
        resetAtEpochMs,
        staleResetRemaining:
          cfg.staleResetRemaining !== undefined
            ? Math.max(0, Math.round(Number(cfg.staleResetRemaining) || 0))
            : prevSim.staleResetRemaining || 0
      };
      if (!prevSim.enabled) {
        nextSim.backupAccount = activeAccount;
        nextSim.backupUsage = local[`usage_${activeAccount}`] || null;
      }
      await setLocalStorage({ [DEV_QUOTA_SIM_KEY]: nextSim });

      if (cfg.clearCooldown) {
        await setSessionState({ extractionLockUntil: 0, lastExtractionTimestamp: 0 });
      }

      await commitUsageData(usageData, activeAccount, null);
      if (cfg.clearCooldown) {
        await setLocalStorage({ last_updated: 0 });
        await setSessionState({ lastExtractionTimestamp: 0 });
      }

      await recordDevQuotaEvent({
        trigger: 'lab_inject',
        outcome: 'started',
        accountIndex: activeAccount,
        simulated: true,
        note: `${currentPct}%${resetAtEpochMs ? ` • reset ${formatClockHHMM(resetAtEpochMs)}` : ''}`
      });

      return { ok: true, usage: usageData, sim: nextSim };
    }

    if (message.action === 'DEV_QUOTA_LAB_SIMULATE_PROMPT') {
      const result = await handleIncrementPromptCounter(
        message.accountIndex ?? null,
        message.modelInfo || null
      );
      return { ok: true, result };
    }

    if (message.action === 'DEV_QUOTA_LAB_RESET_STATS') {
      const empty = createEmptyDevQuotaStats();
      const updates = { [DEV_QUOTA_STATS_KEY]: empty };
      if (message.resetPromptProgress) {
        updates.promptProgress = 0;
        updates.promptCounter = 0;
      }
      if (message.clearCooldown) {
        updates.last_updated = 0;
        await setSessionState({ extractionLockUntil: 0, lastExtractionTimestamp: 0 });
      }
      await setLocalStorage(updates);
      return { ok: true, stats: empty };
    }

    return { ok: false, error: 'unknown_lab_action' };
  }

  globalRoot.GeminiDevQuotaLab = {
    DEV_QUOTA_SIM_KEY,
    isDevModeEnabled,
    recordDevQuotaEvent,
    buildSimulatedUsageStep,
    handleDevLabMessage
  };
})();
