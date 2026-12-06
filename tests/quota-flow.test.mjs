import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function createBackgroundEnv(
  t,
  {
    localStorage = {},
    sessionStorage = {},
    fixedNow = new Date(2026, 5, 15, 22, 0, 0, 0).getTime(),
    devFlag = null,
    initialTabs = [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }]
  } = {}
) {
  const mockFetch = async (url) => {
    if (String(url).endsWith('/dev/dev-mode.local.json') && devFlag !== null) {
      return {
        ok: true,
        async json() {
          return devFlag;
        }
      };
    }
    return { ok: false, status: 404, async json() { throw new Error('Not found'); } };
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
  return { env, chrome: env.chrome, utils: env.context.GeminiCustomizerUtils };
}

describe('quota-flow (background.js + utils.js)', () => {
  it('serializes concurrent extraction requests so at most one /usage tab is ever created', async (t) => {
    const { chrome } = createBackgroundEnv(t);

    const [r1, r2, r3] = await Promise.all([
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'boot' }),
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'boot' }),
      chrome.runtime.sendMessage({ action: 'REQUEST_USAGE_REFRESH', accountIndex: '0', trigger: 'content_reset', isReset: true })
    ]);

    const startedCount = [r1, r2, r3].filter((r) => r && r.started).length;
    assert.equal(startedCount, 1, 'Exactly one concurrent extraction should start');
    assert.equal(chrome.tabs._createdTabs.length, 1, 'Only one /usage tab should be created');
    assert.equal(chrome.tabs._createdTabs[0].url, 'https://gemini.google.com/u/0/usage');
  });

  it('enforces 15s reset cooldown (including popup_reset) and 60s normal cooldown', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { env, chrome } = createBackgroundEnv(t, { fixedNow: t0 });

    const first = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '0',
        isReset: true,
        trigger: 'popup_reset'
      })
    );
    assert.equal(first.started, true);
    assert.equal(chrome.tabs._createdTabs.length, 1);

    // Complete extraction (closes tab and releases lock)
    await chrome.runtime.sendMessage(
      {
        action: 'USAGE_DATA_SAVED',
        data: {
          timestamp: t0 + 1000,
          accountIndex: '0',
          current: { percentage: 100, resetTime: '22:00', resetsAtEpochMs: t0 - 1000 },
          weekly: { percentage: 40, resetTime: 'Monday at 09:00' }
        }
      },
      { tab: { id: first.tabId } }
    );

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
    assert.equal(chrome.tabs._createdTabs.length, 1);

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
    assert.equal(chrome.tabs._createdTabs.length, 2);
  });

  it('tracks weighted cumulative prompt progress across Hydrogen (5), Neon (3), and disabled Flash (0)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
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
    assert.equal(chrome.tabs._createdTabs.length, 0);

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
    assert.equal(chrome.tabs._createdTabs.length, 0);

    // 2nd Hydrogen (+0.2 -> 1.066667 >= 1) triggers exactly 1 /usage tab and resets progress
    const p4 = toHost(
      await chrome.runtime.sendMessage({
        action: 'INCREMENT_PROMPT_COUNTER',
        accountIndex: '0',
        modelInfo: { modelSlug: 'hydrogen' }
      })
    );
    assert.equal(p4.triggered, true);
    assert.equal(p4.progress, 0);
    assert.equal(chrome.tabs._createdTabs.length, 1);
    assert.equal(chrome.storage.local.dump().promptProgress, 0);
  });

  it('supports dev-only dry-run simulation with zero Google tabs, stale reset lags, and backup/restore', async (t) => {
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
      localStorage: { usage_0: realUsage }
    });

    // Enable dry-run simulator via Dev Lab API
    const enableRes = toHost(
      await chrome.runtime.sendMessage({
        action: 'DEV_QUOTA_LAB_SET_SIM',
        sim: { enabled: true, latencyMs: 0, incrementPerRefresh: 15, staleResetRemaining: 1 }
      })
    );
    assert.equal(enableRes.ok, true);

    // Inject expired 100% scenario with 1 stale lag
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_PUSH_USAGE',
      payload: {
        currentPct: 100,
        weeklyPct: 50,
        resetAtEpochMs: t0 - 10000,
        staleResetRemaining: 1,
        clearCooldown: true
      }
    });
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 100);
    assert.equal(chrome.tabs._createdTabs.length, 0, 'Simulator must never open Google /usage tabs');

    // Refresh #1: stale lag -> stays at 100% (still 0 Google tabs)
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
    assert.equal(chrome.storage.local.dump().usage_0.current.resetsAtEpochMs, null);

    // Stats recorded simulated requests and zero real requests
    const labState = toHost(await chrome.runtime.sendMessage({ action: 'DEV_QUOTA_LAB_GET_STATE' }));
    assert.equal(labState.stats.realRequests, 0);
    assert.ok(labState.stats.simulatedRequests >= 2);

    // Disable simulator -> original real usage snapshot is restored automatically!
    await chrome.runtime.sendMessage({
      action: 'DEV_QUOTA_LAB_SET_SIM',
      sim: { enabled: false }
    });
    assert.equal(chrome.storage.local.dump().usage_0.current.percentage, 22);
    assert.equal(chrome.storage.local.dump().usage_0.weekly.percentage, 11);
  });

  it('completely disables Dev Quota Lab APIs and simulation when dev/dev-mode.local.json is absent or disabled', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();

    // Case 1: flag file absent (default GitHub clone in Developer Mode)
    const { chrome: absentChrome } = createBackgroundEnv(t, {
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
    assert.equal(refreshResp.simulated, undefined);
    assert.equal(absentChrome.tabs._createdTabs.length, 1);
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

    const usageTabId = chrome.tabs._createdTabs[0].id;
    await chrome.runtime.sendMessage(
      {
        action: 'USAGE_DATA_SAVED',
        data: {
          timestamp: t0,
          accountIndex: '0',
          current: { percentage: 35, resetTime: '23:30', resetsAtEpochMs: t0 + 3600000 },
          weekly: { percentage: 12, resetTime: 'Monday at 09:00' }
        }
      },
      { tab: { id: usageTabId, url: 'https://gemini.google.com/u/0/usage' } }
    );

    const syncMsgs = chrome.tabs._sentMessages.filter(
      (m) => m.payload?.action === 'SYNC_USAGE_DATA'
    );
    assert.equal(syncMsgs.length, 2);
    for (const msg of syncMsgs) {
      assert.equal(msg.payload.accountIndex, '0');
    }

    // Trigger another refresh and simulate premature tab close -> USAGE_REFRESH_ENDED must also carry accountIndex
    const { chrome: chrome2 } = createBackgroundEnv(t, {
      fixedNow: t0 + 120000,
      initialTabs: [{ id: 10, url: 'https://gemini.google.com/u/1/app', active: true }]
    });
    const resp2 = toHost(
      await chrome2.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '1',
        trigger: 'manual'
      })
    );
    assert.equal(resp2.started, true);
    const createdUsageId = chrome2.tabs._createdTabs[0].id;
    chrome2.tabs.onRemoved.emit(createdUsageId);
    await new Promise((r) => setTimeout(r, 15));

    const endedMsgs = chrome2.tabs._sentMessages.filter(
      (m) => m.payload?.action === 'USAGE_REFRESH_ENDED'
    );
    assert.ok(endedMsgs.length >= 1, 'USAGE_REFRESH_ENDED should fire when /usage tab closes early');
    for (const msg of endedMsgs) {
      assert.equal(
        msg.payload.accountIndex,
        '1',
        'USAGE_REFRESH_ENDED must carry the target accountIndex'
      );
    }
  });

  it('recovers from stuck /usage extraction via cleanup_extraction_tab alarm and clears the lock', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/2/app', active: true }]
    });

    const resp = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '2',
        trigger: 'manual'
      })
    );
    assert.equal(resp.started, true);
    assert.equal(chrome.tabs._createdTabs.length, 1);
    const usageTabId = chrome.tabs._createdTabs[0].id;
    assert.ok(chrome.tabs._openTabs.some((tab) => tab.id === usageTabId));

    // Simulate watchdog alarm firing when /usage never returned USAGE_DATA_SAVED
    chrome.alarms.onAlarm.emit({ name: 'cleanup_extraction_tab' });
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(
      chrome.tabs._openTabs.some((tab) => tab.id === usageTabId),
      false,
      'stuck /usage tab must be closed by watchdog alarm'
    );
    const sessSnap = chrome.storage.session.dump();
    assert.equal(sessSnap.extractionLockUntil, 0);
    assert.equal(sessSnap.extractionTabId, null);

    const endedMsgs = chrome.tabs._sentMessages.filter(
      (m) => m.payload?.action === 'USAGE_REFRESH_ENDED'
    );
    assert.ok(endedMsgs.length >= 1);
    assert.equal(endedMsgs[0].payload.accountIndex, '2');
  });

  it('gates check_gemini_usage and check_gemini_reset alarms on open Gemini tabs and module enabled state', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();

    // 1. No open Gemini tabs -> alarms must not open /usage
    const { chrome: noTabChrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: []
    });
    noTabChrome.alarms.onAlarm.emit({ name: 'check_gemini_usage' });
    noTabChrome.alarms.onAlarm.emit({ name: 'check_gemini_reset' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(noTabChrome.tabs._createdTabs.length, 0);

    // 2. Module disabled -> alarms must not open /usage even with open Gemini tab
    const { chrome: disabledChrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: false } }
      }
    });
    disabledChrome.alarms.onAlarm.emit({ name: 'check_gemini_usage' });
    disabledChrome.alarms.onAlarm.emit({ name: 'check_gemini_reset' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(disabledChrome.tabs._createdTabs.length, 0);

    // 3. Enabled + open Gemini tab -> check_gemini_reset opens /usage
    const { chrome: activeChrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/0/app', active: true }],
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      }
    });
    activeChrome.alarms.onAlarm.emit({ name: 'check_gemini_reset' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(activeChrome.tabs._createdTabs.length, 1);
    assert.equal(activeChrome.tabs._createdTabs[0].url, 'https://gemini.google.com/u/0/usage');
  });

  it('closes extraction tab, persists usage_X & metadata, clears lock, and schedules next reset alarm on USAGE_DATA_SAVED', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
      fixedNow: t0,
      initialTabs: [{ id: 1, url: 'https://gemini.google.com/u/1/app', active: true }]
    });

    const resp = toHost(
      await chrome.runtime.sendMessage({
        action: 'REQUEST_USAGE_REFRESH',
        accountIndex: '1',
        trigger: 'manual'
      })
    );
    assert.equal(resp.started, true);
    const usageTabId = chrome.tabs._createdTabs[0].id;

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
      { tab: { id: usageTabId, url: 'https://gemini.google.com/u/1/usage' } }
    );
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(
      chrome.tabs._openTabs.some((tab) => tab.id === usageTabId),
      false,
      'extraction tab should be closed after USAGE_DATA_SAVED'
    );
    const localSnap = chrome.storage.local.dump();
    assert.equal(localSnap.usage_1?.current?.percentage, 42);
    assert.equal(localSnap.last_active_account, '1');
    assert.equal(localSnap.last_updated, t0);
    assert.equal(chrome.storage.session.dump().extractionLockUntil, 0);
    assert.ok(
      chrome.alarms._alarms.has('check_gemini_reset'),
      'next check_gemini_reset alarm should be scheduled'
    );
  });

  it('targets the sender accountIndex when prompt completion triggers an extraction (/u/1)', async (t) => {
    const t0 = new Date(2026, 5, 15, 22, 0, 0, 0).getTime();
    const { chrome } = createBackgroundEnv(t, {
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
    assert.equal(chrome.tabs._createdTabs.length, 1);
    assert.equal(chrome.tabs._createdTabs[0].url, 'https://gemini.google.com/u/1/usage');
  });
});
