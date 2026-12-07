import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function loadUtils(t, options = {}) {
  const env = createExtensionSandbox({
    scripts: ['src/shared/utils.js'],
    ...options
  });
  t.after(() => env.cleanup());
  return { utils: env.context.GeminiCustomizerUtils, env };
}

describe('utils.js', () => {
  it('classifies quota usage status thresholds', (t) => {
    const { utils } = loadUtils(t);

    assert.equal(utils.getQuotaStatusClass(0), 'status-green');
    assert.equal(utils.getQuotaStatusClass(59), 'status-green');
    assert.equal(utils.getQuotaStatusClass(60), 'status-orange');
    assert.equal(utils.getQuotaStatusClass(84), 'status-orange');
    assert.equal(utils.getQuotaStatusClass(85), 'status-red');
    assert.equal(utils.getQuotaStatusClass(100), 'status-red');
  });

  it('normalizes multilingual reset date strings to English', (t) => {
    const { utils } = loadUtils(t);

    assert.equal(utils.formatToEnglishDateString('le 15 janv. à 14h30'), 'Jan 15 at 14:30');
    assert.equal(utils.formatToEnglishDateString('lundi à 09h15'), 'Monday at 09:15');
    assert.equal(utils.formatToEnglishDateString('am 3. März um 18:00 Uhr'), 'Mar 3 at 18:00');
    assert.equal(utils.formatToEnglishDateString('el 20 de diciembre a las 21:45'), 'Dec 20 at 21:45');
    assert.equal(utils.formatToEnglishDateString(''), '');
  });

  it('computes 5h reset epoch timestamps including 12h/24h formats and midnight rollover', (t) => {
    // Fixed local time: 2026-06-15 22:00:00
    const fixedNow = new Date(2026, 5, 15, 22, 0, 0, 0);
    const { utils } = loadUtils(t, { fixedNow });

    // 23:30 same day (1h30m away)
    const sameDay = utils.calculateResetEpochMsFromTimeString('23:30');
    assert.equal(sameDay, new Date(2026, 5, 15, 23, 30, 0, 0).getTime());

    // 01:30 next day (3h30m away -> rolls over past midnight)
    const nextDay = utils.calculateResetEpochMsFromTimeString('1:30 AM');
    assert.equal(nextDay, new Date(2026, 5, 16, 1, 30, 0, 0).getTime());

    // French format "à 23h45"
    const french = utils.calculateResetEpochMsFromTimeString('à 23h45');
    assert.equal(french, new Date(2026, 5, 15, 23, 45, 0, 0).getTime());

    // Explicit resetsAtEpochMs takes precedence over resetTime string
    const explicitMs = fixedNow.getTime() + 90 * 60 * 1000;
    assert.equal(
      utils.calculateResetEpochMs({ resetsAtEpochMs: explicitMs, resetTime: '23:59' }),
      explicitMs
    );
    assert.equal(utils.calculateResetEpochMs(null), null);
  });

  it('formats remaining time and 5h elapsed percentage accurately', (t) => {
    const fixedNow = new Date(2026, 5, 15, 12, 0, 0, 0);
    const nowMs = fixedNow.getTime();
    const { utils } = loadUtils(t, { fixedNow });

    assert.equal(utils.formatRemainingTime(null), '--');
    assert.equal(utils.formatRemainingTime({ resetsAtEpochMs: nowMs - 1000 }), 'Ready to reset');
    assert.equal(utils.formatRemainingTime({ resetsAtEpochMs: nowMs + 30_000 }), '< 1m remaining');
    assert.equal(utils.formatRemainingTime({ resetsAtEpochMs: nowMs + 15 * 60_000 }), '15m remaining');
    assert.equal(
      utils.formatRemainingTime({ resetsAtEpochMs: nowMs + (2 * 60 + 30) * 60_000 }),
      '2h 30m remaining'
    );

    // 2.5h remaining out of 5h window => 50% elapsed
    assert.equal(
      utils.calculateElapsedPercentage5h({ resetsAtEpochMs: nowMs + 2.5 * 3600 * 1000 }),
      50
    );
    assert.equal(utils.calculateElapsedPercentage5h({ resetsAtEpochMs: nowMs - 5000 }), 100);
    assert.equal(
      utils.calculateElapsedPercentage5h({ resetsAtEpochMs: nowMs + 6 * 3600 * 1000 }),
      0
    );
  });

  it('calculates weekly elapsed percentage from localized dates and weekdays', (t) => {
    // 2026-06-15 is a Monday at 12:00 local time
    const fixedNow = new Date(2026, 5, 15, 12, 0, 0, 0);
    const { utils } = loadUtils(t, { fixedNow });

    // 3.5 days remaining (Fri Jun 19 at 00:00) => 50% elapsed of 7-day window
    assert.equal(
      utils.calculateElapsedPercentageWeekly({ resetTime: 'le 19 juin à 00h00' }),
      50
    );

    // Next Wednesday 12:00 (2 days away) => 5/7 ≈ 71% elapsed
    assert.equal(
      utils.calculateElapsedPercentageWeekly({ resetTime: 'mercredi à 12h00' }),
      71
    );

    assert.equal(utils.calculateElapsedPercentageWeekly(null), null);
    assert.equal(utils.calculateElapsedPercentageWeekly({ resetTime: 'unparseable' }), null);

    // B7: expired 0% windows should hide the elapsed marker (null) instead of showing 100%
    const expiredTs = fixedNow.getTime() - 60000;
    assert.equal(
      utils.calculateElapsedPercentage5h({ percentage: 0, resetsAtEpochMs: expiredTs }),
      null
    );
    assert.equal(
      utils.calculateElapsedPercentage5h({ percentage: 45, resetsAtEpochMs: expiredTs }),
      100
    );
    assert.equal(
      utils.calculateElapsedPercentageWeekly({ percentage: 0, resetsAtEpochMs: expiredTs }),
      null
    );
    assert.equal(
      utils.calculateElapsedPercentageWeekly({ percentage: 25, resetsAtEpochMs: expiredTs }),
      100
    );
  });

  it('detects active account index from location pathname or <base> fallback', (t) => {
    const { utils: u2 } = loadUtils(t, {
      location: { href: 'https://gemini.google.com/u/2/app', pathname: '/u/2/app', search: '' }
    });
    assert.equal(u2.getActiveAccountIndex(), '2');

    const { utils: baseFallback } = loadUtils(t, {
      location: { href: 'https://gemini.google.com/app', pathname: '/app', search: '' },
      document: {
        querySelector(sel) {
          if (sel === 'base') return { getAttribute: () => '/u/4/' };
          return null;
        }
      }
    });
    assert.equal(baseFallback.getActiveAccountIndex(), '4');

    const { utils: defaultZero } = loadUtils(t, {
      location: { href: 'https://gemini.google.com/app', pathname: '/app', search: '' }
    });
    assert.equal(defaultZero.getActiveAccountIndex(), '0');

    // B6: extractAccountIndexFromUrl maps Gemini /app without /u/N to '0', not null
    assert.equal(defaultZero.extractAccountIndexFromUrl('https://gemini.google.com/app'), '0');
    assert.equal(defaultZero.extractAccountIndexFromUrl('https://gemini.google.com/u/3/app'), '3');
    assert.equal(defaultZero.extractAccountIndexFromUrl('https://example.com/foo'), null);
  });

  it('debounce() coalesces rapid calls and supports cancel()', async (t) => {
    const { utils } = loadUtils(t);
    const calls = [];
    const fn = utils.debounce((v) => calls.push(v), 20);

    fn(1);
    fn(2);
    fn(3);
    await new Promise((r) => setTimeout(r, 45));
    assert.deepStrictEqual(calls, [3]);

    fn(4);
    fn.cancel();
    await new Promise((r) => setTimeout(r, 45));
    assert.deepStrictEqual(calls, [3]);
  });

  it('detects active account email from OneBar DOM only and never scrapes inline Wiz scripts (oPEP7c)', (t) => {
    const { utils: scriptOnly } = loadUtils(t, {
      document: {
        querySelectorAll: () => [],
        scripts: [{ src: '', textContent: '{"oPEP7c":"secret@gmail.com"}' }]
      }
    });
    assert.equal(scriptOnly.getActiveAccountEmail(), null);

    const oneBarEl = {
      closest: () => null,
      getAttribute(name) {
        if (name === 'aria-label') return 'Google Account: Alice (Alice@Gmail.com)';
        return null;
      }
    };
    const { utils: withOneBar } = loadUtils(t, {
      document: {
        querySelectorAll(sel) {
          return sel.includes('SignOutOptions') ? [oneBarEl] : [];
        }
      }
    });
    assert.equal(withOneBar.getActiveAccountEmail(), 'alice@gmail.com');
  });

  it('resolves per-model prompt thresholds with exact, token-boundary, and fallback matching', (t) => {
    const { utils } = loadUtils(t);
    const overrides = {
      hydrogen: 5,
      neon: 3,
      pro: 2,
      flash: 0
    };

    // Exact slug match
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(utils.resolveModelPromptThreshold({ modelSlug: 'hydrogen' }, overrides, 4))),
      { threshold: 5, isOverride: true, matchedKey: 'hydrogen' }
    );

    // Token-boundary match from button label ("Gemini 4 Neon" -> "neon")
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(utils.resolveModelPromptThreshold({ buttonLabel: 'Gemini 4 Neon' }, overrides, 4))),
      { threshold: 3, isOverride: true, matchedKey: 'neon' }
    );

    // Must not falsely match partial word ("prompt" must not match "pro")
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(utils.resolveModelPromptThreshold({ modelSlug: 'prompt_helper' }, overrides, 4))),
      { threshold: 4, isOverride: false, matchedKey: null }
    );

    // Per-model disabled (0) overrides global threshold
    assert.deepStrictEqual(
      JSON.parse(JSON.stringify(utils.resolveModelPromptThreshold({ modelSlug: 'flash' }, overrides, 4))),
      { threshold: 0, isOverride: true, matchedKey: 'flash' }
    );
  });

  it('advances weighted cumulative prompt progress accurately across single and mixed models', (t) => {
    const { utils } = loadUtils(t);

    // 3 prompts on Neon (threshold 3) triggers on the 3rd without floating-point drift
    let step = utils.advanceWeightedPromptProgress(0, 3);
    assert.equal(step.triggered, false);
    step = utils.advanceWeightedPromptProgress(step.progress, 3);
    assert.equal(step.triggered, false);
    step = utils.advanceWeightedPromptProgress(step.progress, 3);
    assert.equal(step.triggered, true);
    assert.equal(step.progress, 0);

    // Mixed session: 2 Neon (2/3 ≈ 0.666667) + 1 Hydrogen (1/5 = 0.2) = 0.866667 (not yet),
    // then 1 more Hydrogen (+0.2 = 1.066667 >= 1) => triggers!
    step = utils.advanceWeightedPromptProgress(0, 3);
    step = utils.advanceWeightedPromptProgress(step.progress, 3);
    step = utils.advanceWeightedPromptProgress(step.progress, 5);
    assert.equal(step.triggered, false);
    assert.ok(step.progress > 0.86 && step.progress < 0.87);

    // Disabled model (threshold 0) preserves progress without triggering
    const paused = utils.advanceWeightedPromptProgress(step.progress, 0);
    assert.equal(paused.triggered, false);
    assert.equal(paused.progress, step.progress);

    step = utils.advanceWeightedPromptProgress(paused.progress, 5);
    assert.equal(step.triggered, true);
    assert.equal(step.progress, 0);

    // Progress summary formatting
    assert.equal(utils.formatPromptProgressSummary(0.4, 5, false), '2 / 5');
    assert.equal(utils.formatPromptProgressSummary(0.666667, 5, true), '67% (~2 left)');
    assert.equal(utils.formatPromptProgressSummary(0.4, 0, false), 'Disabled');
    assert.equal(utils.formatPromptProgressSummary(0.4, 0, true), 'Disabled (this model)');
  });

  it('provides shared escapeCssIdent, normalizeLabelText, and normalizeModelKey helpers', (t) => {
    const { utils } = loadUtils(t);

    assert.equal(utils.escapeCssIdent('abc_123-z'), 'abc_123-z');
    assert.equal(utils.escapeCssIdent('a"b:c.d'), 'a\\"b\\:c\\.d');
    assert.equal(utils.normalizeLabelText('  Nouvelle   discussion  '), 'nouvelle discussion');
    assert.equal(utils.normalizeLabelText('Élevé / Très poussé'), 'eleve / tres pousse');
    assert.equal(utils.normalizeModelKey('  Gemini 2.5 Pro! '), 'gemini_2_5_pro');
  });
});
