(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const MATCHER_VERSION = 1;
  if (
    globalRoot.GeminiModelMatcher &&
    globalRoot.GeminiModelMatcher.version >= MATCHER_VERSION
  ) {
    return;
  }

  const THINKING_LEVEL_SYNONYMS = {
    low: ['low', 'bas', 'basse', 'faible', 'rapide', 'fast', 'min', 'minimal', 'minimum', 'bajo', 'niedrig'],
    medium: ['medium', 'med', 'mid', 'moyen', 'moyenne', 'equilibre', 'balanced', 'normal', 'medio', 'mittel'],
    high: ['high', 'hi', 'eleve', 'elevee', 'haut', 'haute', 'fort', 'forte', 'pousse', 'tres pousse', 'deep', 'alto', 'hoch'],
    max: ['max', 'maximum', 'maximal', 'ultra', 'extreme'],
    off: ['off', 'none', 'aucun', 'desactive', 'disabled', 'sans', 'no'],
    auto: ['auto', 'dynamique', 'dynamic', 'automatique']
  };

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeText(raw) {
    return cleanText(raw)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[_/.,:;+()•–—-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function slugify(raw) {
    return normalizeText(raw).replace(/\s+/g, '_');
  }

  function stripLeadingNumber(normStr) {
    return String(normStr || '').replace(/^\d+(?:\s+\d+)?\s+/, '').trim();
  }

  function getCanonicalLevelKey(raw) {
    const norm = normalizeText(raw);
    if (!norm) return null;
    for (const [canonical, aliases] of Object.entries(THINKING_LEVEL_SYNONYMS)) {
      if (aliases.includes(norm)) return canonical;
    }
    return null;
  }

  function isKnownThinkingToken(token) {
    return Boolean(getCanonicalLevelKey(token));
  }

  function buildModelUrlParam(modelSlug, levelSlug) {
    const m = slugify(modelSlug || '');
    const l = slugify(levelSlug || '');
    if (m && l) return `${m}_${l}`;
    if (m) return m;
    if (l) return l;
    return '';
  }

  function scoreModelMatch(queryStr, option) {
    if (!queryStr || !option || option.isLocked) return 0;

    const rawTrim = queryStr.trim();
    if (option.modeId && rawTrim.toLowerCase() === option.modeId.toLowerCase()) {
      return 1000;
    }

    const qNorm = normalizeText(queryStr);
    if (!qNorm) return 0;

    if (qNorm === option.subNorm && option.subNorm) return 940;
    if (qNorm === option.labelNorm && option.labelNorm) return 920;
    if (qNorm === option.shortBase && option.shortBase) return 900;
    if (slugify(qNorm) === option.slug && option.slug) return 880;

    const qTokens = qNorm.split(' ').filter(Boolean);
    const subWords = option.subNorm ? option.subNorm.split(' ') : [];
    const labelWords = option.labelNorm ? option.labelNorm.split(' ') : [];
    const combinedWords = [...subWords, ...labelWords];

    if (qTokens.length === 0) return 0;

    const allInSubExact = qTokens.every((t) => subWords.includes(t));
    if (allInSubExact && subWords.length > 0) {
      return 740 + Math.round((qTokens.length / subWords.length) * 60);
    }

    const allInLabelExact = qTokens.every((t) => labelWords.includes(t));
    if (allInLabelExact && labelWords.length > 0) {
      return 680 + Math.round((qTokens.length / labelWords.length) * 60);
    }

    const allInCombinedExact = qTokens.every((t) => combinedWords.includes(t));
    if (allInCombinedExact) {
      return 600 + qTokens.length * 10;
    }

    const allPrefixSub = qTokens.every((t) => subWords.some((w) => w.startsWith(t)));
    if (allPrefixSub && subWords.length > 0) {
      return 500 + Math.round((qTokens.length / subWords.length) * 40);
    }

    const allPrefixCombined = qTokens.every((t) => combinedWords.some((w) => w.startsWith(t)));
    if (allPrefixCombined) {
      return 420 + qTokens.length * 8;
    }

    const allSubstringCombined = qTokens.every(
      (t) => t.length >= 3 && (option.subNorm.includes(t) || option.labelNorm.includes(t))
    );
    if (allSubstringCombined) {
      return 300 + qTokens.length * 5;
    }

    return 0;
  }

  function findBestModel(queryStr, modelOptions) {
    let best = null;
    let bestScore = 0;
    for (const opt of modelOptions || []) {
      if (opt.isLocked) continue;
      const score = scoreModelMatch(queryStr, opt);
      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }
    return best ? { option: best, score: bestScore } : null;
  }

  function scoreThinkingLevelMatch(levelQuery, levelOpt) {
    if (!levelQuery || !levelOpt) return 0;
    const qNorm = normalizeText(levelQuery);
    if (!qNorm) return 0;

    if (qNorm === levelOpt.labelNorm) return 1000;
    if (slugify(qNorm) === levelOpt.slug) return 960;

    const qCanonical = getCanonicalLevelKey(qNorm);
    if (qCanonical && levelOpt.canonical && qCanonical === levelOpt.canonical) {
      return 920;
    }

    const qTokens = qNorm.split(' ').filter(Boolean);
    const combined = `${levelOpt.labelNorm || ''} ${levelOpt.subNorm || ''}`.trim();
    const combinedWords = combined.split(' ').filter(Boolean);

    if (qTokens.every((t) => combinedWords.includes(t))) {
      return 750;
    }
    if (qTokens.every((t) => combinedWords.some((w) => w.startsWith(t)))) {
      return 550;
    }
    return 0;
  }

  function findBestThinkingLevel(levelQuery, levelOptions) {
    let best = null;
    let bestScore = 0;
    for (const opt of levelOptions || []) {
      const score = scoreThinkingLevelMatch(levelQuery, opt);
      if (score > bestScore) {
        bestScore = score;
        best = opt;
      }
    }
    return best ? { option: best, score: bestScore } : null;
  }

  function splitModelAndLevelQuery(rawModelQuery, explicitLevelQuery, modelOptions) {
    const cleanModel = cleanText(rawModelQuery);
    const cleanLevel = cleanText(explicitLevelQuery);

    if (cleanLevel) {
      return { modelQuery: cleanModel, levelQuery: cleanLevel };
    }

    const norm = normalizeText(cleanModel);
    if (!norm) return { modelQuery: '', levelQuery: '' };

    const tokens = norm.split(' ').filter(Boolean);
    const fullMatch = findBestModel(norm, modelOptions);

    if (tokens.length === 1) {
      if (fullMatch && fullMatch.score >= 420) {
        return { modelQuery: norm, levelQuery: '' };
      }
      if (isKnownThinkingToken(tokens[0])) {
        return { modelQuery: '', levelQuery: tokens[0] };
      }
      return { modelQuery: norm, levelQuery: '' };
    }

    let bestSplit = null;
    for (const tailLen of [1, 2]) {
      if (tokens.length <= tailLen) continue;
      const head = tokens.slice(0, tokens.length - tailLen).join(' ');
      const tail = tokens.slice(tokens.length - tailLen).join(' ');

      const headMatch = findBestModel(head, modelOptions);
      if (!headMatch) continue;

      const tailIsKnownLevel = isKnownThinkingToken(tail);
      const fullScore = fullMatch ? fullMatch.score : 0;

      if (tailIsKnownLevel && headMatch.score >= 420) {
        if (!bestSplit || headMatch.score > bestSplit.headScore) {
          bestSplit = {
            modelQuery: head,
            levelQuery: tail,
            headScore: headMatch.score,
            known: true
          };
        }
      } else if (!bestSplit && fullScore < 600 && headMatch.score >= 600) {
        bestSplit = {
          modelQuery: head,
          levelQuery: tail,
          headScore: headMatch.score,
          known: false
        };
      }
    }

    if (bestSplit) {
      return { modelQuery: bestSplit.modelQuery, levelQuery: bestSplit.levelQuery };
    }

    return { modelQuery: norm, levelQuery: '' };
  }

  function normalizeCatalogOptions(models) {
    if (!Array.isArray(models)) return [];
    return models.map((m) => {
      const labelNorm = normalizeText(m.label || '');
      const subNorm = normalizeText(m.sublabel || '');
      const shortBase = stripLeadingNumber(subNorm) || labelNorm;
      return {
        ...m,
        labelNorm,
        subNorm,
        shortBase,
        isLocked: false
      };
    });
  }

  function resolvePillTargetModel(pill, catalogOpts) {
    if (!pill || !pill.model) return null;
    if (Array.isArray(catalogOpts) && catalogOpts.length > 0) {
      const match = findBestModel(pill.model, catalogOpts);
      if (match && match.score >= 420) return match.option;
    }
    return null;
  }

  function doesPillMatchModel(pill, activeInfo, catalogOpts) {
    if (!pill || !pill.model || !activeInfo) return false;
    const pillCatalogOpt = resolvePillTargetModel(pill, catalogOpts);

    if (pillCatalogOpt) {
      if (
        activeInfo.modelModeId &&
        pillCatalogOpt.modeId &&
        activeInfo.modelModeId.toLowerCase() === pillCatalogOpt.modeId.toLowerCase()
      ) {
        return true;
      }
      if (
        activeInfo.modelSlug &&
        pillCatalogOpt.slug &&
        activeInfo.modelSlug.toLowerCase() === pillCatalogOpt.slug.toLowerCase()
      ) {
        return true;
      }
    }

    const activeOption = {
      modeId: activeInfo.modelModeId || '',
      label: activeInfo.label || '',
      sublabel: activeInfo.sublabel || '',
      labelNorm: normalizeText(activeInfo.label || activeInfo.buttonLabel || ''),
      subNorm: normalizeText(activeInfo.sublabel || ''),
      shortBase: stripLeadingNumber(
        normalizeText(activeInfo.sublabel || activeInfo.buttonLabel || '')
      ),
      slug: activeInfo.modelSlug || slugify(activeInfo.buttonLabel || ''),
      isLocked: false
    };

    return scoreModelMatch(pill.model, activeOption) >= 600;
  }

  function doesPillMatchLevel(pill, activeInfo) {
    if (!pill?.thinkingLevel) return true;
    const activeLevelRaw = activeInfo?.levelSlug || activeInfo?.levelLabel || '';
    if (!activeLevelRaw) return false;

    const pillCanonical = getCanonicalLevelKey(pill.thinkingLevel);
    const activeCanonical = getCanonicalLevelKey(activeLevelRaw);
    if (pillCanonical && activeCanonical) {
      return pillCanonical === activeCanonical;
    }
    return slugify(pill.thinkingLevel) === slugify(activeLevelRaw);
  }

  globalRoot.GeminiModelMatcher = {
    version: MATCHER_VERSION,
    THINKING_LEVEL_SYNONYMS,
    cleanText,
    normalizeText,
    slugify,
    stripLeadingNumber,
    getCanonicalLevelKey,
    isKnownThinkingToken,
    buildModelUrlParam,
    scoreModelMatch,
    findBestModel,
    scoreThinkingLevelMatch,
    findBestThinkingLevel,
    splitModelAndLevelQuery,
    normalizeCatalogOptions,
    resolvePillTargetModel,
    doesPillMatchModel,
    doesPillMatchLevel
  };
})();
