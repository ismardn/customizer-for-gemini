import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function buildMockUsageHtml({
  fiveHourlyPct = 0.35,
  fiveHourlyResetIso = '2026-06-15T23:30:00.000Z',
  weeklyPct = 0.25859004,
  weeklyResetIso = '2026-06-20T17:29:46.800428Z',
  escapeLevel = 1
} = {}) {
  const payload = {
    getUsageInfo: {
      subscriptionTier: 'TIER1',
      pools: [
        {
          poolType: 'GXU_FIVE_HOURLY',
          ...(fiveHourlyPct !== null && fiveHourlyPct !== undefined
            ? { percentageUsed: fiveHourlyPct }
            : {}),
          remainingCredits: '2392',
          ...(fiveHourlyResetIso ? { gxu: { windowRefreshesAt: fiveHourlyResetIso } } : {})
        },
        {
          poolType: 'GXU_WEEKLY',
          ...(weeklyPct !== undefined ? { percentageUsed: weeklyPct } : {}),
          remainingCredits: '35872',
          ...(weeklyResetIso ? { gxu: { windowRefreshesAt: weeklyResetIso } } : {})
        }
      ],
      useOverageAiCredits: false
    }
  };
  let serialized = JSON.stringify(payload);
  for (let i = 0; i < escapeLevel; i++) {
    serialized = JSON.stringify(serialized).slice(1, -1);
  }
  return `<!doctype html><html><body><script>window.__DATA__="${serialized}";</script></body></html>`;
}

