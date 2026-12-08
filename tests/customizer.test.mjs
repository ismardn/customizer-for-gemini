import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function createMockRootElement() {
  const attrs = new Map();
  const cssVars = new Map();

  return {
    attrs,
    cssVars,
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    style: {
      setProperty(prop, value) {
        cssVars.set(prop, String(value));
      },
      removeProperty(prop) {
        cssVars.delete(prop);
      },
      getPropertyValue(prop) {
        return cssVars.get(prop) || '';
      }
    }
  };
}

function loadCustomizer(t, initialSettings = {}) {
  const rootEl = createMockRootElement();
  const mockDocument = {
    documentElement: rootEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  const env = createExtensionSandbox({
    scripts: ['src/shared/utils.js', 'src/shared/settings.js'],
    chromeOptions: {
      localStorage: {
        customizerSettings: initialSettings
      }
    },
    document: mockDocument,
    location: {
      href: 'https://gemini.google.com/app',
      pathname: '/app',
      search: ''
    }
  });
  t.after(() => env.cleanup());

  // customizer.js expects window.self === window.top and chrome.runtime.onMessage
  env.context.window = env.context;
  env.context.top = env.context;
  env.context.addEventListener = () => {};
  env.context.removeEventListener = () => {};
  env.context.dispatchEvent = () => {};
  env.chrome.runtime.onMessage = {
    addListener() {},
    removeListener() {}
  };

  env.loadScript('src/content/customizer.js');
  return { rootEl, chrome: env.chrome, env };
}

describe('customizer.js', () => {
  it('forces data-gem-hide-response-actions to false when Response Context Menu is disabled', (t) => {
    const { rootEl, chrome } = loadCustomizer(t, {
      schemaVersion: 12,
      modules: { quickForkEnabled: true },
      fork: { autoRenameModal: true, hideResponseActions: true }
    });

    assert.equal(rootEl.getAttribute('data-gem-hide-response-actions'), 'true');

    // Disabling Response Context Menu must immediately restore native response action icons
    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        modules: { quickForkEnabled: false },
        fork: { autoRenameModal: true, hideResponseActions: true }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-hide-response-actions'), 'false');

    // Re-enabling Response Context Menu restores the saved hideResponseActions preference
    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        modules: { quickForkEnabled: true },
        fork: { autoRenameModal: true, hideResponseActions: true }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-hide-response-actions'), 'true');
  });

  it('applies clamped chatWidth (25%-100%) and input width attributes', (t) => {
    const { rootEl, chrome } = loadCustomizer(t, {
      schemaVersion: 12,
      chatWidth: { enabled: true, percent: 15, widenInput: true }
    });

    assert.equal(rootEl.getAttribute('data-gem-custom-chat-width'), 'true');
    assert.equal(rootEl.getAttribute('data-gem-custom-chat-width-input'), 'true');
    assert.equal(rootEl.style.getPropertyValue('--gem-chat-width'), '25%');

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        chatWidth: { enabled: true, percent: 40, widenInput: false }
      }
    });
    assert.equal(rootEl.style.getPropertyValue('--gem-chat-width'), '40%');
    assert.equal(rootEl.getAttribute('data-gem-custom-chat-width-input'), 'false');

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        chatWidth: { enabled: false, percent: 40, widenInput: true }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-custom-chat-width'), 'false');
    assert.equal(rootEl.style.getPropertyValue('--gem-chat-width'), '');
  });

  it('ties data-gem-hide-filed-recents to foldersEnabled and keeps usageTrackerEnabled independent', (t) => {
    const { rootEl, chrome } = loadCustomizer(t, {
      schemaVersion: 12,
      modules: { usageTrackerEnabled: false, foldersEnabled: true },
      folders: { hideFiledInRecents: true }
    });

    assert.equal(rootEl.getAttribute('data-gem-usage-enabled'), 'false');
    assert.equal(rootEl.getAttribute('data-gem-folders-enabled'), 'true');
    assert.equal(rootEl.getAttribute('data-gem-hide-filed-recents'), 'true');
    assert.equal(rootEl.getAttribute('data-gem-sidebar-open'), null);

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        modules: { usageTrackerEnabled: false, foldersEnabled: false },
        folders: { hideFiledInRecents: true }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-folders-enabled'), 'false');
    assert.equal(rootEl.getAttribute('data-gem-hide-filed-recents'), 'false');
  });

  it('clears bubble and chatBg CSS variables when bubbleStylingEnabled is turned off', (t) => {
    const { rootEl, chrome } = loadCustomizer(t, {
      schemaVersion: 12,
      modules: { bubbleStylingEnabled: true },
      chatBg: { enabled: true, color: '#0f0f0f' },
      bubbles: {
        user: { enabled: true, bgColor: '#4169e1', opacity: 100, textMode: 'custom', textColor: '#ffffff' }
      }
    });

    assert.equal(rootEl.getAttribute('data-gem-custom-chat-bg'), 'true');
    assert.equal(rootEl.style.getPropertyValue('--gem-chat-bg'), '#0f0f0f');
    assert.equal(rootEl.getAttribute('data-gem-custom-user-bg'), 'true');

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        modules: { bubbleStylingEnabled: false },
        chatBg: { enabled: true, color: '#0f0f0f' },
        bubbles: {
          user: { enabled: true, bgColor: '#4169e1', opacity: 100, textMode: 'custom', textColor: '#ffffff' }
        }
      }
    });

    assert.equal(rootEl.getAttribute('data-gem-custom-chat-bg'), 'false');
    assert.equal(rootEl.style.getPropertyValue('--gem-chat-bg'), '');
    assert.equal(rootEl.getAttribute('data-gem-custom-user-bg'), 'false');
    assert.equal(rootEl.style.getPropertyValue('--gem-user-bg'), '');
  });

  it('syncs data-gem-disable-periodic from modelSwitcherEnabled and disableLongPressEasterEgg', (t) => {
    const { rootEl, chrome } = loadCustomizer(t, {
      schemaVersion: 12,
      modules: { modelSwitcherEnabled: true },
      modelSwitcher: { disableLongPressEasterEgg: true }
    });

    assert.equal(rootEl.getAttribute('data-gem-disable-periodic'), 'true');

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        modules: { modelSwitcherEnabled: true },
        modelSwitcher: { disableLongPressEasterEgg: false }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-disable-periodic'), 'false');

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 12,
        modules: { modelSwitcherEnabled: false },
        modelSwitcher: { disableLongPressEasterEgg: true }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-disable-periodic'), 'false');
  });

  it('toggles data-gem-hide-disclaimer and data-gem-hide-chat-scrollbar from modules flags', (t) => {
    const { rootEl, chrome } = loadCustomizer(t, {
      schemaVersion: 13
    });

    assert.equal(rootEl.getAttribute('data-gem-hide-disclaimer'), 'false');
    assert.equal(rootEl.getAttribute('data-gem-hide-chat-scrollbar'), 'false');

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 13,
        modules: { hideDisclaimerEnabled: true, hideChatScrollbarEnabled: true }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-hide-disclaimer'), 'true');
    assert.equal(rootEl.getAttribute('data-gem-hide-chat-scrollbar'), 'true');

    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 13,
        modules: { hideDisclaimerEnabled: false, hideChatScrollbarEnabled: false }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-hide-disclaimer'), 'false');
    assert.equal(rootEl.getAttribute('data-gem-hide-chat-scrollbar'), 'false');
  });

  it('applies ambient background pattern attributes, auto/custom accent RGB, intensity, and clears when disabled', (t) => {
    const { rootEl, chrome } = loadCustomizer(t, {
      schemaVersion: 13,
      modules: { bubbleStylingEnabled: true },
      bubbles: {
        user: { enabled: true, bgColor: '#10b981' }
      },
      chatBg: {
        enabled: false,
        pattern: 'aurora',
        patternColorMode: 'auto',
        patternIntensity: 60,
        patternAnimate: true
      }
    });

    assert.equal(rootEl.getAttribute('data-gem-bg-pattern'), 'aurora');
    assert.equal(rootEl.getAttribute('data-gem-bg-pattern-animate'), 'true');
    assert.equal(rootEl.style.getPropertyValue('--gem-bg-accent-rgb'), '16, 185, 129');
    assert.equal(rootEl.style.getPropertyValue('--gem-bg-intensity'), '0.6');

    // Switching to custom accent overrides auto bubble color
    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 13,
        modules: { bubbleStylingEnabled: true },
        chatBg: {
          enabled: false,
          pattern: 'horizon',
          patternColorMode: 'custom',
          patternColor: '#3b82f6',
          patternIntensity: 35,
          patternAnimate: false
        }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-bg-pattern'), 'horizon');
    assert.equal(rootEl.getAttribute('data-gem-bg-pattern-animate'), 'false');
    assert.equal(rootEl.style.getPropertyValue('--gem-bg-accent-rgb'), '59, 130, 246');
    assert.equal(rootEl.style.getPropertyValue('--gem-bg-intensity'), '0.35');

    // Disabling styling master clears ambient pattern cleanly
    chrome.storage.local.set({
      customizerSettings: {
        schemaVersion: 13,
        modules: { bubbleStylingEnabled: false },
        chatBg: { pattern: 'horizon', patternIntensity: 50 }
      }
    });
    assert.equal(rootEl.getAttribute('data-gem-bg-pattern'), 'none');
    assert.equal(rootEl.style.getPropertyValue('--gem-bg-accent-rgb'), '');
  });

  it('never hides pagination/show-more buttons inside expandable-section[storagekey="chats"] during sidebar cleanup', (t) => {
    const attrsByEl = new WeakMap();
    const makeNode = (tag, { attrs = {}, text = '', closestMatch = null } = {}) => {
      const map = new Map(Object.entries(attrs));
      const el = {
        tagName: tag.toUpperCase(),
        textContent: text,
        children: [],
        parentElement: null,
        className: '',
        getAttribute: (k) => (map.has(k) ? map.get(k) : null),
        setAttribute: (k, v) => map.set(k, String(v)),
        hasAttribute: (k) => map.has(k),
        removeAttribute: (k) => map.delete(k),
        matches: () => false,
        closest: (sel) => (closestMatch ? closestMatch(sel) : null),
        querySelector: () => null,
        querySelectorAll: () => []
      };
      attrsByEl.set(el, map);
      return el;
    };

    const showMoreInChats = makeNode('button', {
      text: 'Afficher plus',
      closestMatch: (sel) => (sel.includes('expandable-section[storagekey="chats"]') ? {} : null)
    });
    const extraNavBtn = makeNode('button', {
      text: 'Afficher plus',
      closestMatch: () => null
    });

    const sidebarRoot = makeNode('bard-sidenav');
    sidebarRoot.querySelectorAll = (sel) => {
      if (sel.includes('side-nav-action-button')) return [showMoreInChats, extraNavBtn];
      return [];
    };

    const rootEl = createMockRootElement();
    const mockDocument = {
      body: {},
      documentElement: rootEl,
      querySelector: (sel) => (sel === 'bard-sidenav' ? sidebarRoot : null),
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {}
    };

    const env = createExtensionSandbox({
      scripts: ['src/shared/utils.js', 'src/shared/settings.js'],
      chromeOptions: {
        localStorage: {
          customizerSettings: {
            schemaVersion: 13,
            modules: { sidebarCleanupEnabled: true },
            sidebarCleanup: { hideExtraNav: true }
          }
        }
      },
      document: mockDocument,
      location: { href: 'https://gemini.google.com/app', pathname: '/app', search: '' }
    });
    t.after(() => env.cleanup());
    env.context.window = env.context;
    env.context.top = env.context;
    env.context.addEventListener = () => {};
    env.context.removeEventListener = () => {};
    env.context.dispatchEvent = () => {};
    env.context.MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    env.chrome.runtime.onMessage = { addListener() {}, removeListener() {} };

    env.loadScript('src/content/customizer.js');
    t.after(() => env.context.__gemCustomizerTeardown?.());

    assert.equal(
      showMoreInChats.getAttribute('data-gem-sb-role'),
      null,
      'Pagination button inside chats section must never be tagged as extra-nav'
    );
    assert.equal(
      extraNavBtn.getAttribute('data-gem-sb-role'),
      'extra-nav',
      'Extra nav "Afficher plus" outside chats section should still be tagged'
    );
  });
});
