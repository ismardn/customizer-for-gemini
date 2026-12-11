(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const MATCHER_VERSION = 3;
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

    const useSubNorm =
      Boolean(option.subNorm) &&
      (option.sublabel === undefined
        ? option.labelNorm !== 'auto'
        : doesSublabelLookLikeModelName(option.sublabel, option.label));
    const effectiveSubNorm = useSubNorm ? option.subNorm : '';

    if (qNorm === effectiveSubNorm && effectiveSubNorm) return 940;
    if (qNorm === option.labelNorm && option.labelNorm) return 920;
    if (qNorm === option.shortBase && option.shortBase) return 900;
    if (slugify(qNorm) === option.slug && option.slug) return 880;

    const qTokens = qNorm.split(' ').filter(Boolean);
    const subWords = effectiveSubNorm ? effectiveSubNorm.split(' ') : [];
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
      (t) =>
        t.length >= 3 &&
        ((effectiveSubNorm && effectiveSubNorm.includes(t)) ||
          (option.labelNorm && option.labelNorm.includes(t)))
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

  function doesSublabelLookLikeModelName(sublabel, label = '') {
    const subNorm = normalizeText(sublabel);
    const labelNorm = normalizeText(label);
    if (!subNorm || labelNorm === 'auto') return false;
    const subWords = subNorm.split(' ').filter(Boolean);
    return subWords.length <= 4 && !/['’]/.test(String(sublabel || ''));
  }

  function normalizeCatalogOptions(models) {
    if (!Array.isArray(models)) return [];
    return models.map((m) => {
      const labelNorm = normalizeText(m.label || '');
      const subNorm = normalizeText(m.sublabel || '');
      const subLooksLikeModelName = doesSublabelLookLikeModelName(m.sublabel, m.label);
      const shortBase = subLooksLikeModelName
        ? stripLeadingNumber(subNorm) || subNorm
        : labelNorm;
      return {
        ...m,
        labelNorm,
        subNorm,
        shortBase,
        isLocked: false
      };
    });
  }

  function stripLeadingGeminiBrand(raw) {
    const cleaned = cleanText(raw);
    if (!cleaned) return '';
    return cleaned.replace(/^gemini\s+/i, '').trim();
  }

  function extractTrailingKnownLevel(rawText) {
    const cleaned = cleanText(rawText);
    const norm = normalizeText(cleaned);
    if (!norm) return { modelText: '', levelText: '', levelCanonical: null };

    const tokens = norm.split(' ').filter(Boolean);
    if (tokens.length < 2) {
      return { modelText: cleaned, levelText: '', levelCanonical: null };
    }

    for (const tailLen of [2, 1]) {
      if (tokens.length <= tailLen) continue;
      const tail = tokens.slice(tokens.length - tailLen).join(' ');
      const canonical = getCanonicalLevelKey(tail);
      if (canonical) {
        const head = tokens.slice(0, tokens.length - tailLen).join(' ');
        if (!head || head === 'gemini') continue;
        return { modelText: head, levelText: tail, levelCanonical: canonical };
      }
    }

    return { modelText: cleaned, levelText: '', levelCanonical: null };
  }

  function matchCandidateToCatalog(candidate, catalogOpts, minScore = 500) {
    const cleaned = cleanText(candidate);
    if (!cleaned || !Array.isArray(catalogOpts) || catalogOpts.length === 0) return null;
    if (!normalizeText(cleaned)) return null;

    const direct = findBestModel(cleaned, catalogOpts);
    if (direct && direct.score >= minScore) return direct.option;

    const withoutBrand = stripLeadingGeminiBrand(cleaned);
    if (withoutBrand && normalizeText(withoutBrand) !== normalizeText(cleaned)) {
      const strippedMatch = findBestModel(withoutBrand, catalogOpts);
      if (strippedMatch && strippedMatch.score >= minScore) return strippedMatch.option;
    }

    return null;
  }

  function parseButtonModelAndLevel(buttonInput, catalogOpts = []) {
    const isObj = buttonInput && typeof buttonInput === 'object';
    const fullLabel = cleanText(isObj ? buttonInput.fullLabel : buttonInput);
    const primary = cleanText(isObj ? buttonInput.primary : '');
    const secondary = cleanText(isObj ? buttonInput.secondary : '');

    if (!fullLabel) {
      return { matchedModel: null, modelText: '', levelText: '', levelCanonical: null };
    }

    const opts = Array.isArray(catalogOpts) ? catalogOpts : [];

    // 1. If secondary text is explicitly a thinking level (e.g. primary="4 Neon", secondary="High"),
    //    unless primary is just the "Gemini" brand (e.g. primary="Gemini", secondary="Fast").
    if (secondary && normalizeText(primary) !== 'gemini') {
      const secCanonical = getCanonicalLevelKey(secondary);
      if (secCanonical) {
        const modelText = primary || fullLabel;
        const matchedModel = matchCandidateToCatalog(modelText, opts);
        return {
          matchedModel,
          modelText,
          levelText: secondary,
          levelCanonical: secCanonical
        };
      }
    }

    // 2. Direct full-label match against catalog (exact model name without extra level token)
    const directFull = matchCandidateToCatalog(fullLabel, opts);
    if (directFull) {
      return {
        matchedModel: directFull,
        modelText: fullLabel,
        levelText: '',
        levelCanonical: null
      };
    }

    // 3. Split trailing thinking level from fullLabel (e.g. "4 Neon High", "Gemini 3 Pro Élevé").
    //    Check brand-stripped text first so "Gemini Fast" becomes "Fast" instead of model="gemini" + level="fast".
    const candidatesToSplit = [];
    const fullWithoutBrand = stripLeadingGeminiBrand(fullLabel);
    if (fullWithoutBrand && normalizeText(fullWithoutBrand) !== normalizeText(fullLabel)) {
      candidatesToSplit.push(fullWithoutBrand);
    }
    candidatesToSplit.push(fullLabel);

    for (const candidate of candidatesToSplit) {
      if (opts.length > 0) {
        const split = splitModelAndLevelQuery(candidate, '', opts);
        if (split.modelQuery && split.levelQuery) {
          const levelCanonical = getCanonicalLevelKey(split.levelQuery);
          const matchedModel = matchCandidateToCatalog(split.modelQuery, opts);
          if (matchedModel && levelCanonical) {
            return {
              matchedModel,
              modelText: split.modelQuery,
              levelText: split.levelQuery,
              levelCanonical
            };
          }
        }
      }
      const trailing = extractTrailingKnownLevel(candidate);
      if (trailing.levelCanonical && trailing.modelText) {
        const matchedModel = matchCandidateToCatalog(trailing.modelText, opts);
        if (matchedModel || opts.length === 0) {
          return {
            matchedModel,
            modelText: trailing.modelText,
            levelText: trailing.levelText,
            levelCanonical: trailing.levelCanonical
          };
        }
      }
    }

    // 4. Separate primary/secondary model candidates (e.g. primary="Pro", secondary="4 Neon" or primary="Gemini", secondary="2.5 Pro")
    if (secondary) {
      const secMatch = matchCandidateToCatalog(secondary, opts);
      if (secMatch) {
        return {
          matchedModel: secMatch,
          modelText: secondary,
          levelText: '',
          levelCanonical: null
        };
      }
    }
    if (primary) {
      const priMatch = matchCandidateToCatalog(primary, opts);
      if (priMatch) {
        return {
          matchedModel: priMatch,
          modelText: primary,
          levelText: '',
          levelCanonical: null
        };
      }
    }

    // 5. No catalog match: still preserve any trailing thinking level (e.g. "4 Neon High")
    const fallbackSplit = extractTrailingKnownLevel(fullWithoutBrand || fullLabel);
    return {
      matchedModel: null,
      modelText: fallbackSplit.modelText || fullLabel,
      levelText: fallbackSplit.levelText,
      levelCanonical: fallbackSplit.levelCanonical
    };
  }

  function resolvePillTargetModel(pill, catalogOpts) {
    if (!pill || !pill.model) return null;
    if (Array.isArray(catalogOpts) && catalogOpts.length > 0) {
      const match = findBestModel(pill.model, catalogOpts);
      if (match && match.score >= 420) return match.option;
    }
    return null;
  }

  function findCatalogOptionForActive(activeInfo, catalogOpts) {
    if (!activeInfo || !Array.isArray(catalogOpts) || catalogOpts.length === 0) return null;
    if (activeInfo.modelModeId) {
      const targetId = activeInfo.modelModeId.toLowerCase();
      const byModeId = catalogOpts.find(
        (opt) => opt.modeId && opt.modeId.toLowerCase() === targetId
      );
      if (byModeId) return byModeId;
    }
    if (activeInfo.modelSlug) {
      const targetSlug = activeInfo.modelSlug.toLowerCase();
      const bySlug = catalogOpts.find((opt) => opt.slug && opt.slug.toLowerCase() === targetSlug);
      if (bySlug) return bySlug;
    }
    return null;
  }

  function doesPillMatchModel(pill, activeInfo, catalogOpts) {
    if (!pill || !pill.model || !activeInfo) return false;
    const pillCatalogOpt = resolvePillTargetModel(pill, catalogOpts);

    if (pillCatalogOpt) {
      if (activeInfo.modelModeId && pillCatalogOpt.modeId) {
        return activeInfo.modelModeId.toLowerCase() === pillCatalogOpt.modeId.toLowerCase();
      }

      const activeCatalogOpt = findCatalogOptionForActive(activeInfo, catalogOpts);
      if (activeCatalogOpt) {
        if (activeCatalogOpt.modeId && pillCatalogOpt.modeId) {
          return activeCatalogOpt.modeId.toLowerCase() === pillCatalogOpt.modeId.toLowerCase();
        }
        if (activeCatalogOpt.slug && pillCatalogOpt.slug) {
          return activeCatalogOpt.slug.toLowerCase() === pillCatalogOpt.slug.toLowerCase();
        }
        return activeCatalogOpt === pillCatalogOpt;
      }

      if (
        activeInfo.modelSlug &&
        pillCatalogOpt.slug &&
        activeInfo.modelSlug.toLowerCase() === pillCatalogOpt.slug.toLowerCase()
      ) {
        return true;
      }
    }

    const activeLabel = activeInfo.label || activeInfo.buttonLabel || '';
    const activeSublabel = activeInfo.sublabel || '';
    const subLooksLikeModelName = doesSublabelLookLikeModelName(activeSublabel, activeLabel);
    const activeOption = {
      modeId: activeInfo.modelModeId || '',
      label: activeLabel,
      sublabel: subLooksLikeModelName ? activeSublabel : '',
      labelNorm: normalizeText(activeLabel),
      subNorm: subLooksLikeModelName ? normalizeText(activeSublabel) : '',
      shortBase: stripLeadingNumber(
        normalizeText((subLooksLikeModelName ? activeSublabel : '') || activeLabel)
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
    doesSublabelLookLikeModelName,
    normalizeCatalogOptions,
    parseButtonModelAndLevel,
    resolvePillTargetModel,
    doesPillMatchModel,
    doesPillMatchLevel
  };
})();
