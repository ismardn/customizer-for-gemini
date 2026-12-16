(() => {
  'use strict';

  const SETTINGS_SCHEMA_VERSION = 14;
  const MAX_QUICK_PILLS = 6;
  const MAX_MODEL_PROMPT_THRESHOLDS = 40;
  if (
    globalThis.GeminiCustomizerSettings &&
    globalThis.GeminiCustomizerSettings.version >= SETTINGS_SCHEMA_VERSION
  ) {
    return;
  }

  const STORAGE_KEY = 'customizerSettings';
  const BG_PATTERNS = ['none', 'aurora', 'dots', 'grid', 'horizon', 'stars', 'diagonal', 'grain'];
  const FORK_NESTED_TITLE_MODES = ['chain', 'replace'];

  const DEFAULT_CUSTOMIZER_SETTINGS = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    modules: {
      usageTrackerEnabled: true,
      bubbleStylingEnabled: true,
      quickForkEnabled: true,
      modelSwitcherEnabled: true,
      sidebarCleanupEnabled: false,
      foldersEnabled: true,
      hideDisclaimerEnabled: false,
      hideChatScrollbarEnabled: false
    },
    folders: {
      hideFiledInRecents: true,
      bookmarksSyncEnabled: false
    },
    sidebarCleanup: {
      hideNotebooks: true,
      hideExtraNav: true,
      hideActivity: false,
      hideLocation: false
    },
    fork: {
      autoRenameModal: true,
      nestedTitleMode: 'chain',
      hideResponseActions: false
    },
    modelSwitcher: {
      defaultModel: '',
      defaultThinkingLevel: '',
      showToast: true,
      disableLongPressEasterEgg: true,
      quickPillsEnabled: false,
      quickPills: []
    },
    quota: {
      perModelOverridesEnabled: false,
      modelPromptThresholds: {}
    },
    chatBg: {
      enabled: false,
      color: '#0f0f0f',
      pattern: 'none',
      patternColorMode: 'auto',
      patternColor: '#60a5fa',
      patternIntensity: 45,
      patternAnimate: false
    },
    chatWidth: {
      enabled: false,
      percent: 85,
      widenInput: true
    },
    bubbles: {
      user: {
        enabled: false,
        bgColor: '#4169e1',
        opacity: 100,
        borderMode: 'transparent',
        borderColor: '#4169e1',
        borderOpacity: 100,
        textMode: 'custom',
        textColor: '#ffffff'
      },
      model: {
        enabled: false,
        bgColor: '#232830',
        opacity: 100,
        borderMode: 'transparent',
        borderColor: '#475569',
        borderOpacity: 100,
        textMode: 'custom',
        textColor: '#f1f5f9'
      }
    },
    ui: {
      activePopupTab: 'appearance',
      activeAppearanceSubtab: 'bubbles',
      previewTheme: 'dark'
    }
  };

  const BUBBLE_PRESETS = [
    {
      id: 'default',
      label: 'Default',
      chatBg: { enabled: false },
      user: { enabled: false },
      model: { enabled: false }
    },
    {
      id: 'royal-dark',
      label: 'Royal Dark',
      chatBg: { enabled: false, color: '#0f0f0f' },
      user: { enabled: true, bgColor: '#4169e1', opacity: 100, borderMode: 'transparent', borderColor: '#4169e1', borderOpacity: 100, textMode: 'custom', textColor: '#ffffff' },
      model: { enabled: true, bgColor: '#232830', opacity: 100, borderMode: 'transparent', borderColor: '#475569', borderOpacity: 100, textMode: 'custom', textColor: '#f1f5f9' }
    },
    {
      id: 'ocean',
      label: 'Ocean',
      chatBg: { enabled: false },
      user: { enabled: true, bgColor: '#3b82f6', opacity: 22, borderMode: 'transparent', borderColor: '#3b82f6', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' },
      model: { enabled: true, bgColor: '#64748b', opacity: 14, borderMode: 'transparent', borderColor: '#64748b', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' }
    },
    {
      id: 'emerald',
      label: 'Emerald',
      chatBg: { enabled: false },
      user: { enabled: true, bgColor: '#10b981', opacity: 20, borderMode: 'transparent', borderColor: '#10b981', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' },
      model: { enabled: true, bgColor: '#475569', opacity: 14, borderMode: 'transparent', borderColor: '#475569', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' }
    },
    {
      id: 'violet',
      label: 'Violet',
      chatBg: { enabled: false },
      user: { enabled: true, bgColor: '#8b5cf6', opacity: 22, borderMode: 'transparent', borderColor: '#8b5cf6', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' },
      model: { enabled: true, bgColor: '#334155', opacity: 18, borderMode: 'transparent', borderColor: '#334155', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' }
    },
    {
      id: 'amber',
      label: 'Amber',
      chatBg: { enabled: false },
      user: { enabled: true, bgColor: '#f59e0b', opacity: 18, borderMode: 'transparent', borderColor: '#f59e0b', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' },
      model: { enabled: true, bgColor: '#78716c', opacity: 14, borderMode: 'transparent', borderColor: '#78716c', borderOpacity: 100, textMode: 'auto', textColor: '#f8fafc' }
    }
  ];

  const COLOR_SWATCHES = ['#4169e1', '#232830', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899'];
  const CHAT_BG_SWATCHES = ['#0f0f0f', '#131314', '#18181b', '#0b1120', '#1c1917', '#ffffff'];
  const TEXT_COLOR_SWATCHES = ['#ffffff', '#f1f5f9', '#cbd5e1', '#94a3b8', '#1e293b', '#000000'];
  const QUICK_PILL_COLORS = [
    '#3b82f6',
    '#10b981',
    '#8b5cf6',
    '#f59e0b',
    '#ef4444',
    '#ec4899',
    '#06b6d4',
    '#94a3b8'
  ];

  const normalizeModelKey =
    globalThis.GeminiCustomizerUtils?.normalizeModelKey ||
    function fallbackNormalizeModelKey(raw) {
      return String(raw || '')
        .replace(/\u00a0/g, ' ')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80);
    };

  function sanitizeQuickPills(rawPills) {
    if (!Array.isArray(rawPills)) return [];
    const seenIds = new Set();
    const out = [];
    for (let i = 0; i < rawPills.length && out.length < MAX_QUICK_PILLS; i++) {
      const item = rawPills[i];
      if (!item || typeof item !== 'object') continue;
      const model = typeof item.model === 'string' ? item.model.trim().slice(0, 120) : '';
      if (!model) continue;
      const thinkingLevel =
        typeof item.thinkingLevel === 'string' ? item.thinkingLevel.trim().slice(0, 60) : '';
      let label =
        typeof item.label === 'string' ? item.label.trim().replace(/\s+/g, ' ').slice(0, 24) : '';
      if (!label) {
        label = (thinkingLevel ? `${model} ${thinkingLevel}` : model).slice(0, 24);
      }
      const color =
        typeof item.color === 'string' && /^#[0-9a-f]{6}$/i.test(item.color.trim())
          ? item.color.trim().toLowerCase()
          : '';
      let id =
        typeof item.id === 'string'
          ? item.id.trim().replace(/[^a-zA-Z0-9_-]+/g, '').slice(0, 40)
          : '';
      if (!id || seenIds.has(id)) {
        id = `pill_${out.length + 1}`;
        while (seenIds.has(id)) {
          id = `${id}_x`;
        }
      }
      seenIds.add(id);
      out.push({ id, label, model, thinkingLevel, color });
    }
    return out;
  }

  function sanitizeModelPromptThresholds(rawMap) {
    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
    const out = {};
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(rawMap)) {
      if (count >= MAX_MODEL_PROMPT_THRESHOLDS) break;
      const key = normalizeModelKey(rawKey);
      if (!key) continue;
      const parsed = typeof rawVal === 'number' ? rawVal : parseInt(String(rawVal), 10);
      if (!Number.isFinite(parsed) || isNaN(parsed)) continue;
      const clamped = Math.round(parsed);
      if (clamped < 0 || clamped > 1000) continue;
      out[key] = clamped;
      count++;
    }
    return out;
  }

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_CUSTOMIZER_SETTINGS));
  }

  function mergeSettings(raw) {
    const base = cloneDefaults();
    if (!raw || typeof raw !== 'object') return base;

    if (raw.modules && typeof raw.modules === 'object') {
      for (const k of [
        'usageTrackerEnabled',
        'bubbleStylingEnabled',
        'quickForkEnabled',
        'modelSwitcherEnabled',
        'sidebarCleanupEnabled',
        'foldersEnabled',
        'hideDisclaimerEnabled',
        'hideChatScrollbarEnabled'
      ]) {
        if (typeof raw.modules[k] === 'boolean') base.modules[k] = raw.modules[k];
      }
    }

    if (raw.folders && typeof raw.folders === 'object') {
      if (typeof raw.folders.hideFiledInRecents === 'boolean') {
        base.folders.hideFiledInRecents = raw.folders.hideFiledInRecents;
      }
      if (typeof raw.folders.bookmarksSyncEnabled === 'boolean') {
        base.folders.bookmarksSyncEnabled = raw.folders.bookmarksSyncEnabled;
      }
    }

    if (raw.sidebarCleanup && typeof raw.sidebarCleanup === 'object') {
      for (const k of ['hideNotebooks', 'hideExtraNav', 'hideActivity', 'hideLocation']) {
        if (typeof raw.sidebarCleanup[k] === 'boolean') {
          base.sidebarCleanup[k] = raw.sidebarCleanup[k];
        }
      }
    }

    if (raw.fork && typeof raw.fork === 'object') {
      if (typeof raw.fork.autoRenameModal === 'boolean') {
        base.fork.autoRenameModal = raw.fork.autoRenameModal;
      }
      if (FORK_NESTED_TITLE_MODES.includes(raw.fork.nestedTitleMode)) {
        base.fork.nestedTitleMode = raw.fork.nestedTitleMode;
      }
      if (typeof raw.fork.hideResponseActions === 'boolean') {
        base.fork.hideResponseActions = raw.fork.hideResponseActions;
      }
    }

    if (raw.modelSwitcher && typeof raw.modelSwitcher === 'object') {
      if (typeof raw.modelSwitcher.defaultModel === 'string') {
        base.modelSwitcher.defaultModel = raw.modelSwitcher.defaultModel.trim().slice(0, 120);
      }
      if (typeof raw.modelSwitcher.defaultThinkingLevel === 'string') {
        base.modelSwitcher.defaultThinkingLevel = raw.modelSwitcher.defaultThinkingLevel
          .trim()
          .slice(0, 60);
      }
      if (typeof raw.modelSwitcher.showToast === 'boolean') {
        base.modelSwitcher.showToast = raw.modelSwitcher.showToast;
      }
      if (typeof raw.modelSwitcher.disableLongPressEasterEgg === 'boolean') {
        base.modelSwitcher.disableLongPressEasterEgg = raw.modelSwitcher.disableLongPressEasterEgg;
      }
      if (typeof raw.modelSwitcher.quickPillsEnabled === 'boolean') {
        base.modelSwitcher.quickPillsEnabled = raw.modelSwitcher.quickPillsEnabled;
      }
      if (Array.isArray(raw.modelSwitcher.quickPills)) {
        base.modelSwitcher.quickPills = sanitizeQuickPills(raw.modelSwitcher.quickPills);
      }
    }

    if (raw.quota && typeof raw.quota === 'object') {
      if (raw.quota.modelPromptThresholds && typeof raw.quota.modelPromptThresholds === 'object') {
        base.quota.modelPromptThresholds = sanitizeModelPromptThresholds(
          raw.quota.modelPromptThresholds
        );
      }
      if (typeof raw.quota.perModelOverridesEnabled === 'boolean') {
        base.quota.perModelOverridesEnabled = raw.quota.perModelOverridesEnabled;
      } else if (Object.keys(base.quota.modelPromptThresholds).length > 0) {
        // Backwards-compatible migration: preserve active overrides for existing configs
        base.quota.perModelOverridesEnabled = true;
      }
    }

    const hasV5Appearance = typeof raw.schemaVersion === 'number' && raw.schemaVersion >= 5;

    if (hasV5Appearance && raw.chatBg && typeof raw.chatBg === 'object') {
      if (typeof raw.chatBg.enabled === 'boolean') {
        base.chatBg.enabled = raw.chatBg.enabled;
      }
      if (typeof raw.chatBg.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.chatBg.color)) {
        base.chatBg.color = raw.chatBg.color.toLowerCase();
      }
      if (typeof raw.chatBg.pattern === 'string' && BG_PATTERNS.includes(raw.chatBg.pattern)) {
        base.chatBg.pattern = raw.chatBg.pattern;
      }
      if (raw.chatBg.patternColorMode === 'auto' || raw.chatBg.patternColorMode === 'custom') {
        base.chatBg.patternColorMode = raw.chatBg.patternColorMode;
      }
      if (
        typeof raw.chatBg.patternColor === 'string' &&
        /^#[0-9a-f]{6}$/i.test(raw.chatBg.patternColor)
      ) {
        base.chatBg.patternColor = raw.chatBg.patternColor.toLowerCase();
      }
      if (typeof raw.chatBg.patternIntensity === 'number' && !isNaN(raw.chatBg.patternIntensity)) {
        base.chatBg.patternIntensity = Math.min(
          100,
          Math.max(5, Math.round(raw.chatBg.patternIntensity))
        );
      }
      if (typeof raw.chatBg.patternAnimate === 'boolean') {
        base.chatBg.patternAnimate = raw.chatBg.patternAnimate;
      }
    }

    if (raw.chatWidth && typeof raw.chatWidth === 'object') {
      if (typeof raw.chatWidth.enabled === 'boolean') {
        base.chatWidth.enabled = raw.chatWidth.enabled;
      }
      if (typeof raw.chatWidth.percent === 'number' && !isNaN(raw.chatWidth.percent)) {
        base.chatWidth.percent = Math.min(100, Math.max(25, Math.round(raw.chatWidth.percent)));
      }
      if (typeof raw.chatWidth.widenInput === 'boolean') {
        base.chatWidth.widenInput = raw.chatWidth.widenInput;
      }
    }

    if (hasV5Appearance && raw.bubbles && typeof raw.bubbles === 'object') {
      for (const role of ['user', 'model']) {
        const src = raw.bubbles[role];
        if (!src || typeof src !== 'object') continue;
        if (typeof src.enabled === 'boolean') base.bubbles[role].enabled = src.enabled;
        if (typeof src.bgColor === 'string' && /^#[0-9a-f]{6}$/i.test(src.bgColor)) {
          base.bubbles[role].bgColor = src.bgColor.toLowerCase();
        }
        if (typeof src.opacity === 'number' && !isNaN(src.opacity)) {
          base.bubbles[role].opacity = Math.min(100, Math.max(0, Math.round(src.opacity)));
        }
        if (src.borderMode === 'transparent' || src.borderMode === 'custom') {
          base.bubbles[role].borderMode = src.borderMode;
        }
        if (typeof src.borderColor === 'string' && /^#[0-9a-f]{6}$/i.test(src.borderColor)) {
          base.bubbles[role].borderColor = src.borderColor.toLowerCase();
        }
        if (typeof src.borderOpacity === 'number' && !isNaN(src.borderOpacity)) {
          base.bubbles[role].borderOpacity = Math.min(
            100,
            Math.max(0, Math.round(src.borderOpacity))
          );
        }
        if (src.textMode === 'default' || src.textMode === 'auto' || src.textMode === 'custom') {
          base.bubbles[role].textMode = src.textMode;
        }
        if (typeof src.textColor === 'string' && /^#[0-9a-f]{6}$/i.test(src.textColor)) {
          base.bubbles[role].textColor = src.textColor.toLowerCase();
        }
      }
    }

    if (raw.ui && typeof raw.ui === 'object') {
      if (['appearance', 'quota', 'models', 'modules', 'dev'].includes(raw.ui.activePopupTab)) {
        base.ui.activePopupTab = raw.ui.activePopupTab;
      }
      if (['bubbles', 'background', 'layout'].includes(raw.ui.activeAppearanceSubtab)) {
        base.ui.activeAppearanceSubtab = raw.ui.activeAppearanceSubtab;
      }
      if (raw.ui.previewTheme === 'dark' || raw.ui.previewTheme === 'light') {
        base.ui.previewTheme = raw.ui.previewTheme;
      }
    }

    return base;
  }

  function parseHexRgb(hex) {
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) {
      return { r: 59, g: 130, b: 246 };
    }
    return {
      r: parseInt(hex.slice(1, 3), 16),
      g: parseInt(hex.slice(3, 5), 16),
      b: parseInt(hex.slice(5, 7), 16)
    };
  }

  function computeCompanionRgb(r, g, b) {
    // Rotate hue subtly toward an analogous companion accent for dual-tone glows (aurora / horizon)
    const ar = Math.min(255, Math.round(r * 0.45 + b * 0.55 + 32));
    const ag = Math.min(255, Math.round(g * 0.5 + r * 0.25 + 24));
    const ab = Math.min(255, Math.round(b * 0.65 + g * 0.35 + 48));
    return `${ar}, ${ag}, ${ab}`;
  }

  function hexToRgba(hex, opacityPct) {
    const { r, g, b } = parseHexRgb(hex);
    const clamped = Math.min(100, Math.max(0, Number(opacityPct) || 0));
    const alpha = +(clamped / 100).toFixed(2);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function resolveBorderColor(bubbleConfig) {
    if (!bubbleConfig || !bubbleConfig.enabled) return null;
    if (bubbleConfig.borderMode !== 'custom') return null;
    const opacity =
      typeof bubbleConfig.borderOpacity === 'number' && !isNaN(bubbleConfig.borderOpacity)
        ? Math.min(100, Math.max(0, Math.round(bubbleConfig.borderOpacity)))
        : 100;
    if (opacity <= 0) return null;
    return hexToRgba(bubbleConfig.borderColor || '#3b82f6', opacity);
  }

  function resolveTextColor(bubbleConfig) {
    if (!bubbleConfig || !bubbleConfig.enabled) return null;
    if (bubbleConfig.textMode === 'default') return null;
    if (bubbleConfig.textMode === 'custom') return bubbleConfig.textColor || '#f8fafc';

    if ((bubbleConfig.opacity || 0) < 45) return null;
    const { r, g, b } = parseHexRgb(bubbleConfig.bgColor);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.58 ? '#0f172a' : '#f8fafc';
  }

  globalThis.GeminiCustomizerSettings = {
    version: SETTINGS_SCHEMA_VERSION,
    STORAGE_KEY,
    BG_PATTERNS,
    MAX_QUICK_PILLS,
    MAX_MODEL_PROMPT_THRESHOLDS,
    DEFAULT_CUSTOMIZER_SETTINGS,
    BUBBLE_PRESETS,
    COLOR_SWATCHES,
    CHAT_BG_SWATCHES,
    TEXT_COLOR_SWATCHES,
    QUICK_PILL_COLORS,
    normalizeModelKey,
    sanitizeQuickPills,
    sanitizeModelPromptThresholds,
    cloneDefaults,
    mergeSettings,
    parseHexRgb,
    computeCompanionRgb,
    hexToRgba,
    resolveBorderColor,
    resolveTextColor
  };
})();
