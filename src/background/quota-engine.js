(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const utils = globalRoot.GeminiCustomizerUtils;
  const bg = globalRoot.GeminiBgHelpers;
  const devLab = globalRoot.GeminiDevQuotaLab;
  if (!bg) return;

  const {
    DEFAULT_PROMPT_REFRESH_THRESHOLD,
    getSessionState,
    setSessionState,
    getLocalStorage,
    setLocalStorage,
    resolveTargetAccountIndex,
    scheduleResetAlarm,
    broadcastToChatTabs
  } = bg;

  const resolveModelPromptThreshold = utils.resolveModelPromptThreshold;
  const advanceWeightedPromptProgress = utils.advanceWeightedPromptProgress;

  const EXTRACTION_COOLDOWN_MS = 60000;
  const RESET_REFRESH_COOLDOWN_MS = 15000;
  const EXTRACTION_LOCK_TTL_MS = 20000;

  let promptCounterQueue = Promise.resolve();
  let extractionDispatchInFlight = false;

  async function recordDevEvent(payload) {
    if (devLab && typeof devLab.recordDevQuotaEvent === 'function') {
      await devLab.recordDevQuotaEvent(payload);
    }
  }

  async function closeTrackedExtractionTab(tabIdToClose = null) {
    const session = await getSessionState();
    const targetTabId = tabIdToClose ?? session.extractionTabId;
    const targetAccount = session.extractionAccountIndex ?? null;
    if (targetTabId !== null && targetTabId !== undefined) {
      try {
        await chrome.tabs.remove(targetTabId);
      } catch (_) {}
    }
    chrome.alarms.clear('cleanup_extraction_tab');
    await setSessionState({
      extractionLockUntil: 0,
      extractionTabId: null,
      extractionAccountIndex: null
    });
    return targetAccount;
  }

  async function commitUsageData(usageData, accountIndex, senderTabId = null) {
    const session = await getSessionState();
    const now = Date.now();

    await setLocalStorage({
      [`usage_${accountIndex}`]: usageData,
      last_active_account: accountIndex,
      last_updated: now
    });

    scheduleResetAlarm(usageData.current);

    if (senderTabId !== null && session.extractionTabId === senderTabId) {
      await closeTrackedExtractionTab(senderTabId);
    } else {
      await setSessionState({
        extractionLockUntil: 0,
        extractionAccountIndex: null,
        lastExtractionTimestamp: now
      });
    }

    await broadcastToChatTabs({
      action: 'SYNC_USAGE_DATA',
      data: usageData,
      accountIndex: String(accountIndex)
    });
  }

  async function runBackgroundUsageExtraction({
    accountIndex = null,
    force = false,
    isReset = false,
    ignoreModuleDisabled = false,
    trigger = 'unknown'
  } = {}) {
    if (extractionDispatchInFlight) {
      await recordDevEvent({
        trigger,
        outcome: 'blocked',
        reason: 'in_progress',
        accountIndex: accountIndex ?? '0'
      });
      return { started: false, reason: 'in_progress' };
    }

    extractionDispatchInFlight = true;
    const now = Date.now();

    try {
      const isDev = devLab ? await devLab.isDevModeEnabled() : false;
      const localKeys =
        isDev && devLab
          ? ['last_updated', 'customizerSettings', devLab.DEV_QUOTA_SIM_KEY]
          : ['last_updated', 'customizerSettings'];
      const [session, local] = await Promise.all([getSessionState(), getLocalStorage(localKeys)]);

      const isUsageEnabled = local.customizerSettings?.modules?.usageTrackerEnabled !== false;
      if (!isUsageEnabled && !ignoreModuleDisabled) {
        await recordDevEvent({
          trigger,
          outcome: 'blocked',
          reason: 'disabled',
          accountIndex: accountIndex ?? '0'
        });
        return { started: false, reason: 'disabled' };
      }

      if (session.extractionLockUntil > now) {
        await recordDevEvent({
          trigger,
          outcome: 'blocked',
          reason: 'in_progress',
          accountIndex: accountIndex ?? '0'
        });
        return { started: false, reason: 'in_progress' };
      }

      if (!force) {
        const cooldownMs = isReset ? RESET_REFRESH_COOLDOWN_MS : EXTRACTION_COOLDOWN_MS;
        const lastTs = Math.max(session.lastExtractionTimestamp || 0, local.last_updated || 0);
        if (now - lastTs < cooldownMs) {
          await recordDevEvent({
            trigger,
            outcome: 'blocked',
            reason: 'cooldown',
            accountIndex: accountIndex ?? '0'
          });
          return { started: false, reason: 'cooldown' };
        }
      }

      const targetAccount = await resolveTargetAccountIndex(accountIndex);

      // Local unpacked dev-only dry-run simulator
      const simCfg = isDev && devLab ? local[devLab.DEV_QUOTA_SIM_KEY] : null;
      if (simCfg && simCfg.enabled) {
        await setSessionState({
          extractionLockUntil: now + EXTRACTION_LOCK_TTL_MS,
          extractionAccountIndex: targetAccount,
          lastExtractionTimestamp: now
        });

        broadcastToChatTabs({
          action: 'USAGE_REFRESH_STARTED',
          accountIndex: targetAccount
        });

        const { usageData, nextSim, stepNote } = devLab.buildSimulatedUsageStep(
          simCfg,
          targetAccount,
          now
        );
        await setLocalStorage({ [devLab.DEV_QUOTA_SIM_KEY]: nextSim });
        await recordDevEvent({
          trigger,
          outcome: 'started',
          accountIndex: targetAccount,
          simulated: true,
          note: stepNote
        });

        const latencyMs = Number.isFinite(Number(simCfg.latencyMs))
          ? Math.min(3000, Math.max(0, Math.round(Number(simCfg.latencyMs))))
          : 200;

        const finishSimulation = async () => {
          await commitUsageData(usageData, targetAccount, null);
        };

        if (latencyMs > 0) {
          setTimeout(() => {
            finishSimulation().catch(() => {});
          }, latencyMs);
        } else {
          await finishSimulation();
        }

        return { started: true, simulated: true, tabId: null, accountIndex: targetAccount };
      }

      const usageUrl = `https://gemini.google.com/u/${targetAccount}/usage`;

      await setSessionState({
        extractionLockUntil: now + EXTRACTION_LOCK_TTL_MS,
        extractionAccountIndex: targetAccount,
        lastExtractionTimestamp: now
      });

      broadcastToChatTabs({
        action: 'USAGE_REFRESH_STARTED',
        accountIndex: targetAccount
      });

      try {
        const createdTab = await chrome.tabs.create({
          url: usageUrl,
          active: false
        });

        await setSessionState({
          extractionTabId: createdTab?.id ?? null,
          extractionAccountIndex: targetAccount
        });

        chrome.alarms.create('cleanup_extraction_tab', {
          when: Date.now() + EXTRACTION_LOCK_TTL_MS
        });

        await recordDevEvent({
          trigger,
          outcome: 'started',
          accountIndex: targetAccount,
          simulated: false
        });

        return { started: true, tabId: createdTab?.id ?? null, accountIndex: targetAccount };
      } catch (_) {
        await setSessionState({
          extractionLockUntil: 0,
          extractionTabId: null,
          extractionAccountIndex: null
        });
        broadcastToChatTabs({
          action: 'USAGE_REFRESH_ENDED',
          accountIndex: targetAccount
        });
        await recordDevEvent({
          trigger,
          outcome: 'blocked',
          reason: 'tab_create_failed',
          accountIndex: targetAccount
        });
        return { started: false, reason: 'tab_create_failed' };
      }
    } finally {
      extractionDispatchInFlight = false;
    }
  }

  function handleIncrementPromptCounter(accountIndex, modelInfo = null) {
    const job = async () => {
      const res = await getLocalStorage([
        'promptProgress',
        'promptCounter',
        'promptRefreshThreshold',
        'customizerSettings'
      ]);
      const isUsageEnabled = res.customizerSettings?.modules?.usageTrackerEnabled !== false;
      if (!isUsageEnabled) {
        return {
          counter: res.promptCounter || 0,
          progress: typeof res.promptProgress === 'number' ? res.promptProgress : 0,
          threshold: 0,
          isOverride: false,
          triggered: false
        };
      }

      const globalThreshold =
        res.promptRefreshThreshold !== undefined
          ? parseInt(res.promptRefreshThreshold, 10)
          : DEFAULT_PROMPT_REFRESH_THRESHOLD;
      const safeGlobalThreshold = isNaN(globalThreshold)
        ? DEFAULT_PROMPT_REFRESH_THRESHOLD
        : globalThreshold;

      const modelOverrides = res.customizerSettings?.quota?.modelPromptThresholds || {};
      const resolved = resolveModelPromptThreshold(modelInfo, modelOverrides, safeGlobalThreshold);
      const effectiveThreshold = resolved.threshold;

      let currentProgress = 0;
      if (
        typeof res.promptProgress === 'number' &&
        Number.isFinite(res.promptProgress) &&
        res.promptProgress >= 0
      ) {
        currentProgress = Math.min(0.999999, res.promptProgress);
      } else if (res.promptCounter > 0 && safeGlobalThreshold > 0) {
        currentProgress = Math.min(
          0.999999,
          (parseInt(res.promptCounter, 10) || 0) / safeGlobalThreshold
        );
      }

      if (isNaN(effectiveThreshold) || effectiveThreshold <= 0) {
        return {
          counter: res.promptCounter || 0,
          progress: currentProgress,
          threshold: 0,
          isOverride: resolved.isOverride,
          matchedKey: resolved.matchedKey,
          triggered: false
        };
      }

      const step = advanceWeightedPromptProgress(currentProgress, effectiveThreshold);

      if (step.triggered) {
        await setLocalStorage({ promptProgress: 0, promptCounter: 0 });
        const extractionRes = await runBackgroundUsageExtraction({
          accountIndex,
          force: false,
          trigger: resolved.matchedKey ? `prompt:${resolved.matchedKey}` : 'prompt'
        });
        return {
          counter: 0,
          progress: 0,
          threshold: effectiveThreshold,
          isOverride: resolved.isOverride,
          matchedKey: resolved.matchedKey,
          triggered: extractionRes.started
        };
      }

      const approxCounter = Math.round(step.progress * effectiveThreshold);
      await setLocalStorage({ promptProgress: step.progress, promptCounter: approxCounter });
      return {
        counter: approxCounter,
        progress: step.progress,
        threshold: effectiveThreshold,
        isOverride: resolved.isOverride,
        matchedKey: resolved.matchedKey,
        triggered: false
      };
    };

    const resultPromise = promptCounterQueue.then(job, job);
    promptCounterQueue = resultPromise.catch(() => {});
    return resultPromise;
  }

  globalRoot.GeminiQuotaEngine = {
    closeTrackedExtractionTab,
    commitUsageData,
    runBackgroundUsageExtraction,
    handleIncrementPromptCounter
  };
})();
