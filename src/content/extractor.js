(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const utils = globalRoot.GeminiCustomizerUtils;
  const formatToEnglishDateString = utils
    ? utils.formatToEnglishDateString
    : (s) => String(s || '').trim();
  const calculateResetEpochMsFromTimeString = utils
    ? utils.calculateResetEpochMsFromTimeString
    : () => null;
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';

  function parsePercentageFromContainer(containerEl, textContent) {
    let pct = null;

    const percentageRegexMatch =
      textContent.match(
        /(\d+(?:[.,]\d+)?)\s*%\s*(?:utilis[ée]?s?|used|usado|verwendet|usati|utilizado)?/i
      ) || textContent.match(/(\d+(?:[.,]\d+)?)\s*%/);

    if (percentageRegexMatch) {
      pct = parseFloat(percentageRegexMatch[1].replace(',', '.'));
    }

    const nativeProgressElement = containerEl?.querySelector
      ? containerEl.querySelector('progress, [role="progressbar"], [aria-valuenow]')
      : null;
    if (nativeProgressElement) {
      const attributeValue =
        nativeProgressElement.getAttribute('aria-valuenow') ??
        nativeProgressElement.getAttribute('value');
      if (attributeValue !== null && attributeValue !== '' && !isNaN(parseFloat(attributeValue))) {
        const parsedNumeric = parseFloat(attributeValue);
        const rawMax =
          nativeProgressElement.getAttribute('aria-valuemax') ??
          nativeProgressElement.getAttribute('max');
        const parsedMax = rawMax !== null && rawMax !== '' ? parseFloat(rawMax) : NaN;
        const isNativeProgressWithoutAria =
          String(nativeProgressElement.tagName || '').toLowerCase() === 'progress' &&
          nativeProgressElement.getAttribute('aria-valuenow') === null;
        if (!isNaN(parsedMax) && parsedMax > 0) {
          pct = Math.round((parsedNumeric / parsedMax) * 100);
        } else if (isNativeProgressWithoutAria && parsedNumeric >= 0 && parsedNumeric <= 1) {
          // HTML <progress> defaults to max=1 when the max attribute is omitted
          pct = Math.round(parsedNumeric * 100);
        } else if (parsedNumeric > 0 && parsedNumeric < 1) {
          pct = Math.round(parsedNumeric * 100);
        } else {
          pct = Math.round(parsedNumeric);
        }
      }
    }

    if (pct === null || isNaN(pct)) return null;
    return Math.min(100, Math.max(0, Math.round(pct)));
  }

  function parseUsageMetricsFromDOM(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return null;
    const currentUsageElement = doc.querySelector('[data-testid="current-usage"]');
    const weeklyUsageElement = doc.querySelector('[data-testid="weekly-usage"]');

    if (!currentUsageElement && !weeklyUsageElement) {
      return null;
    }

    const extractionResult = {
      timestamp: Date.now(),
      accountIndex: getActiveAccountIndex(),
      current: null,
      weekly: null
    };

    if (currentUsageElement) {
      const textContent = currentUsageElement.innerText || currentUsageElement.textContent || '';
      const calculatedCurrentPercentage = parsePercentageFromContainer(
        currentUsageElement,
        textContent
      );

      let parsedResetTimeString = null;
      let calculatedResetsAtEpochMs = null;

      const resetTimeMatch = textContent.match(
        /(?:R[ée]initialisation\s+[àa]|Resets?\s+at|Se\s+restablece\s+a\s+las?|Wird\s+um|Si\s+reimposta\s+alle|Redefine\s+[àa]s)\s*([0-9]{1,2}(?:[:.h][0-9]{2})?(?:\s*[AaPp][Mm])?)/i
      );
      if (resetTimeMatch) {
        parsedResetTimeString = formatToEnglishDateString(resetTimeMatch[1].trim());
        calculatedResetsAtEpochMs = calculateResetEpochMsFromTimeString(parsedResetTimeString);
      }

      if (calculatedCurrentPercentage !== null || parsedResetTimeString) {
        extractionResult.current = {
          percentage: calculatedCurrentPercentage !== null ? calculatedCurrentPercentage : 0,
          resetTime: parsedResetTimeString || '',
          resetsAtEpochMs: calculatedResetsAtEpochMs
        };
      }
    }

    if (weeklyUsageElement) {
      const textContent = weeklyUsageElement.innerText || weeklyUsageElement.textContent || '';
      const calculatedWeeklyPercentage = parsePercentageFromContainer(
        weeklyUsageElement,
        textContent
      );

      let parsedWeeklyResetString = null;
      const weeklyResetMatch = textContent.match(
        /(?:R[ée]initialisation\s+(?:le\s+)?|Resets?\s+(?:on\s+)?|Se\s+restablece\s+(?:el\s+)?|Wird\s+(?:am\s+)?|Si\s+reimposta\s+(?:il\s+)?|Redefine\s+(?:em\s+)?)([^\n\r]+)/i
      );
      if (weeklyResetMatch) {
        parsedWeeklyResetString = formatToEnglishDateString(weeklyResetMatch[1].trim());
      }

      if (calculatedWeeklyPercentage !== null || parsedWeeklyResetString) {
        extractionResult.weekly = {
          percentage: calculatedWeeklyPercentage !== null ? calculatedWeeklyPercentage : 0,
          resetTime: parsedWeeklyResetString || ''
        };
      }
    }

    return extractionResult;
  }

  globalRoot.GeminiUsageExtractor = {
    parsePercentageFromContainer,
    parseUsageMetricsFromDOM
  };

  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
    return;
  }

  let hasExtractedUsageData = false;
  let extractionAttemptCount = 0;
  let pollTimeoutId = null;
  let rafId = null;
  const MAX_EXTRACTION_ATTEMPTS = 36;

  function cleanupObservers() {
    if (pollTimeoutId) {
      clearTimeout(pollTimeoutId);
      pollTimeoutId = null;
    }
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    domMutationObserver.disconnect();
  }

  function dispatchUsageData(usagePayload) {
    if (hasExtractedUsageData) return;
    hasExtractedUsageData = true;
    cleanupObservers();

    try {
      chrome.runtime
        .sendMessage({
          action: 'USAGE_DATA_SAVED',
          data: usagePayload
        })
        .catch(() => {});
    } catch (_) {}
  }

  function tryExtractNow() {
    if (hasExtractedUsageData) return true;
    const extractedMetrics = parseUsageMetricsFromDOM();
    if (extractedMetrics && (extractedMetrics.current || extractedMetrics.weekly)) {
      dispatchUsageData(extractedMetrics);
      return true;
    }
    return false;
  }

  function executeExtractionPoll() {
    if (hasExtractedUsageData) return;
    extractionAttemptCount++;

    if (tryExtractNow()) return;

    if (extractionAttemptCount < MAX_EXTRACTION_ATTEMPTS) {
      pollTimeoutId = setTimeout(executeExtractionPoll, 450);
    } else {
      cleanupObservers();
    }
  }

  // Coalesce rapid Angular hydration mutations via rAF to avoid forced reflows per DOM write
  const domMutationObserver = new MutationObserver(() => {
    if (hasExtractedUsageData) {
      cleanupObservers();
      return;
    }
    if (rafId !== null) return;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        tryExtractNow();
      });
    } else {
      tryExtractNow();
    }
  });

  const rootTarget = document.body || document.documentElement;
  if (rootTarget) {
    domMutationObserver.observe(rootTarget, {
      childList: true,
      subtree: true
    });
  }

  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    executeExtractionPoll();
  } else {
    document.addEventListener('DOMContentLoaded', executeExtractionPoll, { once: true });
  }
})();
