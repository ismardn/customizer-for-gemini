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

  // --- Settings Persistence ---
  function broadcastSettingsToGeminiTabs() {
    if (!chrome.tabs || !chrome.tabs.query) return;
    chrome.tabs.query({ url: 'https://gemini.google.com/*' }, (tabs) => {
      if (chrome.runtime.lastError || !tabs) return;
      tabs.forEach((tab) => {
        chrome.tabs.sendMessage(
          tab.id,
          { action: 'APPLY_CUSTOMIZER_SETTINGS', settings: currentSettings },
          () => {
            void chrome.runtime.lastError;
          }
        );
      });
    });
  }

  function saveSettings(immediate = false) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const write = () => {
      currentSettings.schemaVersion = settingsLib.version;
      chrome.storage.local.set({ [settingsLib.STORAGE_KEY]: currentSettings }, () => {
        broadcastSettingsToGeminiTabs();
      });
    };
    if (immediate) {
      write();
    } else {
      saveTimer = setTimeout(write, 40);
    }
  }

  let activeGeminiTabId = null;
  const USAGE_URL_RE = /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;

  function ensureModelSwitcherSettings() {
    if (!currentSettings.modelSwitcher) {
      currentSettings.modelSwitcher = {
        defaultModel: '',
        defaultThinkingLevel: '',
        showToast: true
      };
    }
    return currentSettings.modelSwitcher;
  }

  function injectCustomizerIntoTab(tabId) {
    if (!chrome.scripting) {
      reloadTabBanner.classList.add('visible');
      return;
    }
    chrome.scripting.insertCSS({ target: { tabId }, files: ['styles.css'] }, () => {
      void chrome.runtime.lastError;
      chrome.scripting.executeScript(
        {
          target: { tabId },
          files: ['utils.js', 'settings.js', 'customizer.js', 'forker.js', 'model-switcher.js', 'folders.js', 'content.js']
        },
        () => {
        if (chrome.runtime.lastError) {
          reloadTabBanner.classList.add('visible');
          return;
        }
        setTimeout(() => {
          chrome.tabs.sendMessage(
            tabId,
            { action: 'APPLY_CUSTOMIZER_SETTINGS', settings: currentSettings },
            (resp) => {
              if (chrome.runtime.lastError || !resp || !resp.ok) {
                reloadTabBanner.classList.add('visible');
              } else {
                reloadTabBanner.classList.remove('visible');
              }
            }
          );
        }, 60);
      });
    });
  }

  function checkActiveGeminiTabConnection() {
    if (!chrome.tabs || !chrome.tabs.query) return;
    chrome.tabs.query({ url: 'https://gemini.google.com/*', active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError || !tabs || tabs.length === 0) {
        reloadTabBanner.classList.remove('visible');
        return;
      }
      const tab = tabs[0];
      if (USAGE_URL_RE.test(tab.url || '')) {
        reloadTabBanner.classList.remove('visible');
        return;
      }
      activeGeminiTabId = tab.id;
      chrome.tabs.sendMessage(tab.id, { action: 'PING_CUSTOMIZER' }, (resp) => {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          injectCustomizerIntoTab(tab.id);
        } else {
          reloadTabBanner.classList.remove('visible');
        }
      });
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
      saveSettings(true);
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

  function initChatBgSwatches() {
    if (!chatBgSwatchesEl || chatBgSwatchButtons.length > 0) return;
    chatBgSwatchesEl.innerHTML = '';
    settingsLib.CHAT_BG_SWATCHES.forEach((swatchHex) => {
      const hexLower = swatchHex.toLowerCase();
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'swatch-dot';
      dot.style.backgroundColor = swatchHex;
      dot.title = swatchHex.toUpperCase();
      dot.setAttribute('aria-label', `Select chat background ${swatchHex}`);
      dot.addEventListener('click', () => {
        currentSettings.modules.bubbleStylingEnabled = true;
        currentSettings.chatBg.enabled = true;
        currentSettings.chatBg.color = hexLower;
        renderAppearanceUI();
        saveSettings(true);
      });
      chatBgSwatchesEl.appendChild(dot);
      chatBgSwatchButtons.push({ dot, hexLower });
    });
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

    const bgContainer = document.getElementById(`${role}-swatches`);
    if (bgContainer && store.bg.length === 0) {
      bgContainer.innerHTML = '';
      settingsLib.COLOR_SWATCHES.forEach((swatchHex) => {
        const hexLower = swatchHex.toLowerCase();
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'swatch-dot';
        dot.style.backgroundColor = swatchHex;
        dot.title = swatchHex.toUpperCase();
        dot.setAttribute('aria-label', `Select color ${swatchHex}`);
        dot.addEventListener('click', () => {
          currentSettings.modules.bubbleStylingEnabled = true;
          currentSettings.bubbles[role].enabled = true;
          currentSettings.bubbles[role].bgColor = hexLower;
          renderAppearanceUI();
          saveSettings(true);
        });
        bgContainer.appendChild(dot);
        store.bg.push({ dot, hexLower });
      });
    }

    const borderContainer = document.getElementById(`${role}-border-swatches`);
    if (borderContainer && store.border.length === 0) {
      borderContainer.innerHTML = '';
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

    const textContainer = document.getElementById(`${role}-text-swatches`);
    if (textContainer && store.text.length === 0) {
      textContainer.innerHTML = '';
      settingsLib.TEXT_COLOR_SWATCHES.forEach((swatchHex) => {
        const hexLower = swatchHex.toLowerCase();
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'swatch-dot';
        dot.style.backgroundColor = swatchHex;
        dot.title = swatchHex.toUpperCase();
        dot.setAttribute('aria-label', `Select text color ${swatchHex}`);
        dot.addEventListener('click', () => {
          currentSettings.modules.bubbleStylingEnabled = true;
          currentSettings.bubbles[role].enabled = true;
          currentSettings.bubbles[role].textMode = 'custom';
          currentSettings.bubbles[role].textColor = hexLower;
          renderAppearanceUI();
          saveSettings(true);
        });
        textContainer.appendChild(dot);
        store.text.push({ dot, hexLower });
      });
    }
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

  function renderRoleControls(role) {
    const cfg = currentSettings.bubbles[role];
    const enabledEl = document.getElementById(`${role}-enabled`);
    const controlsEl = document.getElementById(`${role}-controls`);
    const colorEl = document.getElementById(`${role}-color`);
    const hexEl = document.getElementById(`${role}-hex`);
    const opacityEl = document.getElementById(`${role}-opacity`);
    const opacityValEl = document.getElementById(`${role}-opacity-val`);
    const borderModeEl = document.getElementById(`${role}-border-mode`);
    const borderControlsEl = document.getElementById(`${role}-border-controls`);
    const borderColorEl = document.getElementById(`${role}-border-color`);
    const borderHexEl = document.getElementById(`${role}-border-hex`);
    const borderOpacityEl = document.getElementById(`${role}-border-opacity`);
    const borderOpacityValEl = document.getElementById(`${role}-border-opacity-val`);
    const textModeEl = document.getElementById(`${role}-text-mode`);
    const textControlsEl = document.getElementById(`${role}-text-controls`);
    const textColorEl = document.getElementById(`${role}-text-color`);
    const textHexEl = document.getElementById(`${role}-text-hex`);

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
      modHideResponseActionsInput.checked = hideResponseActions;
    }
    if (forkOptionsRow) {
      forkOptionsRow.style.opacity = forkEnabled ? '1' : '0.48';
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
            { value: 'low', text: 'Low (Bas)' },
            { value: 'medium', text: 'Medium (Moyen)' },
            { value: 'high', text: 'High (Élevé)' }
          ];

    let matchedLevel = false;
    levelEntries.forEach((entry) => {
      const opt = document.createElement('option');
      opt.value = entry.value;
      opt.textContent = entry.text;
      if (savedLevel && entry.value.toLowerCase() === savedLevel.toLowerCase()) {
        matchedLevel = true;
      }
      defaultLevelSelect.appendChild(opt);
    });

    if (savedLevel && !matchedLevel) {
      const customLvlOpt = document.createElement('option');
      customLvlOpt.value = savedLevel;
      customLvlOpt.textContent = savedLevel;
      defaultLevelSelect.appendChild(customLvlOpt);
    }

    defaultLevelSelect.value = savedLevel || '';

    if (modelsShowToastInput) {
      modelsShowToastInput.checked = cfg.showToast !== false;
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

    if (isUsingCustom && document.activeElement !== defaultModelCustomInput) {
      defaultModelCustomInput.value = savedModel;
    }
  }

  function scanModelsFromActiveTab(silent = false) {
    if (!chrome.tabs || !chrome.tabs.query) return;
    if (!silent && modelsScanBtn) modelsScanBtn.classList.add('spinning');

    chrome.tabs.query({ url: 'https://gemini.google.com/*', active: true, currentWindow: true }, (tabs) => {
      const done = () => {
        if (modelsScanBtn) modelsScanBtn.classList.remove('spinning');
      };

      if (chrome.runtime.lastError || !tabs || tabs.length === 0) {
        done();
        if (!silent && modelsScanMeta) {
          modelsScanMeta.textContent = 'Open a Gemini tab first to scan models.';
        }
        return;
      }

      const tab = tabs[0];
      const sendScan = () => {
        chrome.tabs.sendMessage(tab.id, { action: 'SCAN_GEMINI_MODELS' }, (resp) => {
          done();
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            if (!silent && modelsScanMeta) {
              modelsScanMeta.textContent = resp?.error || 'Reload the Gemini tab and try Scan again.';
            }
            return;
          }
          discoveredCatalog = resp.catalog;
          renderModelsUI();
        });
      };

      chrome.tabs.sendMessage(tab.id, { action: 'SCAN_GEMINI_MODELS' }, (resp) => {
        if (chrome.runtime.lastError || !resp) {
          if (chrome.scripting) {
            chrome.scripting.executeScript(
              { target: { tabId: tab.id }, files: ['utils.js', 'settings.js', 'model-switcher.js'] },
              () => {
                if (chrome.runtime.lastError) {
                  done();
                  return;
                }
                setTimeout(sendScan, 80);
              }
            );
          } else {
            done();
          }
          return;
        }
        done();
        if (resp.ok && resp.catalog) {
          discoveredCatalog = resp.catalog;
          renderModelsUI();
        } else if (!silent && modelsScanMeta) {
          modelsScanMeta.textContent = resp.error || 'Could not scan models.';
        }
      });
    });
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

    const pct = Math.min(100, Math.max(50, Math.round(Number(cfg.percent) || 85)));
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
      cfg.percent = Math.min(100, Math.max(50, parseInt(chatWidthPercentEl.value, 10) || 85));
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
        cfg.percent = Math.min(100, Math.max(50, val));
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
    const enabledEl = document.getElementById(`${role}-enabled`);
    const colorEl = document.getElementById(`${role}-color`);
    const hexEl = document.getElementById(`${role}-hex`);
    const opacityEl = document.getElementById(`${role}-opacity`);
    const borderModeEl = document.getElementById(`${role}-border-mode`);
    const borderColorEl = document.getElementById(`${role}-border-color`);
    const borderHexEl = document.getElementById(`${role}-border-hex`);
    const borderOpacityEl = document.getElementById(`${role}-border-opacity`);
    const textModeEl = document.getElementById(`${role}-text-mode`);
    const textColorEl = document.getElementById(`${role}-text-color`);
    const textHexEl = document.getElementById(`${role}-text-hex`);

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
        currentSettings.fork = { autoRenameModal: true, hideResponseActions: true };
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
      currentSettings.folders = { hideFiledInRecents: false, bookmarksSyncEnabled: false };
    }
    return currentSettings.folders;
  };

  function triggerBookmarksSync(mode = 'merge') {
    if (foldersBackupMeta) {
      foldersBackupMeta.textContent = 'Syncing with Bookmarks…';
    }
    chrome.runtime.sendMessage({ action: 'SYNC_FOLDERS_BOOKMARKS', mode }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        if (foldersBackupMeta) {
          foldersBackupMeta.textContent = resp?.error
            ? `Sync error: ${resp.error}`
            : 'Could not sync with Bookmarks.';
        }
        return;
      }
      if (resp.settingsUpdated) {
        chrome.storage.local.get([settingsLib.STORAGE_KEY], (res) => {
          if (!chrome.runtime.lastError && res[settingsLib.STORAGE_KEY]) {
            currentSettings = settingsLib.mergeSettings(res[settingsLib.STORAGE_KEY]);
            renderCustomizerUI();
          }
        });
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
        saveSettings(true);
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
          saveSettings(true);
          if (foldersBackupMeta) {
            foldersBackupMeta.textContent = 'Bookmarks permission not granted.';
          }
          return;
        }

        ensureFoldersSettings().bookmarksSyncEnabled = true;
        renderModuleStates();
        currentSettings.schemaVersion = settingsLib.version;
        chrome.storage.local.set({ [settingsLib.STORAGE_KEY]: currentSettings }, () => {
          broadcastSettingsToGeminiTabs();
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
          if (k.startsWith('gem_f_meta_u') || k.startsWith('gem_f_item_')) {
            backup.data[k] = v;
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
          const payload = parsed && typeof parsed.data === 'object' ? parsed.data : parsed;
          const sanitized = {};
          let importedFolders = 0;

          for (const [k, v] of Object.entries(payload || {})) {
            if (k.startsWith('gem_f_meta_u') && v && Array.isArray(v.order)) {
              sanitized[k] = {
                v: 1,
                order: v.order.filter((id) => typeof id === 'string').slice(0, 100)
              };
            } else if (k.startsWith('gem_f_item_') && v && typeof v.name === 'string') {
              sanitized[k] = {
                id: typeof v.id === 'string' ? v.id : k.slice('gem_f_item_'.length),
                acc: typeof v.acc === 'string' && /^\d+$/.test(v.acc) ? v.acc : '0',
                name: v.name.trim().slice(0, 60) || 'Folder',
                color: typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color) ? v.color.toLowerCase() : '#3b82f6',
                collapsed: Boolean(v.collapsed),
                items: Array.isArray(v.items)
                  ? v.items
                      .filter((it) => it && typeof it.id === 'string')
                      .map((it) => ({
                        id: it.id,
                        title: String(it.title || 'Untitled chat').trim().slice(0, 90),
                        path: typeof it.path === 'string' && it.path.startsWith('/') ? it.path : `/app/${it.id}`
                      }))
                  : []
              };
              importedFolders++;
            }
          }

          if (Object.keys(sanitized).length === 0) {
            if (foldersBackupMeta) foldersBackupMeta.textContent = 'Invalid or empty folders JSON file.';
            return;
          }

          getFolderSyncStorage().set(sanitized, () => {
            if (chrome.runtime.lastError) {
              if (foldersBackupMeta) foldersBackupMeta.textContent = 'Import failed (storage quota exceeded).';
              return;
            }
            if (foldersBackupMeta) {
              foldersBackupMeta.textContent = `Imported ${importedFolders} folder${importedFolders > 1 ? 's' : ''}!`;
              setTimeout(refreshFoldersBackupSummary, 2200);
            }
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

  if (modelsScanBtn) {
    modelsScanBtn.addEventListener('click', () => scanModelsFromActiveTab(false));
  }

  if (modelsCopyUrlBtn) {
    modelsCopyUrlBtn.addEventListener('click', () => {
      const urlText = modelsUrlPreview ? modelsUrlPreview.textContent : '';
      if (!urlText) return;
      navigator.clipboard?.writeText(urlText).then(() => {
        const prev = modelsCopyUrlBtn.textContent;
        modelsCopyUrlBtn.textContent = 'Copied!';
        setTimeout(() => {
          modelsCopyUrlBtn.textContent = prev;
        }, 1300);
      }).catch(() => {});
    });
  }

  if (modelsApplyNowBtn) {
    modelsApplyNowBtn.addEventListener('click', () => {
      const cfg = currentSettings.modelSwitcher || {};
      if (!cfg.defaultModel && !cfg.defaultThinkingLevel) return;
      chrome.tabs.query({ url: 'https://gemini.google.com/*', active: true, currentWindow: true }, (tabs) => {
        if (chrome.runtime.lastError || !tabs || tabs.length === 0) {
          modelsApplyNowBtn.textContent = 'No active Gemini tab';
          setTimeout(() => {
            modelsApplyNowBtn.textContent = 'Apply to current tab';
          }, 1600);
          return;
        }
        const tab = tabs[0];
        modelsApplyNowBtn.textContent = 'Applying…';
        const payload = {
          action: 'APPLY_MODEL_NOW',
          modelQuery: cfg.defaultModel || '',
          levelQuery: cfg.defaultThinkingLevel || ''
        };

        const handleApplyResp = (resp) => {
          if (chrome.runtime.lastError || !resp || !resp.ok) {
            modelsApplyNowBtn.textContent = resp?.error || 'Reload Gemini tab';
          } else {
            if (resp.catalog) {
              discoveredCatalog = resp.catalog;
              renderModelsUI();
            }
            modelsApplyNowBtn.textContent = 'Applied!';
          }
          setTimeout(() => {
            modelsApplyNowBtn.textContent = 'Apply to current tab';
          }, 1600);
        };

        chrome.tabs.sendMessage(tab.id, payload, (resp) => {
          if (chrome.runtime.lastError || !resp) {
            if (chrome.scripting) {
              chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['styles.css'] }, () => {
                void chrome.runtime.lastError;
                chrome.scripting.executeScript(
                  { target: { tabId: tab.id }, files: ['utils.js', 'settings.js', 'model-switcher.js'] },
                  () => {
                    if (chrome.runtime.lastError) {
                      handleApplyResp(null);
                      return;
                    }
                    setTimeout(() => {
                      chrome.tabs.sendMessage(tab.id, payload, handleApplyResp);
                    }, 80);
                  }
                );
              });
            } else {
              handleApplyResp(null);
            }
            return;
          }
          handleApplyResp(resp);
        });
      });
    });
  }

  resetAllBtn.addEventListener('click', () => {
    const activeTab = currentSettings.ui.activePopupTab;
    isCustomModelMode = false;
    currentSettings = settingsLib.cloneDefaults();
    currentSettings.ui.activePopupTab = activeTab;
    renderCustomizerUI();
    saveSettings(true);

    const originalLabel = resetAllBtn.textContent;
    resetAllBtn.textContent = 'Reset complete!';
    setTimeout(() => {
      resetAllBtn.textContent = originalLabel;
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

  function renderMetrics(usageMetrics, activeAccountIndex) {
    activeAccountForUrl = activeAccountIndex || '0';
    accountIndicatorElement.textContent = `u/${activeAccountIndex}`;
    if (modelsUrlPreview) {
      modelsUrlPreview.textContent = buildExampleModelUrl();
    }

    if (!usageMetrics) return;

    const currentMetrics = usageMetrics.current;
    const weeklyMetrics = usageMetrics.weekly;

    if (currentMetrics) {
      const percentage = currentMetrics.percentage;
      const statusClass = getQuotaStatusClass(percentage);
      currentPercentageTagElement.textContent = `${percentage}%`;
      currentPercentageTagElement.className = `pct-tag ${statusClass}`;
      currentProgressFillElement.style.width = `${percentage}%`;
      currentProgressFillElement.className = `progress-fill ${statusClass}`;
      currentCountdownElement.textContent = formatCountdown(currentMetrics);
      currentResetClockElement.textContent = formatToEnglishDateString(currentMetrics.resetTime) || '--';

      const curMarker = document.getElementById('popup-cur-marker');
      if (curMarker) {
        const elapsed5h = calculateElapsedPercentage5h(currentMetrics);
        if (elapsed5h !== null) {
          curMarker.style.left = `${elapsed5h}%`;
          curMarker.style.display = 'block';
          const pacingText = (typeof percentage === 'number')
            ? (percentage > elapsed5h ? ' • High burn rate' : ' • Pacing on track')
            : '';
          curMarker.title = `Time elapsed: ${elapsed5h}%${pacingText}`;
        } else {
          curMarker.style.display = 'none';
        }
      }
    }

    if (weeklyMetrics) {
      const percentage = weeklyMetrics.percentage;
      const statusClass = getQuotaStatusClass(percentage);
      weeklyPercentageTagElement.textContent = `${percentage}%`;
      weeklyPercentageTagElement.className = `pct-tag ${statusClass}`;
      weeklyProgressFillElement.style.width = `${percentage}%`;
      weeklyProgressFillElement.className = `progress-fill ${statusClass}`;
      weeklyResetElement.textContent = formatToEnglishDateString(weeklyMetrics.resetTime) || '--';

      const weekMarker = document.getElementById('popup-week-marker');
      if (weekMarker) {
        const elapsedWeek = calculateElapsedPercentageWeekly(weeklyMetrics);
        if (elapsedWeek !== null) {
          weekMarker.style.left = `${elapsedWeek}%`;
          weekMarker.style.display = 'block';
          const pacingText = (typeof percentage === 'number')
            ? (percentage > elapsedWeek ? ' • High burn rate' : ' • Pacing on track')
            : '';
          weekMarker.title = `Time elapsed: ${elapsedWeek}%${pacingText}`;
        } else {
          weekMarker.style.display = 'none';
        }
      }
    }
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
      refreshButtonElement.classList.add('spinning');
      chrome.runtime.sendMessage({ action: 'FORCE_REFRESH' }, () => {
        setTimeout(() => {
          isPopupRefreshing = false;
          refreshButtonElement.classList.remove('spinning');
          loadLatestUsageData();
        }, 2500);
      });
    }
  }

  function loadLatestUsageData() {
    chrome.storage.local.get(['last_active_account', 'last_updated', 'usage_0'], (baseItems) => {
      if (chrome.runtime.lastError || !baseItems) return;
      const activeAccount = baseItems.last_active_account || '0';
      const accountKey = `usage_${activeAccount}`;

      const applyLoaded = (storedMetrics) => {
        let metrics = storedMetrics;
        const timestamp = metrics?.timestamp || baseItems.last_updated || 0;
        if (Date.now() - timestamp > 5 * 3600 * 1000 && metrics) {
          metrics = {
            ...metrics,
            current: {
              percentage: 0,
              resetTime: '',
              resetsAtEpochMs: null
            }
          };
        }

        cachedUsageMetrics = metrics;
        cachedActiveAccount = activeAccount;
        renderMetrics(metrics, activeAccount);
        checkPopupResetRefresh(metrics?.current);
      };

      if (activeAccount === '0') {
        applyLoaded(baseItems.usage_0);
      } else {
        chrome.storage.local.get([accountKey], (accItems) => {
          if (chrome.runtime.lastError) return;
          applyLoaded(accItems?.[accountKey] || baseItems.usage_0);
        });
      }
    });
  }

  intervalSelectElement.addEventListener('change', (e) => {
    chrome.runtime.sendMessage({
      action: 'SET_REFRESH_INTERVAL',
      minutes: parseInt(e.target.value, 10)
    });
  });

  promptSelectElement.addEventListener('change', (e) => {
    chrome.runtime.sendMessage({
      action: 'SET_PROMPT_THRESHOLD',
      threshold: parseInt(e.target.value, 10)
    });
  });

  refreshButtonElement.addEventListener('click', () => {
    refreshButtonElement.classList.add('spinning');
    chrome.runtime.sendMessage({ action: 'FORCE_REFRESH', accountIndex: activeAccountForUrl }, () => {
      setTimeout(() => {
        refreshButtonElement.classList.remove('spinning');
        loadLatestUsageData();
      }, 2500);
    });
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes.discoveredGeminiModels) {
      discoveredCatalog = changes.discoveredGeminiModels.newValue || null;
      renderModelsUI();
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
      discoveredCatalog = res.discoveredGeminiModels || null;
      currentSettings = settingsLib.mergeSettings(res[settingsLib.STORAGE_KEY]);
      switchTab(currentSettings.ui.activePopupTab, false);
      renderCustomizerUI();

      intervalSelectElement.value = res.refreshInterval !== undefined ? String(res.refreshInterval) : '0';
      promptSelectElement.value = res.promptRefreshThreshold !== undefined ? String(res.promptRefreshThreshold) : '3';
      checkActiveGeminiTabConnection();
      if (currentSettings.folders?.bookmarksSyncEnabled && chrome.permissions?.contains) {
        chrome.permissions.contains({ permissions: ['bookmarks'] }, (granted) => {
          if (!chrome.runtime.lastError && !granted) {
            currentSettings.folders.bookmarksSyncEnabled = false;
            renderModuleStates();
            saveSettings(true);
          }
          refreshFoldersBackupSummary();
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
