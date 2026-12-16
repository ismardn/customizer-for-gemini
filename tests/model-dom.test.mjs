import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function createMockElement(tagName, attrs = {}) {
  const listeners = new Map();
  const dispatched = [];
  const attributes = new Map(Object.entries(attrs));
  let popoverOpen = false;
  let blurred = false;
  let focused = false;
  let clickCount = 0;
  let children = [];
  let parentElement = null;

  const el = {
    tagName: tagName.toUpperCase(),
    dispatched,
    get clickCount() {
      return clickCount;
    },
    get blurred() {
      return blurred;
    },
    get focused() {
      return focused;
    },
    get popoverOpen() {
      return popoverOpen;
    },
    set popoverOpen(val) {
      popoverOpen = Boolean(val);
    },
    get parentElement() {
      return parentElement;
    },
    set parentElement(p) {
      parentElement = p;
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    setAttribute(name, val) {
      attributes.set(name, String(val));
    },
    hasAttribute(name) {
      return attributes.has(name);
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      dispatched.push({ type: evt.type, bubbles: Boolean(evt.bubbles), key: evt.key || null });
      const fns = listeners.get(evt.type) || [];
      for (const fn of fns) fn(evt);
      return true;
    },
    click() {
      clickCount++;
      this.dispatchEvent({ type: 'click', bubbles: true });
    },
    focus() {
      focused = true;
    },
    blur() {
      blurred = true;
    },
    matches(selector) {
      if (selector === ':popover-open') return popoverOpen;
      return false;
    },
    hidePopover() {
      popoverOpen = false;
    },
    closest() {
      return null;
    },
    querySelector(selector) {
      for (const ch of children) {
        if (ch._matchesSelector?.(selector)) return ch;
        const nested = ch.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    },
    querySelectorAll() {
      return [];
    },
    appendChild(child) {
      child.parentElement = el;
      children.push(child);
      return child;
    },
    _setMatcher(fn) {
      el._matchesSelector = fn;
    }
  };
  return el;
}

function createModelDomEnv(t, { docOverrides = {} } = {}) {
  const elementsById = new Map();
  const body = createMockElement('body');
  const doc = {
    body,
    activeElement: null,
    getElementById: (id) => elementsById.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    dispatchEvent: () => true,
    ...docOverrides
  };

  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.key = init.key || null;
      this.code = init.code || null;
      this.button = init.button ?? 0;
    }
  }

  const env = createExtensionSandbox({
    scripts: ['src/shared/utils.js', 'src/content/model-matcher.js'],
    document: doc
  });
  t.after(() => env.cleanup());

  env.context.window = env.context;
  env.context.PointerEvent = FakeEvent;
  env.context.MouseEvent = FakeEvent;
  env.context.KeyboardEvent = FakeEvent;
  env.context.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  env.loadScript('src/content/model-dom.js');

  return {
    dom: env.context.GeminiModelDom,
    doc,
    elementsById
  };
}

