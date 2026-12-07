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
  const SILENT_FETCH_TIMEOUT_MS = 12000;

  const SHORT_MONTHS_EN = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec'
  ];

  function decodeJsStringPrefix(str, startIdx, maxOutLen = 16384) {
    let out = '';
    for (let i = startIdx; i < str.length && out.length < maxOutLen; i++) {
      const ch = str[i];
      if (ch === '"') break;
      if (ch === '\\' && i + 1 < str.length) {
        const next = str[i + 1];
        if (next === '"' || next === '\\' || next === '/' || next === "'") {
          out += next;
          i++;
        } else if (next === 'n') {
          out += '\n';
          i++;
        } else if (next === 'r') {
          out += '\r';
          i++;
        } else if (next === 't') {
          out += '\t';
          i++;
        } else if (next === 'u' && i + 5 < str.length) {
          const hex = str.slice(i + 2, i + 6);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(parseInt(hex, 16));
            i += 5;
          } else {
            out += ch;
          }
        } else {
          out += next;
          i++;
        }
      } else {
        out += ch;
      }
    }
    return out;
  }

  function extractBalancedJsonObject(str, startIdx = 0) {
    if (!str || str[startIdx] !== '{') return null;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = startIdx; i < str.length; i++) {
      const ch = str[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          return str.slice(startIdx, i + 1);
        }
      }
    }
    return null;
  }

  function extractUsageInfoObjectFromHtml(html) {
    if (typeof html !== 'string' || !html) return null;

    const patterns = [
      { level: 2, regex: /\\\\\\"getUsageInfo\\\\\\"\s*:\s*\{/g },
      { level: 1, regex: /\\"getUsageInfo\\"\s*:\s*\{/g },
      { level: 0, regex: /"getUsageInfo"\s*:\s*\{/g }
    ];

    for (const { level, regex } of patterns) {
      let match;
      while ((match = regex.exec(html)) !== null) {
        const braceIdx = match.index + match[0].length - 1;
        let candidateText = '';
        if (level === 0) {
          candidateText = extractBalancedJsonObject(html, braceIdx);
        } else if (level === 1) {
          const decoded = decodeJsStringPrefix(html, braceIdx, 16384);
          candidateText = extractBalancedJsonObject(decoded, 0);
        } else {
          const d1 = decodeJsStringPrefix(html, braceIdx, 32768);
          const d2 = decodeJsStringPrefix(d1, 0, 16384);
          candidateText = extractBalancedJsonObject(d2, 0);
        }
        if (!candidateText) continue;
        try {
          const parsed = JSON.parse(candidateText);
          if (parsed && typeof parsed === 'object' && Array.isArray(parsed.pools)) {
            return parsed;
          }
        } catch (_) {}
      }
    }
    return null;
  }

  function normalizeUsageRatioToPct(raw) {
    if (raw === null || raw === undefined || raw === '') return 0;
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return 0;
    const pct = num <= 1 ? num * 100 : num;
    return Math.min(100, Math.max(0, Math.round(pct)));
  }

  function extractPoolRefreshEpochMs(pool) {
    const raw =
      pool?.gxu?.windowRefreshesAt ?? pool?.windowRefreshesAt ?? pool?.resetsAt ?? null;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw > 1e12 ? raw : raw * 1000;
    }
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Date.parse(raw.trim());
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  function formatLocalClockHHMM(epochMs) {
    if (!epochMs || !Number.isFinite(epochMs)) return '';
    const d = new Date(epochMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function formatLocalWeeklyResetText(epochMs) {
    if (!epochMs || !Number.isFinite(epochMs)) return '';
    const d = new Date(epochMs);
    const mon = SHORT_MONTHS_EN[d.getMonth()] || 'Jan';
    return `${mon} ${d.getDate()} at ${formatLocalClockHHMM(epochMs)}`;
  }

  function parseUsageInfoFromHtml(html, accountIndex = '0', now = Date.now()) {
    const info = extractUsageInfoObjectFromHtml(html);
    if (!info || !Array.isArray(info.pools) || info.pools.length === 0) return null;

    const fiveHourlyPool =
      info.pools.find((p) => String(p?.poolType || '').toUpperCase() === 'GXU_FIVE_HOURLY') ||
      info.pools.find((p) => /FIVE_HOURLY|HOURLY|CURRENT/i.test(String(p?.poolType || '')));

    const weeklyPool =
      info.pools.find((p) => String(p?.poolType || '').toUpperCase() === 'GXU_WEEKLY') ||
      info.pools.find((p) => /WEEKLY/i.test(String(p?.poolType || '')));

    if (!fiveHourlyPool && !weeklyPool) return null;

    let current = null;
    if (fiveHourlyPool) {
      const curEpoch = extractPoolRefreshEpochMs(fiveHourlyPool);
      current = {
        percentage: normalizeUsageRatioToPct(fiveHourlyPool.percentageUsed),
        resetTime: curEpoch ? formatLocalClockHHMM(curEpoch) : '',
        resetsAtEpochMs: curEpoch
      };
    }

    let weekly = null;
    if (weeklyPool) {
      const wkEpoch = extractPoolRefreshEpochMs(weeklyPool);
      weekly = {
        percentage: normalizeUsageRatioToPct(weeklyPool.percentageUsed),
        resetTime: wkEpoch ? formatLocalWeeklyResetText(wkEpoch) : '',
        resetsAtEpochMs: wkEpoch
      };
    }

    return {
      timestamp: now,
      accountIndex: String(accountIndex ?? '0'),
      current,
      weekly
    };
  }

  async function fetchUsageSilently(targetAccount, { transport = null } = {}) {
    const fetchFn = typeof transport === 'function' ? transport : typeof fetch === 'function' ? fetch : null;
    if (!fetchFn) {
      return { ok: false, reason: 'fetch_unavailable' };
    }
    const usageUrl = `https://gemini.google.com/u/${targetAccount}/usage`;
    let controller = null;
    let timeoutId = null;
    try {
      if (typeof AbortController === 'function') {
        controller = new AbortController();
        timeoutId = setTimeout(() => {
          try {
            controller.abort();
          } catch (_) {}
        }, SILENT_FETCH_TIMEOUT_MS);
      }

      const res = await fetchFn(usageUrl, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'follow',
        signal: controller ? controller.signal : undefined
      });

      if (!res || !res.ok) {
        return { ok: false, reason: `fetch_http_${res ? res.status : 'error'}` };
      }

      if (res.url && !String(res.url).startsWith('https://gemini.google.com/')) {
        return { ok: false, reason: 'fetch_auth_redirect' };
      }

      const html = await res.text();
      const usageData = parseUsageInfoFromHtml(html, targetAccount, Date.now());
      if (!usageData) {
        return { ok: false, reason: 'parse_failed' };
      }

      return { ok: true, usageData };
    } catch (err) {
      const isAbort = err && (err.name === 'AbortError' || /abort/i.test(String(err.message || '')));
      return { ok: false, reason: isAbort ? 'fetch_timeout' : 'fetch_error' };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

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

      // Local unpacked dev-only Mock /usage Server swaps ONLY the HTTP transport;
      // the full fetch -> HTML getUsageInfo parser -> commitUsageData -> error recovery pipeline is 100% identical.
      const simCfg = isDev && devLab ? local[devLab.DEV_QUOTA_SIM_KEY] : null;
      const useMockServer = Boolean(
        simCfg && simCfg.enabled && typeof devLab?.fetchSimulatedUsageResponse === 'function'
      );

      await setSessionState({
        extractionLockUntil: now + EXTRACTION_LOCK_TTL_MS,
        extractionTabId: null,
        extractionAccountIndex: targetAccount,
        lastExtractionTimestamp: now
      });

      broadcastToChatTabs({
        action: 'USAGE_REFRESH_STARTED',
        accountIndex: targetAccount
      });

      let simStepNote = '';
      const fetchRes = await fetchUsageSilently(targetAccount, {
        transport: useMockServer
          ? async (_url, init) => {
              const simOut = await devLab.fetchSimulatedUsageResponse(
                simCfg,
                targetAccount,
                now,
                init?.signal
              );
              simStepNote = simOut.stepNote || '';
              return simOut.response;
            }
          : null
      });

      if (fetchRes.ok && fetchRes.usageData) {
        const curPct = fetchRes.usageData.current?.percentage;
        const wkPct = fetchRes.usageData.weekly?.percentage;
        const noteParts = [];
        if (typeof curPct === 'number') noteParts.push(`5h ${curPct}%`);
        if (typeof wkPct === 'number') noteParts.push(`wk ${wkPct}%`);
        const defaultNote = noteParts.length ? `fetch (${noteParts.join(', ')})` : 'fetch';

        await commitUsageData(fetchRes.usageData, targetAccount, null);
        await recordDevEvent({
          trigger,
          outcome: 'started',
          accountIndex: targetAccount,
          simulated: useMockServer,
          note: useMockServer && simStepNote ? `mock fetch (${simStepNote})` : defaultNote
        });

        const result = {
          started: true,
          mode: 'fetch',
          tabId: null,
          accountIndex: targetAccount
        };
        if (useMockServer) result.simulated = true;
        return result;
      }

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
        reason: fetchRes.reason || 'fetch_failed',
        accountIndex: targetAccount,
        simulated: useMockServer,
        note: simStepNote || ''
      });
      const failResult = {
        started: false,
        mode: 'fetch',
        reason: fetchRes.reason || 'fetch_failed',
        accountIndex: targetAccount
      };
      if (useMockServer) failResult.simulated = true;
      return failResult;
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

      // In local dev dry-run mode, advance the Mock /usage Server's usage on every prompt
      // without pushing to Gemini UI; Gemini only sees it when it actually requests a refresh.
      if (devLab && typeof devLab.applySimulatedPromptConsumption === 'function') {
        await devLab.applySimulatedPromptConsumption(Date.now());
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
    parseUsageInfoFromHtml,
    closeTrackedExtractionTab,
    commitUsageData,
    runBackgroundUsageExtraction,
    handleIncrementPromptCounter
  };
})();
