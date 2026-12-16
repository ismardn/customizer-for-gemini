(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiPopupDev) return;

  const QUOTA_LAB_PATH = 'dev/quota-lab.html';
  const DEV_DUMP_PREFS_KEY = 'gem_dev_dom_dump_prefs';
  const DOM_DUMPER_FILES = [
    'src/shared/utils.js',
    'src/content/dom-adapter.js',
    'dev/dom-dumper.js'
  ];

  function isGeminiConversationUrl(rawUrl, foldersCommon) {
    if (foldersCommon && typeof foldersCommon.parseGeminiConversationUrl === 'function') {
      return Boolean(foldersCommon.parseGeminiConversationUrl(rawUrl));
    }
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    try {
      const u = new URL(rawUrl);
      if (u.hostname !== 'gemini.google.com') return false;
      const cleanPath = u.pathname.replace(/^\/u\/\d+/, '');
      return (
        /^\/app\/[a-zA-Z0-9_-]+/.test(cleanPath) ||
        /^\/gem\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+/.test(cleanPath)
      );
    } catch (_) {
      return false;
    }
  }

  function initPopupDev(ctx) {
    const menuTabsEl = document.getElementById('menu-tabs') || document.querySelector('.menu-tabs');
    const devTabBtn = document.getElementById('tab-btn-dev');
    const devModePill = document.getElementById('dev-quota-lab-mode-pill');
    const devMetaEl = document.getElementById('dev-quota-lab-meta');
    const openQuotaLabBtn = document.getElementById('dev-open-quota-lab-btn');
    const dumpDomBtn = document.getElementById('dev-dump-dom-btn');
    const dumpCompactInput = document.getElementById('dev-dump-compact');
    const dumpRedactInput = document.getElementById('dev-dump-redact');
    const dumpStatusEl = document.getElementById('dev-dump-status');

    let isRequestInFlight = false;
    let isDomDumpRunning = false;

    function applyDevTabVisibility(enabled) {
      const isEnabled = Boolean(enabled);
      ctx.isDevMode = isEnabled;

      if (devTabBtn) {
        devTabBtn.hidden = !isEnabled;
      }
      if (menuTabsEl) {
        menuTabsEl.classList.toggle('has-dev-tab', isEnabled);
      }

      if (isEnabled) {
        if (
          ctx.hasLoadedInitialSettings &&
          !ctx.hasUserSwitchedTab &&
          ctx.currentSettings.ui?.activePopupTab === 'dev'
        ) {
          ctx.switchTab('dev', false);
        }
      } else if (devTabBtn && devTabBtn.classList.contains('active')) {
        ctx.switchTab('appearance', false);
      }
    }

    function renderDevLabStatus(stateResp) {
      const sim = stateResp?.sim;
      const isSimEnabled = Boolean(sim && sim.enabled);

      if (devModePill) {
        devModePill.textContent = isSimEnabled ? 'MOCK ON' : 'LIVE';
        devModePill.classList.toggle('is-sim', isSimEnabled);
        devModePill.classList.toggle('is-live', !isSimEnabled);
      }

      if (devMetaEl) {
        if (isSimEnabled) {
          const curPct = Number.isFinite(Number(sim.currentPct)) ? Math.round(Number(sim.currentPct)) : 0;
          const weekPct = Number.isFinite(Number(sim.weeklyPct)) ? Math.round(Number(sim.weeklyPct)) : 0;
          devMetaEl.textContent = `Mock server active (5h: ${curPct}% · Weekly: ${weekPct}%) — real /usage requests are intercepted.`;
        } else {
          devMetaEl.textContent = 'Mock server inactive — using live Google /usage.';
        }
      }
    }

    function refreshDevState() {
      if (isRequestInFlight || !chrome.runtime?.sendMessage) return;
      isRequestInFlight = true;
      chrome.runtime.sendMessage({ action: 'DEV_QUOTA_LAB_GET_STATE' }, (resp) => {
        isRequestInFlight = false;
        if (chrome.runtime.lastError || !resp || !resp.ok || !resp.isDev) {
          applyDevTabVisibility(false);
          return;
        }
        applyDevTabVisibility(true);
        renderDevLabStatus(resp);
      });
    }

    function openQuotaLab() {
      if (!chrome.runtime?.getURL) return;
      const quotaLabUrl = chrome.runtime.getURL(QUOTA_LAB_PATH);

      const createTab = () => {
        if (chrome.tabs?.create) {
          chrome.tabs.create({ url: quotaLabUrl, active: true }, () => {
            void chrome.runtime.lastError;
          });
        } else if (typeof window.open === 'function') {
          window.open(quotaLabUrl, '_blank');
        }
      };

      if (chrome.tabs?.query && chrome.tabs?.update) {
        chrome.tabs.query({ url: quotaLabUrl }, (tabs) => {
          if (!chrome.runtime.lastError && Array.isArray(tabs) && tabs.length > 0 && tabs[0]?.id != null) {
            const existing = tabs[0];
            chrome.tabs.update(existing.id, { active: true }, () => {
              void chrome.runtime.lastError;
            });
            if (chrome.windows?.update && existing.windowId != null) {
              chrome.windows.update(existing.windowId, { focused: true }, () => {
                void chrome.runtime.lastError;
              });
            }
            return;
          }
          createTab();
        });
        return;
      }

      createTab();
    }

    function setDumpStatus(text, isError = false) {
      if (!dumpStatusEl) return;
      dumpStatusEl.textContent = text || '';
      dumpStatusEl.style.color = isError ? '#f87171' : '';
    }

    function loadDumpPrefs() {
      if (!chrome.storage?.local?.get) return;
      chrome.storage.local.get([DEV_DUMP_PREFS_KEY], (res) => {
        if (chrome.runtime.lastError || !res) return;
        const prefs = res[DEV_DUMP_PREFS_KEY];
        if (!prefs || typeof prefs !== 'object') return;
        if (dumpCompactInput && typeof prefs.compact === 'boolean') {
          dumpCompactInput.checked = prefs.compact;
        }
        if (dumpRedactInput && typeof prefs.redact === 'boolean') {
          dumpRedactInput.checked = prefs.redact;
        }
      });
    }

    function saveDumpPrefs() {
      if (!chrome.storage?.local?.set) return;
      const prefs = {
        compact: dumpCompactInput ? Boolean(dumpCompactInput.checked) : true,
        redact: dumpRedactInput ? Boolean(dumpRedactInput.checked) : false
      };
      chrome.storage.local.set({ [DEV_DUMP_PREFS_KEY]: prefs }, () => {
        void chrome.runtime.lastError;
      });
    }

    async function triggerDomDump() {
      if (!ctx.isDevMode || isDomDumpRunning) return;
      if (!chrome.tabs?.query || !chrome.scripting?.executeScript) {
        setDumpStatus('Scripting API unavailable.', true);
        return;
      }

      isDomDumpRunning = true;
      if (dumpDomBtn) dumpDomBtn.disabled = true;
      setDumpStatus('Finding active Gemini tab…');

      try {
        const tabs = await new Promise((resolve) => {
          chrome.tabs.query(
            { url: 'https://gemini.google.com/*', active: true, currentWindow: true },
            (res) => {
              if (chrome.runtime.lastError || !Array.isArray(res)) {
                resolve([]);
                return;
              }
              resolve(res);
            }
          );
        });

        const tab = tabs[0];
        if (!tab || tab.id == null) {
          setDumpStatus('Focus a gemini.google.com conversation tab first.', true);
          return;
        }

        if (!isGeminiConversationUrl(tab.url, ctx.foldersCommon)) {
          setDumpStatus(
            'Open a Gemini conversation first (/app/...) to capture all menus and bubbles.',
            true
          );
          return;
        }

        const compact = dumpCompactInput ? Boolean(dumpCompactInput.checked) : true;
        const redact = dumpRedactInput ? Boolean(dumpRedactInput.checked) : false;

        setDumpStatus('Capturing DOM & menus on Gemini tab…');
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: DOM_DUMPER_FILES
        });

        const execResults = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: (opts) => {
            if (!window.GeminiDevDomDumper?.runDomDump) {
              return { ok: false, error: 'dumper_not_loaded' };
            }
            return window.GeminiDevDomDumper.runDomDump({
              compact: Boolean(opts?.compact),
              redact: Boolean(opts?.redact),
              download: true
            });
          },
          args: [{ compact, redact }]
        });

        const result = execResults?.[0]?.result;
        if (!result || !result.ok) {
          const msg =
            result?.error === 'already_running'
              ? 'A DOM capture is already running on this tab.'
              : `Capture failed (${result?.error || 'unknown error'}).`;
          setDumpStatus(msg, true);
          return;
        }

        const kb = Math.max(1, Math.round((result.sizeBytes || 0) / 1024));
        setDumpStatus(
          `Saved ${result.filename} (${kb} KB · ${result.capturedCount}/${result.totalSections} sections).`
        );
      } catch (err) {
        setDumpStatus(
          `Capture failed: ${err && err.message ? err.message : 'could not access tab'}.`,
          true
        );
      } finally {
        isDomDumpRunning = false;
        if (dumpDomBtn) dumpDomBtn.disabled = false;
      }
    }

    openQuotaLabBtn?.addEventListener('click', openQuotaLab);
    dumpCompactInput?.addEventListener('change', saveDumpPrefs);
    dumpRedactInput?.addEventListener('change', saveDumpPrefs);
    dumpDomBtn?.addEventListener('click', () => {
      void triggerDomDump();
    });

    loadDumpPrefs();

    const api = {
      checkDevMode: refreshDevState,
      refreshDevState,
      openQuotaLab,
      triggerDomDump
    };
    ctx.modules.dev = api;
    return api;
  }

  globalRoot.GeminiPopupDev = {
    QUOTA_LAB_PATH,
    DEV_DUMP_PREFS_KEY,
    DOM_DUMPER_FILES,
    isGeminiConversationUrl,
    initPopupDev
  };
})();
