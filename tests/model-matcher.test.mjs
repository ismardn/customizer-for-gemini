import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function loadMatcher(t) {
  const env = createExtensionSandbox({
    scripts: ['src/content/model-matcher.js']
  });
  t.after(() => env.cleanup());
  return env.context.GeminiModelMatcher;
}

function buildSampleCatalog(matcher) {
  return matcher.normalizeCatalogOptions([
    {
      modeId: 'auto_mode',
      label: 'Auto',
      sublabel: 'Chooses the best model',
      slug: 'auto'
    },
    {
      modeId: 'pro_mode',
      label: 'Pro',
      sublabel: '2.5 Pro',
      slug: '2_5_pro'
    },
    {
      modeId: 'flash_mode',
      label: 'Flash',
      sublabel: '2.5 Flash',
      slug: '2_5_flash'
    },
    {
      modeId: 'hydrogen_mode',
      label: 'Hydrogen',
      sublabel: 'Fast reasoning',
      slug: 'hydrogen'
    }
  ]);
}

describe('model-matcher.js', () => {
  it('scores exact modeId, sublabel, label, slug, token, and prefix matches in priority order', (t) => {
    const matcher = loadMatcher(t);
    const catalog = buildSampleCatalog(matcher);
    const proOpt = catalog[1];

    assert.equal(matcher.scoreModelMatch('pro_mode', proOpt), 1000);
    assert.equal(matcher.scoreModelMatch('2.5 Pro', proOpt), 940);
    assert.equal(matcher.scoreModelMatch('Pro', proOpt), 920);
    assert.equal(matcher.scoreModelMatch('2_5_pro', proOpt), 940);
    assert.ok(matcher.scoreModelMatch('hydro', catalog[3]) >= 420);
    assert.equal(matcher.scoreModelMatch('nonexistent', proOpt), 0);

    // Locked options must never match
    assert.equal(matcher.scoreModelMatch('Pro', { ...proOpt, isLocked: true }), 0);

    const best = toHost(matcher.findBestModel('flash', catalog));
    assert.equal(best.option.modeId, 'flash_mode');
  });

  it('resolves multilingual thinking levels and synonyms', (t) => {
    const matcher = loadMatcher(t);
    const levels = [
      { label: 'Bas', labelNorm: 'bas', subNorm: 'rapide', slug: 'bas', canonical: 'low' },
      { label: 'Moyen', labelNorm: 'moyen', subNorm: 'equilibre', slug: 'moyen', canonical: 'medium' },
      { label: 'Élevé', labelNorm: 'eleve', subNorm: 'tres pousse', slug: 'eleve', canonical: 'high' }
    ];

    assert.equal(matcher.getCanonicalLevelKey('Très poussé'), 'high');
    assert.equal(matcher.getCanonicalLevelKey('Moyen'), 'medium');
    assert.equal(matcher.getCanonicalLevelKey('niedrig'), 'low');
    assert.equal(matcher.getCanonicalLevelKey('unknown'), null);

    assert.equal(matcher.findBestThinkingLevel('high', levels).option.slug, 'eleve');
    assert.equal(matcher.findBestThinkingLevel('medium', levels).option.slug, 'moyen');
    assert.equal(matcher.findBestThinkingLevel('Bas', levels).option.slug, 'bas');
    assert.equal(matcher.findBestThinkingLevel('nonsense', levels), null);
  });

  it('splits combined model + thinking level URL queries accurately', (t) => {
    const matcher = loadMatcher(t);
    const catalog = buildSampleCatalog(matcher);

    assert.deepStrictEqual(
      toHost(matcher.splitModelAndLevelQuery('pro_high', '', catalog)),
      { modelQuery: 'pro', levelQuery: 'high' }
    );
    assert.deepStrictEqual(
      toHost(matcher.splitModelAndLevelQuery('2_5_pro_moyen', '', catalog)),
      { modelQuery: '2 5 pro', levelQuery: 'moyen' }
    );
    assert.deepStrictEqual(
      toHost(matcher.splitModelAndLevelQuery('pro_tres_pousse', '', catalog)),
      { modelQuery: 'pro', levelQuery: 'tres pousse' }
    );
    // Standalone thinking level token with no model
    assert.deepStrictEqual(
      toHost(matcher.splitModelAndLevelQuery('high', '', catalog)),
      { modelQuery: '', levelQuery: 'high' }
    );
    // Explicit thinking level overrides splitting
    assert.deepStrictEqual(
      toHost(matcher.splitModelAndLevelQuery('2.5 Pro', 'low', catalog)),
      { modelQuery: '2.5 Pro', levelQuery: 'low' }
    );
    // Model-only query stays intact
    assert.deepStrictEqual(
      toHost(matcher.splitModelAndLevelQuery('2_5_flash', '', catalog)),
      { modelQuery: '2 5 flash', levelQuery: '' }
    );
  });

  it('matches Quick Switcher pills against active model and thinking level', (t) => {
    const matcher = loadMatcher(t);
    const catalog = buildSampleCatalog(matcher);

    const activeInfo = {
      modelModeId: 'pro_mode',
      modelSlug: '2_5_pro',
      label: 'Pro',
      sublabel: '2.5 Pro',
      buttonLabel: '2.5 Pro',
      levelCanonical: 'high',
      levelSlug: 'eleve',
      levelLabel: 'Élevé'
    };

    const proHighPill = { model: 'pro', thinkingLevel: 'high' };
    const proLowPill = { model: 'pro', thinkingLevel: 'low' };
    const flashPill = { model: 'flash', thinkingLevel: '' };

    assert.equal(matcher.doesPillMatchModel(proHighPill, activeInfo, catalog), true);
    assert.equal(matcher.doesPillMatchLevel(proHighPill, activeInfo), true);

    assert.equal(matcher.doesPillMatchModel(proLowPill, activeInfo, catalog), true);
    assert.equal(matcher.doesPillMatchLevel(proLowPill, activeInfo), false);

    assert.equal(matcher.doesPillMatchModel(flashPill, activeInfo, catalog), false);
    assert.equal(matcher.doesPillMatchLevel(flashPill, activeInfo), true);
  });
});
