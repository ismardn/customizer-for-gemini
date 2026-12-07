import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function loadExtractor(t, options = {}) {
  const env = createExtensionSandbox({
    scripts: ['src/shared/utils.js', 'src/content/extractor.js'],
    ...options
  });
  t.after(() => env.cleanup());
  return { extractor: env.context.GeminiUsageExtractor, env };
}

function makeContainer({ text = '', progressAttrs = null, progressTag = 'div' } = {}) {
  return {
    innerText: text,
    textContent: text,
    querySelector(sel) {
      if (progressAttrs && sel.includes('progressbar')) {
        return {
          tagName: progressTag.toUpperCase(),
          getAttribute(name) {
            return Object.prototype.hasOwnProperty.call(progressAttrs, name)
              ? progressAttrs[name]
              : null;
          }
        };
      }
      return null;
    }
  };
}

function makeDoc({ current = null, weekly = null } = {}) {
  return {
    querySelector(sel) {
      if (sel === '[data-testid="current-usage"]') return current;
      if (sel === '[data-testid="weekly-usage"]') return weekly;
      return null;
    }
  };
}

describe('extractor.js', () => {
  it('parses percentages from text and native progressbar attributes with clamping', (t) => {
    const { extractor } = loadExtractor(t);

    assert.equal(extractor.parsePercentageFromContainer(null, '42 % utilisés'), 42);
    assert.equal(extractor.parsePercentageFromContainer(null, '67,6% used'), 68);
    assert.equal(extractor.parsePercentageFromContainer(null, 'No pct here'), null);

    // aria-valuenow with explicit aria-valuemax
    const scaledEl = makeContainer({
      text: 'ignored',
      progressAttrs: { 'aria-valuenow': '3', 'aria-valuemax': '4' }
    });
    assert.equal(extractor.parsePercentageFromContainer(scaledEl, 'ignored'), 75);

    // fractional progressbar value (0..1)
    const fracEl = makeContainer({
      text: '',
      progressAttrs: { value: '0.35' },
      progressTag: 'progress'
    });
    assert.equal(extractor.parsePercentageFromContainer(fracEl, ''), 35);

    // B7: HTML <progress value="1"> without max defaults to max=1 => 100% (not 1%)
    const fullNativeProgressEl = makeContainer({
      text: '',
      progressAttrs: { value: '1' },
      progressTag: 'progress'
    });
    assert.equal(extractor.parsePercentageFromContainer(fullNativeProgressEl, ''), 100);

    // Explicit max=100 keeps value=1 as 1%
    const explicitMaxProgressEl = makeContainer({
      text: '',
      progressAttrs: { value: '1', max: '100' },
      progressTag: 'progress'
    });
    assert.equal(extractor.parsePercentageFromContainer(explicitMaxProgressEl, ''), 1);

    // Clamps above 100 and below 0
    const overEl = makeContainer({
      text: '',
      progressAttrs: { 'aria-valuenow': '140', 'aria-valuemax': '100' }
    });
    assert.equal(extractor.parsePercentageFromContainer(overEl, ''), 100);
  });

  it('extracts current and weekly quota metrics across French, English, Spanish, and German DOMs', (t) => {
    const fixedNow = new Date(2026, 5, 15, 14, 0, 0, 0);
    const { extractor } = loadExtractor(t, {
      fixedNow,
      location: { href: 'https://gemini.google.com/u/2/usage', pathname: '/u/2/usage', search: '' }
    });

    // French
    const frResult = toHost(
      extractor.parseUsageMetricsFromDOM(
        makeDoc({
          current: makeContainer({ text: '45 % utilisés\nRéinitialisation à 18h30' }),
          weekly: makeContainer({ text: '18 % utilisés\nRéinitialisation le 22 juin à 09h00' })
        })
      )
    );
    assert.equal(frResult.accountIndex, '2');
    assert.equal(frResult.current.percentage, 45);
    assert.equal(frResult.current.resetTime, '18:30');
    assert.equal(frResult.current.resetsAtEpochMs, new Date(2026, 5, 15, 18, 30, 0, 0).getTime());
    assert.equal(frResult.weekly.percentage, 18);
    assert.equal(frResult.weekly.resetTime, 'Jun 22 at 09:00');

    // English
    const enResult = toHost(
      extractor.parseUsageMetricsFromDOM(
        makeDoc({
          current: makeContainer({ text: '80% used\nResets at 5:15 PM' }),
          weekly: makeContainer({ text: '33% used\nResets on Monday at 08:00' })
        })
      )
    );
    assert.equal(enResult.current.percentage, 80);
    assert.equal(enResult.current.resetTime, '5:15 PM');
    assert.equal(enResult.current.resetsAtEpochMs, new Date(2026, 5, 15, 17, 15, 0, 0).getTime());
    assert.equal(enResult.weekly.percentage, 33);
    assert.equal(enResult.weekly.resetTime, 'Monday at 08:00');

    // Spanish & German
    const esResult = toHost(
      extractor.parseUsageMetricsFromDOM(
        makeDoc({
          current: makeContainer({ text: '25% usado\nSe restablece a las 19:00' })
        })
      )
    );
    assert.equal(esResult.current.percentage, 25);
    assert.equal(esResult.current.resetTime, '19:00');

    const deResult = toHost(
      extractor.parseUsageMetricsFromDOM(
        makeDoc({
          current: makeContainer({ text: '90% verwendet\nWird um 16:45 Uhr zurückgesetzt' })
        })
      )
    );
    assert.equal(deResult.current.percentage, 90);
    assert.equal(deResult.current.resetTime, '16:45');

    // Returns null when neither container exists
    assert.equal(extractor.parseUsageMetricsFromDOM(makeDoc({})), null);
  });
});
