import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function loadSettings(t) {
  const env = createExtensionSandbox({ scripts: ['src/shared/utils.js', 'src/shared/settings.js'] });
  t.after(() => env.cleanup());
  return env.context.GeminiCustomizerSettings;
}

describe('settings.js', () => {
  it('exposes neutral defaults and returns independent deep copies from cloneDefaults()', (t) => {
    const settingsLib = loadSettings(t);
    const a = toHost(settingsLib.cloneDefaults());
    const b = toHost(settingsLib.cloneDefaults());

    assert.equal(a.schemaVersion, settingsLib.version);
    assert.equal(a.chatBg.enabled, false);
    assert.equal(a.chatWidth.enabled, false);
    assert.equal(a.chatWidth.percent, 85);
    assert.equal(a.folders.hideFiledInRecents, true);
    assert.equal(a.sidebarCleanup.hideActivity, false);
    assert.equal(a.sidebarCleanup.hideLocation, false);
    assert.equal(a.bubbles.user.enabled, false);
    assert.equal(a.bubbles.model.enabled, false);

    a.bubbles.user.bgColor = '#000000';
    assert.notEqual(b.bubbles.user.bgColor, '#000000');
  });

  it('keeps chatBg disabled by default in the Royal Dark preset', (t) => {
    const settingsLib = loadSettings(t);
    const presets = toHost(settingsLib.BUBBLE_PRESETS);
    const royalDark = presets.find((p) => p.id === 'royal-dark');

    assert.ok(royalDark, 'Royal Dark preset should exist');
    assert.equal(royalDark.chatBg.enabled, false);
    assert.equal(royalDark.chatBg.color, '#0f0f0f');
    assert.equal(royalDark.user.enabled, true);
    assert.equal(royalDark.model.enabled, true);
  });

  it('mergeSettings() handles null or invalid raw inputs safely', (t) => {
    const settingsLib = loadSettings(t);
    const defaults = toHost(settingsLib.cloneDefaults());

    assert.deepStrictEqual(toHost(settingsLib.mergeSettings(null)), defaults);
    assert.deepStrictEqual(toHost(settingsLib.mergeSettings(undefined)), defaults);
    assert.deepStrictEqual(toHost(settingsLib.mergeSettings('invalid')), defaults);
  });

  it('mergeSettings() clamps chatWidth.percent between 25 and 100', (t) => {
    const settingsLib = loadSettings(t);

    assert.equal(
      settingsLib.mergeSettings({ chatWidth: { enabled: true, percent: 10 } }).chatWidth.percent,
      25
    );
    assert.equal(
      settingsLib.mergeSettings({ chatWidth: { enabled: true, percent: 25 } }).chatWidth.percent,
      25
    );
    assert.equal(
      settingsLib.mergeSettings({ chatWidth: { enabled: true, percent: 62.6 } }).chatWidth.percent,
      63
    );
    assert.equal(
      settingsLib.mergeSettings({ chatWidth: { enabled: true, percent: 150 } }).chatWidth.percent,
      100
    );
    assert.equal(
      settingsLib.mergeSettings({ chatWidth: { enabled: true, percent: Number.NaN } }).chatWidth
        .percent,
      85
    );
  });

  it('mergeSettings() validates v5+ appearance fields and rejects pre-v5 appearance overrides', (t) => {
    const settingsLib = loadSettings(t);

    // Pre-v5 schema should not apply legacy appearance overrides
    const preV5 = toHost(
      settingsLib.mergeSettings({
        schemaVersion: 4,
        chatBg: { enabled: true, color: '#112233' },
        bubbles: { user: { enabled: true, bgColor: '#abcdef' } }
      })
    );
    assert.equal(preV5.chatBg.enabled, false);
    assert.equal(preV5.bubbles.user.enabled, false);

    // v5+ schema validates colors, clamps opacities, and ignores invalid enum values
    const v5 = toHost(
      settingsLib.mergeSettings({
        schemaVersion: 12,
        chatBg: { enabled: true, color: '#AABBCC' },
        bubbles: {
          user: {
            enabled: true,
            bgColor: '#FF00AA',
            opacity: 140,
            borderMode: 'custom',
            borderColor: 'not-a-hex',
            borderOpacity: -5,
            textMode: 'invalid-mode',
            textColor: '#123456'
          }
        }
      })
    );
    assert.equal(v5.chatBg.enabled, true);
    assert.equal(v5.chatBg.color, '#aabbcc');
    assert.equal(v5.bubbles.user.enabled, true);
    assert.equal(v5.bubbles.user.bgColor, '#ff00aa');
    assert.equal(v5.bubbles.user.opacity, 100);
    assert.equal(v5.bubbles.user.borderMode, 'custom');
    assert.equal(v5.bubbles.user.borderColor, '#4169e1'); // fallback to default
    assert.equal(v5.bubbles.user.borderOpacity, 0);
    assert.equal(v5.bubbles.user.textMode, 'custom'); // fallback to default
    assert.equal(v5.bubbles.user.textColor, '#123456');
  });

  it('mergeSettings() sanitizes modelSwitcher strings and UI tab/theme values', (t) => {
    const settingsLib = loadSettings(t);
    const longModel = `  ${'a'.repeat(200)}  `;
    const longLevel = `  ${'b'.repeat(100)}  `;

    const merged = toHost(
      settingsLib.mergeSettings({
        modelSwitcher: {
          defaultModel: longModel,
          defaultThinkingLevel: longLevel,
          showToast: false
        },
        ui: {
          activePopupTab: 'quota',
          previewTheme: 'light'
        }
      })
    );

    assert.equal(merged.modelSwitcher.defaultModel.length, 120);
    assert.equal(merged.modelSwitcher.defaultThinkingLevel.length, 60);
    assert.equal(merged.modelSwitcher.showToast, false);
    assert.equal(merged.modelSwitcher.disableLongPressEasterEgg, true);
    assert.equal(
      settingsLib.mergeSettings({ modelSwitcher: { disableLongPressEasterEgg: false } })
        .modelSwitcher.disableLongPressEasterEgg,
      false
    );
    assert.equal(merged.ui.activePopupTab, 'quota');
    assert.equal(merged.ui.previewTheme, 'light');

    const invalidUi = toHost(
      settingsLib.mergeSettings({
        ui: { activePopupTab: 'nonexistent', previewTheme: 'sepia' }
      })
    );
    assert.equal(invalidUi.ui.activePopupTab, 'appearance');
    assert.equal(invalidUi.ui.previewTheme, 'dark');
  });

  it('parseHexRgb() and hexToRgba() convert colors and clamp opacity', (t) => {
    const settingsLib = loadSettings(t);

    assert.deepStrictEqual(toHost(settingsLib.parseHexRgb('#4169E1')), { r: 65, g: 105, b: 225 });
    assert.deepStrictEqual(toHost(settingsLib.parseHexRgb('bad')), { r: 59, g: 130, b: 246 });

    assert.equal(settingsLib.hexToRgba('#ffffff', 50), 'rgba(255, 255, 255, 0.5)');
    assert.equal(settingsLib.hexToRgba('#000000', 150), 'rgba(0, 0, 0, 1)');
    assert.equal(settingsLib.hexToRgba('#000000', -10), 'rgba(0, 0, 0, 0)');
  });

  it('resolveBorderColor() respects enabled state, borderMode, and borderOpacity', (t) => {
    const settingsLib = loadSettings(t);

    assert.equal(settingsLib.resolveBorderColor({ enabled: false, borderMode: 'custom' }), null);
    assert.equal(
      settingsLib.resolveBorderColor({ enabled: true, borderMode: 'transparent' }),
      null
    );
    assert.equal(
      settingsLib.resolveBorderColor({
        enabled: true,
        borderMode: 'custom',
        borderColor: '#ff0000',
        borderOpacity: 0
      }),
      null
    );
    assert.equal(
      settingsLib.resolveBorderColor({
        enabled: true,
        borderMode: 'custom',
        borderColor: '#ff0000',
        borderOpacity: 50
      }),
      'rgba(255, 0, 0, 0.5)'
    );
  });

  it('resolveTextColor() computes default, custom, and auto-contrast text colors', (t) => {
    const settingsLib = loadSettings(t);

    assert.equal(settingsLib.resolveTextColor({ enabled: false, textMode: 'custom' }), null);
    assert.equal(settingsLib.resolveTextColor({ enabled: true, textMode: 'default' }), null);
    assert.equal(
      settingsLib.resolveTextColor({ enabled: true, textMode: 'custom', textColor: '#123456' }),
      '#123456'
    );

    // Auto mode: translucent tint (< 45%) keeps Gemini's native text color
    assert.equal(
      settingsLib.resolveTextColor({
        enabled: true,
        textMode: 'auto',
        bgColor: '#000000',
        opacity: 30
      }),
      null
    );

    // Auto mode: dark opaque bubble -> light text; light opaque bubble -> dark text
    assert.equal(
      settingsLib.resolveTextColor({
        enabled: true,
        textMode: 'auto',
        bgColor: '#111827',
        opacity: 90
      }),
      '#f8fafc'
    );
    assert.equal(
      settingsLib.resolveTextColor({
        enabled: true,
        textMode: 'auto',
        bgColor: '#f8fafc',
        opacity: 90
      }),
      '#0f172a'
    );
  });

  it('mergeSettings() sanitizes quickPills and quota.modelPromptThresholds', (t) => {
    const settingsLib = loadSettings(t);

    const merged = toHost(
      settingsLib.mergeSettings({
        modelSwitcher: {
          quickPillsEnabled: true,
          quickPills: [
            { id: 'dup', label: '  Hydrogen  ', model: 'hydrogen', thinkingLevel: '', color: '#10B981' },
            { id: 'dup', label: '', model: 'neon', thinkingLevel: 'high', color: 'not-a-color' },
            { id: 'skip-empty', label: 'No model', model: '   ', thinkingLevel: 'low' },
            { id: 'p3', label: 'VeryLongLabelThatExceeds24CharsLimit', model: 'pro', thinkingLevel: 'medium' },
            { id: 'p4', label: 'P4', model: 'm4' },
            { id: 'p5', label: 'P5', model: 'm5' },
            { id: 'p6', label: 'P6', model: 'm6' },
            { id: 'p7-overflow', label: 'P7', model: 'm7' }
          ]
        },
        quota: {
          modelPromptThresholds: {
            'Hydrogen': 5,
            'Gemini 4 Neon': '3',
            'flash': 0,
            'negative': -2,
            'tooHigh': 9999,
            'notNum': 'abc',
            '   ': 4
          }
        }
      })
    );

    assert.equal(merged.modelSwitcher.quickPillsEnabled, true);
    assert.equal(merged.modelSwitcher.quickPills.length, 6);
    assert.equal(merged.modelSwitcher.quickPills[0].label, 'Hydrogen');
    assert.equal(merged.modelSwitcher.quickPills[0].color, '#10b981');
    assert.equal(merged.modelSwitcher.quickPills[1].color, '');
    assert.notEqual(
      merged.modelSwitcher.quickPills[0].id,
      merged.modelSwitcher.quickPills[1].id,
      'Duplicate pill IDs should be deduplicated'
    );
    assert.equal(merged.modelSwitcher.quickPills[1].label, 'neon high');
    assert.equal(merged.modelSwitcher.quickPills[2].label.length, 24);
    assert.deepStrictEqual(merged.quota.modelPromptThresholds, {
      hydrogen: 5,
      gemini_4_neon: 3,
      flash: 0
    });
    assert.equal(
      merged.quota.perModelOverridesEnabled,
      true,
      'legacy configs with modelPromptThresholds should auto-enable perModelOverridesEnabled'
    );

    const disabledOverrides = toHost(
      settingsLib.mergeSettings({
        quota: {
          perModelOverridesEnabled: false,
          modelPromptThresholds: { pro: 5 }
        }
      })
    );
    assert.equal(disabledOverrides.quota.perModelOverridesEnabled, false);
    assert.deepStrictEqual(disabledOverrides.quota.modelPromptThresholds, { pro: 5 });
  });

  it('mergeSettings() defaults fork.nestedTitleMode to "chain" and validates allowed values', (t) => {
    const settingsLib = loadSettings(t);

    assert.equal(settingsLib.cloneDefaults().fork.nestedTitleMode, 'chain');
    assert.equal(
      settingsLib.mergeSettings({ fork: { nestedTitleMode: 'replace' } }).fork.nestedTitleMode,
      'replace'
    );
    assert.equal(
      settingsLib.mergeSettings({ fork: { nestedTitleMode: 'chain' } }).fork.nestedTitleMode,
      'chain'
    );
    assert.equal(
      settingsLib.mergeSettings({ fork: { nestedTitleMode: 'invalid' } }).fork.nestedTitleMode,
      'chain'
    );
  });
});
