(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiPopupAppearance) return;

  function initPopupAppearance(ctx) {
    const { settingsLib, syncHexInput, bindHexInput, saveSettings } = ctx;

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

    const subtabButtons = document.querySelectorAll('.subtab-btn');
    const subpanels = {
      bubbles: document.getElementById('subpanel-bubbles'),
      background: document.getElementById('subpanel-background'),
      layout: document.getElementById('subpanel-layout')
    };

    const bgPatternTiles = document.querySelectorAll('#bg-pattern-grid .bg-pattern-tile');
    const bgPatternOptionsEl = document.getElementById('bg-pattern-options');
    const bgPatternIntensityEl = document.getElementById('bg-pattern-intensity');
    const bgPatternIntensityValEl = document.getElementById('bg-pattern-intensity-val');
    const bgPatternAccentRow = document.getElementById('bg-pattern-accent-row');
    const bgPatternColorModeEl = document.getElementById('bg-pattern-color-mode');
    const bgPatternColorControlsEl = document.getElementById('bg-pattern-color-controls');
    const bgPatternColorEl = document.getElementById('bg-pattern-color');
    const bgPatternHexEl = document.getElementById('bg-pattern-hex');
    const bgPatternSwatchesEl = document.getElementById('bg-pattern-swatches');
    const bgPatternAnimateWrap = document.getElementById('bg-pattern-animate-wrap');
    const bgPatternAnimateEl = document.getElementById('bg-pattern-animate');

    const ANIMATABLE_PATTERNS = new Set(['aurora', 'horizon', 'stars']);
    const bgPatternSwatchButtons = [];

    const chatWidthEnabledEl = document.getElementById('chat-width-enabled');
    const chatWidthControlsEl = document.getElementById('chat-width-controls');
    const chatWidthPercentEl = document.getElementById('chat-width-percent');
    const chatWidthPercentValEl = document.getElementById('chat-width-percent-val');
    const chatWidthInputEl = document.getElementById('chat-width-input');
    const chatWidthPresetBtns = document.querySelectorAll('#chat-width-presets .width-preset-btn');
    const hideChatScrollbarEl = document.getElementById('hide-chat-scrollbar-enabled');

    const presetButtons = [];
    const chatBgSwatchButtons = [];
    const roleSwatchButtons = {
      user: { bg: [], border: [], borderTransparent: null, text: [] },
      model: { bg: [], border: [], borderTransparent: null, text: [] }
    };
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
      el.style.color = settingsLib.resolveTextColor(bubbleCfg) || '';
    }

    function renderPreview() {
      const s = ctx.currentSettings;
      const theme = s.ui.previewTheme === 'light' ? 'light' : 'dark';
      previewStage.classList.toggle('theme-dark', theme === 'dark');
      previewStage.classList.toggle('theme-light', theme === 'light');
      previewDarkBtn.classList.toggle('active', theme === 'dark');
      previewLightBtn.classList.toggle('active', theme === 'light');

      const masterEnabled = s.modules.bubbleStylingEnabled;
      const customChatBgActive = Boolean(masterEnabled && s.chatBg?.enabled);
      if (customChatBgActive) {
        const bgHex = s.chatBg.color || '#0f0f0f';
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

      const bgPattern = masterEnabled ? s.chatBg?.pattern || 'none' : 'none';
      previewStage.setAttribute('data-bg-pattern', bgPattern);
      if (bgPattern !== 'none') {
        const accentHex =
          s.chatBg?.patternColorMode === 'custom'
            ? s.chatBg?.patternColor || '#60a5fa'
            : s.bubbles?.user?.enabled
              ? s.bubbles.user.bgColor
              : '#60a5fa';
        const { r, g, b } = settingsLib.parseHexRgb(accentHex);
        const ar = Math.min(255, Math.round(r * 0.45 + b * 0.55 + 32));
        const ag = Math.min(255, Math.round(g * 0.5 + r * 0.25 + 24));
        const ab = Math.min(255, Math.round(b * 0.65 + g * 0.35 + 48));
        const intensity = Math.min(100, Math.max(5, Number(s.chatBg?.patternIntensity) || 45)) / 100;
        previewStage.style.setProperty('--gem-bg-accent-rgb', `${r}, ${g}, ${b}`);
        previewStage.style.setProperty('--gem-bg-accent-alt-rgb', `${ar}, ${ag}, ${ab}`);
        previewStage.style.setProperty('--gem-bg-intensity', intensity.toFixed(2));
      } else {
        previewStage.style.removeProperty('--gem-bg-accent-rgb');
        previewStage.style.removeProperty('--gem-bg-accent-alt-rgb');
        previewStage.style.removeProperty('--gem-bg-intensity');
      }

      applyPreviewBubble(previewUserBubble, s.bubbles.user, masterEnabled);
      applyPreviewBubble(previewModelBubble, s.bubbles.model, masterEnabled);
    }

    function isPresetActive(preset) {
      const s = ctx.currentSettings;
      if (preset.id === 'default') {
        return !s.chatBg?.enabled && !s.bubbles.user.enabled && !s.bubbles.model.enabled;
      }
      if (preset.chatBg) {
        const curChatBg = s.chatBg || { enabled: false, color: '#0f0f0f' };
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
        const cur = s.bubbles[role];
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

    function initPresets() {
      if (!presetsRow || presetButtons.length > 0) return;
      presetsRow.textContent = '';
      settingsLib.BUBBLE_PRESETS.forEach((preset) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'preset-chip';
        btn.textContent = preset.label;
        btn.addEventListener('click', () => {
          const s = ctx.currentSettings;
          if (preset.id === 'default') {
            s.chatBg.enabled = false;
            s.bubbles.user.enabled = false;
            s.bubbles.model.enabled = false;
          } else {
            s.modules.bubbleStylingEnabled = true;
            if (preset.chatBg) s.chatBg = { ...s.chatBg, ...preset.chatBg };
            s.bubbles.user = { ...s.bubbles.user, ...preset.user };
            s.bubbles.model = { ...s.bubbles.model, ...preset.model };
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
          ctx.currentSettings.modules.bubbleStylingEnabled = true;
          ctx.currentSettings.chatBg.enabled = true;
          ctx.currentSettings.chatBg.color = hexLower;
          renderAppearanceUI();
          saveSettings(true);
        }
      );
    }

    function renderChatBgControls() {
      if (!chatBgEnabledEl || !chatBgControlsEl) return;
      initChatBgSwatches();
      const cfg = ctx.currentSettings.chatBg || { enabled: false, color: '#0f0f0f' };
      chatBgEnabledEl.checked = cfg.enabled;
      chatBgControlsEl.classList.toggle('is-disabled', !cfg.enabled);
      if (chatBgColorEl.value.toLowerCase() !== cfg.color) chatBgColorEl.value = cfg.color;
      syncHexInput(chatBgHexEl, cfg.color);

      const activeHex = cfg.color.toLowerCase();
      for (const { dot, hexLower } of chatBgSwatchButtons) {
        dot.classList.toggle('active', activeHex === hexLower);
      }
    }

    function renderChatWidthControls() {
      if (!chatWidthEnabledEl || !chatWidthControlsEl) return;
      const cfg = ctx.currentSettings.chatWidth || { enabled: false, percent: 85, widenInput: true };
      chatWidthEnabledEl.checked = Boolean(cfg.enabled);
      chatWidthControlsEl.classList.toggle('is-disabled', !cfg.enabled);

      const pct = Math.min(100, Math.max(25, Math.round(Number(cfg.percent) || 85)));
      if (chatWidthPercentEl && chatWidthPercentEl.value !== String(pct)) {
        chatWidthPercentEl.value = String(pct);
      }
      if (chatWidthPercentValEl) chatWidthPercentValEl.textContent = `${pct}%`;
      if (chatWidthInputEl) chatWidthInputEl.checked = cfg.widenInput !== false;
      chatWidthPresetBtns.forEach((btn) => {
        const btnVal = parseInt(btn.dataset.width, 10);
        btn.classList.toggle('active', Boolean(cfg.enabled) && btnVal === pct);
      });
    }

    function initRoleSwatches(role) {
      const store = roleSwatchButtons[role];

      createSwatchRow(
        document.getElementById(`${role}-swatches`),
        settingsLib.COLOR_SWATCHES,
        'Select color',
        store.bg,
        (hexLower) => {
          ctx.currentSettings.modules.bubbleStylingEnabled = true;
          ctx.currentSettings.bubbles[role].enabled = true;
          ctx.currentSettings.bubbles[role].bgColor = hexLower;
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
          ctx.currentSettings.bubbles[role].borderMode = 'transparent';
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
            ctx.currentSettings.modules.bubbleStylingEnabled = true;
            ctx.currentSettings.bubbles[role].enabled = true;
            ctx.currentSettings.bubbles[role].borderMode = 'custom';
            ctx.currentSettings.bubbles[role].borderColor = hexLower;
            if (ctx.currentSettings.bubbles[role].borderOpacity === 0) {
              ctx.currentSettings.bubbles[role].borderOpacity = 100;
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
          ctx.currentSettings.modules.bubbleStylingEnabled = true;
          ctx.currentSettings.bubbles[role].enabled = true;
          ctx.currentSettings.bubbles[role].textMode = 'custom';
          ctx.currentSettings.bubbles[role].textColor = hexLower;
          renderAppearanceUI();
          saveSettings(true);
        }
      );
    }

    function renderRoleSwatches(role) {
      initRoleSwatches(role);
      const cfg = ctx.currentSettings.bubbles[role];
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
      const cfg = ctx.currentSettings.bubbles[role];
      const d = getRoleDom(role);

      d.enabledEl.checked = cfg.enabled;
      d.controlsEl.classList.toggle('is-disabled', !cfg.enabled);
      if (d.colorEl.value.toLowerCase() !== cfg.bgColor) d.colorEl.value = cfg.bgColor;
      syncHexInput(d.hexEl, cfg.bgColor);
      if (d.opacityEl.value !== String(cfg.opacity)) d.opacityEl.value = String(cfg.opacity);
      d.opacityValEl.textContent = `${cfg.opacity}%`;

      d.borderModeEl.value = cfg.borderMode;
      d.borderControlsEl.style.display = cfg.borderMode === 'custom' ? 'block' : 'none';
      if (d.borderColorEl.value.toLowerCase() !== cfg.borderColor) {
        d.borderColorEl.value = cfg.borderColor;
      }
      syncHexInput(d.borderHexEl, cfg.borderColor);
      if (d.borderOpacityEl.value !== String(cfg.borderOpacity)) {
        d.borderOpacityEl.value = String(cfg.borderOpacity);
      }
      d.borderOpacityValEl.textContent = `${cfg.borderOpacity}%`;

      d.textModeEl.value = cfg.textMode;
      if (d.textControlsEl) {
        d.textControlsEl.style.display = cfg.textMode === 'custom' ? 'block' : 'none';
      }
      if (d.textColorEl.value.toLowerCase() !== cfg.textColor) d.textColorEl.value = cfg.textColor;
      syncHexInput(d.textHexEl, cfg.textColor);

      renderRoleSwatches(role);
    }

    function renderAppearanceSubtabs() {
      const activeSubtab = ['bubbles', 'background', 'layout'].includes(
        ctx.currentSettings.ui?.activeAppearanceSubtab
      )
        ? ctx.currentSettings.ui.activeAppearanceSubtab
        : 'bubbles';
      subtabButtons.forEach((btn) => {
        const isActive = btn.dataset.subtab === activeSubtab;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      });
      for (const [key, panel] of Object.entries(subpanels)) {
        if (panel) panel.classList.toggle('active', key === activeSubtab);
      }
    }

    function initBgPatternSwatches() {
      createSwatchRow(
        bgPatternSwatchesEl,
        settingsLib.COLOR_SWATCHES,
        'Select ambient accent',
        bgPatternSwatchButtons,
        (hexLower) => {
          ctx.currentSettings.modules.bubbleStylingEnabled = true;
          ctx.currentSettings.chatBg.patternColorMode = 'custom';
          ctx.currentSettings.chatBg.patternColor = hexLower;
          renderAppearanceUI();
          saveSettings(true);
        }
      );
    }

    function renderBgPatternControls() {
      initBgPatternSwatches();
      const cfg = ctx.currentSettings.chatBg || {};
      const pattern = cfg.pattern || 'none';
      const hasPattern = pattern !== 'none';
      const intensity = Math.min(100, Math.max(5, Number(cfg.patternIntensity) || 45));
      const colorMode = cfg.patternColorMode === 'custom' ? 'custom' : 'auto';
      const colorHex = (cfg.patternColor || '#60a5fa').toLowerCase();

      bgPatternTiles.forEach((tile) => {
        tile.classList.toggle('active', tile.dataset.pattern === pattern);
      });

      if (bgPatternOptionsEl) {
        bgPatternOptionsEl.classList.toggle('is-disabled', !hasPattern);
      }
      if (bgPatternIntensityEl && bgPatternIntensityEl.value !== String(intensity)) {
        bgPatternIntensityEl.value = String(intensity);
      }
      if (bgPatternIntensityValEl) bgPatternIntensityValEl.textContent = `${intensity}%`;

      if (bgPatternAccentRow) {
        bgPatternAccentRow.style.display = pattern === 'grain' ? 'none' : 'flex';
      }
      if (bgPatternColorModeEl) bgPatternColorModeEl.value = colorMode;
      if (bgPatternColorControlsEl) {
        bgPatternColorControlsEl.style.display =
          hasPattern && colorMode === 'custom' && pattern !== 'grain' ? 'block' : 'none';
      }
      if (bgPatternColorEl && bgPatternColorEl.value.toLowerCase() !== colorHex) {
        bgPatternColorEl.value = colorHex;
      }
      if (bgPatternHexEl) syncHexInput(bgPatternHexEl, colorHex);

      for (const { dot, hexLower } of bgPatternSwatchButtons) {
        dot.classList.toggle('active', colorMode === 'custom' && colorHex === hexLower);
      }

      if (bgPatternAnimateWrap) {
        bgPatternAnimateWrap.style.display = ANIMATABLE_PATTERNS.has(pattern) ? 'inline-flex' : 'none';
      }
      if (bgPatternAnimateEl) {
        bgPatternAnimateEl.checked = Boolean(cfg.patternAnimate);
      }
    }

    function renderAppearanceUI() {
      ctx.modules.modulesTab?.renderModuleStates();
      renderAppearanceSubtabs();
      renderPreview();
      renderPresets();
      renderBgPatternControls();
      renderChatBgControls();
      renderChatWidthControls();
      if (hideChatScrollbarEl) {
        hideChatScrollbarEl.checked = Boolean(ctx.currentSettings.modules?.hideChatScrollbarEnabled);
      }
      renderRoleControls('user');
      renderRoleControls('model');
    }

    // --- Event Bindings ---
    previewDarkBtn.addEventListener('click', () => {
      ctx.currentSettings.ui.previewTheme = 'dark';
      renderPreview();
      saveSettings(true);
    });

    previewLightBtn.addEventListener('click', () => {
      ctx.currentSettings.ui.previewTheme = 'light';
      renderPreview();
      saveSettings(true);
    });

    subtabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSubtab = btn.dataset.subtab;
        if (!['bubbles', 'background', 'layout'].includes(nextSubtab)) return;
        if (!ctx.currentSettings.ui) {
          ctx.currentSettings.ui = {
            activePopupTab: 'appearance',
            activeAppearanceSubtab: nextSubtab,
            previewTheme: 'dark'
          };
        } else {
          ctx.currentSettings.ui.activeAppearanceSubtab = nextSubtab;
        }
        renderAppearanceSubtabs();
        saveSettings(true, { isDeviceLocalOnly: true });
      });
    });

    bgPatternTiles.forEach((tile) => {
      tile.addEventListener('click', () => {
        const nextPattern = tile.dataset.pattern || 'none';
        ctx.currentSettings.chatBg.pattern = nextPattern;
        if (nextPattern !== 'none') {
          ctx.currentSettings.modules.bubbleStylingEnabled = true;
        }
        renderAppearanceUI();
        saveSettings(true);
      });
    });

    if (bgPatternIntensityEl) {
      const onPatternIntensity = (immediate) => {
        ctx.currentSettings.chatBg.patternIntensity = Math.min(
          100,
          Math.max(5, parseInt(bgPatternIntensityEl.value, 10) || 45)
        );
        renderPreview();
        renderBgPatternControls();
        saveSettings(immediate);
      };
      bgPatternIntensityEl.addEventListener('input', () => onPatternIntensity(false));
      bgPatternIntensityEl.addEventListener('change', () => onPatternIntensity(true));
    }

    bgPatternColorModeEl?.addEventListener('change', () => {
      ctx.currentSettings.chatBg.patternColorMode =
        bgPatternColorModeEl.value === 'custom' ? 'custom' : 'auto';
      renderPreview();
      renderBgPatternControls();
      saveSettings(true);
    });

    if (bgPatternColorEl && bgPatternHexEl) {
      const onPatternColor = (hex, immediate) => {
        ctx.currentSettings.modules.bubbleStylingEnabled = true;
        ctx.currentSettings.chatBg.patternColorMode = 'custom';
        ctx.currentSettings.chatBg.patternColor = hex.toLowerCase();
        renderPreview();
        renderBgPatternControls();
        saveSettings(immediate);
      };
      bgPatternColorEl.addEventListener('input', () => onPatternColor(bgPatternColorEl.value, false));
      bgPatternColorEl.addEventListener('change', () => onPatternColor(bgPatternColorEl.value, true));
      bindHexInput(
        bgPatternHexEl,
        () => ctx.currentSettings.chatBg.patternColor || '#60a5fa',
        (hex, immediate) => onPatternColor(hex, immediate)
      );
    }

    bgPatternAnimateEl?.addEventListener('change', () => {
      ctx.currentSettings.chatBg.patternAnimate = bgPatternAnimateEl.checked;
      renderBgPatternControls();
      saveSettings(true);
    });

    if (chatBgEnabledEl && chatBgColorEl) {
      chatBgEnabledEl.addEventListener('change', () => {
        ctx.currentSettings.chatBg.enabled = chatBgEnabledEl.checked;
        if (chatBgEnabledEl.checked) ctx.currentSettings.modules.bubbleStylingEnabled = true;
        renderAppearanceUI();
        saveSettings(true);
      });

      const onChatBgColorUpdate = (hex, immediate) => {
        ctx.currentSettings.modules.bubbleStylingEnabled = true;
        ctx.currentSettings.chatBg.enabled = true;
        ctx.currentSettings.chatBg.color = hex.toLowerCase();
        renderAppearanceUI();
        saveSettings(immediate);
      };

      chatBgColorEl.addEventListener('input', () => onChatBgColorUpdate(chatBgColorEl.value, false));
      chatBgColorEl.addEventListener('change', () => onChatBgColorUpdate(chatBgColorEl.value, true));
      bindHexInput(
        chatBgHexEl,
        () => ctx.currentSettings.chatBg.color,
        (hex, immediate) => onChatBgColorUpdate(hex, immediate)
      );
    }

    if (chatWidthEnabledEl && chatWidthPercentEl) {
      const ensureChatWidth = () => {
        if (!ctx.currentSettings.chatWidth) {
          ctx.currentSettings.chatWidth = { enabled: false, percent: 85, widenInput: true };
        }
        return ctx.currentSettings.chatWidth;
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

      chatWidthInputEl?.addEventListener('change', () => {
        ensureChatWidth().widenInput = chatWidthInputEl.checked;
        renderChatWidthControls();
        saveSettings(true);
      });
    }

    for (const role of ['user', 'model']) {
      const d = getRoleDom(role);

      d.enabledEl.addEventListener('change', () => {
        ctx.currentSettings.bubbles[role].enabled = d.enabledEl.checked;
        if (d.enabledEl.checked) ctx.currentSettings.modules.bubbleStylingEnabled = true;
        renderAppearanceUI();
        saveSettings(true);
      });

      const onColorUpdate = (hex, immediate) => {
        ctx.currentSettings.modules.bubbleStylingEnabled = true;
        ctx.currentSettings.bubbles[role].enabled = true;
        ctx.currentSettings.bubbles[role].bgColor = hex.toLowerCase();
        renderAppearanceUI();
        saveSettings(immediate);
      };
      d.colorEl.addEventListener('input', () => onColorUpdate(d.colorEl.value, false));
      d.colorEl.addEventListener('change', () => onColorUpdate(d.colorEl.value, true));
      bindHexInput(
        d.hexEl,
        () => ctx.currentSettings.bubbles[role].bgColor,
        (hex, immediate) => onColorUpdate(hex, immediate)
      );

      const onOpacityUpdate = (immediate) => {
        ctx.currentSettings.modules.bubbleStylingEnabled = true;
        ctx.currentSettings.bubbles[role].enabled = true;
        ctx.currentSettings.bubbles[role].opacity = parseInt(d.opacityEl.value, 10) || 0;
        renderAppearanceUI();
        saveSettings(immediate);
      };
      d.opacityEl.addEventListener('input', () => onOpacityUpdate(false));
      d.opacityEl.addEventListener('change', () => onOpacityUpdate(true));

      d.borderModeEl.addEventListener('change', () => {
        const nextMode = d.borderModeEl.value === 'custom' ? 'custom' : 'transparent';
        ctx.currentSettings.bubbles[role].borderMode = nextMode;
        if (nextMode === 'custom') {
          ctx.currentSettings.modules.bubbleStylingEnabled = true;
          ctx.currentSettings.bubbles[role].enabled = true;
          if (ctx.currentSettings.bubbles[role].borderOpacity === 0) {
            ctx.currentSettings.bubbles[role].borderOpacity = 100;
          }
        }
        renderAppearanceUI();
        saveSettings(true);
      });

      const onBorderColorUpdate = (hex, immediate) => {
        ctx.currentSettings.modules.bubbleStylingEnabled = true;
        ctx.currentSettings.bubbles[role].enabled = true;
        ctx.currentSettings.bubbles[role].borderMode = 'custom';
        ctx.currentSettings.bubbles[role].borderColor = hex.toLowerCase();
        if (ctx.currentSettings.bubbles[role].borderOpacity === 0) {
          ctx.currentSettings.bubbles[role].borderOpacity = 100;
        }
        renderAppearanceUI();
        saveSettings(immediate);
      };
      d.borderColorEl.addEventListener('input', () => onBorderColorUpdate(d.borderColorEl.value, false));
      d.borderColorEl.addEventListener('change', () => onBorderColorUpdate(d.borderColorEl.value, true));
      bindHexInput(
        d.borderHexEl,
        () => ctx.currentSettings.bubbles[role].borderColor,
        (hex, immediate) => onBorderColorUpdate(hex, immediate)
      );

      const onBorderOpacityUpdate = (immediate) => {
        ctx.currentSettings.modules.bubbleStylingEnabled = true;
        ctx.currentSettings.bubbles[role].enabled = true;
        ctx.currentSettings.bubbles[role].borderMode = 'custom';
        ctx.currentSettings.bubbles[role].borderOpacity = parseInt(d.borderOpacityEl.value, 10) || 0;
        renderAppearanceUI();
        saveSettings(immediate);
      };
      d.borderOpacityEl.addEventListener('input', () => onBorderOpacityUpdate(false));
      d.borderOpacityEl.addEventListener('change', () => onBorderOpacityUpdate(true));

      d.textModeEl.addEventListener('change', () => {
        ctx.currentSettings.bubbles[role].textMode = d.textModeEl.value;
        renderAppearanceUI();
        saveSettings(true);
      });

      const onTextColorUpdate = (hex, immediate) => {
        ctx.currentSettings.modules.bubbleStylingEnabled = true;
        ctx.currentSettings.bubbles[role].enabled = true;
        ctx.currentSettings.bubbles[role].textMode = 'custom';
        ctx.currentSettings.bubbles[role].textColor = hex.toLowerCase();
        renderAppearanceUI();
        saveSettings(immediate);
      };
      d.textColorEl.addEventListener('input', () => onTextColorUpdate(d.textColorEl.value, false));
      d.textColorEl.addEventListener('change', () => onTextColorUpdate(d.textColorEl.value, true));
      bindHexInput(
        d.textHexEl,
        () => ctx.currentSettings.bubbles[role].textColor,
        (hex, immediate) => onTextColorUpdate(hex, immediate)
      );
    }

    hideChatScrollbarEl?.addEventListener('change', () => {
      ctx.currentSettings.modules.hideChatScrollbarEnabled = hideChatScrollbarEl.checked;
      saveSettings(true);
    });

    const api = {
      renderAppearanceUI,
      renderPreview
    };
    ctx.modules.appearance = api;
    return api;
  }

  globalRoot.GeminiPopupAppearance = {
    initPopupAppearance
  };
})();
