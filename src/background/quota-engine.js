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
    queryGeminiTabs,
    resolveTargetAccountIndex,
    scheduleResetAlarm,
    broadcastToChatTabs
  } = bg;

  const calculateResetEpochMs = utils.calculateResetEpochMs;
  const resolveModelPromptThreshold = utils.resolveModelPromptThreshold;
  const advanceWeightedPromptProgress = utils.advanceWeightedPromptProgress;

  const EXTRACTION_COOLDOWN_MS = 60000;
  const RESET_REFRESH_COOLDOWN_MS = 15000;
  const EXTRACTION_LOCK_TTL_MS = 20000;
  const SILENT_FETCH_TIMEOUT_MS = 12000;
  const SW_SHORT_RESET_TIMER_MAX_MS = 60000;
  const STALE_RESET_RETRY_DELAYS_MS = [15000, 30000, 60000, 120000];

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
    const isRatio = num <= 1;
    const pct = isRatio ? num * 100 : num;
    const rounded = Math.round(pct);
    // Avoid rounding 0.996 (or 99.6%) up to 100% while quota is not yet strictly exhausted
    if (pct < 100 && rounded >= 100) return 99;
    return Math.min(100, Math.max(0, rounded));
  }

  function parseEpochCandidate(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw > 1e12 ? raw : raw * 1000;
    }
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Date.parse(raw.trim());
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  function extractPoolRefreshEpochMs(pool) {
    if (!pool || typeof pool !== 'object') return null;
    const directCandidates = [
      pool.gxu?.windowRefreshesAt,
      pool.windowRefreshesAt,
      pool.resetsAt,
      pool.refreshAt
    ];
    for (const raw of directCandidates) {
      const parsed = parseEpochCandidate(raw);
      if (parsed !== null) return parsed;
    }
    // Support non-GXU pool shapes that nest windowRefreshesAt / resetsAt in another sub-object
    for (const val of Object.values(pool)) {
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        const nested = parseEpochCandidate(
          val.windowRefreshesAt ?? val.resetsAt ?? val.refreshAt ?? null
        );
        if (nested !== null) return nested;
      }
    }
    return null;
  }

  function formatLocalClockHHMM(epochMs) {
    if (utils && typeof utils.formatClockHHMM === 'function') {
      return utils.formatClockHHMM(epochMs);
    }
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

    const isOveragePool = (p) => /OVERAGE|ADDON|BONUS/i.test(String(p?.poolType || ''));
    const eligiblePools = info.pools.filter((p) => p && typeof p === 'object' && !isOveragePool(p));

    const fiveHourlyPool =
      eligiblePools.find((p) => String(p.poolType || '').toUpperCase() === 'GXU_FIVE_HOURLY') ||
      eligiblePools.find(
        (p) =>
          !/WEEK|7_?D|SEVEN_DAY/i.test(String(p.poolType || '')) &&
          /FIVE_HOUR|5_?H|HOURLY|CURRENT|ROLLING/i.test(String(p.poolType || ''))
      );

    const weeklyPool =
      eligiblePools.find((p) => String(p.poolType || '').toUpperCase() === 'GXU_WEEKLY') ||
      eligiblePools.find((p) => /WEEK|7_?D|SEVEN_DAY/i.test(String(p.poolType || '')));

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
  const pendingResetTimers = new Map();
  const pendingDeferredPromptTimers = new Map();

  function isTransientPromptRefreshError(reason) {
    if (!reason || typeof reason !== 'string') return false;
    return (
      reason === 'fetch_timeout' ||
      reason === 'fetch_network_error' ||
      reason === 'fetch_failed' ||
      reason === 'fetch_http_429' ||
      /^fetch_http_5\d\d$/.test(reason)
    );
  }

  function readAccountPromptState(
    local,
    accountIndex,
    safeGlobalThreshold = DEFAULT_PROMPT_REFRESH_THRESHOLD
  ) {
    const safeAccount = /^\d+$/.test(String(accountIndex ?? '')) ? String(accountIndex) : '0';
    const progressMap =
      local?.promptProgressByAccount && typeof local.promptProgressByAccount === 'object'
        ? local.promptProgressByAccount
        : null;
    const counterMap =
      local?.promptCounterByAccount && typeof local.promptCounterByAccount === 'object'
        ? local.promptCounterByAccount
        : null;
    const hasProgressMap = Boolean(progressMap && Object.keys(progressMap).length > 0);

    let progress = 0;
    let counter = 0;
    if (
      progressMap &&
      typeof progressMap[safeAccount] === 'number' &&
      Number.isFinite(progressMap[safeAccount]) &&
      progressMap[safeAccount] >= 0
    ) {
      progress = Math.min(0.999999, progressMap[safeAccount]);
      counter =
        counterMap && typeof counterMap[safeAccount] === 'number'
          ? counterMap[safeAccount]
          : safeGlobalThreshold > 0
            ? Math.round(progress * safeGlobalThreshold)
            : 0;
    } else if (
      !hasProgressMap &&
      (!local?.last_active_account || String(local.last_active_account) === safeAccount)
    ) {
      if (
        typeof local?.promptProgress === 'number' &&
        Number.isFinite(local.promptProgress) &&
        local.promptProgress >= 0
      ) {
        progress = Math.min(0.999999, local.promptProgress);
      } else if (local?.promptCounter > 0 && safeGlobalThreshold > 0) {
        progress = Math.min(
          0.999999,
          (parseInt(local.promptCounter, 10) || 0) / safeGlobalThreshold
        );
      }
      counter = local?.promptCounter || 0;
    }
    return { progress, counter };
  }

  function buildAccountPromptStoragePatch(local, accountIndex, nextProgress, nextCounter) {
    const safeAccount = /^\d+$/.test(String(accountIndex ?? '')) ? String(accountIndex) : '0';
    const nextProgressByAccount =
      local?.promptProgressByAccount && typeof local.promptProgressByAccount === 'object'
        ? { ...local.promptProgressByAccount }
        : {};
    const nextCounterByAccount =
      local?.promptCounterByAccount && typeof local.promptCounterByAccount === 'object'
        ? { ...local.promptCounterByAccount }
        : {};
    if (
      Object.keys(nextProgressByAccount).length === 0 &&
      typeof local?.promptProgress === 'number' &&
      Number.isFinite(local.promptProgress)
    ) {
      const legacyAcc = /^\d+$/.test(String(local?.last_active_account ?? ''))
        ? String(local.last_active_account)
        : '0';
      if (legacyAcc !== safeAccount) {
        nextProgressByAccount[legacyAcc] = local.promptProgress;
        nextCounterByAccount[legacyAcc] = local.promptCounter || 0;
      }
    }
    nextProgressByAccount[safeAccount] = nextProgress;
    nextCounterByAccount[safeAccount] = nextCounter;
    return {
      promptProgressByAccount: nextProgressByAccount,
      promptCounterByAccount: nextCounterByAccount,
      promptProgress: nextProgress,
      promptCounter: nextCounter
    };
  }

  function clearPendingDeferredPromptTimer(accountIndex) {
    const existing = pendingDeferredPromptTimers.get(accountIndex);
    if (existing) {
      clearTimeout(existing);
      pendingDeferredPromptTimers.delete(accountIndex);
    }
    if (chrome.alarms?.clear) {
      chrome.alarms.clear(`check_gemini_prompt_deferred:${accountIndex}`, () => {
        void chrome.runtime.lastError;
      });
    }
  }

  function scheduleDeferredPromptRefresh(accountIndex, delayMs) {
    const safeAccount = /^\d+$/.test(String(accountIndex ?? '')) ? String(accountIndex) : '0';
    if (pendingDeferredPromptTimers.has(safeAccount)) return;
    const safeDelay = Math.max(1000, Math.min(EXTRACTION_COOLDOWN_MS + 5000, Math.round(delayMs)));
    if (chrome.alarms?.create) {
      chrome.alarms.create(`check_gemini_prompt_deferred:${safeAccount}`, {
        when: Date.now() + safeDelay
      });
    }
    const id = setTimeout(() => {
      pendingDeferredPromptTimers.delete(safeAccount);
      handleDeferredPromptRefresh(safeAccount);
    }, safeDelay);
    pendingDeferredPromptTimers.set(safeAccount, id);
  }

  async function handleDeferredPromptRefresh(accountIndex = null) {
    const targetAccount = await resolveTargetAccountIndex(accountIndex);
    clearPendingDeferredPromptTimer(targetAccount);

    const local = await getLocalStorage([
      'promptProgress',
      'promptCounter',
      'promptProgressByAccount',
      'promptCounterByAccount',
      'last_active_account',
      'customizerSettings'
    ]);
    const isUsageEnabled = local.customizerSettings?.modules?.usageTrackerEnabled !== false;
    if (!isUsageEnabled) return { started: false, reason: 'disabled', accountIndex: targetAccount };
    const { progress } = readAccountPromptState(local, targetAccount);
    if (progress < 0.999) {
      return { started: false, reason: 'already_synced', accountIndex: targetAccount };
    }

    const res = await runBackgroundUsageExtraction({
      accountIndex: targetAccount,
      force: false,
      trigger: 'prompt_deferred'
    });
    if (res.started) {
      const latestLocal = await getLocalStorage([
        'promptProgress',
        'promptCounter',
        'promptProgressByAccount',
        'promptCounterByAccount',
        'last_active_account'
      ]);
      await setLocalStorage(buildAccountPromptStoragePatch(latestLocal, targetAccount, 0, 0));
    } else if (res.reason === 'cooldown') {
      scheduleDeferredPromptRefresh(
        targetAccount,
        (res.cooldownRemainingMs || EXTRACTION_COOLDOWN_MS) + 1000
      );
    }
    return res;
  }

  function clearPendingResetTimer(accountIndex) {
    const existing = pendingResetTimers.get(accountIndex);
    if (existing) {
      clearTimeout(existing);
      pendingResetTimers.delete(accountIndex);
    }
  }

  function scheduleSwShortResetTimer(accountIndex, delayMs) {
    clearPendingResetTimer(accountIndex);
    const safeDelay = Math.max(250, Math.round(delayMs));
    if (safeDelay > SW_SHORT_RESET_TIMER_MAX_MS) return;
    const id = setTimeout(() => {
      pendingResetTimers.delete(accountIndex);
      handleResetAlarmTriggered(accountIndex);
    }, safeDelay);
    pendingResetTimers.set(accountIndex, id);
  }

  function scheduleResetFollowUp(usageData, accountIndex, prevStaleRetryByAccount = {}) {
    const safeAccount = /^\d+$/.test(String(accountIndex ?? '')) ? String(accountIndex) : '0';
    clearPendingResetTimer(safeAccount);

    const nextStaleRetryByAccount =
      prevStaleRetryByAccount && typeof prevStaleRetryByAccount === 'object'
        ? { ...prevStaleRetryByAccount }
        : {};

    const cur = usageData?.current || null;
    const hasUsage = typeof cur?.percentage === 'number' && Number.isFinite(cur.percentage) && cur.percentage > 0;
    const epochMs = cur ? calculateResetEpochMs(cur) : null;
    const now = Date.now();

    if (!cur || !epochMs) {
      delete nextStaleRetryByAccount[safeAccount];
      scheduleResetAlarm(cur, safeAccount);
      return nextStaleRetryByAccount;
    }

    if (epochMs > now) {
      delete nextStaleRetryByAccount[safeAccount];
      scheduleResetAlarm(cur, safeAccount);
      const delayMs = epochMs - now + 1500;
      if (delayMs <= SW_SHORT_RESET_TIMER_MAX_MS) {
        scheduleSwShortResetTimer(safeAccount, delayMs);
      }
      return nextStaleRetryByAccount;
    }

    if (!hasUsage) {
      delete nextStaleRetryByAccount[safeAccount];
      scheduleResetAlarm(null, safeAccount);
      return nextStaleRetryByAccount;
    }

    // Window is ALREADY expired ("Ready to reset") with usage > 0 (e.g. Google stale lag or expired snapshot):
    // schedule automatic retry with backoff persisted in session storage so MV3 SW sleeps never reset retryCount.
    const windowKey = String(epochMs);
    const prevState = nextStaleRetryByAccount[safeAccount];
    const retryCount = prevState && prevState.windowKey === windowKey ? prevState.count : 0;
    if (retryCount >= STALE_RESET_RETRY_DELAYS_MS.length) {
      scheduleResetAlarm(null, safeAccount);
      return nextStaleRetryByAccount;
    }
    const delayMs = STALE_RESET_RETRY_DELAYS_MS[retryCount];
    nextStaleRetryByAccount[safeAccount] = { windowKey, count: retryCount + 1 };
    scheduleResetAlarm(null, safeAccount, now + delayMs);
    if (delayMs <= SW_SHORT_RESET_TIMER_MAX_MS) {
      scheduleSwShortResetTimer(safeAccount, delayMs);
    }
    return nextStaleRetryByAccount;
  }

  async function handleResetAlarmTriggered(accountIndex = null) {
    const targetAccount = await resolveTargetAccountIndex(accountIndex);
    clearPendingResetTimer(targetAccount);

    const isDev = devLab ? await devLab.isDevModeEnabled() : false;
    const keys =
      isDev && devLab
        ? ['customizerSettings', devLab.DEV_QUOTA_SIM_KEY]
        : ['customizerSettings'];
    const result = await getLocalStorage(keys);
    const isUsageEnabled = result.customizerSettings?.modules?.usageTrackerEnabled !== false;
    if (!isUsageEnabled) return { started: false, reason: 'disabled', accountIndex: targetAccount };

    const tabs = await queryGeminiTabs();
    const isDevMockActive = Boolean(isDev && devLab && result[devLab.DEV_QUOTA_SIM_KEY]?.enabled);
    if (tabs.length === 0 && !isDevMockActive) {
      return { started: false, reason: 'no_gemini_tabs', accountIndex: targetAccount };
    }

    const res = await runBackgroundUsageExtraction({
      accountIndex: targetAccount,
      force: false,
      isReset: true,
      trigger: 'reset_alarm'
    });

    if (!res.started && res.reason === 'cooldown') {
      const retryDelay = RESET_REFRESH_COOLDOWN_MS + 1000;
      scheduleResetAlarm(null, targetAccount, Date.now() + retryDelay);
      scheduleSwShortResetTimer(targetAccount, retryDelay);
    }
    return res;
  }

  async function recordDevEvent(payload) {
    if (devLab && typeof devLab.recordDevQuotaEvent === 'function') {
      await devLab.recordDevQuotaEvent(payload);
    }
  }

  async function commitUsageData(usageData, accountIndex) {
    const safeAccount = /^\d+$/.test(String(accountIndex ?? '')) ? String(accountIndex) : '0';
    const [session, prevLocal] = await Promise.all([
      getSessionState(),
      getLocalStorage([
        'last_updated_by_account',
        'last_active_account',
        'promptProgress',
        'promptCounter',
        'promptProgressByAccount',
        'promptCounterByAccount'
      ])
    ]);
    const now = Date.now();

    const nextLocalByAccount =
      prevLocal.last_updated_by_account && typeof prevLocal.last_updated_by_account === 'object'
        ? { ...prevLocal.last_updated_by_account }
        : {};
    nextLocalByAccount[safeAccount] = now;

    const localUpdates = {
      [`usage_${safeAccount}`]: usageData,
      last_active_account: safeAccount,
      last_updated: now,
      last_updated_by_account: nextLocalByAccount
    };
    const accountPromptState = readAccountPromptState(prevLocal, safeAccount);
    if (accountPromptState.progress >= 0.999) {
      clearPendingDeferredPromptTimer(safeAccount);
      Object.assign(localUpdates, buildAccountPromptStoragePatch(prevLocal, safeAccount, 0, 0));
    }

    await setLocalStorage(localUpdates);

    const nextStaleResetRetryByAccount = scheduleResetFollowUp(
      usageData,
      safeAccount,
      session.staleResetRetryByAccount
    );

    const nextSessionByAccount =
      session.lastExtractionByAccount && typeof session.lastExtractionByAccount === 'object'
        ? { ...session.lastExtractionByAccount }
        : {};
    nextSessionByAccount[safeAccount] = now;

    await setSessionState({
      extractionLockUntil: 0,
      extractionAccountIndex: null,
      lastExtractionTimestamp: now,
      lastExtractionByAccount: nextSessionByAccount,
      staleResetRetryByAccount: nextStaleResetRetryByAccount
    });

    await broadcastToChatTabs({
      action: 'SYNC_USAGE_DATA',
      data: usageData,
      accountIndex: safeAccount
    });
  }

  async function runBackgroundUsageExtraction({
    accountIndex = null,
    force = false,
    isReset = false,
    isNewWindow = false,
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
      const targetAccount = await resolveTargetAccountIndex(accountIndex);
      const usageKey = `usage_${targetAccount}`;
      const isDev = devLab ? await devLab.isDevModeEnabled() : false;
      const localKeys =
        isDev && devLab
          ? [
              'last_updated',
              'last_updated_by_account',
              'last_active_account',
              'customizerSettings',
              usageKey,
              devLab.DEV_QUOTA_SIM_KEY
            ]
          : [
              'last_updated',
              'last_updated_by_account',
              'last_active_account',
              'customizerSettings',
              usageKey
            ];
      const [session, local] = await Promise.all([getSessionState(), getLocalStorage(localKeys)]);

      const isUsageEnabled = local.customizerSettings?.modules?.usageTrackerEnabled !== false;
      if (!isUsageEnabled && !ignoreModuleDisabled) {
        await recordDevEvent({
          trigger,
          outcome: 'blocked',
          reason: 'disabled',
          accountIndex: targetAccount
        });
        return { started: false, reason: 'disabled', accountIndex: targetAccount };
      }

      if (session.extractionLockUntil > now) {
        await recordDevEvent({
          trigger,
          outcome: 'blocked',
          reason: 'in_progress',
          accountIndex: targetAccount
        });
        return { started: false, reason: 'in_progress', accountIndex: targetAccount };
      }

      const sessionNewWindowByAccount =
        session.lastNewWindowAttemptByAccount &&
        typeof session.lastNewWindowAttemptByAccount === 'object'
          ? { ...session.lastNewWindowAttemptByAccount }
          : {};

      if (!force) {
        if (isNewWindow) {
          // Allow immediate 1st-prompt fetch right after a reset-to-0% window,
          // while still preventing repeated new_window probes within 60s (e.g. free/0-credit prompts).
          const lastNewWinTs = sessionNewWindowByAccount[targetAccount] || 0;
          if (lastNewWinTs > 0 && now - lastNewWinTs < EXTRACTION_COOLDOWN_MS) {
            const cooldownRemainingMs = Math.max(0, EXTRACTION_COOLDOWN_MS - (now - lastNewWinTs));
            await recordDevEvent({
              trigger,
              outcome: 'blocked',
              reason: 'cooldown',
              accountIndex: targetAccount
            });
            return {
              started: false,
              reason: 'cooldown',
              cooldownRemainingMs,
              accountIndex: targetAccount
            };
          }
        } else {
          const cooldownMs = isReset ? RESET_REFRESH_COOLDOWN_MS : EXTRACTION_COOLDOWN_MS;
          const sessionByAccount =
            session.lastExtractionByAccount && typeof session.lastExtractionByAccount === 'object'
              ? session.lastExtractionByAccount
              : null;
          const hasSessionMap = Boolean(sessionByAccount && Object.keys(sessionByAccount).length > 0);
          const sessionAccountTs =
            sessionByAccount && typeof sessionByAccount[targetAccount] === 'number'
              ? sessionByAccount[targetAccount]
              : !hasSessionMap &&
                  (!local.last_active_account || String(local.last_active_account) === targetAccount)
                ? session.lastExtractionTimestamp || 0
                : 0;

          const localByAccount =
            local.last_updated_by_account && typeof local.last_updated_by_account === 'object'
              ? local.last_updated_by_account
              : null;
          const hasLocalMap = Boolean(localByAccount && Object.keys(localByAccount).length > 0);
          const localAccountTs =
            localByAccount && typeof localByAccount[targetAccount] === 'number'
              ? localByAccount[targetAccount]
              : !hasLocalMap &&
                  (!local.last_active_account || String(local.last_active_account) === targetAccount)
                ? local.last_updated || 0
                : 0;

          const lastTs = Math.max(sessionAccountTs, localAccountTs);
          const cachedResetEpoch =
            isReset && local[usageKey]?.current
              ? calculateResetEpochMs(local[usageKey].current)
              : null;
          const isFirstPostExpiryCheck = Boolean(
            isReset &&
              cachedResetEpoch &&
              now >= cachedResetEpoch &&
              lastTs > 0 &&
              lastTs < cachedResetEpoch
          );
          if (!isFirstPostExpiryCheck && lastTs > 0 && now - lastTs < cooldownMs) {
            const cooldownRemainingMs = Math.max(0, cooldownMs - (now - lastTs));
            await recordDevEvent({
              trigger,
              outcome: 'blocked',
              reason: 'cooldown',
              accountIndex: targetAccount
            });
            return {
              started: false,
              reason: 'cooldown',
              cooldownRemainingMs,
              accountIndex: targetAccount
            };
          }
        }
      }

      if (isNewWindow) {
        sessionNewWindowByAccount[targetAccount] = now;
      }

      // Local unpacked dev-only Mock /usage Server swaps ONLY the HTTP transport;
      // the full fetch -> HTML getUsageInfo parser -> commitUsageData -> error recovery pipeline is 100% identical.
      const simCfg = isDev && devLab ? local[devLab.DEV_QUOTA_SIM_KEY] : null;
      const useMockServer = Boolean(
        simCfg && simCfg.enabled && typeof devLab?.fetchSimulatedUsageResponse === 'function'
      );

      const nextSessionByAccount =
        session.lastExtractionByAccount && typeof session.lastExtractionByAccount === 'object'
          ? { ...session.lastExtractionByAccount }
          : {};
      nextSessionByAccount[targetAccount] = now;

      const nextSessionPatch = {
        extractionLockUntil: now + EXTRACTION_LOCK_TTL_MS,
        extractionAccountIndex: targetAccount,
        lastExtractionTimestamp: now,
        lastExtractionByAccount: nextSessionByAccount
      };
      if (isNewWindow) {
        nextSessionPatch.lastNewWindowAttemptByAccount = sessionNewWindowByAccount;
      }

      await setSessionState(nextSessionPatch);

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

        await commitUsageData(fetchRes.usageData, targetAccount);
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
        extractionAccountIndex: null
      });
      broadcastToChatTabs({
        action: 'USAGE_REFRESH_ENDED',
        accountIndex: targetAccount,
        reason: fetchRes.reason || 'fetch_failed'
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

  function isRollingWindowInactive(usageData, now = Date.now()) {
    const cur = usageData?.current;
    if (!cur || typeof cur !== 'object') return false;
    const pct =
      typeof cur.percentage === 'number' && Number.isFinite(cur.percentage) ? cur.percentage : null;
    if (pct === null || pct > 0) return false;
    if (typeof cur.resetsAtEpochMs === 'number' && Number.isFinite(cur.resetsAtEpochMs)) {
      return cur.resetsAtEpochMs <= now;
    }
    return !cur.resetTime;
  }

  function handleIncrementPromptCounter(accountIndex, modelInfo = null) {
    const job = async () => {
      const targetAccount = await resolveTargetAccountIndex(accountIndex);
      const usageKey = `usage_${targetAccount}`;
      const res = await getLocalStorage([
        'promptProgress',
        'promptCounter',
        'promptProgressByAccount',
        'promptCounterByAccount',
        'last_active_account',
        'promptRefreshThreshold',
        'customizerSettings',
        usageKey
      ]);
      const globalThreshold =
        res.promptRefreshThreshold !== undefined
          ? parseInt(res.promptRefreshThreshold, 10)
          : DEFAULT_PROMPT_REFRESH_THRESHOLD;
      const safeGlobalThreshold = isNaN(globalThreshold)
        ? DEFAULT_PROMPT_REFRESH_THRESHOLD
        : globalThreshold;
      const accountPrompt = readAccountPromptState(res, targetAccount, safeGlobalThreshold);

      const isUsageEnabled = res.customizerSettings?.modules?.usageTrackerEnabled !== false;
      if (!isUsageEnabled) {
        return {
          counter: accountPrompt.counter,
          progress: accountPrompt.progress,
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

      const quotaCfg = res.customizerSettings?.quota || {};
      const modelOverrides =
        quotaCfg.perModelOverridesEnabled === false ? {} : quotaCfg.modelPromptThresholds || {};
      const resolved = resolveModelPromptThreshold(modelInfo, modelOverrides, safeGlobalThreshold);
      const effectiveThreshold = resolved.threshold;

      const currentProgress = accountPrompt.progress;

      if (isNaN(effectiveThreshold) || effectiveThreshold <= 0) {
        return {
          counter: accountPrompt.counter,
          progress: currentProgress,
          threshold: 0,
          isOverride: resolved.isOverride,
          matchedKey: resolved.matchedKey,
          triggered: false
        };
      }

      const step = advanceWeightedPromptProgress(currentProgress, effectiveThreshold);
      const needsNewWindowRefresh = isRollingWindowInactive(res[usageKey], Date.now());

      if (step.triggered || needsNewWindowRefresh) {
        const extractionRes = await runBackgroundUsageExtraction({
          accountIndex: targetAccount,
          force: false,
          isNewWindow: needsNewWindowRefresh,
          trigger: needsNewWindowRefresh
            ? 'new_window'
            : resolved.matchedKey
              ? `prompt:${resolved.matchedKey}`
              : 'prompt'
        });
        if (extractionRes.started) {
          clearPendingDeferredPromptTimer(targetAccount);
          await setLocalStorage(buildAccountPromptStoragePatch(res, targetAccount, 0, 0));
          return {
            counter: 0,
            progress: 0,
            threshold: effectiveThreshold,
            isOverride: resolved.isOverride,
            matchedKey: resolved.matchedKey,
            triggered: true,
            newWindowRefresh: needsNewWindowRefresh
          };
        }
        if (step.triggered) {
          // Preserve prompt progress if refresh was blocked (cooldown/in_progress) or failed
          const retainedProgress = Math.min(0.999999, Math.max(currentProgress, 0.999999));
          const approxCounter = Math.min(
            effectiveThreshold,
            Math.max(1, Math.round(retainedProgress * effectiveThreshold))
          );
          await setLocalStorage(
            buildAccountPromptStoragePatch(res, targetAccount, retainedProgress, approxCounter)
          );
          const shouldDefer =
            extractionRes.reason === 'cooldown' ||
            isTransientPromptRefreshError(extractionRes.reason);
          if (shouldDefer) {
            scheduleDeferredPromptRefresh(
              targetAccount,
              (extractionRes.cooldownRemainingMs || EXTRACTION_COOLDOWN_MS) + 1000
            );
          }
          return {
            counter: approxCounter,
            progress: retainedProgress,
            threshold: effectiveThreshold,
            isOverride: resolved.isOverride,
            matchedKey: resolved.matchedKey,
            triggered: false,
            deferred: shouldDefer,
            reason: extractionRes.reason || ''
          };
        }
      }

      const approxCounter = Math.round(step.progress * effectiveThreshold);
      await setLocalStorage(
        buildAccountPromptStoragePatch(res, targetAccount, step.progress, approxCounter)
      );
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
    commitUsageData,
    scheduleResetFollowUp,
    handleResetAlarmTriggered,
    handleDeferredPromptRefresh,
    runBackgroundUsageExtraction,
    handleIncrementPromptCounter
  };
})();
