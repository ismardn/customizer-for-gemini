(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiPopupState) return;

  function createPopupState() {
    const settingsLib = window.GeminiCustomizerSettings;
    const utils = window.GeminiCustomizerUtils;
    const foldersCommon = window.GeminiFoldersCommon || null;
    const tabInjector = window.GeminiTabInjector;
    const USAGE_URL_RE = tabInjector
      ? tabInjector.USAGE_URL_RE
      : /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;

    const reloadTabBanner = document.getElementById('reload-tab-banner');
    const reloadGeminiTabBtn = document.getElementById('reload-gemini-tab-btn');
    const tabButtons = document.querySelectorAll('.menu-tab-btn');
    const menuPanels = {
      appearance: document.getElementById('panel-appearance'),
      quota: document.getElementById('panel-quota'),
      models: document.getElementById('panel-models'),
      modules: document.getElementById('panel-modules'),
      dev: document.getElementById('panel-dev')
    };

    const state = {
      settingsLib,
      utils,
      foldersCommon,
      tabInjector,
      USAGE_URL_RE,
      currentSettings: settingsLib.cloneDefaults(),
      discoveredCatalog: null,
      isCustomModelMode: false,
      activeAccountForUrl: '0',
      activeGeminiTabId: null,
      ignorePopupSettingsEchoUntil: 0,
      hasLoadedInitialSettings: false,
      isDevMode: false,
      hasUserSwitchedTab: false,
      modules: {}
    };

    let saveTimer = null;
    let previewRafId = null;
    let pendingSaveWrite = null;

    function extractAccountIndexFromUrl(url) {
      if (utils && typeof utils.extractAccountIndexFromUrl === 'function') {
        return utils.extractAccountIndexFromUrl(url);
      }
      if (!url || typeof url !== 'string') return null;
      const match = url.match(/\/u\/(\d+)(?:\/|\?|#|$)/);
      if (match) return match[1];
      if (/^https?:\/\/gemini\.google\.com(?:\/|\?|#|$)/i.test(url.trim())) {
        return '0';
      }
      return null;
    }

    /**
     * Resolves the active Gemini account index from the currently focused Gemini tab URL first
     * (falling back to any open Gemini tab, then last_active_account) so multi-account tabs
     * always display the right quota metrics in the popup.
     */
    function resolveActivePopupAccount(callback) {
      const fallbackToStorage = () => {
        chrome.storage.local.get(['last_active_account'], (baseItems) => {
          if (chrome.runtime.lastError || !baseItems) {
            callback('0');
            return;
          }
          callback(baseItems.last_active_account || '0');
        });
      };

      if (!chrome.tabs || !chrome.tabs.query) {
        fallbackToStorage();
        return;
      }

      chrome.tabs.query(
        { url: 'https://gemini.google.com/*', active: true, currentWindow: true },
        (activeTabs) => {
          if (!chrome.runtime.lastError && activeTabs && activeTabs.length > 0) {
            const fromActive = extractAccountIndexFromUrl(activeTabs[0].url);
            if (fromActive !== null) {
              callback(fromActive);
              return;
            }
          }
          fallbackToStorage();
        }
      );
    }

    function sendPreviewToActiveGeminiTabs() {
      if (!chrome.tabs || !chrome.tabs.query) return;
      chrome.tabs.query({ url: 'https://gemini.google.com/*', active: true }, (tabs) => {
        if (chrome.runtime.lastError || !tabs) return;
        tabs.forEach((tab) => {
          if (!tab.id || USAGE_URL_RE.test(tab.url || '')) return;
          chrome.tabs.sendMessage(
            tab.id,
            { action: 'PREVIEW_CUSTOMIZER_SETTINGS', settings: state.currentSettings },
            () => {
              void chrome.runtime.lastError;
            }
          );
        });
      });
    }

    function scheduleLivePreview() {
      if (previewRafId !== null) return;
      previewRafId = requestAnimationFrame(() => {
        previewRafId = null;
        sendPreviewToActiveGeminiTabs();
      });
    }

    function flushPendingSettingsSave() {
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (pendingSaveWrite) {
        const fn = pendingSaveWrite;
        pendingSaveWrite = null;
        fn();
      }
    }

    function saveSettings(immediate = false, { isDeviceLocalOnly = false } = {}) {
      if (!state.hasLoadedInitialSettings) return;
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      const write = () => {
        pendingSaveWrite = null;
        state.currentSettings.schemaVersion = settingsLib.version;
        state.ignorePopupSettingsEchoUntil = Date.now() + 500;
        const payload = { [settingsLib.STORAGE_KEY]: state.currentSettings };
        if (!isDeviceLocalOnly) {
          payload.gem_settings_updated_at = Date.now();
          payload.gem_settings_user_edited = true;
        }
        chrome.storage.local.set(payload, () => {
          void chrome.runtime.lastError;
        });
      };
      if (immediate) {
        write();
      } else {
        pendingSaveWrite = write;
        scheduleLivePreview();
        saveTimer = setTimeout(write, 220);
      }
    }

    function sendToActiveGeminiTab(payload, injectFiles, onDone) {
      if (!chrome.tabs || !chrome.tabs.query) {
        onDone({ noTab: true });
        return;
      }
      chrome.tabs.query(
        { url: 'https://gemini.google.com/*', active: true, currentWindow: true },
        (tabs) => {
          if (chrome.runtime.lastError || !tabs || tabs.length === 0) {
            onDone({ noTab: true });
            return;
          }
          const tab = tabs[0];
          if (USAGE_URL_RE.test(tab.url || '')) {
            onDone({ isUsageTab: true, tab });
            return;
          }
          state.activeGeminiTabId = tab.id;
          chrome.tabs.sendMessage(tab.id, payload, (resp) => {
            if (!chrome.runtime.lastError && resp) {
              onDone({ ok: true, resp, tab });
              return;
            }
            if (!injectFiles || injectFiles.length === 0 || !tabInjector) {
              onDone({ ok: false, tab });
              return;
            }
            tabInjector
              .injectIntoTab(tab.id, { files: injectFiles, includeMainWorld: true })
              .then((injected) => {
                if (!injected) {
                  onDone({ ok: false, tab });
                  return;
                }
                setTimeout(() => {
                  chrome.tabs.sendMessage(tab.id, payload, (retryResp) => {
                    if (chrome.runtime.lastError || !retryResp) {
                      onDone({ ok: false, tab });
                    } else {
                      onDone({ ok: true, resp: retryResp, tab });
                    }
                  });
                }, 80);
              });
          });
        }
      );
    }

    function checkActiveGeminiTabConnection() {
      const files = tabInjector ? tabInjector.FULL_CONTENT_SCRIPTS : [];
      sendToActiveGeminiTab({ action: 'PING_CUSTOMIZER' }, files, (res) => {
        if (res.noTab || res.isUsageTab) {
          reloadTabBanner.classList.remove('visible');
          return;
        }
        reloadTabBanner.classList.toggle('visible', !(res.ok && res.resp?.ok));
      });
    }

    reloadGeminiTabBtn?.addEventListener('click', () => {
      if (!state.activeGeminiTabId) return;
      chrome.tabs.reload(state.activeGeminiTabId, () => {
        reloadTabBanner.classList.remove('visible');
      });
    });

    function switchTab(tabName, persist = true) {
      const targetTab = tabName === 'dev' && !state.isDevMode ? 'appearance' : tabName;
      if (!menuPanels[targetTab]) return;
      tabButtons.forEach((btn) => {
        const isActive = btn.dataset.tab === targetTab;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
      Object.entries(menuPanels).forEach(([key, panel]) => {
        if (!panel) return;
        panel.classList.toggle('active', key === targetTab);
      });
      if (persist) {
        state.hasUserSwitchedTab = true;
        if (state.currentSettings.ui.activePopupTab !== targetTab) {
          state.currentSettings.ui.activePopupTab = targetTab;
          saveSettings(true, { isDeviceLocalOnly: true });
        }
      }
      if (targetTab === 'models') {
        state.modules.models?.maybeAutoScanModels();
      }
      if (targetTab === 'dev' && persist) {
        state.modules.dev?.refreshDevState();
      }
    }

    tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab, true));
    });

    function ensureModelSwitcherSettings() {
      if (!state.currentSettings.modelSwitcher) {
        state.currentSettings.modelSwitcher = {
          defaultModel: '',
          defaultThinkingLevel: '',
          showToast: true,
          disableLongPressEasterEgg: true,
          quickPillsEnabled: false,
          quickPills: []
        };
      }
      if (!Array.isArray(state.currentSettings.modelSwitcher.quickPills)) {
        state.currentSettings.modelSwitcher.quickPills = [];
      }
      return state.currentSettings.modelSwitcher;
    }

    function ensureQuotaSettings() {
      if (!state.currentSettings.quota || typeof state.currentSettings.quota !== 'object') {
        state.currentSettings.quota = {
          perModelOverridesEnabled: false,
          modelPromptThresholds: {}
        };
      }
      if (
        !state.currentSettings.quota.modelPromptThresholds ||
        typeof state.currentSettings.quota.modelPromptThresholds !== 'object'
      ) {
        state.currentSettings.quota.modelPromptThresholds = {};
      }
      if (typeof state.currentSettings.quota.perModelOverridesEnabled !== 'boolean') {
        state.currentSettings.quota.perModelOverridesEnabled =
          Object.keys(state.currentSettings.quota.modelPromptThresholds).length > 0;
      }
      return state.currentSettings.quota;
    }

    function ensureFoldersSettings() {
      if (!state.currentSettings.folders) {
        state.currentSettings.folders = { hideFiledInRecents: true, bookmarksSyncEnabled: false };
      }
      return state.currentSettings.folders;
    }

    function ensureSidebarCleanup() {
      if (!state.currentSettings.sidebarCleanup) {
        state.currentSettings.sidebarCleanup = {
          hideNotebooks: true,
          hideExtraNav: true,
          hideActivity: false,
          hideLocation: false
        };
      }
      return state.currentSettings.sidebarCleanup;
    }

    // --- Hex Input Helpers ---
    function normalizeHexInput(rawValue, allowShort = false) {
      if (typeof rawValue !== 'string') return null;
      const cleaned = rawValue.trim().replace(/^#/, '');
      if (/^[0-9a-f]{6}$/i.test(cleaned)) return `#${cleaned.toLowerCase()}`;
      if (allowShort && /^[0-9a-f]{3}$/i.test(cleaned)) {
        return `#${cleaned
          .split('')
          .map((ch) => ch + ch)
          .join('')
          .toLowerCase()}`;
      }
      return null;
    }

    function syncHexInput(inputEl, hexValue) {
      if (!inputEl || document.activeElement === inputEl) return;
      const formatted = (hexValue || '#000000').toUpperCase();
      if (inputEl.value !== formatted) inputEl.value = formatted;
      inputEl.classList.remove('is-invalid');
    }

    function bindHexInput(inputEl, getCurrentHex, onValidHex) {
      if (!inputEl) return;
      let dirty = false;

      inputEl.addEventListener('focus', () => {
        dirty = false;
        inputEl.select();
      });

      inputEl.addEventListener('input', () => {
        dirty = true;
        const normalized = normalizeHexInput(inputEl.value, false);
        if (normalized) {
          inputEl.classList.remove('is-invalid');
          onValidHex(normalized, false);
        } else {
          const cleaned = inputEl.value.trim().replace(/^#/, '');
          inputEl.classList.toggle('is-invalid', !/^[0-9a-f]{0,6}$/i.test(cleaned));
        }
      });

      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          inputEl.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          dirty = false;
          inputEl.classList.remove('is-invalid');
          inputEl.value = getCurrentHex().toUpperCase();
          inputEl.blur();
        }
      });

      inputEl.addEventListener('blur', () => {
        const normalized = normalizeHexInput(inputEl.value, true);
        inputEl.classList.remove('is-invalid');
        if (dirty && normalized) {
          inputEl.value = normalized.toUpperCase();
          onValidHex(normalized, true);
        } else {
          inputEl.value = getCurrentHex().toUpperCase();
        }
        dirty = false;
      });
    }

    function renderCustomizerUI() {
      state.modules.appearance?.renderAppearanceUI();
      state.modules.modulesTab?.renderModuleStates();
      state.modules.models?.renderModelsUI();
      state.modules.quota?.renderQuotaModelOverridesUI();
    }

    window.addEventListener('pagehide', flushPendingSettingsSave);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPendingSettingsSave();
    });

    Object.assign(state, {
      resolveActivePopupAccount,
      saveSettings,
      flushPendingSettingsSave,
      sendToActiveGeminiTab,
      checkActiveGeminiTabConnection,
      switchTab,
      ensureModelSwitcherSettings,
      ensureQuotaSettings,
      ensureFoldersSettings,
      ensureSidebarCleanup,
      syncHexInput,
      bindHexInput,
      renderCustomizerUI
    });

    return state;
  }

  globalRoot.GeminiPopupState = {
    createPopupState
  };
})();
