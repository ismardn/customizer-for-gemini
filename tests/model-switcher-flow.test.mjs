import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function makeSimpleEl(tag = 'div', id = '') {
  const classes = new Set();
  const attrs = new Map();
  const styleMap = new Map();
  const children = [];
  const listeners = new Map();
  let textVal = '';
  const el = {
    tagName: tag.toUpperCase(),
    id,
    title: '',
    type: '',
    get textContent() {
      return textVal;
    },
    set textContent(v) {
      textVal = String(v ?? '');
      if (textVal === '') {
        for (const ch of children) ch.parentElement = null;
        children.length = 0;
      }
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    set className(v) {
      classes.clear();
      String(v || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classes.add(c));
    },
    value: '',
    innerText: '',
    isContentEditable: false,
    parentElement: null,
    get isConnected() {
      return Boolean(this.parentElement) || this.tagName === 'BODY';
    },
    children,
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : force ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c)
    },
    style: {
      setProperty: (k, v) => styleMap.set(k, String(v)),
      removeProperty: (k) => styleMap.delete(k),
      getPropertyValue: (k) => styleMap.get(k) || ''
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    removeAttribute: (k) => attrs.delete(k),
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get('click') || []) {
        fn({ preventDefault() {}, stopPropagation() {} });
      }
    },
    appendChild(child) {
      if (child.parentElement) child.remove();
      child.parentElement = el;
      children.push(child);
      return child;
    },
    prepend(child) {
      if (child.parentElement) child.remove();
      child.parentElement = el;
      children.unshift(child);
      return child;
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx !== -1) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    querySelectorAll(sel) {
      if (sel === '.gem-quick-pill') {
        return children.filter((c) => c.classList.contains('gem-quick-pill'));
      }
      return [];
    },
    closest() {
      return null;
    }
  };
  return el;
}