describe('model-dom.js', () => {
  test('openThinkingSubmenu prefers click first without dispatching synthetic hover events', async (t) => {
    const { dom, elementsById } = createModelDomEnv(t);

    const submenu = createMockElement('gem-menu', { 'data-visible': 'false' });
    const radio = createMockElement('gem-menu-item', { role: 'menuitemradio' });
    radio._setMatcher((sel) => sel.includes('menuitemradio'));
    submenu.appendChild(radio);
    elementsById.set('thinking-sub', submenu);

    const trigger = createMockElement('gem-menu-item', {
      value: 'thinking_level',
      'aria-controls': 'thinking-sub',
      'aria-expanded': 'false'
    });
    const inner = createMockElement('gem-menu-item-content');
    inner._setMatcher((sel) => sel === 'gem-menu-item-content');
    inner.addEventListener('click', () => {
      submenu.setAttribute('data-visible', 'true');
      trigger.setAttribute('aria-expanded', 'true');
    });
    trigger.appendChild(inner);

    const modeMenu = createMockElement('gem-menu', { 'data-visible': 'true' });

    const opened = await dom.openThinkingSubmenu(trigger, modeMenu);
    assert.equal(opened, submenu);
    assert.equal(inner.clickCount, 1);

    const hoverEvents = [...trigger.dispatched, ...inner.dispatched].filter((e) =>
      ['pointerenter', 'pointerover', 'mouseenter', 'mouseover'].includes(e.type)
    );
    assert.equal(hoverEvents.length, 0);
  });

  test('openThinkingSubmenu falls back to spec-compliant hover when click does not open submenu', async (t) => {
    const { dom, elementsById } = createModelDomEnv(t);

    const submenu = createMockElement('gem-menu', { 'data-visible': 'false' });
    const radio = createMockElement('gem-menu-item', { role: 'menuitemradio' });
    radio._setMatcher((sel) => sel.includes('menuitemradio'));
    submenu.appendChild(radio);
    elementsById.set('thinking-sub', submenu);

    const trigger = createMockElement('gem-menu-item', {
      value: 'thinking_level',
      'aria-controls': 'thinking-sub',
      'aria-expanded': 'false'
    });
    const inner = createMockElement('gem-menu-item-content');
    inner._setMatcher((sel) => sel === 'gem-menu-item-content');
    trigger.addEventListener('pointerenter', () => {
      submenu.setAttribute('data-visible', 'true');
      trigger.setAttribute('aria-expanded', 'true');
    });
    trigger.appendChild(inner);

    const modeMenu = createMockElement('gem-menu', { 'data-visible': 'true' });

    const opened = await dom.openThinkingSubmenu(trigger, modeMenu);
    assert.equal(opened, submenu);

    const enterEvt = trigger.dispatched.find((e) => e.type === 'pointerenter');
    const overEvt = trigger.dispatched.find((e) => e.type === 'pointerover');
    assert.equal(enterEvt.bubbles, false, 'pointerenter must not bubble');
    assert.equal(overEvt.bubbles, true, 'pointerover should bubble');
  });

  test('closeModeMenu clears hover state, closes lingering thinking submenu popover, and blurs stranded focus', async (t) => {
    const { dom, doc, elementsById } = createModelDomEnv(t);

    const modeMenu = createMockElement('gem-menu', { 'data-visible': 'false' });
    elementsById.set('mode-menu', modeMenu);

    const submenu = createMockElement('gem-menu', { 'data-visible': 'true' });
    submenu.popoverOpen = true;
    const radio = createMockElement('gem-menu-item', { role: 'menuitemradio' });
    radio._setMatcher((sel) => sel.includes('menuitemradio'));
    submenu.appendChild(radio);
    submenu.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape') {
        submenu.setAttribute('data-visible', 'false');
        trigger.setAttribute('aria-expanded', 'false');
      }
    });
    elementsById.set('thinking-sub', submenu);

    const trigger = createMockElement('gem-menu-item', {
      value: 'thinking_level',
      'aria-controls': 'thinking-sub',
      'aria-expanded': 'true'
    });
    trigger.closest = (sel) => (sel.includes('gem-menu') ? trigger : null);
    const inner = createMockElement('gem-menu-item-content');
    inner._setMatcher((sel) => sel === 'gem-menu-item-content');
    trigger.appendChild(inner);

    const modeBtn = createMockElement('button', {
      'aria-controls': 'mode-menu',
      'aria-expanded': 'false'
    });

    // Simulate focus stranded on thinking trigger inside the switcher
    doc.activeElement = trigger;

    await dom.closeModeMenu(modeBtn, { thinkingTrigger: trigger, modeMenu, submenu });

    // Submenu was closed via Escape even though parent modeMenu was already closed
    assert.equal(submenu.getAttribute('data-visible'), 'false');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    assert.equal(submenu.popoverOpen, false, 'lingering top-layer popover should be hidden');
    assert.equal(trigger.blurred, true, 'stranded focus inside switcher should be blurred');

    // Spec-compliant leave/out events were dispatched on trigger & inner
    const leaveTypes = trigger.dispatched.map((e) => e.type);
    assert.ok(leaveTypes.includes('pointerout'));
    assert.ok(leaveTypes.includes('pointerleave'));
    assert.equal(
      trigger.dispatched.find((e) => e.type === 'pointerleave').bubbles,
      false
    );
  });

  test('closeModeMenu blurs React Islands bard-mode-menu-button without bard-mode-switcher ancestor and clears hover tooltip state', async (t) => {
    const { dom, doc } = createModelDomEnv(t);

    const modeBtn = createMockElement('button', {
      'data-test-id': 'bard-mode-menu-button',
      'aria-expanded': 'false'
    });
    // React Islands mode button lives under [data-chat-composer-dock], NOT <bard-mode-switcher>
    modeBtn.closest = (sel) =>
      sel.includes('bard-mode-menu-button') ? modeBtn : null;

    doc.activeElement = modeBtn;

    await dom.closeModeMenu(modeBtn);

    assert.equal(modeBtn.blurred, true, 'React Islands mode button should be blurred so focus tooltip closes');
    const leaveTypes = modeBtn.dispatched.map((e) => e.type);
    assert.ok(leaveTypes.includes('pointerleave'));
    assert.ok(leaveTypes.includes('mouseleave'));
  });

  test('findModeSwitcherButton respects includeDisabled option for read-only tracking', (t) => {
    const disabledBtn = createMockElement('button', {
      'data-test-id': 'bard-mode-menu-button',
      'aria-disabled': 'true'
    });
    disabledBtn.disabled = true;

    const { dom } = createModelDomEnv(t, {
      docOverrides: {
        querySelector: (sel) => (sel.includes('bard-mode-menu-button') ? disabledBtn : null)
      }
    });

    assert.equal(dom.findModeSwitcherButton(), null);
    assert.equal(dom.findModeSwitcherButton({ includeDisabled: false }), null);
    assert.equal(dom.findModeSwitcherButton({ includeDisabled: true }), disabledBtn);
  });

  test('extractModeIdFromButton decodes exact modeId from Gemini jslog BardVeMetadataKey', (t) => {
    const { dom } = createModelDomEnv(t);
    const btnWithJslog = createMockElement('button', {
      jslog:
        '206752;track:generic_click,impression;BardVeMetadataKey:W251bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsbnVsbCxudWxsLG51bGwsWyJlNmZhNjA5YzNmYTI1NWMwIl1d;mutable:true'
    });
    assert.equal(dom.extractModeIdFromButton(btnWithJslog), 'e6fa609c3fa255c0');

    const btnNoJslog = createMockElement('button', {});
    assert.equal(dom.extractModeIdFromButton(btnNoJslog), '');

    const btnBadJslog = createMockElement('button', { jslog: 'BardVeMetadataKey:!!!invalid!!!' });
    assert.equal(dom.extractModeIdFromButton(btnBadJslog), '');
  });
});
