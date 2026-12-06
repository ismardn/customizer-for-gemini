document.addEventListener('DOMContentLoaded', () => {
  const settingsLib = window.GeminiCustomizerSettings;
  const utils = window.GeminiCustomizerUtils;

  // --- Quota DOM Elements ---
  const accountIndicatorElement = document.getElementById('popup-acc');
  const currentPercentageTagElement = document.getElementById('popup-cur-tag');
  const currentProgressFillElement = document.getElementById('popup-cur-fill');
  const currentCountdownElement = document.getElementById('popup-countdown');
  const currentResetClockElement = document.getElementById('popup-reset-clock');
  const weeklyPercentageTagElement = document.getElementById('popup-week-tag');
  const weeklyProgressFillElement = document.getElementById('popup-week-fill');
  const weeklyResetElement = document.getElementById('popup-week-reset');
  const refreshButtonElement = document.getElementById('popup-refresh-btn');
  const intervalSelectElement = document.getElementById('popup-interval-select');
  const promptSelectElement = document.getElementById('popup-prompt-select');

  // --- Customizer & Menu DOM Elements ---
  const tabButtons = document.querySelectorAll('.menu-tab-btn');
  const menuPanels = {
    appearance: document.getElementById('panel-appearance'),
    quota: document.getElementById('panel-quota'),
    models: document.getElementById('panel-models'),
    modules: document.getElementById('panel-modules')
  };

  const bubblesDisabledBanner = document.getElementById('bubbles-disabled-banner');
  const usageDisabledBanner = document.getElementById('usage-disabled-banner');
  const modelsDisabledBanner = document.getElementById('models-disabled-banner');
  const reloadTabBanner = document.getElementById('reload-tab-banner');
  const reloadGeminiTabBtn = document.getElementById('reload-gemini-tab-btn');
  const enableBubblesModuleBtn = document.getElementById('enable-bubbles-module-btn');
  const enableUsageModuleBtn = document.getElementById('enable-usage-module-btn');
  const enableModelsModuleBtn = document.getElementById('enable-models-module-btn');

  const modBubblesEnabledInput = document.getElementById('mod-bubbles-enabled');
  const modUsageEnabledInput = document.getElementById('mod-usage-enabled');
  const modModelsEnabledInput = document.getElementById('mod-models-enabled');
  const modForkEnabledInput = document.getElementById('mod-fork-enabled');
  const modForkAutoRenameInput = document.getElementById('mod-fork-auto-rename');
  const modHideResponseActionsInput = document.getElementById('mod-hide-response-actions');
  const forkOptionsRow = document.getElementById('fork-options-row');
  const hideActionsOptionsRow = document.getElementById('hide-actions-options-row');
  const modFoldersEnabledInput = document.getElementById('mod-folders-enabled');
  const foldersOptionsRow = document.getElementById('folders-options-row');
  const foldersHideFiledInput = document.getElementById('folders-hide-filed');
  const foldersBookmarksSyncInput = document.getElementById('folders-bookmarks-sync');
  const foldersSyncNowBtn = document.getElementById('folders-sync-now-btn');
  const foldersExportBtn = document.getElementById('folders-export-btn');
  const foldersImportBtn = document.getElementById('folders-import-btn');
  const foldersImportFile = document.getElementById('folders-import-file');
  const foldersBackupMeta = document.getElementById('folders-backup-meta');
  const modSidebarCleanupInput = document.getElementById('mod-sidebar-cleanup-enabled');
  const sidebarCleanupOptionsEl = document.getElementById('sidebar-cleanup-options');
  const sbHideNotebooksInput = document.getElementById('sb-hide-notebooks');
  const sbHideExtraNavInput = document.getElementById('sb-hide-extra-nav');
  const sbHideActivityInput = document.getElementById('sb-hide-activity');
  const sbHideLocationInput = document.getElementById('sb-hide-location');
  const gotoAppearanceBtn = document.getElementById('goto-appearance-btn');
  const gotoQuotaBtn = document.getElementById('goto-quota-btn');
  const gotoModelsBtn = document.getElementById('goto-models-btn');
  const resetAllBtn = document.getElementById('reset-all-btn');

  const defaultModelSelect = document.getElementById('default-model-select');
  const defaultModelCustomInput = document.getElementById('default-model-custom-input');
  const defaultLevelSelect = document.getElementById('default-level-select');
  const modelsScanBtn = document.getElementById('models-scan-btn');
  const modelsScanMeta = document.getElementById('models-scan-meta');
  const modelsApplyNowBtn = document.getElementById('models-apply-now-btn');
  const modelsUrlPreview = document.getElementById('models-url-preview');
  const modelsCopyUrlBtn = document.getElementById('models-copy-url-btn');
  const modelsShowToastInput = document.getElementById('models-show-toast');
  const modelsDisableLongPressInput = document.getElementById('models-disable-long-press');
  const quickPillsEnabledInput = document.getElementById('quick-pills-enabled');
  const quickPillsControlsEl = document.getElementById('quick-pills-controls');
  const quickPillsListEl = document.getElementById('quick-pills-list');
  const quickPillBuilderEl = document.getElementById('quick-pill-builder');
  const quickPillModelSelect = document.getElementById('quick-pill-model-select');
  const quickPillLevelSelect = document.getElementById('quick-pill-level-select');
  const quickPillCustomModelInput = document.getElementById('quick-pill-custom-model-input');
  const quickPillLabelInput = document.getElementById('quick-pill-label-input');
  const quickPillAddBtn = document.getElementById('quick-pill-add-btn');
  const quickPillColorSwatchesEl = document.getElementById('quick-pill-color-swatches');
  const quickPillColorInput = document.getElementById('quick-pill-color-input');
  const quotaModelsScanBtn = document.getElementById('quota-models-scan-btn');
  const quotaModelOverridesListEl = document.getElementById('quota-model-overrides-list');

  const previewStage = document.getElementById('preview-stage');
  const previewThemeToggle = document.getElementById('preview-theme-toggle');
  const previewDarkBtn = document.getElementById('preview-dark-btn');
  const previewLightBtn = document.getElementById('preview-light-btn');
  const previewUserBubble = document.getElementById('preview-user-bubble');
  const previewModelBubble = document.getElementById('preview-model-bubble');
  const presetsRow = document.getElementById('presets-row');

  const chatBgEnabledEl = document.getElementById('chat-bg-enabled');
  const chatBgControlsEl = document.getElementById('chat-bg-controls');
  const chatBgColorEl = document.getElementById('chat-bg-color');
  const chatBgHexEl = document.getElementById('chat-bg-hex');
  const chatBgSwatchesEl = document.getElementById('chat-bg-swatches');

  const chatWidthEnabledEl = document.getElementById('chat-width-enabled');
  const chatWidthControlsEl = document.getElementById('chat-width-controls');
  const chatWidthPercentEl = document.getElementById('chat-width-percent');
  const chatWidthPercentValEl = document.getElementById('chat-width-percent-val');
  const chatWidthInputEl = document.getElementById('chat-width-input');
  const chatWidthPresetBtns = document.querySelectorAll('#chat-width-presets .width-preset-btn');

  let currentSettings = settingsLib.cloneDefaults();
  let discoveredCatalog = null;
  let isCustomModelMode = false;
  let activeAccountForUrl = '0';
  let saveTimer = null;
  let previewRafId = null;
  const foldersCommon = window.GeminiFoldersCommon || null;

  // --- Settings Persistence (rAF live preview on drag + debounced storage.local.set; storage.onChanged notifies all tabs once) ---
  function sendPreviewToActiveGeminiTabs() {
    if (!chrome.tabs || !chrome.tabs.query) return;
    chrome.tabs.query({ url: 'https://gemini.google.com/*', active: true }, (tabs) => {
      if (chrome.runtime.lastError || !tabs) return;
      tabs.forEach((tab) => {
        if (!tab.id || USAGE_URL_RE.test(tab.url || '')) return;
        chrome.tabs.sendMessage(
          tab.id,
          { action: 'PREVIEW_CUSTOMIZER_SETTINGS', settings: currentSettings },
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

  let ignorePopupSettingsEchoUntil = 0;
  let hasLoadedInitialSettings = false;
  let pendingSaveWrite = null;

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
    if (!hasLoadedInitialSettings) return;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const write = () => {
      pendingSaveWrite = null;
      currentSettings.schemaVersion = settingsLib.version;
      ignorePopupSettingsEchoUntil = Date.now() + 500;
      const payload = { [settingsLib.STORAGE_KEY]: currentSettings };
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
      // Smooth live preview while dragging without spamming storage writes or double-applying
      pendingSaveWrite = write;
      scheduleLivePreview();
      saveTimer = setTimeout(write, 220);
    }
  }

  window.addEventListener('pagehide', flushPendingSettingsSave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingSettingsSave();
    }
  });

  let activeGeminiTabId = null;
  const USAGE_URL_RE = /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;
  const FULL_CONTENT_SCRIPTS = [
    'utils.js',
    'settings.js',
    'customizer.js',
    'forker.js',
    'model-switcher.js',
    'folders-common.js',
    'folders.js',
    'content.js'
  ];

  function ensureModelSwitcherSettings() {
    if (!currentSettings.modelSwitcher) {
      currentSettings.modelSwitcher = {
        defaultModel: '',
        defaultThinkingLevel: '',
        showToast: true,
        disableLongPressEasterEgg: true,
        quickPillsEnabled: false,
        quickPills: []
      };
    }
    if (!Array.isArray(currentSettings.modelSwitcher.quickPills)) {
      currentSettings.modelSwitcher.quickPills = [];
    }
    return currentSettings.modelSwitcher;
  }

  function ensureQuotaSettings() {
    if (!currentSettings.quota || typeof currentSettings.quota !== 'object') {
      currentSettings.quota = { modelPromptThresholds: {} };
    }
    if (
      !currentSettings.quota.modelPromptThresholds ||
      typeof currentSettings.quota.modelPromptThresholds !== 'object'
    ) {
      currentSettings.quota.modelPromptThresholds = {};
    }
    return currentSettings.quota;
  }

  function ensureCssThenInjectScripts(tabId, files, callback) {
    if (!chrome.scripting) {
      callback(false);
      return;
    }
    chrome.scripting.executeScript(
      {
        target: { tabId },
        func: () =>
          Boolean(
            getComputedStyle(document.documentElement)
              .getPropertyValue('--gem-tracker-modal-bg')
              .trim()
          )
      },
      (probeRes) => {
        const hasCss = Boolean(!chrome.runtime.lastError && probeRes?.[0]?.result);
        const runScripts = () => {
          chrome.scripting.executeScript({ target: { tabId }, files }, () => {
            callback(!chrome.runtime.lastError);
          });
        };
        if (hasCss) {
          runScripts();
        } else {
          chrome.scripting.insertCSS({ target: { tabId }, files: ['styles.css'] }, () => {
            void chrome.runtime.lastError;
            runScripts();
          });
        }
      }
    );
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
        activeGeminiTabId = tab.id;
        chrome.tabs.sendMessage(tab.id, payload, (resp) => {
          if (!chrome.runtime.lastError && resp) {
            onDone({ ok: true, resp, tab });
            return;
          }
          if (!injectFiles || injectFiles.length === 0) {
            onDone({ ok: false, tab });
            return;
          }
          ensureCssThenInjectScripts(tab.id, injectFiles, (injected) => {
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
    sendToActiveGeminiTab({ action: 'PING_CUSTOMIZER' }, FULL_CONTENT_SCRIPTS, (res) => {
      if (res.noTab || res.isUsageTab) {
        reloadTabBanner.classList.remove('visible');
        return;
      }
      if (res.ok && res.resp?.ok) {
        reloadTabBanner.classList.remove('visible');
      } else {
        reloadTabBanner.classList.add('visible');
      }
    });
  }

  reloadGeminiTabBtn.addEventListener('click', () => {
    if (!activeGeminiTabId) return;
    chrome.tabs.reload(activeGeminiTabId, () => {
      reloadTabBanner.classList.remove('visible');
    });
  });

  function switchTab(tabName, persist = true) {
    if (!menuPanels[tabName]) return;
    tabButtons.forEach((btn) => {
      const isActive = btn.dataset.tab === tabName;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });
    Object.entries(menuPanels).forEach(([key, panel]) => {
      panel.classList.toggle('active', key === tabName);
    });
    if (persist && currentSettings.ui.activePopupTab !== tabName) {
      currentSettings.ui.activePopupTab = tabName;
      saveSettings(true, { isDeviceLocalOnly: true });
    }
    if (tabName === 'models') {
      maybeAutoScanModels();
    }
  }

  // --- Hex Input Helpers ---
  function normalizeHexInput(rawValue, allowShort = false) {
    if (typeof rawValue !== 'string') return null;
    const cleaned = rawValue.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(cleaned)) {
      return `#${cleaned.toLowerCase()}`;
    }
    if (allowShort && /^[0-9a-f]{3}$/i.test(cleaned)) {
      const expanded = cleaned
        .split('')
        .map((ch) => ch + ch)
        .join('');
      return `#${expanded.toLowerCase()}`;
    }
    return null;
  }

  function syncHexInput(inputEl, hexValue) {
    if (!inputEl) return;
    if (document.activeElement === inputEl) return;
    const formatted = (hexValue || '#000000').toUpperCase();
    if (inputEl.value !== formatted) {
      inputEl.value = formatted;
    }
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
        const partialOk = /^[0-9a-f]{0,6}$/i.test(cleaned);
        inputEl.classList.toggle('is-invalid', !partialOk);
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

    const commit = () => {
      const normalized = normalizeHexInput(inputEl.value, true);
      inputEl.classList.remove('is-invalid');
      if (dirty && normalized) {
        inputEl.value = normalized.toUpperCase();
        onValidHex(normalized, true);
      } else {
        inputEl.value = getCurrentHex().toUpperCase();
      }
      dirty = false;
    };

    inputEl.addEventListener('blur', commit);
  }

  // --- Appearance UI & Preview ---
  function applyPreviewBubble(el, bubbleCfg, masterEnabled) {
    if (!el) return;
    const isActive = Boolean(masterEnabled && bubbleCfg.enabled);
    el.classList.toggle('is-default', !isActive);

    if (!isActive) {
      el.style.backgroundColor = '';
      el.style.borderColor = 'transparent';
      el.style.color = '';
      return;
    }

    el.style.backgroundColor = settingsLib.hexToRgba(bubbleCfg.bgColor, bubbleCfg.opacity);
    const resolvedBorder = settingsLib.resolveBorderColor(bubbleCfg);
    el.style.borderColor = resolvedBorder || 'transparent';

    const resolvedText = settingsLib.resolveTextColor(bubbleCfg);
    el.style.color = resolvedText || '';
  }

  function renderPreview() {
    const theme = currentSettings.ui.previewTheme === 'light' ? 'light' : 'dark';
    previewStage.classList.toggle('theme-dark', theme === 'dark');
    previewStage.classList.toggle('theme-light', theme === 'light');
    previewDarkBtn.classList.toggle('active', theme === 'dark');
    previewLightBtn.classList.toggle('active', theme === 'light');

    const masterEnabled = currentSettings.modules.bubbleStylingEnabled;
    const customChatBgActive = Boolean(masterEnabled && currentSettings.chatBg?.enabled);
    if (customChatBgActive) {
      const bgHex = currentSettings.chatBg.color || '#0f0f0f';
      previewStage.style.backgroundColor = bgHex;
      const { r, g, b } = settingsLib.parseHexRgb(bgHex);
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      previewStage.style.color = lum > 0.58 ? '#1f1f1f' : '#e3e3e3';
    } else {
      previewStage.style.backgroundColor = '';
      previewStage.style.color = '';
    }

    if (previewThemeToggle) {
      previewThemeToggle.title = customChatBgActive
        ? 'Custom Chat Background overrides the Dark/Light canvas'
        : 'Preview Gemini Dark or Light theme';
    }

    applyPreviewBubble(previewUserBubble, currentSettings.bubbles.user, masterEnabled);
    applyPreviewBubble(previewModelBubble, currentSettings.bubbles.model, masterEnabled);
  }

  function isPresetActive(preset) {
    if (preset.id === 'default') {
      return (
        !currentSettings.chatBg?.enabled &&
        !currentSettings.bubbles.user.enabled &&
        !currentSettings.bubbles.model.enabled
      );
    }
    if (preset.chatBg) {
      const curChatBg = currentSettings.chatBg || { enabled: false, color: '#0f0f0f' };
      if (Boolean(curChatBg.enabled) !== Boolean(preset.chatBg.enabled)) return false;
      if (
        preset.chatBg.enabled &&
        curChatBg.color.toLowerCase() !== preset.chatBg.color.toLowerCase()
      ) {
        return false;
      }
    }
    for (const role of ['user', 'model']) {
      const target = preset[role];
      const cur = currentSettings.bubbles[role];
      if (cur.enabled !== target.enabled) return false;
      if (target.enabled) {
        if (
          cur.bgColor.toLowerCase() !== target.bgColor.toLowerCase() ||
          cur.opacity !== target.opacity ||
          cur.borderMode !== target.borderMode ||
          cur.textMode !== target.textMode
        ) {
          return false;
        }
        if (
          target.textMode === 'custom' &&
          cur.textColor.toLowerCase() !== target.textColor.toLowerCase()
        ) {
          return false;
        }
        if (
          target.borderMode === 'custom' &&
          (cur.borderColor.toLowerCase() !== target.borderColor.toLowerCase() ||
            cur.borderOpacity !== target.borderOpacity)
        ) {
          return false;
        }
      }
    }
    return true;
  }

  const presetButtons = [];
  const chatBgSwatchButtons = [];
  const roleSwatchButtons = {
    user: { bg: [], border: [], borderTransparent: null, text: [] },
    model: { bg: [], border: [], borderTransparent: null, text: [] }
  };

  function initPresets() {
    if (!presetsRow || presetButtons.length > 0) return;
    presetsRow.innerHTML = '';
    settingsLib.BUBBLE_PRESETS.forEach((preset) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-chip';
      btn.textContent = preset.label;
      btn.addEventListener('click', () => {
        if (preset.id === 'default') {
          currentSettings.chatBg.enabled = false;
          currentSettings.bubbles.user.enabled = false;
          currentSettings.bubbles.model.enabled = false;
        } else {
          currentSettings.modules.bubbleStylingEnabled = true;
          if (preset.chatBg) {
            currentSettings.chatBg = { ...currentSettings.chatBg, ...preset.chatBg };
          }
          currentSettings.bubbles.user = { ...currentSettings.bubbles.user, ...preset.user };
          currentSettings.bubbles.model = { ...currentSettings.bubbles.model, ...preset.model };
        }
        renderAppearanceUI();
        saveSettings(true);
      });
      presetsRow.appendChild(btn);
      presetButtons.push({ btn, preset });
    });
  }

  function renderPresets() {
    initPresets();
    for (const { btn, preset } of presetButtons) {
      btn.classList.toggle('active', isPresetActive(preset));
    }
  }

  function createSwatchRow(container, swatches, labelPrefix, targetArray, onSelect) {
    if (!container || targetArray.length > 0) return;
    container.textContent = '';
    swatches.forEach((swatchHex) => {
      const hexLower = swatchHex.toLowerCase();
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'swatch-dot';
      dot.style.backgroundColor = swatchHex;
      dot.title = swatchHex.toUpperCase();
      dot.setAttribute('aria-label', `${labelPrefix} ${swatchHex}`);
      dot.addEventListener('click', () => onSelect(hexLower));
      container.appendChild(dot);
      targetArray.push({ dot, hexLower });
    });
  }

  function initChatBgSwatches() {
    createSwatchRow(
      chatBgSwatchesEl,
      settingsLib.CHAT_BG_SWATCHES,
      'Select chat background',
      chatBgSwatchButtons,
      (hexLower) => {
        currentSettings.modules.bubbleStylingEnabled = true;
        currentSettings.chatBg.enabled = true;
        currentSettings.chatBg.color = hexLower;
        renderAppearanceUI();
        saveSettings(true);
      }
    );
  }

  function renderChatBgControls() {
    if (!chatBgEnabledEl || !chatBgControlsEl) return;
    initChatBgSwatches();
    const cfg = currentSettings.chatBg || { enabled: false, color: '#0f0f0f' };
    chatBgEnabledEl.checked = cfg.enabled;
    chatBgControlsEl.classList.toggle('is-disabled', !cfg.enabled);
    if (chatBgColorEl.value.toLowerCase() !== cfg.color) {
      chatBgColorEl.value = cfg.color;
    }
    syncHexInput(chatBgHexEl, cfg.color);

    const activeHex = cfg.color.toLowerCase();
    for (const { dot, hexLower } of chatBgSwatchButtons) {
      dot.classList.toggle('active', activeHex === hexLower);
    }
  }

  function initRoleSwatches(role) {
    const store = roleSwatchButtons[role];

    createSwatchRow(
      document.getElementById(`${role}-swatches`),
      settingsLib.COLOR_SWATCHES,
      'Select color',
      store.bg,
      (hexLower) => {
        currentSettings.modules.bubbleStylingEnabled = true;
        currentSettings.bubbles[role].enabled = true;
        currentSettings.bubbles[role].bgColor = hexLower;
        renderAppearanceUI();
        saveSettings(true);
      }
    );

    const borderContainer = document.getElementById(`${role}-border-swatches`);
    if (borderContainer && store.border.length === 0) {
      borderContainer.textContent = '';
      const transparentDot = document.createElement('button');
      transparentDot.type = 'button';
      transparentDot.className = 'swatch-dot swatch-transparent';
      transparentDot.title = 'Transparent (no border)';
      transparentDot.setAttribute('aria-label', 'Set border to transparent');
      transparentDot.addEventListener('click', () => {
        currentSettings.bubbles[role].borderMode = 'transparent';
        renderAppearanceUI();
        saveSettings(true);
      });
      borderContainer.appendChild(transparentDot);
      store.borderTransparent = transparentDot;

      settingsLib.COLOR_SWATCHES.forEach((swatchHex) => {
        const hexLower = swatchHex.toLowerCase();
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'swatch-dot';
        dot.style.backgroundColor = swatchHex;
        dot.title = swatchHex.toUpperCase();
        dot.setAttribute('aria-label', `Select border color ${swatchHex}`);
        dot.addEventListener('click', () => {
          currentSettings.modules.bubbleStylingEnabled = true;
          currentSettings.bubbles[role].enabled = true;
          currentSettings.bubbles[role].borderMode = 'custom';
          currentSettings.bubbles[role].borderColor = hexLower;
          if (currentSettings.bubbles[role].borderOpacity === 0) {
            currentSettings.bubbles[role].borderOpacity = 100;
          }
          renderAppearanceUI();
          saveSettings(true);
        });
        borderContainer.appendChild(dot);
        store.border.push({ dot, hexLower });
      });
    }

    createSwatchRow(
      document.getElementById(`${role}-text-swatches`),
      settingsLib.TEXT_COLOR_SWATCHES,
      'Select text color',
      store.text,
      (hexLower) => {
        currentSettings.modules.bubbleStylingEnabled = true;
        currentSettings.bubbles[role].enabled = true;
        currentSettings.bubbles[role].textMode = 'custom';
        currentSettings.bubbles[role].textColor = hexLower;
        renderAppearanceUI();
        saveSettings(true);
      }
    );
  }

  function renderRoleSwatches(role) {
    initRoleSwatches(role);
    const cfg = currentSettings.bubbles[role];
    const store = roleSwatchButtons[role];

    const bgHex = cfg.bgColor.toLowerCase();
    for (const { dot, hexLower } of store.bg) {
      dot.classList.toggle('active', bgHex === hexLower);
    }

    if (store.borderTransparent) {
      store.borderTransparent.classList.toggle(
        'active',
        cfg.borderMode !== 'custom' || cfg.borderOpacity === 0
      );
    }
    const borderHex = cfg.borderColor.toLowerCase();
    const borderActive = cfg.borderMode === 'custom' && cfg.borderOpacity > 0;
    for (const { dot, hexLower } of store.border) {
      dot.classList.toggle('active', borderActive && borderHex === hexLower);
    }

    const textHex = cfg.textColor.toLowerCase();
    for (const { dot, hexLower } of store.text) {
      dot.classList.toggle('active', textHex === hexLower);
    }
  }

  // Cache DOM references per role once instead of 32 getElementById calls per slider drag tick
  const roleDomCache = {};
  function getRoleDom(role) {
    if (!roleDomCache[role]) {
      roleDomCache[role] = {
        enabledEl: document.getElementById(`${role}-enabled`),
        controlsEl: document.getElementById(`${role}-controls`),
        colorEl: document.getElementById(`${role}-color`),
        hexEl: document.getElementById(`${role}-hex`),
        opacityEl: document.getElementById(`${role}-opacity`),
        opacityValEl: document.getElementById(`${role}-opacity-val`),
        borderModeEl: document.getElementById(`${role}-border-mode`),
        borderControlsEl: document.getElementById(`${role}-border-controls`),
        borderColorEl: document.getElementById(`${role}-border-color`),
        borderHexEl: document.getElementById(`${role}-border-hex`),
        borderOpacityEl: document.getElementById(`${role}-border-opacity`),
        borderOpacityValEl: document.getElementById(`${role}-border-opacity-val`),
        textModeEl: document.getElementById(`${role}-text-mode`),
        textControlsEl: document.getElementById(`${role}-text-controls`),
        textColorEl: document.getElementById(`${role}-text-color`),
        textHexEl: document.getElementById(`${role}-text-hex`)
      };
    }
    return roleDomCache[role];
  }

  function renderRoleControls(role) {
    const cfg = currentSettings.bubbles[role];
    const {
      enabledEl,
      controlsEl,
      colorEl,
      hexEl,
      opacityEl,
      opacityValEl,
      borderModeEl,
      borderControlsEl,
      borderColorEl,
      borderHexEl,
      borderOpacityEl,
      borderOpacityValEl,
      textModeEl,
      textControlsEl,
      textColorEl,
      textHexEl
    } = getRoleDom(role);

    enabledEl.checked = cfg.enabled;
    controlsEl.classList.toggle('is-disabled', !cfg.enabled);
    if (colorEl.value.toLowerCase() !== cfg.bgColor) colorEl.value = cfg.bgColor;
    syncHexInput(hexEl, cfg.bgColor);
    if (opacityEl.value !== String(cfg.opacity)) opacityEl.value = String(cfg.opacity);
    opacityValEl.textContent = `${cfg.opacity}%`;

    borderModeEl.value = cfg.borderMode;
    borderControlsEl.style.display = cfg.borderMode === 'custom' ? 'block' : 'none';
    if (borderColorEl.value.toLowerCase() !== cfg.borderColor) borderColorEl.value = cfg.borderColor;
    syncHexInput(borderHexEl, cfg.borderColor);
    if (borderOpacityEl.value !== String(cfg.borderOpacity)) {
      borderOpacityEl.value = String(cfg.borderOpacity);
    }
    borderOpacityValEl.textContent = `${cfg.borderOpacity}%`;

    textModeEl.value = cfg.textMode;
    if (textControlsEl) {
      textControlsEl.style.display = cfg.textMode === 'custom' ? 'block' : 'none';
    }
    if (textColorEl.value.toLowerCase() !== cfg.textColor) textColorEl.value = cfg.textColor;
    syncHexInput(textHexEl, cfg.textColor);

    renderRoleSwatches(role);
  }

  function renderModuleStates() {
    const bubblesEnabled = currentSettings.modules.bubbleStylingEnabled;
    const usageEnabled = currentSettings.modules.usageTrackerEnabled;
    const modelsEnabled = currentSettings.modules.modelSwitcherEnabled !== false;
    const forkEnabled = currentSettings.modules.quickForkEnabled !== false;
    const autoRenameModal = currentSettings.fork?.autoRenameModal !== false;
    const hideResponseActions = Boolean(currentSettings.fork?.hideResponseActions);
    const foldersEnabled = currentSettings.modules.foldersEnabled !== false;
    const hideFiledInRecents = Boolean(currentSettings.folders?.hideFiledInRecents);
    const bookmarksSyncEnabled = Boolean(currentSettings.folders?.bookmarksSyncEnabled);
    const sidebarCleanupEnabled = Boolean(currentSettings.modules.sidebarCleanupEnabled);
    const sbCfg = currentSettings.sidebarCleanup || {
      hideNotebooks: true,
      hideExtraNav: true,
      hideActivity: true,
      hideLocation: true
    };

    modBubblesEnabledInput.checked = bubblesEnabled;
    modUsageEnabledInput.checked = usageEnabled;
    if (modModelsEnabledInput) modModelsEnabledInput.checked = modelsEnabled;
    if (modForkEnabledInput) modForkEnabledInput.checked = forkEnabled;
    if (modForkAutoRenameInput) {
      modForkAutoRenameInput.checked = autoRenameModal;
      modForkAutoRenameInput.disabled = !forkEnabled;
    }
    if (modHideResponseActionsInput) {
      modHideResponseActionsInput.checked = forkEnabled && hideResponseActions;
      modHideResponseActionsInput.disabled = !forkEnabled;
    }
    if (forkOptionsRow) {
      forkOptionsRow.style.opacity = forkEnabled ? '1' : '0.48';
      forkOptionsRow.style.pointerEvents = forkEnabled ? '' : 'none';
    }
    if (hideActionsOptionsRow) {
      hideActionsOptionsRow.style.opacity = forkEnabled ? '1' : '0.48';
      hideActionsOptionsRow.style.pointerEvents = forkEnabled ? '' : 'none';
    }

    if (modFoldersEnabledInput) modFoldersEnabledInput.checked = foldersEnabled;
    if (foldersHideFiledInput) {
      foldersHideFiledInput.checked = hideFiledInRecents;
      foldersHideFiledInput.disabled = !foldersEnabled;
    }
    if (foldersBookmarksSyncInput) {
      foldersBookmarksSyncInput.checked = bookmarksSyncEnabled;
      foldersBookmarksSyncInput.disabled = !foldersEnabled;
    }
    if (foldersSyncNowBtn) {
      foldersSyncNowBtn.style.display = foldersEnabled && bookmarksSyncEnabled ? 'inline-flex' : 'none';
    }
    if (foldersOptionsRow) {
      foldersOptionsRow.style.opacity = foldersEnabled ? '1' : '0.48';
    }

    if (modSidebarCleanupInput) modSidebarCleanupInput.checked = sidebarCleanupEnabled;
    if (sbHideNotebooksInput) sbHideNotebooksInput.checked = sbCfg.hideNotebooks !== false;
    if (sbHideExtraNavInput) sbHideExtraNavInput.checked = sbCfg.hideExtraNav !== false;
    if (sbHideActivityInput) sbHideActivityInput.checked = sbCfg.hideActivity !== false;
    if (sbHideLocationInput) sbHideLocationInput.checked = sbCfg.hideLocation !== false;
    if (sidebarCleanupOptionsEl) {
      sidebarCleanupOptionsEl.style.opacity = sidebarCleanupEnabled ? '1' : '0.48';
    }

    bubblesDisabledBanner.classList.toggle('visible', !bubblesEnabled);
    usageDisabledBanner.classList.toggle('visible', !usageEnabled);
    if (modelsDisabledBanner) {
      modelsDisabledBanner.classList.toggle('visible', !modelsEnabled);
    }
  }

  function buildExampleModelUrl() {
    const cfg = currentSettings.modelSwitcher || {};
    const acc = discoveredCatalog?.accountIndex || activeAccountForUrl || '0';
    const base = `https://gemini.google.com/u/${acc}/app`;
    const modelPart = (cfg.defaultModel || '').trim().replace(/\s+/g, '_');
    const levelPart = (cfg.defaultThinkingLevel || '').trim().replace(/\s+/g, '_');

    let paramValue = '';
    if (modelPart && levelPart) {
      paramValue = `${modelPart}_${levelPart}`;
    } else if (modelPart) {
      paramValue = modelPart;
    } else if (levelPart) {
      paramValue = levelPart;
    } else {
      const firstNonAuto = (discoveredCatalog?.models || []).find(
        (m) => m.slug && m.slug !== 'auto'
      );
      paramValue = firstNonAuto ? `${firstNonAuto.slug}_high` : 'pro_high';
    }

    return `${base}?model=${encodeURIComponent(paramValue)}`;
  }

  function renderModelsUI() {
    if (!defaultModelSelect || !defaultLevelSelect) return;
    const cfg = currentSettings.modelSwitcher || {
      defaultModel: '',
      defaultThinkingLevel: '',
      showToast: true
    };
    const savedModel = cfg.defaultModel || '';
    const savedLevel = cfg.defaultThinkingLevel || '';

    const models = Array.isArray(discoveredCatalog?.models) ? discoveredCatalog.models : [];
    const levels = Array.isArray(discoveredCatalog?.thinkingLevels)
      ? discoveredCatalog.thinkingLevels
      : [];

    defaultModelSelect.innerHTML = '';
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'Gemini default (no override)';
    defaultModelSelect.appendChild(noneOpt);

    let matchedCatalogModel = false;
    models.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.slug || m.modeId;
      opt.textContent = m.displayName || m.label;
      if (savedModel && opt.value.toLowerCase() === savedModel.toLowerCase()) {
        matchedCatalogModel = true;
      }
      defaultModelSelect.appendChild(opt);
    });

    const customOpt = document.createElement('option');
    customOpt.value = '__custom__';
    customOpt.textContent = 'Custom query…';
    defaultModelSelect.appendChild(customOpt);

    const isUsingCustom = isCustomModelMode || (Boolean(savedModel) && !matchedCatalogModel);
    if (isUsingCustom) {
      defaultModelSelect.value = '__custom__';
      defaultModelCustomInput.style.display = 'block';
      if (document.activeElement !== defaultModelCustomInput && defaultModelCustomInput.value !== savedModel) {
        defaultModelCustomInput.value = savedModel;
      }
    } else if (!savedModel) {
      defaultModelSelect.value = '';
      defaultModelCustomInput.style.display = 'none';
    } else if (matchedCatalogModel) {
      const matchingOption = Array.from(defaultModelSelect.options).find(
        (o) => o.value.toLowerCase() === savedModel.toLowerCase()
      );
      defaultModelSelect.value = matchingOption ? matchingOption.value : '';
      defaultModelCustomInput.style.display = 'none';
    }

    // Thinking level options
    defaultLevelSelect.innerHTML = '';
    const defaultLvlOpt = document.createElement('option');
    defaultLvlOpt.value = '';
    defaultLvlOpt.textContent = 'Keep model default';
    defaultLevelSelect.appendChild(defaultLvlOpt);

    const levelEntries =
      levels.length > 0
        ? levels.map((l) => ({
            value: l.slug || l.label.toLowerCase(),
            text:
              l.canonical && l.label.toLowerCase() !== l.canonical
                ? `${l.label} (${l.canonical})`
                : l.label
          }))
        : [
            { value: 'low', text: 'Low' },
            { value: 'medium', text: 'Medium' },
            { value: 'high', text: 'High' }
          ];

    let matchedLevelValue = null;
    levelEntries.forEach((entry) => {
      const opt = document.createElement('option');
      opt.value = entry.value;
      opt.textContent = entry.text;
      if (savedLevel && entry.value.toLowerCase() === savedLevel.toLowerCase()) {
        matchedLevelValue = entry.value;
      }
      defaultLevelSelect.appendChild(opt);
    });

    if (savedLevel && matchedLevelValue === null) {
      const customLvlOpt = document.createElement('option');
      customLvlOpt.value = savedLevel;
      customLvlOpt.textContent = savedLevel;
      defaultLevelSelect.appendChild(customLvlOpt);
      matchedLevelValue = savedLevel;
    }

    defaultLevelSelect.value = matchedLevelValue || '';

    if (modelsShowToastInput) {
      modelsShowToastInput.checked = cfg.showToast !== false;
    }
    if (modelsDisableLongPressInput) {
      modelsDisableLongPressInput.checked = cfg.disableLongPressEasterEgg !== false;
    }

    if (modelsScanMeta) {
      if (models.length > 0) {
        const lvlTxt = levels.length > 0 ? `, ${levels.length} thinking levels` : '';
        const rawActiveLabel = (discoveredCatalog?.currentButtonLabel || '')
          .replace(/([a-zà-öø-ÿ0-9])([A-ZÀ-ÖØ-Þ])/g, '$1 $2')
          .replace(/\s+/g, ' ')
          .trim();
        const curTxt = rawActiveLabel ? ` • active: ${rawActiveLabel}` : '';
        modelsScanMeta.textContent = `Detected ${models.length} models${lvlTxt}${curTxt}`;
      } else {
        modelsScanMeta.textContent = 'Open a Gemini tab and click Scan to detect live models.';
      }
    }

    if (modelsUrlPreview) {
      modelsUrlPreview.textContent = buildExampleModelUrl();
    }

    if (modelsApplyNowBtn) {
      const hasTarget = Boolean(savedModel || savedLevel);
      modelsApplyNowBtn.disabled = !hasTarget;
      modelsApplyNowBtn.style.opacity = hasTarget ? '1' : '0.55';
    }

    renderQuickPillsUI();
  }

  const MAX_QUICK_PILLS = settingsLib?.MAX_QUICK_PILLS || 6;
  const QUICK_PILL_COLORS = Array.isArray(settingsLib?.QUICK_PILL_COLORS)
    ? settingsLib.QUICK_PILL_COLORS
    : ['#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ef4444', '#ec4899', '#06b6d4', '#94a3b8'];
  let builderPillColor = QUICK_PILL_COLORS[0];
  let editingColorPillId = null;

  function pickNextUnusedPillColor(pills) {
    const used = new Set((pills || []).map((p) => (p.color || QUICK_PILL_COLORS[0]).toLowerCase()));
    const unused = QUICK_PILL_COLORS.find((c) => !used.has(c.toLowerCase()));
    return unused || QUICK_PILL_COLORS[(pills || []).length % QUICK_PILL_COLORS.length];
  }

  function renderQuickPillColorSwatches(container, activeColor, onSelect) {
    if (!container) return;
    container.textContent = '';
    const normActive = (activeColor || QUICK_PILL_COLORS[0]).toLowerCase();
    QUICK_PILL_COLORS.forEach((hex) => {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = `swatch-dot${hex.toLowerCase() === normActive ? ' active' : ''}`;
      dot.style.backgroundColor = hex;
      dot.title = hex.toUpperCase();
      dot.setAttribute('aria-label', `Color ${hex}`);
      dot.addEventListener('click', () => onSelect(hex.toLowerCase()));
      container.appendChild(dot);
    });
  }

  function renderBuilderColorControls() {
    renderQuickPillColorSwatches(quickPillColorSwatchesEl, builderPillColor, (hex) => {
      builderPillColor = hex;
      renderBuilderColorControls();
    });
    if (quickPillColorInput && quickPillColorInput.value.toLowerCase() !== builderPillColor) {
      quickPillColorInput.value = builderPillColor;
    }
  }
  const normalizeModelKey =
    settingsLib && typeof settingsLib.normalizeModelKey === 'function'
      ? settingsLib.normalizeModelKey
      : (raw) =>
          String(raw || '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');

  function getShortModelDisplayName(modelValue) {
    const models = Array.isArray(discoveredCatalog?.models) ? discoveredCatalog.models : [];
    const match = models.find(
      (m) =>
        (m.slug && m.slug.toLowerCase() === String(modelValue || '').toLowerCase()) ||
        (m.modeId && m.modeId.toLowerCase() === String(modelValue || '').toLowerCase())
    );
    if (match) {
      const candidate =
        match.sublabel && match.label?.toLowerCase() !== 'auto'
          ? match.sublabel
          : match.label || match.displayName || modelValue;
      return String(candidate || modelValue)
        .replace(/^gemini\s+/i, '')
        .trim();
    }
    return String(modelValue || '')
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .trim();
  }

  function getShortLevelTag(levelValue) {
    if (!levelValue) return '';
    const norm = String(levelValue).trim().toLowerCase();
    if (norm === 'medium') return 'Med';
    if (norm === 'low') return 'Low';
    if (norm === 'high') return 'High';
    if (norm === 'max') return 'Max';
    const levels = Array.isArray(discoveredCatalog?.thinkingLevels)
      ? discoveredCatalog.thinkingLevels
      : [];
    const match = levels.find(
      (l) =>
        (l.slug && l.slug.toLowerCase() === norm) ||
        (l.canonical && l.canonical.toLowerCase() === norm)
    );
    if (match && match.label) return match.label;
    return norm.charAt(0).toUpperCase() + norm.slice(1);
  }

  function suggestQuickPillLabel(modelValue, levelValue) {
    const base = getShortModelDisplayName(modelValue);
    if (!base) return 'Pill label (auto)';
    const lvl = getShortLevelTag(levelValue);
    return (lvl ? `${base} ${lvl}` : base).slice(0, 24);
  }

  function getSelectedBuilderModelValue() {
    if (!quickPillModelSelect) return '';
    if (quickPillModelSelect.value === '__custom__') {
      return (quickPillCustomModelInput?.value || '').trim();
    }
    return quickPillModelSelect.value.trim();
  }

  function updateQuickPillBuilderPreview() {
    if (!quickPillModelSelect || !quickPillLabelInput || !quickPillAddBtn) return;
    const isCustom = quickPillModelSelect.value === '__custom__';
    if (quickPillCustomModelInput) {
      quickPillCustomModelInput.style.display = isCustom ? 'block' : 'none';
    }
    const modelVal = getSelectedBuilderModelValue();
    const levelVal = quickPillLevelSelect ? quickPillLevelSelect.value : '';
    quickPillLabelInput.placeholder = modelVal
      ? `Label (auto: ${suggestQuickPillLabel(modelVal, levelVal)})`
      : 'Pill label (auto)';
    const pills = currentSettings.modelSwitcher?.quickPills || [];
    quickPillAddBtn.disabled = !modelVal || pills.length >= MAX_QUICK_PILLS;
  }

  function renderQuickPillsUI() {
    if (!quickPillsEnabledInput || !quickPillsListEl) return;
    const cfg = ensureModelSwitcherSettings();
    const pills = Array.isArray(cfg.quickPills) ? cfg.quickPills : [];

    quickPillsEnabledInput.checked = Boolean(cfg.quickPillsEnabled);
    if (quickPillsControlsEl) {
      quickPillsControlsEl.classList.toggle('is-disabled', !cfg.quickPillsEnabled);
    }

    // Render configured pills
    quickPillsListEl.textContent = '';
    if (pills.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'quick-pills-empty';
      empty.textContent = 'No quick pills yet — pick a model below and click + Add.';
      quickPillsListEl.appendChild(empty);
    } else {
      pills.forEach((pill, index) => {
        const pillColor =
          pill.color && /^#[0-9a-f]{6}$/i.test(pill.color)
            ? pill.color.toLowerCase()
            : QUICK_PILL_COLORS[0];
        const row = document.createElement('div');
        row.className = 'quick-pill-item';

        const mainRow = document.createElement('div');
        mainRow.className = 'quick-pill-item-main';

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'quick-pill-chip';
        chip.style.setProperty('--pill-accent', pillColor);
        chip.title = 'Click to change pill color';
        chip.addEventListener('click', () => {
          editingColorPillId = editingColorPillId === pill.id ? null : pill.id;
          renderQuickPillsUI();
        });

        const chipDot = document.createElement('span');
        chipDot.className = 'quick-pill-chip-dot';
        chipDot.setAttribute('aria-hidden', 'true');
        chip.appendChild(chipDot);

        const chipText = document.createElement('span');
        chipText.className = 'quick-pill-chip-text';
        chipText.textContent = pill.label;
        chip.appendChild(chipText);
        mainRow.appendChild(chip);

        const meta = document.createElement('span');
        meta.className = 'quick-pill-meta';
        const modelName = getShortModelDisplayName(pill.model);
        const levelTag = pill.thinkingLevel ? ` · ${getShortLevelTag(pill.thinkingLevel)}` : '';
        meta.textContent = `${modelName}${levelTag}`;
        meta.title = `${pill.model}${pill.thinkingLevel ? ` (${pill.thinkingLevel})` : ''}`;
        mainRow.appendChild(meta);

        const actions = document.createElement('div');
        actions.className = 'quick-pill-actions';

        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'quick-pill-icon-btn';
        upBtn.textContent = '↑';
        upBtn.title = 'Move up';
        upBtn.disabled = index === 0;
        upBtn.addEventListener('click', () => {
          if (index <= 0) return;
          const list = ensureModelSwitcherSettings().quickPills;
          [list[index - 1], list[index]] = [list[index], list[index - 1]];
          renderQuickPillsUI();
          saveSettings(true);
        });
        actions.appendChild(upBtn);

        const downBtn = document.createElement('button');
        downBtn.type = 'button';
        downBtn.className = 'quick-pill-icon-btn';
        downBtn.textContent = '↓';
        downBtn.title = 'Move down';
        downBtn.disabled = index === pills.length - 1;
        downBtn.addEventListener('click', () => {
          const list = ensureModelSwitcherSettings().quickPills;
          if (index >= list.length - 1) return;
          [list[index], list[index + 1]] = [list[index + 1], list[index]];
          renderQuickPillsUI();
          saveSettings(true);
        });
        actions.appendChild(downBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'quick-pill-icon-btn is-delete';
        delBtn.textContent = '×';
        delBtn.title = 'Remove pill';
        delBtn.addEventListener('click', () => {
          const list = ensureModelSwitcherSettings().quickPills;
          if (editingColorPillId === pill.id) editingColorPillId = null;
          list.splice(index, 1);
          renderQuickPillsUI();
          saveSettings(true);
        });
        actions.appendChild(delBtn);

        mainRow.appendChild(actions);
        row.appendChild(mainRow);

        if (editingColorPillId === pill.id) {
          const colorBar = document.createElement('div');
          colorBar.className = 'quick-pill-edit-colors';

          const swatchesWrap = document.createElement('div');
          swatchesWrap.className = 'swatches';
          renderQuickPillColorSwatches(swatchesWrap, pillColor, (hex) => {
            pill.color = hex;
            renderQuickPillsUI();
            saveSettings(true);
          });
          colorBar.appendChild(swatchesWrap);

          const customPicker = document.createElement('input');
          customPicker.type = 'color';
          customPicker.value = pillColor;
          customPicker.title = 'Custom pill color';
          customPicker.setAttribute('aria-label', `Custom color for ${pill.label}`);
          customPicker.addEventListener('input', () => {
            pill.color = customPicker.value.toLowerCase();
            chip.style.setProperty('--pill-accent', pill.color);
            saveSettings(false);
          });
          customPicker.addEventListener('change', () => {
            pill.color = customPicker.value.toLowerCase();
            renderQuickPillsUI();
            saveSettings(true);
          });
          colorBar.appendChild(customPicker);

          row.appendChild(colorBar);
        }

        quickPillsListEl.appendChild(row);
      });
    }

    // Populate model & level selects for builder
    if (quickPillModelSelect && quickPillLevelSelect) {
      const prevModelVal = quickPillModelSelect.value;
      const prevLevelVal = quickPillLevelSelect.value;
      const models = Array.isArray(discoveredCatalog?.models) ? discoveredCatalog.models : [];
      const levels = Array.isArray(discoveredCatalog?.thinkingLevels)
        ? discoveredCatalog.thinkingLevels
        : [];

      quickPillModelSelect.textContent = '';
      if (models.length === 0) {
        const placeholderOpt = document.createElement('option');
        placeholderOpt.value = '';
        placeholderOpt.textContent = 'Scan models or choose Custom…';
        quickPillModelSelect.appendChild(placeholderOpt);
      }
      models.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.slug || m.modeId;
        opt.textContent = m.displayName || m.label;
        quickPillModelSelect.appendChild(opt);
      });
      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = 'Custom query…';
      quickPillModelSelect.appendChild(customOpt);

      if (
        prevModelVal &&
        Array.from(quickPillModelSelect.options).some((o) => o.value === prevModelVal)
      ) {
        quickPillModelSelect.value = prevModelVal;
      } else if (models.length > 0) {
        quickPillModelSelect.value = models[0].slug || models[0].modeId;
      } else {
        quickPillModelSelect.value = '';
      }

      quickPillLevelSelect.textContent = '';
      const defLvl = document.createElement('option');
      defLvl.value = '';
      defLvl.textContent = 'Level: Default';
      quickPillLevelSelect.appendChild(defLvl);

      const levelEntries =
        levels.length > 0
          ? levels.map((l) => ({
              value: l.slug || l.label.toLowerCase(),
              text: l.label
            }))
          : [
              { value: 'low', text: 'Low' },
              { value: 'medium', text: 'Medium' },
              { value: 'high', text: 'High' }
            ];
      levelEntries.forEach((entry) => {
        const opt = document.createElement('option');
        opt.value = entry.value;
        opt.textContent = entry.text;
        quickPillLevelSelect.appendChild(opt);
      });
      if (
        prevLevelVal &&
        Array.from(quickPillLevelSelect.options).some((o) => o.value === prevLevelVal)
      ) {
        quickPillLevelSelect.value = prevLevelVal;
      } else {
        quickPillLevelSelect.value = '';
      }
    }

    if (quickPillBuilderEl) {
      quickPillBuilderEl.style.display = pills.length >= MAX_QUICK_PILLS ? 'none' : 'flex';
    }
    renderBuilderColorControls();
    updateQuickPillBuilderPreview();
  }

  function renderQuotaModelOverridesUI() {
    if (!quotaModelOverridesListEl) return;
    const quotaCfg = ensureQuotaSettings();
    const overrides = quotaCfg.modelPromptThresholds || {};
    const globalRaw = parseInt(promptSelectElement?.value ?? '3', 10);
    const globalVal = isNaN(globalRaw) ? 3 : globalRaw;
    const defaultLabel =
      globalVal > 0
        ? `Default (every ${globalVal})`
        : 'Default (disabled)';

    const rows = [];
    const seenKeys = new Set();
    const catalogModels = Array.isArray(discoveredCatalog?.models) ? discoveredCatalog.models : [];

    for (const m of catalogModels) {
      const key = normalizeModelKey(m.slug || m.modeId || m.label);
      if (!key || seenKeys.has(key)) continue;
      seenKeys.add(key);
      rows.push({
        key,
        displayName: m.displayName || m.label || key
      });
    }

    for (const key of Object.keys(overrides)) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      rows.push({
        key,
        displayName: getShortModelDisplayName(key) || key
      });
    }

    quotaModelOverridesListEl.textContent = '';

    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'quota-override-empty';
      empty.textContent = 'Open a Gemini tab and click Scan to configure per-model frequencies.';
      quotaModelOverridesListEl.appendChild(empty);
      return;
    }

    const presetChoices = [1, 2, 3, 4, 5, 8, 10, 15, 20];

    for (const item of rows) {
      const hasOverride = Object.prototype.hasOwnProperty.call(overrides, item.key);
      const currentVal = hasOverride ? overrides[item.key] : '';

      const row = document.createElement('div');
      row.className = `quota-override-row${hasOverride ? ' is-overridden' : ''}`;

      const nameEl = document.createElement('span');
      nameEl.className = 'quota-override-name';
      nameEl.textContent = item.displayName;
      nameEl.title = `${item.displayName} (${item.key})`;
      row.appendChild(nameEl);

      const selectEl = document.createElement('select');
      selectEl.className = 'compact-select';
      selectEl.setAttribute('aria-label', `Auto-refresh prompts for ${item.displayName}`);

      const defOpt = document.createElement('option');
      defOpt.value = '';
      defOpt.textContent = defaultLabel;
      selectEl.appendChild(defOpt);

      const choices = [...presetChoices];
      if (
        hasOverride &&
        typeof currentVal === 'number' &&
        currentVal > 0 &&
        !choices.includes(currentVal)
      ) {
        choices.push(currentVal);
        choices.sort((a, b) => a - b);
      }

      for (const n of choices) {
        const opt = document.createElement('option');
        opt.value = String(n);
        opt.textContent = n === 1 ? 'Every 1 prompt' : `Every ${n} prompts`;
        selectEl.appendChild(opt);
      }

      const disOpt = document.createElement('option');
      disOpt.value = '0';
      disOpt.textContent = 'Disabled';
      selectEl.appendChild(disOpt);

      selectEl.value = hasOverride ? String(currentVal) : '';

      selectEl.addEventListener('change', () => {
        const map = ensureQuotaSettings().modelPromptThresholds;
        if (selectEl.value === '') {
          delete map[item.key];
        } else {
          const parsed = parseInt(selectEl.value, 10);
          if (!isNaN(parsed) && parsed >= 0 && parsed <= 1000) {
            map[item.key] = parsed;
          }
        }
        renderQuotaModelOverridesUI();
        saveSettings(true);
      });

      row.appendChild(selectEl);
      quotaModelOverridesListEl.appendChild(row);
    }
  }

  function scanModelsFromActiveTab(silent = false, triggerBtn = modelsScanBtn) {
    if (!silent && triggerBtn) triggerBtn.classList.add('spinning');
    sendToActiveGeminiTab(
      { action: 'SCAN_GEMINI_MODELS' },
      ['utils.js', 'settings.js', 'model-switcher.js'],
      (res) => {
        if (triggerBtn) triggerBtn.classList.remove('spinning');
        if (res.noTab || res.isUsageTab) {
          if (!silent && modelsScanMeta) {
            modelsScanMeta.textContent = 'Open a Gemini tab first to scan models.';
          }
          return;
        }
        if (res.ok && res.resp?.ok && res.resp.catalog) {
          discoveredCatalog = res.resp.catalog;
          renderModelsUI();
          renderQuotaModelOverridesUI();
        } else if (!silent && modelsScanMeta) {
          modelsScanMeta.textContent =
            res.resp?.error || 'Reload the Gemini tab and try Scan again.';
        }
      }
    );
  }

  function maybeAutoScanModels() {
    const isFresh =
      discoveredCatalog &&
      Array.isArray(discoveredCatalog.models) &&
      discoveredCatalog.models.length > 0 &&
      Date.now() - (discoveredCatalog.updatedAt || 0) < 5 * 60 * 1000;
    if (!isFresh) {
      scanModelsFromActiveTab(true);
    }
  }

  function renderChatWidthControls() {
    if (!chatWidthEnabledEl || !chatWidthControlsEl) return;
    const cfg = currentSettings.chatWidth || { enabled: false, percent: 85, widenInput: true };
    chatWidthEnabledEl.checked = Boolean(cfg.enabled);
    chatWidthControlsEl.classList.toggle('is-disabled', !cfg.enabled);

    const pct = Math.min(100, Math.max(25, Math.round(Number(cfg.percent) || 85)));
    if (chatWidthPercentEl && chatWidthPercentEl.value !== String(pct)) {
      chatWidthPercentEl.value = String(pct);
    }
    if (chatWidthPercentValEl) {
      chatWidthPercentValEl.textContent = `${pct}%`;
    }
    if (chatWidthInputEl) {
      chatWidthInputEl.checked = cfg.widenInput !== false;
    }
    chatWidthPresetBtns.forEach((btn) => {
      const btnVal = parseInt(btn.dataset.width, 10);
      btn.classList.toggle('active', Boolean(cfg.enabled) && btnVal === pct);
    });
  }

  function renderAppearanceUI() {
    renderModuleStates();
    renderPreview();
    renderPresets();
    renderChatBgControls();
    renderChatWidthControls();
    renderRoleControls('user');
    renderRoleControls('model');
  }

  function renderCustomizerUI() {
    renderAppearanceUI();
    renderModelsUI();
    renderQuotaModelOverridesUI();
  }

  function bindChatBgEvents() {
    if (!chatBgEnabledEl || !chatBgColorEl) return;

    chatBgEnabledEl.addEventListener('change', () => {
      currentSettings.chatBg.enabled = chatBgEnabledEl.checked;
      if (chatBgEnabledEl.checked) {
        currentSettings.modules.bubbleStylingEnabled = true;
      }
      renderAppearanceUI();
      saveSettings(true);
    });

    const onChatBgColorUpdate = (hex, immediate) => {
      currentSettings.modules.bubbleStylingEnabled = true;
      currentSettings.chatBg.enabled = true;
      currentSettings.chatBg.color = hex.toLowerCase();
      renderAppearanceUI();
      saveSettings(immediate);
    };

    chatBgColorEl.addEventListener('input', () => onChatBgColorUpdate(chatBgColorEl.value, false));
    chatBgColorEl.addEventListener('change', () => onChatBgColorUpdate(chatBgColorEl.value, true));

    bindHexInput(
      chatBgHexEl,
      () => currentSettings.chatBg.color,
      (hex, immediate) => onChatBgColorUpdate(hex, immediate)
    );
  }

  function bindChatWidthEvents() {
    if (!chatWidthEnabledEl || !chatWidthPercentEl) return;

    const ensureChatWidth = () => {
      if (!currentSettings.chatWidth) {
        currentSettings.chatWidth = { enabled: false, percent: 85, widenInput: true };
      }
      return currentSettings.chatWidth;
    };

    chatWidthEnabledEl.addEventListener('change', () => {
      ensureChatWidth().enabled = chatWidthEnabledEl.checked;
      renderChatWidthControls();
      saveSettings(true);
    });

    const onWidthUpdate = (immediate) => {
      const cfg = ensureChatWidth();
      cfg.enabled = true;
      cfg.percent = Math.min(100, Math.max(25, parseInt(chatWidthPercentEl.value, 10) || 85));
      renderChatWidthControls();
      saveSettings(immediate);
    };

    chatWidthPercentEl.addEventListener('input', () => onWidthUpdate(false));
    chatWidthPercentEl.addEventListener('change', () => onWidthUpdate(true));

    chatWidthPresetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = parseInt(btn.dataset.width, 10);
        if (isNaN(val)) return;
        const cfg = ensureChatWidth();
        cfg.enabled = true;
        cfg.percent = Math.min(100, Math.max(25, val));
        renderChatWidthControls();
        saveSettings(true);
      });
    });

    if (chatWidthInputEl) {
      chatWidthInputEl.addEventListener('change', () => {
        ensureChatWidth().widenInput = chatWidthInputEl.checked;
        renderChatWidthControls();
        saveSettings(true);
      });
    }
  }

  function bindRoleEvents(role) {
    const {
      enabledEl,
      colorEl,
      hexEl,
      opacityEl,
      borderModeEl,
      borderColorEl,
      borderHexEl,
      borderOpacityEl,
      textModeEl,
      textColorEl,
      textHexEl
    } = getRoleDom(role);

    enabledEl.addEventListener('change', () => {
      currentSettings.bubbles[role].enabled = enabledEl.checked;
      if (enabledEl.checked) {
        currentSettings.modules.bubbleStylingEnabled = true;
      }
      renderAppearanceUI();
      saveSettings(true);
    });

    const onColorUpdate = (hex, immediate) => {
      currentSettings.modules.bubbleStylingEnabled = true;
      currentSettings.bubbles[role].enabled = true;
      currentSettings.bubbles[role].bgColor = hex.toLowerCase();
      renderAppearanceUI();
      saveSettings(immediate);
    };
    colorEl.addEventListener('input', () => onColorUpdate(colorEl.value, false));
    colorEl.addEventListener('change', () => onColorUpdate(colorEl.value, true));
    bindHexInput(
      hexEl,
      () => currentSettings.bubbles[role].bgColor,
      (hex, immediate) => onColorUpdate(hex, immediate)
    );

    const onOpacityUpdate = (immediate) => {
      currentSettings.modules.bubbleStylingEnabled = true;
      currentSettings.bubbles[role].enabled = true;
      currentSettings.bubbles[role].opacity = parseInt(opacityEl.value, 10) || 0;
      renderAppearanceUI();
      saveSettings(immediate);
    };
    opacityEl.addEventListener('input', () => onOpacityUpdate(false));
    opacityEl.addEventListener('change', () => onOpacityUpdate(true));

    borderModeEl.addEventListener('change', () => {
      const nextMode = borderModeEl.value === 'custom' ? 'custom' : 'transparent';
      currentSettings.bubbles[role].borderMode = nextMode;
      if (nextMode === 'custom') {
        currentSettings.modules.bubbleStylingEnabled = true;
        currentSettings.bubbles[role].enabled = true;
        if (currentSettings.bubbles[role].borderOpacity === 0) {
          currentSettings.bubbles[role].borderOpacity = 100;
        }
      }
      renderAppearanceUI();
      saveSettings(true);
    });

    const onBorderColorUpdate = (hex, immediate) => {
      currentSettings.modules.bubbleStylingEnabled = true;
      currentSettings.bubbles[role].enabled = true;
      currentSettings.bubbles[role].borderMode = 'custom';
      currentSettings.bubbles[role].borderColor = hex.toLowerCase();
      if (currentSettings.bubbles[role].borderOpacity === 0) {
        currentSettings.bubbles[role].borderOpacity = 100;
      }
      renderAppearanceUI();
      saveSettings(immediate);
    };
    borderColorEl.addEventListener('input', () => onBorderColorUpdate(borderColorEl.value, false));
    borderColorEl.addEventListener('change', () => onBorderColorUpdate(borderColorEl.value, true));
    bindHexInput(
      borderHexEl,
      () => currentSettings.bubbles[role].borderColor,
      (hex, immediate) => onBorderColorUpdate(hex, immediate)
    );

    const onBorderOpacityUpdate = (immediate) => {
      currentSettings.modules.bubbleStylingEnabled = true;
      currentSettings.bubbles[role].enabled = true;
      currentSettings.bubbles[role].borderMode = 'custom';
      currentSettings.bubbles[role].borderOpacity = parseInt(borderOpacityEl.value, 10) || 0;
      renderAppearanceUI();
      saveSettings(immediate);
    };
    borderOpacityEl.addEventListener('input', () => onBorderOpacityUpdate(false));
    borderOpacityEl.addEventListener('change', () => onBorderOpacityUpdate(true));

    textModeEl.addEventListener('change', () => {
      currentSettings.bubbles[role].textMode = textModeEl.value;
      renderAppearanceUI();
      saveSettings(true);
    });

    const onTextColorUpdate = (hex, immediate) => {
      currentSettings.modules.bubbleStylingEnabled = true;
      currentSettings.bubbles[role].enabled = true;
      currentSettings.bubbles[role].textMode = 'custom';
      currentSettings.bubbles[role].textColor = hex.toLowerCase();
      renderAppearanceUI();
      saveSettings(immediate);
    };
    textColorEl.addEventListener('input', () => onTextColorUpdate(textColorEl.value, false));
    textColorEl.addEventListener('change', () => onTextColorUpdate(textColorEl.value, true));
    bindHexInput(
      textHexEl,
      () => currentSettings.bubbles[role].textColor,
      (hex, immediate) => onTextColorUpdate(hex, immediate)
    );
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab, true);
    });
  });

  previewDarkBtn.addEventListener('click', () => {
    currentSettings.ui.previewTheme = 'dark';
    renderPreview();
    saveSettings(true);
  });

  previewLightBtn.addEventListener('click', () => {
    currentSettings.ui.previewTheme = 'light';
    renderPreview();
    saveSettings(true);
  });

  enableBubblesModuleBtn.addEventListener('click', () => {
    currentSettings.modules.bubbleStylingEnabled = true;
    renderCustomizerUI();
    saveSettings(true);
  });

  enableUsageModuleBtn.addEventListener('click', () => {
    currentSettings.modules.usageTrackerEnabled = true;
    renderCustomizerUI();
    saveSettings(true);
  });

  if (enableModelsModuleBtn) {
    enableModelsModuleBtn.addEventListener('click', () => {
      currentSettings.modules.modelSwitcherEnabled = true;
      renderCustomizerUI();
      saveSettings(true);
    });
  }

  modBubblesEnabledInput.addEventListener('change', () => {
    currentSettings.modules.bubbleStylingEnabled = modBubblesEnabledInput.checked;
    renderCustomizerUI();
    saveSettings(true);
  });

  modUsageEnabledInput.addEventListener('change', () => {
    currentSettings.modules.usageTrackerEnabled = modUsageEnabledInput.checked;
    renderCustomizerUI();
    saveSettings(true);
  });

  if (modModelsEnabledInput) {
    modModelsEnabledInput.addEventListener('change', () => {
      currentSettings.modules.modelSwitcherEnabled = modModelsEnabledInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });
  }

  if (modForkEnabledInput) {
    modForkEnabledInput.addEventListener('change', () => {
      currentSettings.modules.quickForkEnabled = modForkEnabledInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });
  }

  if (modForkAutoRenameInput) {
    modForkAutoRenameInput.addEventListener('change', () => {
      if (!currentSettings.fork) {
        currentSettings.fork = { autoRenameModal: true, hideResponseActions: false };
      }
      currentSettings.fork.autoRenameModal = modForkAutoRenameInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });
  }

  if (modHideResponseActionsInput) {
    modHideResponseActionsInput.addEventListener('change', () => {
      if (!currentSettings.fork) {
        currentSettings.fork = { autoRenameModal: true, hideResponseActions: false };
      }
      currentSettings.fork.hideResponseActions = modHideResponseActionsInput.checked;
      renderCustomizerUI();
      saveSettings(true);
    });
  }

  const ensureFoldersSettings = () => {
    if (!currentSettings.folders) {
      currentSettings.folders = { hideFiledInRecents: true, bookmarksSyncEnabled: false };
    }
    return currentSettings.folders;
  };

  function triggerBookmarksSync(mode = 'merge', { silent = false } = {}) {
    if (!silent && foldersBackupMeta) {
      foldersBackupMeta.textContent = 'Syncing with Bookmarks…';
    }
    chrome.runtime.sendMessage({ action: 'SYNC_FOLDERS_BOOKMARKS', mode }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        if (!silent && foldersBackupMeta) {
          foldersBackupMeta.textContent = resp?.error
            ? `Sync error: ${resp.error}`
            : 'Could not sync with Bookmarks.';
        }
        return;
      }
      if (resp.settingsUpdated) {
        chrome.storage.local.get(
          [settingsLib.STORAGE_KEY, 'refreshInterval', 'promptRefreshThreshold'],
          (res) => {
            if (chrome.runtime.lastError || !res) return;
            if (res[settingsLib.STORAGE_KEY]) {
              const activeTab = currentSettings.ui?.activePopupTab;
              currentSettings = settingsLib.mergeSettings(res[settingsLib.STORAGE_KEY]);
              if (activeTab && currentSettings.ui) {
                currentSettings.ui.activePopupTab = activeTab;
              }
              renderCustomizerUI();
            }
            if (res.refreshInterval !== undefined) {
              intervalSelectElement.value = String(res.refreshInterval);
            }
            if (res.promptRefreshThreshold !== undefined) {
              promptSelectElement.value = String(res.promptRefreshThreshold);
            }
          }
        );
      }
      if (silent) {
        refreshFoldersBackupSummary();
        return;
      }
      if (foldersBackupMeta) {
        const fc = typeof resp.folderCount === 'number' ? resp.folderCount : null;
        const cc = typeof resp.chatCount === 'number' ? resp.chatCount : null;
        const cfgNote = resp.settingsUpdated ? ' + settings' : '';
        foldersBackupMeta.textContent =
          fc !== null
            ? `Synced with Bookmarks (${fc} folder${fc === 1 ? '' : 's'}, ${cc} chat${cc === 1 ? '' : 's'}${cfgNote})!`
            : 'Synced with Bookmarks!';
        setTimeout(refreshFoldersBackupSummary, 2400);
      }
    });
  }

  if (modFoldersEnabledInput) {
    modFoldersEnabledInput.addEventListener('change', () => {
      currentSettings.modules.foldersEnabled = modFoldersEnabledInput.checked;
      renderModuleStates();
      saveSettings(true);
    });
  }

  if (foldersHideFiledInput) {
    foldersHideFiledInput.addEventListener('change', () => {
      ensureFoldersSettings().hideFiledInRecents = foldersHideFiledInput.checked;
      renderModuleStates();
      saveSettings(true);
    });
  }

  if (foldersBookmarksSyncInput) {
    foldersBookmarksSyncInput.addEventListener('change', () => {
      const wantsEnable = foldersBookmarksSyncInput.checked;
      if (!wantsEnable) {
        ensureFoldersSettings().bookmarksSyncEnabled = false;
        renderModuleStates();
        saveSettings(true, { isDeviceLocalOnly: true });
        refreshFoldersBackupSummary();
        return;
      }

      if (!chrome.permissions || !chrome.permissions.request) {
        foldersBookmarksSyncInput.checked = false;
        if (foldersBackupMeta) foldersBackupMeta.textContent = 'Bookmarks API unavailable.';
        return;
      }

      chrome.permissions.request({ permissions: ['bookmarks'] }, (granted) => {
        if (chrome.runtime.lastError || !granted) {
          foldersBookmarksSyncInput.checked = false;
          ensureFoldersSettings().bookmarksSyncEnabled = false;
          renderModuleStates();
          saveSettings(true, { isDeviceLocalOnly: true });
          if (foldersBackupMeta) {
            foldersBackupMeta.textContent = 'Bookmarks permission not granted.';
          }
          return;
        }

        ensureFoldersSettings().bookmarksSyncEnabled = true;
        renderModuleStates();
        currentSettings.schemaVersion = settingsLib.version;
        ignorePopupSettingsEchoUntil = Date.now() + 500;
        chrome.storage.local.set({ [settingsLib.STORAGE_KEY]: currentSettings }, () => {
          void chrome.runtime.lastError;
          triggerBookmarksSync('merge');
        });
      });
    });
  }

  if (foldersSyncNowBtn) {
    foldersSyncNowBtn.addEventListener('click', () => {
      triggerBookmarksSync('merge');
    });
  }

  function getFolderSyncStorage() {
    return chrome.storage && chrome.storage.sync ? chrome.storage.sync : chrome.storage.local;
  }

  function refreshFoldersBackupSummary() {
    if (!foldersBackupMeta) return;
    getFolderSyncStorage().get(null, (all) => {
      if (chrome.runtime.lastError || !all) return;
      const folderKeys = Object.keys(all).filter((k) => k.startsWith('gem_f_item_'));
      let totalChats = 0;
      for (const k of folderKeys) {
        if (Array.isArray(all[k]?.items)) totalChats += all[k].items.length;
      }
      if (folderKeys.length > 0) {
        const syncSuffix = currentSettings.folders?.bookmarksSyncEnabled ? ' • Bookmarks sync ON' : '';
        foldersBackupMeta.textContent = `${folderKeys.length} folder${folderKeys.length > 1 ? 's' : ''}, ${totalChats} filed chat${totalChats > 1 ? 's' : ''} saved${syncSuffix}.`;
      } else {
        foldersBackupMeta.textContent = currentSettings.folders?.bookmarksSyncEnabled
          ? 'Bookmarks sync ON — click + in Gemini’s sidebar or Sync.'
          : 'No folders yet — click + in Gemini’s sidebar to create one.';
      }
    });
  }

  if (foldersExportBtn) {
    foldersExportBtn.addEventListener('click', () => {
      getFolderSyncStorage().get(null, (all) => {
        if (chrome.runtime.lastError || !all) return;
        const backup = {
          version: 1,
          exportedAt: new Date().toISOString(),
          data: {}
        };
        for (const [k, v] of Object.entries(all)) {
          const isMeta = foldersCommon
            ? foldersCommon.isMetaKey(k)
            : k.startsWith('gem_f_meta_u') || k.startsWith('gem_f_meta_a_') || k.startsWith('gem_f_meta_e_');
          if (isMeta && v && Array.isArray(v.order)) {
            const safeAcc = foldersCommon ? foldersCommon.parseAccountKeyFromMetaKey(k) : null;
            const exportKey = safeAcc && foldersCommon ? foldersCommon.getMetaKeyForAccount(safeAcc) : k;
            const prevOrder = Array.isArray(backup.data[exportKey]?.order)
              ? backup.data[exportKey].order
              : [];
            backup.data[exportKey] = {
              v: 1,
              order: [...new Set([...prevOrder, ...v.order])]
            };
          } else if (k.startsWith('gem_f_item_') && v && typeof v === 'object') {
            backup.data[k] = foldersCommon
              ? { ...v, acc: foldersCommon.sanitizeAccountKey(v.acc) }
              : v;
          }
        }
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'customizer-for-gemini-folders.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (foldersBackupMeta) {
          foldersBackupMeta.textContent = 'Folders backup exported!';
          setTimeout(refreshFoldersBackupSummary, 2000);
        }
      });
    });
  }

  if (foldersImportBtn && foldersImportFile) {
    foldersImportBtn.addEventListener('click', () => {
      foldersImportFile.value = '';
      foldersImportFile.click();
    });

    foldersImportFile.addEventListener('change', () => {
      const file = foldersImportFile.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result || '{}'));
          if (!foldersCommon || typeof foldersCommon.mergeImportedFoldersPayload !== 'function') {
            if (foldersBackupMeta) foldersBackupMeta.textContent = 'Import helper unavailable.';
            return;
          }

          const syncArea = getFolderSyncStorage();
          syncArea.get(null, (existingAll) => {
            if (chrome.runtime.lastError) {
              if (foldersBackupMeta) foldersBackupMeta.textContent = 'Could not read existing folders.';
              return;
            }

            const {
              payload,
              importedFolders,
              importedChats,
              skippedOversizedChats
            } = foldersCommon.mergeImportedFoldersPayload(existingAll || {}, parsed);

            if (importedFolders === 0) {
              if (foldersBackupMeta) foldersBackupMeta.textContent = 'Invalid or empty folders JSON file.';
              return;
            }

            if (Object.keys(payload).length === 0) {
              if (foldersBackupMeta) {
                foldersBackupMeta.textContent =
                  skippedOversizedChats > 0
                    ? `No new chats imported (${skippedOversizedChats} skipped: 8 KB folder limit).`
                    : 'All imported folders and chats are already present.';
                setTimeout(refreshFoldersBackupSummary, 2400);
              }
              return;
            }

            syncArea.set(payload, () => {
              if (chrome.runtime.lastError) {
                if (foldersBackupMeta) foldersBackupMeta.textContent = 'Import failed (storage quota exceeded).';
                return;
              }
              if (foldersBackupMeta) {
                const folderPart = `${importedFolders} folder${importedFolders === 1 ? '' : 's'}`;
                const chatPart = `${importedChats} chat${importedChats === 1 ? '' : 's'}`;
                const skipPart =
                  skippedOversizedChats > 0
                    ? ` (${skippedOversizedChats} skipped: 8 KB limit)`
                    : '';
                foldersBackupMeta.textContent = `Merged ${folderPart}, ${chatPart}${skipPart}!`;
                setTimeout(refreshFoldersBackupSummary, 2600);
              }
            });
          });
        } catch (_) {
          if (foldersBackupMeta) foldersBackupMeta.textContent = 'Could not parse JSON file.';
        }
      };
      reader.readAsText(file);
    });
  }

  const ensureSidebarCleanup = () => {
    if (!currentSettings.sidebarCleanup) {
      currentSettings.sidebarCleanup = {
        hideNotebooks: true,
        hideExtraNav: true,
        hideActivity: true,
        hideLocation: true
      };
    }
    return currentSettings.sidebarCleanup;
  };

  if (modSidebarCleanupInput) {
    modSidebarCleanupInput.addEventListener('change', () => {
      currentSettings.modules.sidebarCleanupEnabled = modSidebarCleanupInput.checked;
      renderModuleStates();
      saveSettings(true);
    });
  }

  for (const [el, key] of [
    [sbHideNotebooksInput, 'hideNotebooks'],
    [sbHideExtraNavInput, 'hideExtraNav'],
    [sbHideActivityInput, 'hideActivity'],
    [sbHideLocationInput, 'hideLocation']
  ]) {
    if (!el) continue;
    el.addEventListener('change', () => {
      const cfg = ensureSidebarCleanup();
      cfg[key] = el.checked;
      if (el.checked) {
        currentSettings.modules.sidebarCleanupEnabled = true;
      }
      renderModuleStates();
      saveSettings(true);
    });
  }

  gotoAppearanceBtn.addEventListener('click', () => switchTab('appearance', true));
  gotoQuotaBtn.addEventListener('click', () => switchTab('quota', true));
  if (gotoModelsBtn) {
    gotoModelsBtn.addEventListener('click', () => switchTab('models', true));
  }

  if (defaultModelSelect) {
    defaultModelSelect.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      if (defaultModelSelect.value === '__custom__') {
        isCustomModelMode = true;
        defaultModelCustomInput.style.display = 'block';
        cfg.defaultModel = defaultModelCustomInput.value.trim();
        renderModelsUI();
        defaultModelCustomInput.focus();
      } else {
        isCustomModelMode = false;
        defaultModelCustomInput.style.display = 'none';
        cfg.defaultModel = defaultModelSelect.value;
        if (defaultModelSelect.value) {
          currentSettings.modules.modelSwitcherEnabled = true;
        }
        renderModuleStates();
        renderModelsUI();
      }
      saveSettings(true);
    });
  }

  if (defaultModelCustomInput) {
    const onCustomModelChange = (immediate) => {
      const cfg = ensureModelSwitcherSettings();
      cfg.defaultModel = defaultModelCustomInput.value.trim();
      if (cfg.defaultModel) {
        currentSettings.modules.modelSwitcherEnabled = true;
      }
      if (modelsUrlPreview) {
        modelsUrlPreview.textContent = buildExampleModelUrl();
      }
      if (modelsApplyNowBtn) {
        const hasTarget = Boolean(cfg.defaultModel || cfg.defaultThinkingLevel);
        modelsApplyNowBtn.disabled = !hasTarget;
        modelsApplyNowBtn.style.opacity = hasTarget ? '1' : '0.55';
      }
      saveSettings(immediate);
    };
    defaultModelCustomInput.addEventListener('input', () => onCustomModelChange(false));
    defaultModelCustomInput.addEventListener('change', () => onCustomModelChange(true));
  }

  if (defaultLevelSelect) {
    defaultLevelSelect.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      cfg.defaultThinkingLevel = defaultLevelSelect.value;
      if (defaultLevelSelect.value) {
        currentSettings.modules.modelSwitcherEnabled = true;
      }
      renderModuleStates();
      renderModelsUI();
      saveSettings(true);
    });
  }

  if (modelsShowToastInput) {
    modelsShowToastInput.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      cfg.showToast = modelsShowToastInput.checked;
      saveSettings(true);
    });
  }

  if (modelsDisableLongPressInput) {
    modelsDisableLongPressInput.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      cfg.disableLongPressEasterEgg = modelsDisableLongPressInput.checked;
      saveSettings(true);
    });
  }

  if (modelsScanBtn) {
    modelsScanBtn.addEventListener('click', () => scanModelsFromActiveTab(false, modelsScanBtn));
  }

  if (quotaModelsScanBtn) {
    quotaModelsScanBtn.addEventListener('click', () =>
      scanModelsFromActiveTab(false, quotaModelsScanBtn)
    );
  }

  if (quickPillsEnabledInput) {
    quickPillsEnabledInput.addEventListener('change', () => {
      const cfg = ensureModelSwitcherSettings();
      cfg.quickPillsEnabled = quickPillsEnabledInput.checked;
      if (cfg.quickPillsEnabled) {
        currentSettings.modules.modelSwitcherEnabled = true;
      }
      renderModuleStates();
      renderQuickPillsUI();
      saveSettings(true);
    });
  }

  if (quickPillModelSelect) {
    quickPillModelSelect.addEventListener('change', () => {
      updateQuickPillBuilderPreview();
      if (quickPillModelSelect.value === '__custom__' && quickPillCustomModelInput) {
        quickPillCustomModelInput.focus();
      }
    });
  }

  if (quickPillLevelSelect) {
    quickPillLevelSelect.addEventListener('change', updateQuickPillBuilderPreview);
  }

  if (quickPillCustomModelInput) {
    quickPillCustomModelInput.addEventListener('input', updateQuickPillBuilderPreview);
  }

  if (quickPillColorInput) {
    quickPillColorInput.addEventListener('input', () => {
      builderPillColor = quickPillColorInput.value.toLowerCase();
      renderBuilderColorControls();
    });
  }

  const addQuickPillFromBuilder = () => {
    const cfg = ensureModelSwitcherSettings();
    if (cfg.quickPills.length >= MAX_QUICK_PILLS) return;
    const model = getSelectedBuilderModelValue();
    if (!model) return;
    const thinkingLevel = quickPillLevelSelect ? quickPillLevelSelect.value : '';
    const customLabel = (quickPillLabelInput?.value || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    const label = customLabel || suggestQuickPillLabel(model, thinkingLevel);
    const id = `pill_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const color = /^#[0-9a-f]{6}$/i.test(builderPillColor)
      ? builderPillColor.toLowerCase()
      : QUICK_PILL_COLORS[0];

    cfg.quickPills.push({ id, label, model, thinkingLevel, color });
    cfg.quickPillsEnabled = true;
    currentSettings.modules.modelSwitcherEnabled = true;
    builderPillColor = pickNextUnusedPillColor(cfg.quickPills);

    if (quickPillLabelInput) quickPillLabelInput.value = '';
    if (quickPillCustomModelInput) quickPillCustomModelInput.value = '';

    renderModuleStates();
    renderQuickPillsUI();
    saveSettings(true);
  };

  if (quickPillAddBtn) {
    quickPillAddBtn.addEventListener('click', addQuickPillFromBuilder);
  }

  if (quickPillLabelInput) {
    quickPillLabelInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addQuickPillFromBuilder();
      }
    });
  }

  let copyUrlResetTimer = null;
  if (modelsCopyUrlBtn) {
    const defaultCopyLabel = modelsCopyUrlBtn.textContent || 'Copy';
    modelsCopyUrlBtn.addEventListener('click', () => {
      const urlText = modelsUrlPreview ? modelsUrlPreview.textContent : '';
      if (!urlText) return;
      navigator.clipboard?.writeText(urlText).then(() => {
        if (copyUrlResetTimer) clearTimeout(copyUrlResetTimer);
        modelsCopyUrlBtn.textContent = 'Copied!';
        copyUrlResetTimer = setTimeout(() => {
          copyUrlResetTimer = null;
          modelsCopyUrlBtn.textContent = defaultCopyLabel;
        }, 1300);
      }).catch(() => {});
    });
  }

  let applyNowResetTimer = null;
  if (modelsApplyNowBtn) {
    modelsApplyNowBtn.addEventListener('click', () => {
      const cfg = currentSettings.modelSwitcher || {};
      if (!cfg.defaultModel && !cfg.defaultThinkingLevel) return;
      if (applyNowResetTimer) clearTimeout(applyNowResetTimer);
      modelsApplyNowBtn.textContent = 'Applying…';
      const payload = {
        action: 'APPLY_MODEL_NOW',
        modelQuery: cfg.defaultModel || '',
        levelQuery: cfg.defaultThinkingLevel || ''
      };
      sendToActiveGeminiTab(payload, ['utils.js', 'settings.js', 'model-switcher.js'], (res) => {
        if (res.noTab || res.isUsageTab) {
          modelsApplyNowBtn.textContent = 'No active Gemini tab';
        } else if (!res.ok || !res.resp?.ok) {
          modelsApplyNowBtn.textContent = res.resp?.error || 'Reload Gemini tab';
        } else {
          if (res.resp.catalog) {
            discoveredCatalog = res.resp.catalog;
            renderModelsUI();
            renderQuotaModelOverridesUI();
          }
          modelsApplyNowBtn.textContent = 'Applied!';
        }
        applyNowResetTimer = setTimeout(() => {
          applyNowResetTimer = null;
          modelsApplyNowBtn.textContent = 'Apply to current tab';
        }, 1600);
      });
    });
  }

  let resetBtnTimer = null;
  const defaultResetBtnLabel = resetAllBtn.textContent || 'Reset all customizations';
  resetAllBtn.addEventListener('click', () => {
    const activeTab = currentSettings.ui.activePopupTab;
    isCustomModelMode = false;
    currentSettings = settingsLib.cloneDefaults();
    currentSettings.ui.activePopupTab = activeTab;
    renderCustomizerUI();
    saveSettings(true);

    if (resetBtnTimer) clearTimeout(resetBtnTimer);
    resetAllBtn.textContent = 'Reset complete!';
    resetBtnTimer = setTimeout(() => {
      resetBtnTimer = null;
      resetAllBtn.textContent = defaultResetBtnLabel;
    }, 1500);
  });

  bindChatBgEvents();
  bindChatWidthEvents();
  bindRoleEvents('user');
  bindRoleEvents('model');

  // --- Quota Logic (delegated to shared utils.js) ---
  const formatToEnglishDateString = utils ? utils.formatToEnglishDateString : (s) => String(s || '');
  const getQuotaStatusClass = utils ? utils.getQuotaStatusClass : () => 'status-green';
  const formatCountdown = utils ? utils.formatRemainingTime : () => '--';
  const calculateElapsedPercentage5h = utils ? utils.calculateElapsedPercentage5h : () => null;
  const calculateElapsedPercentageWeekly = utils
    ? utils.calculateElapsedPercentageWeekly
    : () => null;

  let cachedUsageMetrics = null;
  let cachedActiveAccount = '0';

  function renderQuotaBar({
    metrics,
    pctTagEl,
    fillEl,
    markerId,
    elapsedFn,
    resetEl,
    countdownEl = null
  }) {
    const hasPct = metrics && typeof metrics.percentage === 'number' && !isNaN(metrics.percentage);
    const pct = hasPct ? Math.round(metrics.percentage) : 0;
    const statusClass = getQuotaStatusClass(pct);
    pctTagEl.textContent = hasPct ? `${pct}%` : '--%';
    pctTagEl.className = `pct-tag ${statusClass}`;
    fillEl.style.width = `${pct}%`;
    fillEl.className = `progress-fill ${statusClass}`;
    if (countdownEl) {
      countdownEl.textContent = metrics ? formatCountdown(metrics) : '--';
    }
    resetEl.textContent = metrics ? formatToEnglishDateString(metrics.resetTime) || '--' : '--';

    const marker = document.getElementById(markerId);
    if (marker) {
      const elapsed = metrics ? elapsedFn(metrics) : null;
      if (elapsed !== null) {
        marker.style.left = `${elapsed}%`;
        marker.style.display = 'block';
        const pacingText = hasPct
          ? pct > elapsed
            ? ' • High burn rate'
            : ' • Pacing on track'
          : '';
        marker.title = `Time elapsed: ${elapsed}%${pacingText}`;
      } else {
        marker.style.display = 'none';
      }
    }
  }

  function renderMetrics(usageMetrics, activeAccountIndex) {
    activeAccountForUrl = activeAccountIndex || '0';
    accountIndicatorElement.textContent = `u/${activeAccountForUrl}`;
    if (modelsUrlPreview) {
      modelsUrlPreview.textContent = buildExampleModelUrl();
    }

    renderQuotaBar({
      metrics: usageMetrics?.current || null,
      pctTagEl: currentPercentageTagElement,
      fillEl: currentProgressFillElement,
      markerId: 'popup-cur-marker',
      elapsedFn: calculateElapsedPercentage5h,
      resetEl: currentResetClockElement,
      countdownEl: currentCountdownElement
    });

    renderQuotaBar({
      metrics: usageMetrics?.weekly || null,
      pctTagEl: weeklyPercentageTagElement,
      fillEl: weeklyProgressFillElement,
      markerId: 'popup-week-marker',
      elapsedFn: calculateElapsedPercentageWeekly,
      resetEl: weeklyResetElement
    });
  }

  let isPopupRefreshing = false;
  let lastPopupResetRefreshTime = 0;

  function checkPopupResetRefresh(currentMetrics) {
    if (!currentMetrics || isPopupRefreshing) return;
    const hasUsage = typeof currentMetrics.percentage === 'number' && currentMetrics.percentage > 0;
    if (!hasUsage) return;

    if (formatCountdown(currentMetrics) === 'Ready to reset') {
      const now = Date.now();
      if (now - lastPopupResetRefreshTime < 15000) return;
      lastPopupResetRefreshTime = now;
      isPopupRefreshing = true;
      chrome.runtime.sendMessage(
        {
          action: 'REQUEST_USAGE_REFRESH',
          accountIndex: activeAccountForUrl,
          force: false,
          isReset: true,
          trigger: 'popup_reset'
        },
        (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.started) {
            isPopupRefreshing = false;
            refreshButtonElement.classList.remove('spinning');
            return;
          }
          refreshButtonElement.classList.add('spinning');
          setTimeout(() => {
            isPopupRefreshing = false;
            refreshButtonElement.classList.remove('spinning');
            loadLatestUsageData();
          }, 2500);
        }
      );
    }
  }

  function loadLatestUsageData() {
    chrome.storage.local.get(['last_active_account'], (baseItems) => {
      if (chrome.runtime.lastError || !baseItems) return;
      const activeAccount = baseItems.last_active_account || '0';
      const accountKey = `usage_${activeAccount}`;

      // Strict per-account lookup: never show /u/0 usage metrics under /u/1
      chrome.storage.local.get([accountKey], (accItems) => {
        if (chrome.runtime.lastError) return;
        let metrics = accItems?.[accountKey] || null;
        if (metrics) {
          const timestamp = metrics.timestamp || 0;
          if (Date.now() - timestamp > 5 * 3600 * 1000) {
            metrics = {
              ...metrics,
              current: {
                percentage: 0,
                resetTime: '',
                resetsAtEpochMs: null
              }
            };
          }
        }
        cachedUsageMetrics = metrics;
        cachedActiveAccount = activeAccount;
        renderMetrics(metrics, activeAccount);
        checkPopupResetRefresh(metrics?.current);
      });
    });
  }

  intervalSelectElement.addEventListener('change', (e) => {
    chrome.runtime.sendMessage(
      {
        action: 'SET_REFRESH_INTERVAL',
        minutes: parseInt(e.target.value, 10)
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });

  promptSelectElement.addEventListener('change', (e) => {
    renderQuotaModelOverridesUI();
    chrome.runtime.sendMessage(
      {
        action: 'SET_PROMPT_THRESHOLD',
        threshold: parseInt(e.target.value, 10)
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });

  refreshButtonElement.addEventListener('click', () => {
    refreshButtonElement.classList.add('spinning');
    chrome.runtime.sendMessage(
      { action: 'FORCE_REFRESH', accountIndex: activeAccountForUrl },
      () => {
        void chrome.runtime.lastError;
        setTimeout(() => {
          refreshButtonElement.classList.remove('spinning');
          loadLatestUsageData();
        }, 2500);
      }
    );
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (
      changes[settingsLib.STORAGE_KEY]?.newValue &&
      Date.now() >= ignorePopupSettingsEchoUntil
    ) {
      const activeTab = currentSettings.ui?.activePopupTab;
      currentSettings = settingsLib.mergeSettings(changes[settingsLib.STORAGE_KEY].newValue);
      if (activeTab && currentSettings.ui) {
        currentSettings.ui.activePopupTab = activeTab;
      }
      renderCustomizerUI();
    }
    if (changes.refreshInterval && changes.refreshInterval.newValue !== undefined) {
      intervalSelectElement.value = String(changes.refreshInterval.newValue);
    }
    if (changes.promptRefreshThreshold && changes.promptRefreshThreshold.newValue !== undefined) {
      promptSelectElement.value = String(changes.promptRefreshThreshold.newValue);
      renderQuotaModelOverridesUI();
    }
    if (changes.discoveredGeminiModels) {
      discoveredCatalog = changes.discoveredGeminiModels.newValue || null;
      renderModelsUI();
      renderQuotaModelOverridesUI();
    }
    const hasUsageChange = Object.keys(changes).some(
      (key) => key.startsWith('usage_') || key === 'last_active_account'
    );
    if (hasUsageChange) {
      loadLatestUsageData();
    }
  });

  // --- Initial Load ---
  chrome.storage.local.get(
    [settingsLib.STORAGE_KEY, 'discoveredGeminiModels', 'refreshInterval', 'promptRefreshThreshold'],
    (res) => {
      if (chrome.runtime.lastError || !res) return;
      discoveredCatalog = res.discoveredGeminiModels || null;
      currentSettings = settingsLib.mergeSettings(res[settingsLib.STORAGE_KEY]);
      builderPillColor = pickNextUnusedPillColor(currentSettings.modelSwitcher?.quickPills);
      hasLoadedInitialSettings = true;
      switchTab(currentSettings.ui.activePopupTab, false);
      renderCustomizerUI();

      intervalSelectElement.value = res.refreshInterval !== undefined ? String(res.refreshInterval) : '0';
      promptSelectElement.value = res.promptRefreshThreshold !== undefined ? String(res.promptRefreshThreshold) : '3';
      renderQuotaModelOverridesUI();
      checkActiveGeminiTabConnection();
      if (currentSettings.folders?.bookmarksSyncEnabled && chrome.permissions?.contains) {
        chrome.permissions.contains({ permissions: ['bookmarks'] }, (granted) => {
          if (!chrome.runtime.lastError && !granted) {
            currentSettings.folders.bookmarksSyncEnabled = false;
            renderModuleStates();
            saveSettings(true, { isDeviceLocalOnly: true });
            refreshFoldersBackupSummary();
            return;
          }
          refreshFoldersBackupSummary();
          if (!chrome.runtime.lastError && granted) {
            triggerBookmarksSync('merge', { silent: true });
          }
        });
      } else {
        refreshFoldersBackupSummary();
      }
    }
  );

  loadLatestUsageData();

  // Refresh countdown display from memory every 15s (no redundant storage reads)
  setInterval(() => {
    if (cachedUsageMetrics) {
      renderMetrics(cachedUsageMetrics, cachedActiveAccount);
      checkPopupResetRefresh(cachedUsageMetrics.current);
    }
  }, 15000);
});
