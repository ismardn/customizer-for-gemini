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

  it('never false-matches distinct catalog models via fuzzy sublabel or token fall-through', (t) => {
    const matcher = loadMatcher(t);
    const catalog = matcher.normalizeCatalogOptions([
      {
        modeId: 'flash_3',
        label: 'Rapide',
        sublabel: '3 Flash',
        slug: '3_flash'
      },
      {
        modeId: 'flash_thinking',
        label: 'Raisonnement',
        sublabel: '3 Flash Thinking',
        slug: '3_flash_thinking'
      },
      {
        modeId: 'pro_mode',
        label: 'Pro',
        sublabel: 'Raisonnement, mathématiques et code avancés',
        slug: 'pro'
      }
    ]);

    // Active is "3 Flash Thinking" -> a "flash" pill targeting "3 Flash" must NOT match
    const activeFlashThinking = {
      modelModeId: 'flash_thinking',
      modelSlug: '3_flash_thinking',
      label: 'Raisonnement',
      sublabel: '3 Flash Thinking',
      buttonLabel: '3 Flash Thinking'
    };
    assert.equal(
      matcher.doesPillMatchModel({ model: '3_flash' }, activeFlashThinking, catalog),
      false
    );
    assert.equal(
      matcher.doesPillMatchModel({ model: '3_flash_thinking' }, activeFlashThinking, catalog),
      true
    );

    // Active is "Pro" whose sublabel mentions "Raisonnement" -> "raisonnement" pill must NOT match Pro
    const activePro = {
      modelModeId: 'pro_mode',
      modelSlug: 'pro',
      label: 'Pro',
      sublabel: 'Raisonnement, mathématiques et code avancés',
      buttonLabel: 'Pro'
    };
    assert.equal(matcher.doesPillMatchModel({ model: 'raisonnement' }, activePro, catalog), false);
    assert.equal(matcher.doesPillMatchModel({ model: 'pro' }, activePro, catalog), true);
  });

  it('parses live button labels containing thinking levels, primary/secondary parts, or Gemini brand prefix', (t) => {
    const matcher = loadMatcher(t);
    const catalog = matcher.normalizeCatalogOptions([
      { modeId: 'neon_mode', label: 'Pro', sublabel: '4 Neon', slug: 'neon' },
      { modeId: 'fast_mode', label: 'Fast', sublabel: 'Answers quickly', slug: 'fast' },
      { modeId: 'pro_25', label: 'Pro', sublabel: '2.5 Pro', slug: '2_5_pro' }
    ]);

    // Combined label with trailing thinking level ("4 Neon High", "4 Neon Élevé")
    const neonHigh = toHost(matcher.parseButtonModelAndLevel('4 Neon High', catalog));
    assert.equal(neonHigh.matchedModel.modeId, 'neon_mode');
    assert.equal(neonHigh.levelCanonical, 'high');

    const neonEleve = toHost(matcher.parseButtonModelAndLevel('4 Neon Élevé', catalog));
    assert.equal(neonEleve.matchedModel.modeId, 'neon_mode');
    assert.equal(neonEleve.levelCanonical, 'high');

    // Explicit primary + secondary DOM parts
    const partsLow = toHost(
      matcher.parseButtonModelAndLevel(
        { fullLabel: '4 Neon Low', primary: '4 Neon', secondary: 'Low' },
        catalog
      )
    );
    assert.equal(partsLow.matchedModel.modeId, 'neon_mode');
    assert.equal(partsLow.levelCanonical, 'low');

    // Leading "Gemini " brand prefix
    const geminiPro = toHost(matcher.parseButtonModelAndLevel('Gemini 2.5 Pro', catalog));
    assert.equal(geminiPro.matchedModel.modeId, 'pro_25');
    assert.equal(geminiPro.levelCanonical, null);

    // "Gemini Fast" must match Fast model (not model="gemini" + level="low"), even without catalog
    const geminiFast = toHost(matcher.parseButtonModelAndLevel('Gemini Fast', catalog));
    assert.equal(geminiFast.matchedModel.modeId, 'fast_mode');
    assert.equal(geminiFast.levelCanonical, null);

    const geminiFastNoCatalog = toHost(matcher.parseButtonModelAndLevel('Gemini Fast', []));
    assert.equal(geminiFastNoCatalog.modelText, 'Fast');
    assert.equal(geminiFastNoCatalog.levelCanonical, null);
  });

  it('ignores descriptive marketing sublabels in scoreModelMatch while matching real model-name sublabels', (t) => {
    const matcher = loadMatcher(t);
    const catalog = matcher.normalizeCatalogOptions([
      {
        modeId: '8c46e95b1a07cecc',
        label: 'Auto',
        sublabel: "S'adapte à vos besoins",
        slug: 'auto'
      },
      {
        modeId: '56fdd199312815e2',
        label: 'Aide au quotidien',
        sublabel: '4 Hydrogen',
        slug: 'hydrogen'
      },
      {
        modeId: 'e6fa609c3fa255c0',
        label: 'Analyse plus approfondie',
        sublabel: '4 Neon',
        slug: 'neon'
      },
      {
        modeId: 'reason_mode',
        label: 'Raisonnement',
        sublabel: 'Résout les problèmes complexes au quotidien',
        slug: 'raisonnement'
      }
    ]);

    // "Pro" must NOT prefix-match "problèmes" inside Raisonnement's description sublabel
    assert.equal(matcher.scoreModelMatch('Pro', catalog[3]), 0);
    // "besoins" must NOT match Auto's description sublabel
    assert.equal(matcher.scoreModelMatch('besoins', catalog[0]), 0);
    // Real model-name sublabels ("4 Neon", "4 Hydrogen") match accurately
    assert.equal(matcher.findBestModel('Neon', catalog).option.modeId, 'e6fa609c3fa255c0');
    assert.equal(matcher.findBestModel('4 Hydrogen', catalog).option.modeId, '56fdd199312815e2');
  });
});