function createBackgroundEnv(
  t,
  {
    localStorage = {},
    sessionStorage = {},
    fixedNow = new Date(2026, 5, 15, 22, 0, 0, 0).getTime(),
    devFlag = null,
    initialTabs = [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
    usageFetchHandler = null
  } = {}
) {
  const usageFetches = [];
  const mockFetch = async (url, init) => {
    const urlStr = String(url);
    if (urlStr.endsWith('/dev/dev-mode.local.json') && devFlag !== null) {
      return {
        ok: true,
        url: urlStr,
        async json() {
          return devFlag;
        }
      };
    }
    if (/^https:\/\/gemini\.google\.com\/u\/\d+\/usage/.test(urlStr)) {
      usageFetches.push({ url: urlStr, init });
      if (typeof usageFetchHandler === 'function') {
        return usageFetchHandler(urlStr, init, usageFetches.length);
      }
      const html = buildMockUsageHtml();
      return {
        ok: true,
        status: 200,
        url: urlStr,
        async text() {
          return html;
        }
      };
    }
    return { ok: false, status: 404, url: urlStr, async json() { throw new Error('Not found'); }, async text() { return ''; } };
  };

  const env = createExtensionSandbox({
    scripts: ['background.js'],
    chromeOptions: {
      localStorage,
      sessionStorage,
      initialTabs
    },
    fetch: mockFetch,
    fixedNow
  });
  t.after(() => env.cleanup());
  return {
    env,
    chrome: env.chrome,
    utils: env.context.GeminiCustomizerUtils,
    quotaEngine: env.context.GeminiQuotaEngine,
    usageFetches
  };
}

describe('quota-flow (background.js + utils.js)', () => {
  it('parses getUsageInfo HTML across escape levels and proto3 omitted 0% fields', (t) => {
    const t0 = new Date('2026-12-07T08:20:00.000Z').getTime();
    const { quotaEngine, utils } = createBackgroundEnv(t, { fixedNow: t0 });

    // Real single-escaped HTML (exact structure from Gemini /u/1/usage)
    const html1 = buildMockUsageHtml({
      fiveHourlyPct: 0.01,
      fiveHourlyResetIso: '2026-12-07T09:29:46.800309Z',
      weeklyPct: 0.25859004,
      weeklyResetIso: '2026-12-07T17:29:46.800428Z',
      escapeLevel: 1
    });
    const parsed1 = toHost(quotaEngine.parseUsageInfoFromHtml(html1, '1', t0));
    assert.equal(parsed1.accountIndex, '1');
    assert.equal(parsed1.current.percentage, 1);
    assert.equal(parsed1.current.resetsAtEpochMs, Date.parse('2026-12-07T09:29:46.800309Z'));
    assert.equal(parsed1.weekly.percentage, 26);
    assert.equal(parsed1.weekly.resetsAtEpochMs, Date.parse('2026-12-07T17:29:46.800428Z'));
    assert.ok(parsed1.weekly.resetTime.length > 0);
    // Exact weekly elapsed percentage uses resetsAtEpochMs directly
    const wkElapsed = utils.calculateElapsedPercentageWeekly(parsed1.weekly);
    assert.ok(wkElapsed >= 94 && wkElapsed <= 96);

    // Unescaped (level 0) and double-escaped (level 2)
    const parsed0 = toHost(quotaEngine.parseUsageInfoFromHtml(buildMockUsageHtml({ fiveHourlyPct: 0.64, escapeLevel: 0 }), '0', t0));
    assert.equal(parsed0.current.percentage, 64);
    const parsed2 = toHost(quotaEngine.parseUsageInfoFromHtml(buildMockUsageHtml({ fiveHourlyPct: 0.88, escapeLevel: 2 }), '2', t0));
    assert.equal(parsed2.current.percentage, 88);

    // Fresh 0% window where proto3 omits percentageUsed & windowRefreshesAt
    const freshHtml = buildMockUsageHtml({
      fiveHourlyPct: null,
      fiveHourlyResetIso: null,
      weeklyPct: 0.12,
      weeklyResetIso: '2026-12-14T09:00:00Z',
      escapeLevel: 1
    });
    const parsedFresh = toHost(quotaEngine.parseUsageInfoFromHtml(freshHtml, '0', t0));
    assert.equal(parsedFresh.current.percentage, 0);
    assert.equal(parsedFresh.current.resetsAtEpochMs, null);
    assert.equal(parsedFresh.current.resetTime, '');
    assert.equal(parsedFresh.weekly.percentage, 12);

    // Invalid HTML returns null cleanly
    assert.equal(quotaEngine.parseUsageInfoFromHtml('<html>no usage here</html>', '0', t0), null);
  });

  it('serializes concurrent extraction requests into at most one silent /usage fetch with zero tabs created', async (t) => {
    const { chrome, usageFetches } = createBackgroundEnv(t, {
      usageFetchHandler: async (url) => {
        await new Promise((r) => setTimeout(r, 25));
        return {
          ok: true,
          status: 200,
          url,
          async text() {
            return buildMockUsageHtml({ fiveHourlyPct: 0.42 });
          }
        };
      }
    });

    const [r1, r2, r3] = await Promise.all([
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'boot' }),
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'boot' }),
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'content_reset', isReset: true })
    ]);

    const startedCount = [r1, r2, r3].filter((r) => r && r.started).length;
    assert.equal(startedCount, 1, 'Exactly one concurrent extraction should start');
    assert.equal(usageFetches.length, 1, 'Only one silent /usage fetch should be sent');
    assert.equal(usageFetches[0].url, 'https://gemini.google.com/u/0/usage');
    assert.equal(chrome.tabs._createdTabs.length, 0, 'Silent fetch must never open background tabs');
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 42);
  });

  it('enforces 15s reset cooldown (including popup_reset) and 60s normal cooldown', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { env, chrome, usageFetches } = createBackgroundEnv(t, { fixedNow: t0 });

    const first = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        isReset: true,
        trigger: 'popup_reset'
      })
    );
    assert.equal(first.started, true);
    assert.equal(first.mode, 'fetch');
    assert.equal(usageFetches.length, 1);
    assert.equal(chrome.tabs._createdTabs.length, 0);

    // 5 seconds later: popup reopened -> must be blocked by 15s reset cooldown
    env.setNow(t0 + 5000);
    const blockedReset = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        isReset: true,
        trigger: 'popup_reset'
      })
    );
    assert.equal(blockedReset.started, false);
    assert.equal(blockedReset.reason, 'cooldown');
    assert.equal(usageFetches.length, 1);

    // 16 seconds later: reset refresh allowed, normal refresh still blocked by 60s cooldown
    env.setNow(t0 + 16000);
    const blockedNormal = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        isReset: false,
        trigger: 'content'
      })
    );
    assert.equal(blockedNormal.started, false);
    assert.equal(blockedNormal.reason, 'cooldown');

    const allowedReset = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        isReset: true,
        trigger: 'popup_reset'
      })
    );
    assert.equal(allowedReset.started, true);
    assert.equal(usageFetches.length, 2);
    assert.equal(chrome.tabs._createdTabs.length, 0);
  });

  it('tracks weighted cumulative prompt progress across Hydrogen (5), Neon (3), and disabled Flash (0)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome, usageFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      localStorage: {
        promptRefreshThreshold: 4,
        customizerSettings: {
          schemaVersion: 13,
          modules: { usageTrackerEnabled: true },
          quota: {
            modelPromptThresholds: {
              hydrogen: 5,
              neon: 3,
              flash: 0
            }
          }
        }
      }
    });

    // 2x Neon (2/3) + 1x Hydrogen (1/5) = 0.866667 -> no refresh yet
    const p1 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { modelSlug: 'neon' }
      })
    );
    assert.equal(p1.triggered, false);
    assert.equal(p1.threshold, 3);

    const p2 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { buttonLabel: 'Gemini 4 Neon' }
      })
    );
    assert.equal(p2.triggered, false);

    const p3 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { modelSlug: 'hydrogen' }
      })
    );
    assert.equal(p3.triggered, false);
    assert.equal(p3.threshold, 5);
    assert.equal(usageFetches.length, 0);

    // Disabled model (Flash = 0) does not advance or trigger
    const pDisabled = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { modelSlug: 'flash' }
      })
    );
    assert.equal(pDisabled.triggered, false);
    assert.equal(pDisabled.threshold, 0);
    assert.equal(usageFetches.length, 0);

    // 2nd Hydrogen (+0.2 -> 1.066667 >= 1) triggers exactly 1 silent /usage fetch and resets progress
    const p4 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { modelSlug: 'hydrogen' }
      })
    );
    assert.equal(p4.triggered, true);
    assert.equal(p4.progress, 0);
    assert.equal(usageFetches.length, 1);
    assert.equal(chrome.tabs._createdTabs.length, 0);
    assert.equal(chrome.storage.local.dump().promptProgress, 0);
  });

  it('operates Dev Quota Lab as a pull-only Mock /usage Server (no UI injection, +usage/prompt, stale lags, backup/restore)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const realUsage = {
      timestamp: t0 - 120000,
      accountIndex: '0',
      current: { percentage: 22, resetTime: '02:00', resetsAtEpochMs: t0 + 4 * 3600 * 1000 },
      weekly: { percentage: 11, resetTime: 'Monday at 09:00' }
    };

    const { env, chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      devFlag: { enabled: true },
      localStorage: {
        usage_0: realUsage,
        promptRefreshThreshold: 3,
        promptCounter: 0,
        promptProgress: 0
      }
    });

    // Enable Mock /usage Server via Dev Lab API — must NOT inject into Gemini UI cache
    const enableRes = toHost(
      await chrome.runtime.sendMessage({
        action: 'DEV_QUOTA_LAB_SET_SIM',
        sim: {
          enabled: true,
          currentPct: 20,
          weeklyPct: 50,
          resetAtEpochMs: t0 + 2 * 3600 * 1000,
          incrementPerPrompt: 10,
          incrementPerRefresh: 0,
          staleResetRemaining: 0,
          latencyMs: 0,
          clearCooldown: true
        }
      })
    );
    assert.equal(enableRes.ok, true);
    assert.equal(
      chrome.storage.local.dump().usage_0.current.percentage,
      22,
      'Configuring Mock Server must never inject directly into Gemini UI cache'
    );
    assert.equal(chrome.tabs._createdTabs.length, 0);

    // Legacy direct push action no longer exists
    const pushRes = toHost(
      await chrome.runtime.sendMessage({ action: 'DEV_QUOTA_LAB_PUSH_USAGE', payload: { currentPct: 99 } })
    );
    assert.deepStrictEqual(pushRes, { ok: false, error: 'unknown_lab_action' });

    // Prompts #1 & #2 increment Mock Server (+10% each: 20 -> 30 -> 40) without touching Gemini UI cache
    await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' });
    await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' });
    assert.equal(chrome.storage.local.dump().gem_dev_quota_sim.currentPct, 40);
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 22);
    assert.equal(chrome.tabs._createdTabs.length, 0);

    // Prompt #3 increments Mock Server to 50% AND hits threshold (3/3) -> Gemini pulls 50% from Mock Server!
    const p3 = toHost(
      await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' })
    );
    assert.equal(p3.triggered, true);
    assert.equal(chrome.tabs._createdTabs.length, 0, 'Simulator must never open Google /usage tabs');
    assert.equal(chrome.storage.local.dump().gem_dev_quota_sim.currentPct, 50);
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 50);
    assert.equal(chrome.storage.local.dump().usage_0.weekly.percentage, 50);

    // Stage expired 100% scenario with 1 stale lag on Mock Server -> Gemini UI stays at 50% until refresh!
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: {
        enabled: true,
        currentPct: 100,
        weeklyPct: 50,
        resetAtEpochMs: t0 - 10000,
        staleResetRemaining: 1,
        clearCooldown: true
      }
    });
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 50);

    // Refresh #1: pulls stale 100% from Mock Server (still 0 Google tabs)
    const simRefresh1 = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        isReset: true,
        trigger: 'content_reset'
      })
    );
    assert.equal(simRefresh1.started, true);
    assert.equal(simRefresh1.simulated, true);
    assert.equal(chrome.tabs._createdTabs.length, 0);
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 100);

    // Refresh #2 (after 16s reset cooldown): stale lag exhausted -> resets cleanly to 0%!
    env.setNow(t0 + 16000);
    const simRefresh2 = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        isReset: true,
        trigger: 'content_reset'
      })
    );
    assert.equal(simRefresh2.started, true);
    assert.equal(simRefresh2.simulated, true);
    assert.equal(chrome.tabs._createdTabs.length, 0);
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 0);
    assert.equal(
      chrome.storage.local.dump().usage_0.current.resetsAtEpochMs,
      t0 - 10000 + 5 * 3600 * 1000,
      'next 5h window should start exactly when the previous window ended (prevReset + 5h)'
    );

    // Stats recorded simulated requests and zero real requests
    const labState = toHost(await chrome.runtime.sendMessage({ action: 'DEV_QUOTA_LAB_GET_STATE' }));
    assert.equal(labState.stats.realRequests, 0);
    assert.ok(labState.stats.simulatedRequests >= 3);

    // Disable simulator -> original real usage snapshot is restored automatically!
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: { enabled: false }
    });
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 22);
    assert.equal(chrome.storage.local.dump().usage_0.weekly.percentage, 11);
  });

  it('routes Dev Quota Lab through the exact same HTML getUsageInfo parser, lock, and error-recovery pipeline as live Google', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { env, chrome, usageFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      devFlag: { enabled: true },
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }]
    });

    // 1. Concurrent lock during simulated latency (identical to live network RTT)
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: {
        enabled: true,
        currentPct: 62,
        weeklyPct: 31,
        resetAtEpochMs: t0 + 90 * 60 * 1000,
        latencyMs: 35,
        responseMode: 'ok',
        clearCooldown: true
      }
    });

    const [a, b] = await Promise.all([
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'manual' }),
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'manual' })
    ]);
    assert.equal([a, b].filter((r) => r?.started).length, 1);
    assert.equal([a, b].find((r) => !r?.started)?.reason, 'in_progress');
    assert.equal(usageFetches.length, 0, 'Mock server must never hit real Google');
    const saved = chrome.storage.local.dump().usage_0;
    assert.equal(saved.current.percentage, 62);
    assert.equal(saved.weekly.percentage, 31);
    assert.ok(typeof saved.weekly.resetsAtEpochMs === 'number' && saved.weekly.resetsAtEpochMs > t0);

    // 2. Mock HTTP 503 -> exact same fetch_http_503 recovery & USAGE_REFRESH_ENDED broadcast
    env.setNow(t0 + 70000);
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: { enabled: true, latencyMs: 0, responseMode: 'http_503', clearCooldown: true }
    });
    const r503 = toHost(
      await chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'manual' })
    );
    assert.equal(r503.started, false);
    assert.equal(r503.simulated, true);
    assert.equal(r503.reason, 'fetch_http_503');
    assert.equal(chrome.storage.session.dump().extractionLockUntil, 0);

    // 3. Mock Auth Redirect -> exact same fetch_auth_redirect reason
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: { enabled: true, latencyMs: 0, responseMode: 'auth_redirect', clearCooldown: true }
    });
    const rAuth = toHost(
      await chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'manual' })
    );
    assert.equal(rAuth.started, false);
    assert.equal(rAuth.reason, 'fetch_auth_redirect');

    // 4. Mock Malformed HTML -> exact same parse_failed reason
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: { enabled: true, latencyMs: 0, responseMode: 'parse_error', clearCooldown: true }
    });
    const rParse = toHost(
      await chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'manual' })
    );
    assert.equal(rParse.started, false);
    assert.equal(rParse.reason, 'parse_failed');
    assert.equal(usageFetches.length, 0);
    assert.equal(chrome.tabs._createdTabs.length, 0);
  });

  it('completely disables Dev Quota Lab APIs and simulation when dev/dev-mode.local.json is absent or disabled', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();

    // Case 1: flag file absent (default GitHub clone in Developer Mode)
    const { chrome: absentChrome, usageFetches: absentFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      devFlag: null,
      localStorage: {
        gem_dev_quota_sim: { enabled: true, currentPct: 99, latencyMs: 0 }
      }
    });

    const labResp = toHost(await absentChrome.runtime.sendMessage({ action: 'DEV_QUOTA_LAB_GET_STATE' }));
    assert.deepStrictEqual(labResp, { ok: false, error: 'dev_only' });

    const refreshResp = toHost(
      await absentChrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        trigger: 'manual'
      })
    );
    assert.equal(refreshResp.started, true);
    assert.equal(refreshResp.mode, 'fetch');
    assert.equal(refreshResp.simulated, undefined);
    assert.equal(absentFetches.length, 1);
    assert.equal(absentChrome.tabs._createdTabs.length, 0);
    assert.equal(absentChrome.storage.local.dump().gem_dev_quota_stats, undefined);

    // Case 2: flag file present with {"enabled": false}
    const { chrome: disabledChrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      devFlag: { enabled: false }
    });
    const labRespDisabled = toHost(
      await disabledChrome.runtime.sendMessage({ action: 'DEV_QUOTA_LAB_GET_STATE' })
    );
    assert.deepStrictEqual(labRespDisabled, { ok: false, error: 'dev_only' });
  });

  it('formats expired 0% windows as "--" instead of "Ready to reset"', (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { utils } = createBackgroundEnv(t, { fixedNow: t0 });

    assert.equal(
      utils.formatRemainingTime({ percentage: 0, resetsAtEpochMs: t0 - 5000 }),
      '--'
    );
    assert.equal(
      utils.formatRemainingTime({ percentage: 85, resetsAtEpochMs: t0 - 5000 }),
      'Ready to reset'
    );
  });

  it('scopes USAGE_REFRESH_STARTED, USAGE_REFRESH_ENDED, and SYNC_USAGE_DATA by accountIndex (P0 #1)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [
        { id: 1, url: 'https://gemini.google.com/u/0/app', active: true },
        { id: 2, url: 'https://gemini.google.com/u/1/app', active: false }
      ]
    });

    const resp = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        trigger: 'manual'
      })
    );
    assert.equal(resp.started, true);
    assert.equal(chrome.tabs._createdTabs.length, 0);

    const startedMsgs = chrome.tabs._sentMessages.filter(
      (m) => m.payload?.action === 'USAGE_REFRESH_STARTED'
    );
    assert.equal(startedMsgs.length, 2, 'Broadcast reaches open Gemini tabs');
    for (const msg of startedMsgs) {
      assert.equal(
        msg.payload.accountIndex,
        '0',
        'USAGE_REFRESH_STARTED must carry the target accountIndex'
      );
    }

    const syncMsgs = chrome.tabs._sentMessages.filter(
      (m) => m.payload?.action === 'SYNC_USAGE_DATA'
    );
    assert.equal(syncMsgs.length, 2);
    for (const msg of syncMsgs) {
      assert.equal(msg.payload.accountIndex, '0');
    }

    // Failed silent fetch (e.g. auth redirect) -> USAGE_REFRESH_ENDED must carry accountIndex and release lock
    const { chrome: chrome2 } = createBackgroundEnv(t, {
      fixedNow: t0 + 120000,
      initialTabs: [{ id: 10, url: 'https://gemini.google.com/u/1/app', active: true }],
      usageFetchHandler: async () => ({
        ok: true,
        status: 200,
        url: 'https://accounts.google.com/ServiceLogin',
        async text() {
          return '<html>Sign in</html>';
        }
      })
    });
    const resp2 = toHost(
      await chrome2.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '1',
        trigger: 'manual'
      })
    );
    assert.equal(resp2.started, false);
    assert.equal(resp2.reason, 'fetch_auth_redirect');
    assert.equal(chrome2.tabs._createdTabs.length, 0);

    const endedMsgs = chrome2.tabs._sentMessages.filter(
      (m) => m.payload?.action === 'USAGE_REFRESH_ENDED'
    );
    assert.ok(endedMsgs.length >= 1, 'USAGE_REFRESH_ENDED should fire when silent fetch fails');
    for (const msg of endedMsgs) {
      assert.equal(
        msg.payload.accountIndex,
        '1',
        'USAGE_REFRESH_ENDED must carry the target accountIndex'
      );
    }
  });

  it('recovers cleanly from HTTP errors or unparseable /usage HTML without opening tabs or leaving locks', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/2/app', active: true }],
      usageFetchHandler: async (url) => ({
        ok: false,
        status: 503,
        url,
        async text() {
          return 'Service Unavailable';
        }
      })
    });

    const resp = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '2',
        trigger: 'manual'
      })
    );
    assert.equal(resp.started, false);
    assert.equal(resp.reason, 'fetch_http_503');
    assert.equal(chrome.tabs._createdTabs.length, 0);

    const sessSnap = chrome.storage.session.dump();
    assert.equal(sessSnap.extractionLockUntil, 0);
    assert.equal(sessSnap.extractionAccountIndex, null);

    const endedMsgs = chrome.tabs._sentMessages.filter(
      (m) => m.payload?.action === 'USAGE_REFRESH_ENDED'
    );
    assert.ok(endedMsgs.length >= 1);
    assert.equal(endedMsgs[0].payload.accountIndex, '2');
  });

  it('gates check_gemini_usage and check_gemini_reset alarms on open Gemini tabs and module enabled state', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();

    // 1. No open Gemini tabs -> alarms must not fetch /usage
    const { chrome: noTabChrome, usageFetches: noTabFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: []
    });
    noTabChrome.alarms.onAlarm.emit({ name: 'check_gemini_usage' });
    noTabChrome.alarms.onAlarm.emit({ name: 'check_gemini_reset' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(noTabFetches.length, 0);

    // 2. Module disabled -> alarms must not fetch /usage even with open Gemini tab
    const { chrome: disabledChrome, usageFetches: disabledFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: false } }
      }
    });
    disabledChrome.alarms.onAlarm.emit({ name: 'check_gemini_usage' });
    disabledChrome.alarms.onAlarm.emit({ name: 'check_gemini_reset' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(disabledFetches.length, 0);

    // 3. Enabled + open Gemini tab -> check_gemini_reset runs silent fetch (0 tabs created)
    const { chrome: activeChrome, usageFetches: activeFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      }
    });
    activeChrome.alarms.onAlarm.emit({ name: 'check_gemini_reset' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(activeFetches.length, 1);
    assert.equal(activeFetches[0].url, 'https://gemini.google.com/u/0/usage');
    assert.equal(activeChrome.tabs._createdTabs.length, 0);
  });

  it('passively persists usage_X & schedules next reset alarm on USAGE_DATA_SAVED without closing user-opened /usage tab', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [
        { id: 1, url: 'https://gemini.google.com/u/1/app', active: false },
        { id: 7, url: 'https://gemini.google.com/u/1/usage', active: true }
      ]
    });

    const resetEpoch = t0 + 2 * 3600 * 1000;
    await chrome.runtime.sendMessage(
      {
        action: 'USAGE_DATA_SAVED',
        data: {
          timestamp: t0,
          accountIndex: '1',
          current: { percentage: 42, resetTime: '00:00', resetsAtEpochMs: resetEpoch },
          weekly: { percentage: 15, resetTime: 'Monday at 09:00' }
        }
      },
      { tab: { id: 7, url: 'https://gemini.google.com/u/1/usage' } }
    );
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(
      chrome.tabs._openTabs.some((tab) => tab.id === 7),
      true,
      'User-opened /usage tab must never be closed by passive capture'
    );
    const localSnap = chrome.storage.local.dump();
    assert.equal(localSnap.usage_1?.current?.percentage, 42);
    assert.equal(localSnap.last_active_account, '1');
    assert.equal(localSnap.last_updated, t0);
    assert.equal(chrome.storage.session.dump().extractionLockUntil, 0);
    assert.ok(
      chrome.alarms._alarms.has('check_gemini_reset:1'),
      'next account-scoped check_gemini_reset:1 alarm should be scheduled'
    );
  });

  it('targets the sender accountIndex when prompt completion triggers a silent extraction (/u/1)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome, usageFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [
        { id: 1, url: 'https://gemini.google.com/u/0/app', active: false },
        { id: 2, url: 'https://gemini.google.com/u/1/app', active: true }
      ],
      localStorage: {
        promptRefreshThreshold: 1,
        promptCounter: 0,
        promptProgress: 0
      }
    });

    const resp = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '1',
        modelInfo: { modelSlug: 'pro', label: 'Pro' }
      })
    );
    assert.equal(resp.triggered, true);
    assert.equal(usageFetches.length, 1);
    assert.equal(usageFetches[0].url, 'https://gemini.google.com/u/1/usage');
    assert.equal(chrome.tabs._createdTabs.length, 0);
  });

  it('resolves /app (without /u/N) to account 0, scopes cooldown & reset alarms per account, and avoids registering tabs.onRemoved (B6 & P2)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome, usageFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/app/abc123', active: true }],
      localStorage: {
        last_active_account: '1',
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      }
    });

    // P2: background.js must not register a dead tabs.onRemoved listener
    assert.equal(
      chrome.tabs.onRemoved._listeners.size,
      0,
      'tabs.onRemoved should have zero listeners'
    );

    // B6: focused /app tab resolves to account 0 (not last_active_account='1')
    const r0 = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        force: false,
        trigger: 'content'
      })
    );
    assert.equal(r0.started, true);
    assert.equal(r0.accountIndex, '0');
    assert.equal(usageFetches[0].url, 'https://gemini.google.com/u/0/usage');
    assert.ok(chrome.alarms._alarms.has('check_gemini_reset:0'));

    // B6: refreshing /u/0 must NOT trigger 60s cooldown on /u/1
    const r1 = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '1',
        force: false,
        trigger: 'content'
      })
    );
    assert.equal(r1.started, true);
    assert.equal(r1.accountIndex, '1');
    assert.equal(usageFetches[1].url, 'https://gemini.google.com/u/1/usage');
    assert.ok(chrome.alarms._alarms.has('check_gemini_reset:0'));
    assert.ok(chrome.alarms._alarms.has('check_gemini_reset:1'));

    // Second immediate non-forced refresh on /u/1 IS blocked by /u/1 cooldown
    const r1Blocked = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '1',
        force: false,
        trigger: 'content'
      })
    );
    assert.equal(r1Blocked.started, false);
    assert.equal(r1Blocked.reason, 'cooldown');
  });

  it('preserves promptProgress when a triggered refresh hits cooldown or fails (B6)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        promptRefreshThreshold: 2,
        promptCounter: 1,
        promptProgress: 0.5,
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      },
      usageFetchHandler: async (url) => ({
        ok: false,
        status: 503,
        url,
        async text() {
          return 'Service Unavailable';
        }
      })
    });

    const res = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0'
      })
    );
    assert.equal(res.triggered, false);
    assert.equal(res.reason, 'fetch_http_503');
    const localSnap = chrome.storage.local.dump();
    assert.ok(
      localSnap.promptProgress > 0.9,
      `promptProgress should be preserved near 1 on failed fetch, got ${localSnap.promptProgress}`
    );
    assert.ok(localSnap.promptCounter >= 1);
  });

  it('rounds 0.996 to 99% (not 100%) and parses non-GXU pool shapes while ignoring overage pools (B7)', (t) => {
    const { quotaEngine } = createBackgroundEnv(t);
    const { parseUsageInfoFromHtml } = quotaEngine;

    const nearFullHtml = buildMockUsageHtml({
      fiveHourlyPct: 0.996,
      fiveHourlyResetIso: '2026-06-16T03:00:00Z',
      weeklyPct: 1.0,
      weeklyResetIso: '2026-06-22T09:00:00Z'
    });
    const parsedNear = toHost(parseUsageInfoFromHtml(nearFullHtml, '0', Date.now()));
    assert.equal(parsedNear.current.percentage, 99, '0.996 should not round up to 100%');
    assert.equal(parsedNear.weekly.percentage, 100, '1.0 should remain 100%');

    const nonGxuInner = JSON.stringify({
      getUsageInfo: {
        pools: [
          {
            poolType: 'OVERAGE_AI_CREDITS',
            percentageUsed: 0.88,
            windowRefreshesAt: '2026-06-16T01:00:00Z'
          },
          {
            poolType: 'FIVE_HOUR_ROLLING',
            percentageUsed: 0.42,
            rollingWindow: { windowRefreshesAt: '2026-06-16T04:15:00Z' }
          },
          {
            poolType: 'SEVEN_DAY_QUOTA',
            percentageUsed: 0.25,
            quotaWindow: { resetsAt: '2026-06-22T10:00:00Z' }
          }
        ]
      }
    });
    const nonGxuHtml = `<script>var x="${JSON.stringify(nonGxuInner).slice(1, -1)}";</script>`;
    const parsedNonGxu = toHost(parseUsageInfoFromHtml(nonGxuHtml, '1', Date.now()));
    assert.equal(parsedNonGxu.current.percentage, 42);
    assert.equal(parsedNonGxu.current.resetsAtEpochMs, Date.parse('2026-06-16T04:15:00Z'));
    assert.equal(parsedNonGxu.weekly.percentage, 25);
    assert.equal(parsedNonGxu.weekly.resetsAtEpochMs, Date.parse('2026-06-22T10:00:00Z'));
  });

  it('Quota Lab Clear Cooldown & Reset Prompts do NOT wipe stats or event log (B4)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      devFlag: { enabled: true },
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        promptProgress: 0.66,
        promptCounter: 2,
        last_updated: t0,
        last_updated_by_account: { 0: t0 },
        gem_dev_quota_stats: {
          startedAt: t0 - 10000,
          realRequests: 3,
          simulatedRequests: 5,
          blockedCount: 2,
          byTrigger: { manual: 3 },
          byReason: { cooldown: 2 },
          events: [{ ts: t0 - 1000, trigger: 'manual', outcome: 'started' }]
        }
      }
    });

    // Clear Cooldown only -> stats & event log MUST survive
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_RESET_STATS',
      resetStats: false,
      clearCooldown: true
    });
    let localSnap = chrome.storage.local.dump();
    assert.equal(localSnap.last_updated, 0);
    assert.equal(localSnap.gem_dev_quota_stats.realRequests, 3);
    assert.equal(localSnap.gem_dev_quota_stats.events.length, 1);

    // Reset Prompts only -> stats & event log MUST survive
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_RESET_STATS',
      resetStats: false,
      resetPromptProgress: true
    });
    localSnap = chrome.storage.local.dump();
    assert.equal(localSnap.promptProgress, 0);
    assert.equal(localSnap.promptCounter, 0);
    assert.equal(localSnap.gem_dev_quota_stats.simulatedRequests, 5);
    assert.equal(localSnap.gem_dev_quota_stats.events.length, 1);

    // Explicit Reset Stats -> resets stats & event log
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_RESET_STATS',
      resetStats: true
    });
    localSnap = chrome.storage.local.dump();
    assert.equal(localSnap.gem_dev_quota_stats.realRequests, 0);
    assert.equal(localSnap.gem_dev_quota_stats.events.length, 0);
  });

  it('fetches immediately on the 1st prompt after a 5h window reset (0% / no resetTime) to discover the new window clock', async (t) => {
    const t0 = new Date(2026, 5, 15, 18, 0, 0, 0).getTime();
    const tResetDone = t0;
    const tFirstPrompt = t0 + 3 * 1000; // Only 3s after reset-to-0% -> must NOT be blocked by reset cooldown!
    const nextWindowIso = new Date(tFirstPrompt + 5 * 3600 * 1000).toISOString();

    let returnStillZero = false;
    const { env, chrome, usageFetches } = createBackgroundEnv(t, {
      fixedNow: tFirstPrompt,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        promptRefreshThreshold: 5,
        promptCounter: 0,
        promptProgress: 0,
        last_updated: tResetDone,
        last_updated_by_account: { 0: tResetDone },
        usage_0: {
          timestamp: tResetDone,
          accountIndex: '0',
          current: { percentage: 0, resetTime: '', resetsAtEpochMs: null },
          weekly: { percentage: 18, resetTime: 'Jun 22 at 09:00' }
        },
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      },
      usageFetchHandler: async (url) => ({
        ok: true,
        status: 200,
        url,
        async text() {
          return buildMockUsageHtml(
            returnStillZero
              ? {
                  fiveHourlyPct: null,
                  fiveHourlyResetIso: '',
                  weeklyPct: 0.19,
                  weeklyResetIso: '2026-06-22T09:00:00.000Z'
                }
              : {
                  fiveHourlyPct: 0.05,
                  fiveHourlyResetIso: nextWindowIso,
                  weeklyPct: 0.19,
                  weeklyResetIso: '2026-06-22T09:00:00.000Z'
                }
          );
        }
      })
    });

    // 1st prompt (even 3s after reset, with threshold=5) immediately triggers new_window fetch and populates the new 5h reset time!
    const p1 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0'
      })
    );
    assert.equal(p1.triggered, true);
    assert.equal(p1.newWindowRefresh, true);
    assert.equal(p1.progress, 0);
    assert.equal(usageFetches.length, 1);

    const updatedUsage = chrome.storage.local.dump().usage_0;
    assert.equal(updatedUsage.current.percentage, 5);
    assert.equal(updatedUsage.current.resetsAtEpochMs, Date.parse(nextWindowIso));
    assert.ok(chrome.alarms._alarms.has('check_gemini_reset:0'));

    // 2nd prompt (now inside an active 5h window) returns to normal threshold=5 cadence (no fetch!)
    env.setNow(tFirstPrompt + 90 * 1000);
    const p2 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0'
      })
    );
    assert.equal(p2.triggered, false);
    assert.equal(usageFetches.length, 1);

    // Anti-spam: if a new_window probe still gets 0% (e.g. free prompt), a second probe 10s later IS throttled for 60s
    returnStillZero = true;
    await chrome.storage.local.set({
      usage_0: {
        timestamp: tFirstPrompt + 90 * 1000,
        accountIndex: '0',
        current: { percentage: 0, resetTime: '', resetsAtEpochMs: null },
        weekly: { percentage: 19, resetTime: 'Jun 22 at 09:00' }
      }
    });
    const pProbe1 = toHost(
      await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' })
    );
    assert.equal(pProbe1.triggered, true);
    assert.equal(usageFetches.length, 2);

    env.setNow(tFirstPrompt + 100 * 1000); // only 10s later -> blocked by 60s new_window anti-spam
    const pProbe2 = toHost(
      await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' })
    );
    assert.equal(pProbe2.triggered, false);
    assert.equal(usageFetches.length, 2);

    // If prompt auto-refresh is explicitly disabled (threshold=0), 1st prompt after reset must NOT fetch
    await chrome.storage.local.set({
      promptRefreshThreshold: 0,
      usage_0: {
        timestamp: tFirstPrompt + 180 * 1000,
        accountIndex: '0',
        current: { percentage: 0, resetTime: '', resetsAtEpochMs: null },
        weekly: { percentage: 19, resetTime: 'Jun 22 at 09:00' }
      }
    });
    env.setNow(tFirstPrompt + 180 * 1000);
    const pDisabled = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0'
      })
    );
    assert.equal(pDisabled.triggered, false);
    assert.equal(usageFetches.length, 2);
  });

  it('auto-refreshes immediately on first post-expiry reset even if a refresh happened 8s earlier, and schedules retry alarm on stale expired responses', async (t) => {
    const tReset = new Date(2026, 5, 15, 19, 0, 0, 0).getTime();
    const tBefore = tReset - 8 * 1000; // 8s before expiry (< 15s cooldown)
    const tAfter = tReset + 2 * 1000; // 2s after expiry

    let staleResponsesLeft = 1;
    const { env, chrome, quotaEngine, usageFetches } = createBackgroundEnv(t, {
      fixedNow: tBefore,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      },
      usageFetchHandler: async (url) => ({
        ok: true,
        status: 200,
        url,
        async text() {
          if (staleResponsesLeft > 0) {
            staleResponsesLeft--;
            return buildMockUsageHtml({
              fiveHourlyPct: 0.9,
              fiveHourlyResetIso: new Date(tReset).toISOString(),
              weeklyPct: 0.2,
              weeklyResetIso: '2026-06-22T09:00:00.000Z'
            });
          }
          return buildMockUsageHtml({
            fiveHourlyPct: null,
            fiveHourlyResetIso: '',
            weeklyPct: 0.2,
            weeklyResetIso: '2026-06-22T09:00:00.000Z'
          });
        }
      })
    });

    // 1. Refresh 8s before expiry -> caches 90% with reset at tReset
    const pre = toHost(
      await chrome.runtime.sendMessage({
        action: 'FORCE_REFRESH',
        accountIndex: '0'
      })
    );
    assert.equal(pre.started, true);
    assert.equal(usageFetches.length, 1);

    // 2. Move clock to 2s after expiry (only 10s since last refresh) -> reset_alarm MUST NOT be blocked by 15s cooldown!
    env.setNow(tAfter);
    const post = toHost(await quotaEngine.handleResetAlarmTriggered('0'));
    assert.equal(post.started, true, 'first post-expiry reset check must bypass pre-expiry cooldown');
    assert.equal(usageFetches.length, 2);
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 0);

    // 3. When commitUsageData receives an ALREADY-expired snapshot with usage > 0 (stale Google), it must schedule a retry alarm
    await quotaEngine.commitUsageData(
      {
        timestamp: tAfter,
        accountIndex: '0',
        current: { percentage: 100, resetTime: '19:00', resetsAtEpochMs: tReset },
        weekly: { percentage: 20, resetTime: 'Jun 22 at 09:00' }
      },
      '0'
    );
    assert.ok(
      chrome.alarms._alarms.has('check_gemini_reset:0'),
      'stale expired usage must schedule an automatic retry alarm'
    );
  });

  it('schedules a single deferred trailing refresh when prompts reach 3/3 during 60s cooldown, then resets progress to 0/3 when cooldown expires', async (t) => {
    const t0 = new Date(2026, 5, 15, 19, 0, 0, 0).getTime();
    const { env, chrome, quotaEngine, usageFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        promptRefreshThreshold: 3,
        promptCounter: 0,
        promptProgress: 0,
        last_updated: t0,
        last_updated_by_account: { 0: t0 },
        usage_0: {
          timestamp: t0,
          accountIndex: '0',
          current: { percentage: 0, resetTime: '00:00', resetsAtEpochMs: t0 + 5 * 3600 * 1000 },
          weekly: { percentage: 20, resetTime: 'Jun 22 at 09:00' }
        },
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      }
    });

    // Send 3 fast prompts within 30s of t0 -> hits 3/3 during 60s cooldown
    env.setNow(t0 + 10000);
    await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' });
    env.setNow(t0 + 20000);
    await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' });
    env.setNow(t0 + 30000);
    const p3 = toHost(
      await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' })
    );
    assert.equal(p3.triggered, false);
    assert.equal(p3.reason, 'cooldown');
    assert.equal(p3.deferred, true);
    assert.equal(usageFetches.length, 0);
    assert.ok(
      chrome.alarms._alarms.has('check_gemini_prompt_deferred:0'),
      'deferred prompt refresh alarm must be scheduled for end of cooldown'
    );

    // Once the 60s cooldown expires (+61s), the deferred refresh fires once and resets promptProgress to 0!
    env.setNow(t0 + 61000);
    const deferredRes = toHost(await quotaEngine.handleDeferredPromptRefresh('0'));
    assert.equal(deferredRes.started, true);
    assert.equal(usageFetches.length, 1);
    assert.equal(chrome.storage.local.dump().promptProgress, 0);
    assert.equal(chrome.storage.local.dump().promptCounter, 0);
  });

  it('ignores saved modelPromptThresholds when quota.perModelOverridesEnabled is false', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome, usageFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        promptRefreshThreshold: 2,
        promptCounter: 0,
        promptProgress: 0,
        customizerSettings: {
          modules: { usageTrackerEnabled: true },
          quota: {
            perModelOverridesEnabled: false,
            modelPromptThresholds: { flash: 0, pro: 10 }
          }
        }
      }
    });

    // Even with flash: 0 saved in modelPromptThresholds, global threshold (2) applies when toggle is OFF
    const p1 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { modelSlug: 'flash', label: 'Flash' }
      })
    );
    assert.equal(p1.threshold, 2);
    assert.equal(p1.isOverride, false);
    assert.equal(p1.triggered, false);

    const p2 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { modelSlug: 'flash', label: 'Flash' }
      })
    );
    assert.equal(p2.threshold, 2);
    assert.equal(p2.triggered, true);
    assert.equal(usageFetches.length, 1);
  });

  it('isolates promptProgressByAccount between /u/0 and /u/1 and recovers from transient 503 via deferred refresh', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    let failNext = true;
    const { env, chrome, quotaEngine, usageFetches } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [
        { id: 1, url: 'https://gemini.google.com/u/0/app', active: true },
        { id: 2, url: 'https://gemini.google.com/u/1/app', active: false }
      ],
      localStorage: {
        promptRefreshThreshold: 2,
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      },
      usageFetchHandler: async (url) => {
        if (failNext) {
          failNext = false;
          return {
            ok: false,
            status: 503,
            url,
            async text() {
              return 'Service Unavailable';
            }
          };
        }
        return {
          ok: true,
          status: 200,
          url,
          async text() {
            return buildMockUsageHtml({
              fiveHourlyPct: 0.25,
              fiveHourlyResetIso: '2026-06-16T03:00:00Z',
              weeklyPct: 0.1,
              weeklyResetIso: '2026-06-22T09:00:00Z'
            });
          }
        };
      }
    });

    // Account 0 sends 1/2 prompt, Account 1 sends 1/2 prompt -> isolated buckets
    await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' });
    await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '1' });

    const snap1 = toHost(chrome.storage.local.dump());
    assert.equal(snap1.promptProgressByAccount['0'], 0.5);
    assert.equal(snap1.promptProgressByAccount['1'], 0.5);

    // Account 0 hits 2/2 and fails on transient HTTP 503 -> schedules deferred retry without clobbering account 1
    const p2Acc0 = toHost(
      await chrome.runtime.sendMessage({ action: 'INCREMENT_PROMPT_COUNTER', accountIndex: '0' })
    );
    assert.equal(p2Acc0.triggered, false);
    assert.equal(p2Acc0.reason, 'fetch_http_503');
    assert.equal(p2Acc0.deferred, true);
    assert.ok(chrome.alarms._alarms.has('check_gemini_prompt_deferred:0'));

    // Account 1 refreshes cleanly -> resets ONLY account 1, keeping account 0's deferred progress intact
    await quotaEngine.commitUsageData(
      { current: { percentage: 10, resetTime: 'Resets in 5h' }, weekly: null },
      '1'
    );
    const snap2 = toHost(chrome.storage.local.dump());
    assert.ok(snap2.promptProgressByAccount['0'] >= 0.999);
    assert.equal(snap2.promptProgressByAccount['1'], 0.5);

    // After cooldown expires (+61s), deferred refresh for account 0 succeeds and resets account 0 to 0
    env.setNow(t0 + 61000);
    const deferred = toHost(await quotaEngine.handleDeferredPromptRefresh('0'));
    assert.equal(deferred.started, true);
    assert.equal(usageFetches.length, 2);
    const snap3 = toHost(chrome.storage.local.dump());
    assert.equal(snap3.promptProgressByAccount['0'], 0);
    assert.equal(snap3.promptProgressByAccount['1'], 0.5);
  });

  it('persists staleResetRetryByAccount in session storage across MV3 SW restarts to prevent infinite retry loops', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const expiredUsage = {
      current: {
        percentage: 42,
        resetTime: 'Resets Jun 15, 9:00 PM',
        resetsAtEpochMs: t0 - 60000
      },
      weekly: null
    };

    // Simulate 5 consecutive SW wakeups seeing the same stale expired snapshot with shared session storage
    let persistedSession = {};
    for (let attempt = 0; attempt < 5; attempt++) {
      const { chrome, quotaEngine } = createBackgroundEnv(t, {
        fixedNow: t0 + attempt * 65000,
        sessionStorage: persistedSession,
        localStorage: {
          customizerSettings: { modules: { usageTrackerEnabled: true } }
        }
      });

      await quotaEngine.commitUsageData(expiredUsage, '0');
      persistedSession = toHost(chrome.storage.session.dump());

      if (attempt < 4) {
        assert.ok(
          chrome.alarms._alarms.has('check_gemini_reset:0'),
          `attempt ${attempt + 1} should schedule backoff retry alarm`
        );
        assert.equal(persistedSession.staleResetRetryByAccount['0'].count, attempt + 1);
      } else {
        assert.equal(
          chrome.alarms._alarms.has('check_gemini_reset:0'),
          false,
          '5th attempt after exhausting backoff must stop scheduling retry alarms'
        );
      }
    }
  });
});