function createSwitcherFlowEnv(
  t,
  {
    href = 'https://gemini.google.com/app',
    localStorage = {},
    activeElement = null,
    hasTopBar = true,
    querySelectorOverride = null,
    domOverrides = null
  } = {}
) {
  const parsedUrl = new URL(href);
  const locationObj = {
    href: parsedUrl.href,
    pathname: parsedUrl.pathname,
    search: parsedUrl.search
  };
  const replacedUrls = [];
  const clickedItems = [];
  const openMenuCalls = [];

  const body = makeSimpleEl('body');
  const rootEl = makeSimpleEl('html');
  let topBarRight = hasTopBar ? makeSimpleEl('div') : null;
  if (topBarRight) body.appendChild(topBarRight);

  function mountTopBar() {
    if (!topBarRight) {
      topBarRight = makeSimpleEl('div');
      body.appendChild(topBarRight);
    }
    return topBarRight;
  }

  const elementsById = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const doc = {
    body,
    documentElement: rootEl,
    hidden: false,
    activeElement,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
      for (const fn of Array.from(docListeners.get(evt?.type) || [])) {
        fn(evt);
      }
      return true;
    },
    getElementById(id) {
      return elementsById.get(id) || null;
    },
    createElement(tag) {
      const el = makeSimpleEl(tag);
      const origSet = Object.getOwnPropertyDescriptor(el, 'id');
      let curId = '';
      Object.defineProperty(el, 'id', {
        get: () => curId,
        set: (v) => {
          if (curId) elementsById.delete(curId);
          curId = String(v);
          if (curId) elementsById.set(curId, el);
        }
      });
      void origSet;
      return el;
    },
    querySelector(sel) {
      if (typeof querySelectorOverride === 'function') {
        const custom = querySelectorOverride(sel);
        if (custom !== undefined) return custom;
      }
      if (sel === '.top-bar-actions .right-section') return topBarRight;
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };

  const env = createExtensionSandbox({
    scripts: [
      'src/shared/utils.js',
      'src/shared/settings.js',
      'src/content/model-matcher.js',
      'src/content/model-pills.js'
    ],
    chromeOptions: { localStorage },
    document: doc,
    location: locationObj
  });
  t.after(() => env.cleanup());

  const modeHost = makeSimpleEl('bard-mode-switcher');
  const composerWrapper = makeSimpleEl('div');
  composerWrapper.appendChild(modeHost);
  body.appendChild(composerWrapper);

  let modeBtn = makeSimpleEl('button');
  modeBtn.closest = (sel) => (sel === 'bard-mode-switcher' ? modeHost : null);
  modeHost.appendChild(modeBtn);
  let modeBtnDisabled = false;
  let customButtonLabel = null;
  let customButtonParts = null;

  const modeMenu = makeSimpleEl('gem-menu');
  const proEl = makeSimpleEl('gem-menu-item');
  const flashEl = makeSimpleEl('gem-menu-item');
  let selectedSlug = 'flash';

  const observers = [];

  const stubModelDom = {
    version: 99,
    getOverlayWaitRoot: () => body,
    getComposerWaitRoot: () => body,
    captureEditableFocus: () => (doc.activeElement && (doc.activeElement.isContentEditable || doc.activeElement.tagName === 'TEXTAREA') ? doc.activeElement : null),
    restoreEditableFocus() {},
    findModeSwitcherButton: ({ includeDisabled = false } = {}) => {
      if (!modeBtn) return null;
      if (!includeDisabled && modeBtnDisabled) return null;
      return modeBtn;
    },
    isNativeDialogOpen: () => false,
    getCurrentButtonParts: (btn) => {
      if (!btn) return { fullLabel: '', primary: '', secondary: '' };
      if (customButtonParts) return customButtonParts;
      const fullLabel =
        customButtonLabel !== null ? customButtonLabel : selectedSlug === 'pro' ? 'Pro' : 'Flash';
      return { fullLabel, primary: fullLabel, secondary: '' };
    },
    getCurrentButtonLabel: (btn) => {
      if (!btn) return '';
      if (customButtonParts) return customButtonParts.fullLabel;
      return customButtonLabel !== null ? customButtonLabel : selectedSlug === 'pro' ? 'Pro' : 'Flash';
    },
    findOpenModeMenu: () => null,
    extractModeItems: () => [
      {
        el: flashEl,
        modeId: 'flash',
        label: 'Flash',
        sublabel: '2.5 Flash',
        labelNorm: 'flash',
        subNorm: '2 5 flash',
        shortBase: 'flash',
        displayName: '2.5 Flash (Flash)',
        slug: 'flash',
        selected: selectedSlug === 'flash',
        isLocked: false
      },
      {
        el: proEl,
        modeId: 'pro',
        label: 'Pro',
        sublabel: '2.5 Pro',
        labelNorm: 'pro',
        subNorm: '2 5 pro',
        shortBase: 'pro',
        displayName: '2.5 Pro (Pro)',
        slug: 'pro',
        selected: selectedSlug === 'pro',
        isLocked: false
      }
    ],
    findThinkingTrigger: () => null,
    readThinkingLevelFromTrigger: () => null,
    parseThinkingItem: () => ({}),
    extractThinkingItems: () => [],
    clickMenuItem(el) {
      clickedItems.push(el);
      if (el === proEl) selectedSlug = 'pro';
      if (el === flashEl) selectedSlug = 'flash';
    },
    getControlledThinkingSubmenu: () => null,
    isModeSwitcherMenuItem: () => false,
    openModeMenu: async () => {
      openMenuCalls.push(Date.now());
      return modeMenu;
    },
    closeModeMenu: async () => {},
    openThinkingSubmenu: async () => null,
    createPeriodicPickerGuard: () => ({
      syncDisablePeriodicAttr() {},
      armPeriodicAudioMute() {},
      dismissCompactPeriodicPickerIfOpen: () => false,
      attachObserver() {},
      teardownObserver() {},
      attachListeners() {},
      detachListeners() {}
    })
  };

  env.context.window = env.context;
  env.context.top = env.context;
  env.context.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, new Set());
    winListeners.get(type).add(fn);
  };
  env.context.removeEventListener = (type, fn) => {
    winListeners.get(type)?.delete(fn);
  };
  env.context.dispatchEvent = (evt) => {
    for (const fn of Array.from(winListeners.get(evt?.type) || [])) {
      fn(evt);
    }
    return true;
  };
  env.context.MutationObserver = class {
    constructor(cb) {
      this._cb = cb;
      this._target = null;
      this._connected = false;
      observers.push(this);
    }
    observe(target) {
      this._target = target;
      this._connected = true;
    }
    disconnect() {
      this._connected = false;
      this._target = null;
    }
  };
  env.context.requestAnimationFrame = (cb) => {
    cb();
    return 1;
  };
  env.context.cancelAnimationFrame = () => {};
  env.context.history = {
    state: null,
    replaceState(_state, _title, nextUrl) {
      replacedUrls.push(String(nextUrl));
      const u = new URL(String(nextUrl));
      locationObj.href = u.href;
      locationObj.pathname = u.pathname;
      locationObj.search = u.search;
    },
    pushState() {}
  };
  if (domOverrides && typeof domOverrides === 'object') {
    Object.assign(stubModelDom, domOverrides);
  }
  env.context.GeminiModelDom = stubModelDom;

  env.loadScript('src/content/model-switcher.js');
  t.after(() => env.context.__gemModelSwitcherTeardown?.());

  return {
    env,
    doc,
    body,
    get topBarRight() {
      return topBarRight;
    },
    mountTopBar,
    locationObj,
    replacedUrls,
    clickedItems,
    openMenuCalls,
    proEl,
    flashEl,
    modeHost,
    composerWrapper,
    setSelectedSlug(slug) {
      selectedSlug = slug;
    },
    getSelectedSlug() {
      return selectedSlug;
    },
    setButtonDisabled(val) {
      modeBtnDisabled = Boolean(val);
    },
    setCustomButtonLabel(label) {
      customButtonLabel = label;
      customButtonParts = null;
    },
    setCustomButtonParts(parts) {
      customButtonParts = parts;
    },
    replaceModeButton() {
      if (modeBtn) modeBtn.remove();
      modeBtn = makeSimpleEl('button');
      modeBtn.closest = (sel) => (sel === 'bard-mode-switcher' ? modeHost : null);
      modeHost.appendChild(modeBtn);
      return modeBtn;
    },
    notifyMutationOn(target) {
      for (const obs of [...observers]) {
        if (obs._connected && obs._target === target) {
          obs._cb([]);
        }
      }
    }
  };
}

describe('model-switcher.js & model-pills.js flow', () => {
  it('strips ?model= and ?thinking= from URL while preserving unrelated params and applies target model', async (t) => {
    const { replacedUrls, clickedItems, proEl, locationObj } = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app?keep=1&model=pro&thinking=high',
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: '', showToast: false }
        }
      }
    });

    await new Promise((r) => setTimeout(r, 380));

    assert.equal(replacedUrls.length, 1);
    assert.equal(locationObj.search, '?keep=1');
    assert.equal(clickedItems.length, 1);
    assert.equal(clickedItems[0], proEl);
  });

  it('applies defaultModel on New Chat (/app) but never on existing conversations (/app/xyz)', async (t) => {
    const defaultCfg = {
      customizerSettings: {
        schemaVersion: 13,
        modules: { modelSwitcherEnabled: true },
        modelSwitcher: { defaultModel: 'pro', showToast: false }
      }
    };

    // New chat -> applies default model
    const newChatEnv = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/u/1/app',
      localStorage: defaultCfg
    });
    await new Promise((r) => setTimeout(r, 380));
    assert.equal(newChatEnv.clickedItems.length, 1);
    assert.equal(newChatEnv.clickedItems[0], newChatEnv.proEl);

    // Existing conversation -> must NOT switch models automatically
    const existingConvEnv = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/u/1/app/conv987654',
      localStorage: defaultCfg
    });
    await new Promise((r) => setTimeout(r, 380));
    assert.equal(existingConvEnv.openMenuCalls.length, 0);
    assert.equal(existingConvEnv.clickedItems.length, 0);
  });

  it('skips defaultModel auto-apply when the user has already started typing in the prompt box', async (t) => {
    const typedComposer = makeSimpleEl('div');
    typedComposer.isContentEditable = true;
    typedComposer.innerText = 'Already typing my prompt...';

    const { openMenuCalls, clickedItems } = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app',
      activeElement: typedComposer,
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: 'pro', showToast: false }
        }
      }
    });

    await new Promise((r) => setTimeout(r, 380));
    assert.equal(openMenuCalls.length, 0);
    assert.equal(clickedItems.length, 0);
  });

  it('docks Quick Switcher Pills inside .top-bar-actions .right-section without flashing in body during late hydration', async (t) => {
    const pillsCfg = {
      customizerSettings: {
        schemaVersion: 13,
        modules: { modelSwitcherEnabled: true },
        modelSwitcher: {
          quickPillsEnabled: true,
          quickPills: [
            { id: 'p1', label: 'Flash', model: 'flash', thinkingLevel: '', color: '#3b82f6' },
            { id: 'p2', label: 'Pro', model: 'pro', thinkingLevel: '', color: '#10b981' }
          ]
        }
      }
    };

    // 1. With .top-bar-actions .right-section already present -> docks immediately inside top bar
    const docked = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app',
      localStorage: pillsCfg,
      hasTopBar: true
    });
    await new Promise((r) => setTimeout(r, 50));
    const barDocked = docked.doc.getElementById('gem-quick-model-pills');
    assert.ok(barDocked);
    assert.equal(barDocked.parentElement, docked.topBarRight);
    assert.equal(barDocked.classList.contains('is-topbar-docked'), true);
    assert.equal(barDocked.children.length, 2);

    // 2. Late Angular hydration: .top-bar-actions absent at boot -> must NOT flash in document.body,
    //    then docks cleanly as soon as .top-bar-actions mounts!
    const delayed = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app',
      localStorage: pillsCfg,
      hasTopBar: false
    });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(
      delayed.doc.getElementById('gem-quick-model-pills'),
      null,
      'Pills must wait for .top-bar-actions instead of flashing in document.body'
    );
    const lateTopBar = delayed.mountTopBar();
    await new Promise((r) => setTimeout(r, 140));
    const barDelayed = delayed.doc.getElementById('gem-quick-model-pills');
    assert.ok(barDelayed, 'Pills should mount once .top-bar-actions appears');
    assert.equal(barDelayed.parentElement, lateTopBar);
    assert.equal(barDelayed.classList.contains('is-topbar-docked'), true);

    // 3. True missing .top-bar-actions -> falls back to body only after topBarWaitTimeoutMs expires
    const fallbackCtrl = delayed.env.context.GeminiModelPills.createQuickPillsController({
      matcher: delayed.env.context.GeminiModelMatcher,
      modelDom: delayed.env.context.GeminiModelDom,
      waitForCondition: delayed.env.context.GeminiCustomizerUtils.waitForCondition,
      isTornDown: () => false,
      isOperationRunning: () => false,
      isChatRoutePathname: () => true,
      getSwitcherSettings: () => ({
        enabled: true,
        quickPillsEnabled: true,
        quickPills: pillsCfg.customizerSettings.modelSwitcher.quickPills
      }),
      getCachedCatalog: () => null,
      getActiveModelInfo: () => ({}),
      applyTargetModel: async () => ({ ok: true }),
      topBarWaitTimeoutMs: 100
    });
    // Temporarily remove existing bar and simulate missing top-bar
    barDelayed.remove();
    const origQs = delayed.doc.querySelector;
    delayed.doc.querySelector = () => null;
    try {
      fallbackCtrl.render();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(delayed.body.children.includes(barDelayed), false);
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(barDelayed.parentElement, delayed.body);
      assert.equal(barDelayed.classList.contains('is-topbar-docked'), false);
    } finally {
      fallbackCtrl.teardown();
      delayed.doc.querySelector = origQs;
    }

    // 4. On /usage route -> pills must not render
    const onUsage = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/u/0/usage',
      localStorage: pillsCfg,
      hasTopBar: true
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(onUsage.doc.getElementById('gem-quick-model-pills'), null);
  });

  it('applies defaultModel on root /u/0/ pathname and ignores non-menu CDK popovers/tooltips', async (t) => {
    const fakeTooltipPopover = makeSimpleEl('div');
    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/u/0/',
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: 'pro', showToast: false }
        }
      },
      querySelectorOverride: (sel) => {
        // Only match legacy broad popover selector, NOT role="menu"
        if (sel === '.cdk-overlay-popover[data-visible="true"]') return fakeTooltipPopover;
        return undefined;
      }
    });

    await new Promise((r) => setTimeout(r, 380));
    assert.equal(env.clickedItems.length, 1);
    assert.equal(env.clickedItems[0], env.proEl);
    assert.equal(env.getSelectedSlug(), 'pro');
  });

  it('recovers once if Gemini asynchronously resets New Chat model back to Flash after initial apply', async (t) => {
    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app',
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: 'pro', showToast: false }
        }
      }
    });

    // Wait for initial apply to switch Flash -> Pro
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(env.getSelectedSlug(), 'pro');
    assert.equal(env.openMenuCalls.length, 1);

    // Simulate Gemini finishing New Chat hydration late and resetting picker back to Flash
    env.setSelectedSlug('flash');

    // Wait for the +750ms post-hydration verifier to detect mismatch and re-apply once
    await new Promise((r) => setTimeout(r, 900));
    assert.equal(env.getSelectedSlug(), 'pro');
    assert.equal(env.openMenuCalls.length, 2);
  });

  it('tracks pills accurately when button label includes a thinking level or button is temporarily disabled', async (t) => {
    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app/conv123',
      localStorage: {
        discoveredGeminiModels: {
          updatedAt: Date.now(),
          accountIndex: '0',
          currentButtonLabel: 'Pro High',
          models: [
            { modeId: 'pro', label: 'Pro', sublabel: '2.5 Pro', displayName: '2.5 Pro (Pro)', slug: 'pro', selected: true },
            { modeId: 'flash', label: 'Flash', sublabel: '2.5 Flash', displayName: '2.5 Flash (Flash)', slug: 'flash', selected: false }
          ],
          thinkingLevels: [
            { label: 'Low', slug: 'low', canonical: 'low', selected: false },
            { label: 'High', slug: 'high', canonical: 'high', selected: true }
          ]
        },
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: {
            quickPillsEnabled: true,
            quickPills: [
              { id: 'p-pro-low', label: 'Pro Low', model: 'pro', thinkingLevel: 'low', color: '#3b82f6' },
              { id: 'p-pro-high', label: 'Pro High', model: 'pro', thinkingLevel: 'high', color: '#8b5cf6' },
              { id: 'p-flash', label: 'Flash', model: 'flash', thinkingLevel: '', color: '#10b981' }
            ]
          }
        }
      }
    });

    env.setSelectedSlug('pro');
    env.setCustomButtonParts({ fullLabel: '2.5 Pro High', primary: '2.5 Pro', secondary: 'High' });
    env.notifyMutationOn(env.modeHost);
    await new Promise((r) => setTimeout(r, 130));

    const getActiveIds = () => {
      const bar = env.doc.getElementById('gem-quick-model-pills');
      return bar
        .querySelectorAll('.gem-quick-pill')
        .filter((b) => b.classList.contains('is-active'))
        .map((b) => b.getAttribute('data-pill-id'));
    };

    assert.deepEqual(getActiveIds(), ['p-pro-high']);

    // Gemini changes thinking level on button to Low while button is temporarily disabled (e.g. streaming)
    env.setButtonDisabled(true);
    env.setCustomButtonParts({ fullLabel: '2.5 Pro Low', primary: '2.5 Pro', secondary: 'Low' });
    env.notifyMutationOn(env.modeHost);
    await new Promise((r) => setTimeout(r, 130));
    assert.deepEqual(getActiveIds(), ['p-pro-low']);

    // Angular replaces the <button> inside <bard-mode-switcher> and switches to Flash
    env.setButtonDisabled(false);
    env.setSelectedSlug('flash');
    env.setCustomButtonLabel('Flash');
    env.replaceModeButton();
    env.notifyMutationOn(env.modeHost);
    await new Promise((r) => setTimeout(r, 130));
    assert.deepEqual(getActiveIds(), ['p-flash']);
  });

  it('cancels New Chat defaultVerifyTimer when the user switches via a Quick Pill', async (t) => {
    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app',
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: {
            defaultModel: 'pro',
            showToast: false,
            quickPillsEnabled: true,
            quickPills: [
              { id: 'p-flash', label: 'Flash', model: 'flash', thinkingLevel: '', color: '#3b82f6' },
              { id: 'p-pro', label: 'Pro', model: 'pro', thinkingLevel: '', color: '#10b981' }
            ]
          }
        }
      }
    });

    // Wait for New Chat default apply (Flash -> Pro) which arms +750ms verifier
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(env.getSelectedSlug(), 'pro');

    // Immediately click the Flash quick pill BEFORE the +750ms verifier fires
    const bar = env.doc.getElementById('gem-quick-model-pills');
    const flashPillBtn = bar
      .querySelectorAll('.gem-quick-pill')
      .find((b) => b.getAttribute('data-pill-id') === 'p-flash');
    flashPillBtn.click();

    await new Promise((r) => setTimeout(r, 950));
    assert.equal(
      env.getSelectedSlug(),
      'flash',
      'Quick pill click must cancel defaultVerifyTimer instead of being reverted back to defaultModel'
    );
    assert.equal(flashPillBtn.classList.contains('is-active'), true);
  });

  it('does not bleed stale thinking level from Pro High onto Flash when switching models', async (t) => {
    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app/conv456',
      localStorage: {
        discoveredGeminiModels: {
          updatedAt: Date.now(),
          accountIndex: '0',
          currentButtonLabel: 'Pro',
          models: [
            { modeId: 'pro', label: 'Pro', sublabel: '2.5 Pro', displayName: '2.5 Pro (Pro)', slug: 'pro', selected: true },
            { modeId: 'flash', label: 'Flash', sublabel: '2.5 Flash', displayName: '2.5 Flash (Flash)', slug: 'flash', selected: false }
          ],
          thinkingLevels: [
            { label: 'High', slug: 'high', canonical: 'high', selected: true }
          ]
        },
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: {
            quickPillsEnabled: true,
            quickPills: [
              { id: 'p-pro-high', label: 'Pro High', model: 'pro', thinkingLevel: 'high', color: '#8b5cf6' },
              { id: 'p-flash-high', label: 'Flash High', model: 'flash', thinkingLevel: 'high', color: '#f59e0b' },
              { id: 'p-flash', label: 'Flash', model: 'flash', thinkingLevel: '', color: '#10b981' }
            ]
          }
        }
      }
    });

    env.setSelectedSlug('flash');
    await new Promise((r) => setTimeout(r, 80));

    const activeInfo = env.env.context.GeminiModelSwitcher.getActiveModelInfo();
    assert.equal(activeInfo.modelSlug, 'flash');
    assert.equal(activeInfo.levelSlug, '', 'Flash must not inherit Pro High thinking level from catalog');

    const bar = env.doc.getElementById('gem-quick-model-pills');
    const activeIds = bar
      .querySelectorAll('.gem-quick-pill')
      .filter((b) => b.classList.contains('is-active'))
      .map((b) => b.getAttribute('data-pill-id'));
    assert.deepEqual(activeIds, ['p-flash']);
  });

  it('never bleeds stale levelByModel onto another conversation and probes real submenu thinking level for pills', async (t) => {
    let currentRealLevel = 'low';
    const triggerEl = makeSimpleEl('gem-menu-item');
    const submenuEl = makeSimpleEl('gem-menu');
    const hydrogenEl = makeSimpleEl('gem-menu-item');
    const neonEl = makeSimpleEl('gem-menu-item');

    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app/conv_neon_low',
      localStorage: {
        discoveredGeminiModels: {
          updatedAt: Date.now(),
          accountIndex: '0',
          currentButtonLabel: 'Neon',
          models: [
            { modeId: '8c46e95b1a07cecc', label: 'Auto', sublabel: "S'adapte à vos besoins", slug: 'auto', selected: false },
            { modeId: '56fdd199312815e2', label: 'Aide au quotidien', sublabel: '4 Hydrogen', slug: 'hydrogen', selected: false },
            { modeId: 'e6fa609c3fa255c0', label: 'Analyse plus approfondie', sublabel: '4 Neon', slug: 'neon', selected: true }
          ],
          thinkingLevels: [
            { label: 'Bas', slug: 'low', canonical: 'low', selected: false },
            { label: 'Élevé', slug: 'high', canonical: 'high', selected: true }
          ],
          // Stale global levelByModel from a previous conversation where Neon was High!
          levelByModel: {
            e6fa609c3fa255c0: { slug: 'high', canonical: 'high', label: 'Élevé' }
          }
        },
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: {
            quickPillsEnabled: true,
            quickPills: [
              { id: 'p-h-low', label: 'H Low', model: '56fdd199312815e2', thinkingLevel: 'low', color: '#06b6d4' },
              { id: 'p-h-high', label: 'H High', model: '56fdd199312815e2', thinkingLevel: 'high', color: '#f59e0b' },
              { id: 'p-ne-high', label: 'Ne High', model: 'e6fa609c3fa255c0', thinkingLevel: 'high', color: '#ef4444' }
            ]
          }
        }
      },
      domOverrides: {
        extractModeItems: () => [
          {
            el: hydrogenEl,
            modeId: '56fdd199312815e2',
            label: 'Aide au quotidien',
            sublabel: '4 Hydrogen',
            labelNorm: 'aide au quotidien',
            subNorm: '4 hydrogen',
            shortBase: 'hydrogen',
            displayName: '4 Hydrogen (Aide au quotidien)',
            slug: 'hydrogen',
            selected: false,
            isLocked: false
          },
          {
            el: neonEl,
            modeId: 'e6fa609c3fa255c0',
            label: 'Analyse plus approfondie',
            sublabel: '4 Neon',
            labelNorm: 'analyse plus approfondie',
            subNorm: '4 neon',
            shortBase: 'neon',
            displayName: '4 Neon (Analyse plus approfondie)',
            slug: 'neon',
            selected: true,
            isLocked: false
          }
        ],
        findThinkingTrigger: () => triggerEl,
        readThinkingLevelFromTrigger: () => null,
        openThinkingSubmenu: async () => submenuEl,
        extractThinkingItems: () => [
          { label: 'Bas', labelNorm: 'bas', slug: 'low', canonical: 'low', selected: currentRealLevel === 'low' },
          { label: 'Élevé', labelNorm: 'eleve', slug: 'high', canonical: 'high', selected: currentRealLevel === 'high' }
        ]
      }
    });

    env.setCustomButtonLabel('Neon');

    const getActiveIds = () => {
      const bar = env.doc.getElementById('gem-quick-model-pills');
      return bar
        .querySelectorAll('.gem-quick-pill')
        .filter((b) => b.classList.contains('is-active'))
        .map((b) => b.getAttribute('data-pill-id'));
    };

    // Immediately after mount (before probe finishes): stale levelByModel MUST NOT falsely activate Ne High!
    await new Promise((r) => setTimeout(r, 80));
    assert.deepEqual(getActiveIds(), [], 'Ne High must NOT falsely light up from stale levelByModel');

    // Wait for boot (300ms) + silent thinking-level probe (380ms) -> reads real "Bas" (low) -> Ne High remains inactive
    await new Promise((r) => setTimeout(r, 750));
    assert.equal(env.env.context.GeminiModelSwitcher.getActiveModelInfo().levelSlug, 'low');
    assert.deepEqual(getActiveIds(), []);

    // Switch route to another conversation where Neon is actually High -> probe detects High -> Ne High lights up!
    currentRealLevel = 'high';
    env.locationObj.pathname = '/app/conv_neon_high';
    env.locationObj.href = 'https://gemini.google.com/app/conv_neon_high';
    env.notifyMutationOn(env.modeHost);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(env.env.context.GeminiModelSwitcher.getActiveModelInfo().levelSlug, 'high');
    assert.deepEqual(getActiveIds(), ['p-ne-high'], 'Ne High must light up once real High level is probed');
  });

  it('retries New Chat default apply when thinking level was not yet applied on first attempt', async (t) => {
    const triggerEl = makeSimpleEl('gem-menu-item');
    const submenuEl = makeSimpleEl('gem-menu');
    const highEl = makeSimpleEl('gem-menu-item');
    const proMenuEl = makeSimpleEl('gem-menu-item');
    const flashMenuEl = makeSimpleEl('gem-menu-item');
    const modeMenuEl = makeSimpleEl('gem-menu');
    let openCount = 0;
    let selectedModel = 'flash';
    let selectedLevel = 'low';

    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app',
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: 'pro', defaultThinkingLevel: 'high', showToast: false }
        }
      },
      domOverrides: {
        getCurrentButtonParts: (btn) => {
          const fullLabel = btn ? (selectedModel === 'pro' ? 'Pro' : 'Flash') : '';
          return { fullLabel, primary: fullLabel, secondary: '' };
        },
        getCurrentButtonLabel: (btn) => (btn ? (selectedModel === 'pro' ? 'Pro' : 'Flash') : ''),
        openModeMenu: async () => {
          openCount++;
          return modeMenuEl;
        },
        extractModeItems: () => [
          {
            el: flashMenuEl,
            modeId: 'flash',
            label: 'Flash',
            sublabel: '2.5 Flash',
            labelNorm: 'flash',
            subNorm: '2 5 flash',
            shortBase: 'flash',
            displayName: '2.5 Flash (Flash)',
            slug: 'flash',
            selected: selectedModel === 'flash',
            isLocked: false
          },
          {
            el: proMenuEl,
            modeId: 'pro',
            label: 'Pro',
            sublabel: '2.5 Pro',
            labelNorm: 'pro',
            subNorm: '2 5 pro',
            shortBase: 'pro',
            displayName: '2.5 Pro (Pro)',
            slug: 'pro',
            selected: selectedModel === 'pro',
            isLocked: false
          }
        ],
        // First attempt: thinking trigger is missing right after model switch (simulates slow Angular hydration)
        findThinkingTrigger: () => (openCount >= 3 ? triggerEl : null),
        openThinkingSubmenu: async () => submenuEl,
        extractThinkingItems: () => [
          { el: makeSimpleEl('gem-menu-item'), label: 'Bas', labelNorm: 'bas', slug: 'low', canonical: 'low', selected: selectedLevel === 'low' },
          { el: highEl, label: 'Élevé', labelNorm: 'eleve', slug: 'high', canonical: 'high', selected: selectedLevel === 'high' }
        ],
        clickMenuItem: (el) => {
          if (el === proMenuEl) selectedModel = 'pro';
          if (el === flashMenuEl) selectedModel = 'flash';
          if (el === highEl) selectedLevel = 'high';
        }
      }
    });

    // Wait for initial apply (~300ms + 800ms trigger wait) + retry (~650ms)
    await new Promise((r) => setTimeout(r, 2200));
    assert.equal(selectedModel, 'pro');
    assert.equal(selectedLevel, 'high', 'Verifier must retry when thinking level was not applied on first attempt');
    void env;
  });

  it('defers New Chat defaultModel in background tabs (document.hidden) and applies as soon as tab becomes visible', async (t) => {
    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/u/0/app',
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: 'pro', showToast: false }
        }
      }
    });

    // Simulate opening New Chat in a background tab (e.g. middle-click / Ctrl+click)
    env.doc.hidden = true;
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(env.openMenuCalls.length, 0, 'Must not try to open menus while tab is hidden');
    assert.equal(env.getSelectedSlug(), 'flash');

    // User switches to the tab -> visibilitychange triggers deferred default apply
    env.doc.hidden = false;
    env.doc.dispatchEvent({ type: 'visibilitychange' });
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(env.getSelectedSlug(), 'pro', 'Must apply defaultModel once background tab becomes visible');
    assert.equal(env.openMenuCalls.length, 1);
  });

  it('recovers when the first model menu click silently fails to switch the picker button', async (t) => {
    let clickAttempts = 0;
    let realSelected = 'flash';
    const proMenuEl = makeSimpleEl('gem-menu-item');
    const flashMenuEl = makeSimpleEl('gem-menu-item');
    const modeMenuEl = makeSimpleEl('gem-menu');

    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app',
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: 'pro', showToast: false }
        }
      },
      domOverrides: {
        getCurrentButtonParts: (btn) => {
          const fullLabel = btn ? (realSelected === 'pro' ? 'Pro' : 'Flash') : '';
          return { fullLabel, primary: fullLabel, secondary: '' };
        },
        getCurrentButtonLabel: (btn) => (btn ? (realSelected === 'pro' ? 'Pro' : 'Flash') : ''),
        openModeMenu: async () => modeMenuEl,
        extractModeItems: () => [
          {
            el: flashMenuEl,
            modeId: 'flash',
            label: 'Flash',
            sublabel: '2.5 Flash',
            labelNorm: 'flash',
            subNorm: '2 5 flash',
            shortBase: 'flash',
            displayName: '2.5 Flash (Flash)',
            slug: 'flash',
            selected: realSelected === 'flash',
            isLocked: false
          },
          {
            el: proMenuEl,
            modeId: 'pro',
            label: 'Pro',
            sublabel: '2.5 Pro',
            labelNorm: 'pro',
            subNorm: '2 5 pro',
            shortBase: 'pro',
            displayName: '2.5 Pro (Pro)',
            slug: 'pro',
            selected: realSelected === 'pro',
            isLocked: false
          }
        ],
        clickMenuItem: (el) => {
          clickAttempts++;
          // First click is swallowed by unhydrated Angular -> button stays on Flash; second click succeeds
          if (clickAttempts >= 2 && el === proMenuEl) {
            realSelected = 'pro';
          }
        }
      }
    });

    // Boot (300ms) + after-close wait (320ms) + modelApplied check (180ms) + retry delay (550ms)
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal(clickAttempts, 2, 'Must detect failed first click and retry once');
    assert.equal(realSelected, 'pro', 'Second attempt must switch model to Pro');
    void env;
  });

  it('ignores hidden CDK menus and zero-width spaces in empty composer, and applies defaultModel on gem-spa-url-change', async (t) => {
    const emptyQuillWithZwsp = makeSimpleEl('div');
    emptyQuillWithZwsp.isContentEditable = true;
    emptyQuillWithZwsp.innerText = '\u200B';

    const hiddenMenu = makeSimpleEl('div');
    hiddenMenu.style.display = 'none';
    hiddenMenu.setAttribute('data-visible', 'false');

    const env = createSwitcherFlowEnv(t, {
      href: 'https://gemini.google.com/app/conv_existing',
      activeElement: emptyQuillWithZwsp,
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { modelSwitcherEnabled: true },
          modelSwitcher: { defaultModel: 'pro', showToast: false }
        }
      },
      querySelectorOverride: (sel) => {
        if (sel.includes('[role="menu"]')) return hiddenMenu;
        return undefined;
      }
    });

    // Boot on existing conversation -> must NOT switch
    await new Promise((r) => setTimeout(r, 380));
    assert.equal(env.getSelectedSlug(), 'flash');
    assert.equal(env.openMenuCalls.length, 0);

    // SPA navigation to New Chat via main-world history bridge (gem-spa-url-change)
    env.locationObj.pathname = '/app';
    env.locationObj.href = 'https://gemini.google.com/app';
    env.env.context.dispatchEvent({ type: 'gem-spa-url-change' });

    await new Promise((r) => setTimeout(r, 420));
    assert.equal(env.getSelectedSlug(), 'pro', 'Must switch to Pro on SPA New Chat navigation');

    // Simulate late Gemini reset mutating bard-mode-switcher back to Flash -> reactive guard recovers immediately
    env.setSelectedSlug('flash');
    env.notifyMutationOn(env.modeHost);
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(env.getSelectedSlug(), 'pro', 'Reactive MutationObserver guard must recover from late Gemini reset');
  });
});
