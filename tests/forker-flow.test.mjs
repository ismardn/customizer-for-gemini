import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function makeNode(tag = 'div', id = '', attrsInit = {}, text = '') {
  const classes = new Set();
  const attrs = new Map();
  const styleProps = new Map();
  const children = [];
  const listeners = new Map();

  for (const [k, v] of Object.entries(attrsInit)) {
    if (k === 'class') {
      String(v || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classes.add(c));
    } else {
      attrs.set(k, String(v));
    }
  }

  let ownText = text;
  let rawHtml = '';
  const styleProxy = new Proxy(
    {
      setProperty: (k, v) => styleProps.set(k, String(v)),
      removeProperty: (k) => styleProps.delete(k),
      getPropertyValue: (k) => styleProps.get(k) || ''
    },
    {
      get: (target, prop) => (prop in target ? target[prop] : styleProps.get(String(prop)) || ''),
      set: (_target, prop, value) => {
        styleProps.set(String(prop), String(value));
        return true;
      }
    }
  );

  function parseSimpleSelector(sel) {
    let remaining = sel.trim();
    if (!remaining) return false;
    let matchedAnything = false;

    const tagMatch = remaining.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
      remaining = remaining.slice(tagMatch[1].length);
      matchedAnything = true;
    }

    while (remaining.length > 0) {
      if (remaining.startsWith('#')) {
        const m = remaining.match(/^#([a-zA-Z0-9_-]+)/);
        if (!m || el.id !== m[1]) return false;
        remaining = remaining.slice(m[0].length);
        matchedAnything = true;
      } else if (remaining.startsWith('.')) {
        const m = remaining.match(/^\.([a-zA-Z0-9_-]+)/);
        if (!m || !classes.has(m[1])) return false;
        remaining = remaining.slice(m[0].length);
        matchedAnything = true;
      } else if (remaining.startsWith('[')) {
        const m = remaining.match(/^\[([a-zA-Z0-9_-]+)(?:([\^*$|~]?=)"([^"]*)"(?:\s+i)?)?\]/);
        if (!m) return false;
        const actual = el.getAttribute(m[1]);
        const op = m[2];
        const expected = m[3];
        const ci = /\s+i\]$/.test(m[0]);
        if (op === '=') {
          if (actual === null) return false;
          if ((ci ? actual.toLowerCase() : actual) !== (ci ? expected.toLowerCase() : expected)) {
            return false;
          }
        } else if (op === '*=') {
          if (actual === null) return false;
          if (
            !(ci ? actual.toLowerCase() : actual).includes(ci ? expected.toLowerCase() : expected)
          ) {
            return false;
          }
        } else if (actual === null) {
          return false;
        }
        remaining = remaining.slice(m[0].length);
        matchedAnything = true;
      } else {
        return false;
      }
    }
    return matchedAnything;
  }

  function matchesSelector(sel) {
    return String(sel)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((branch) => {
        const tokens = branch.split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return false;
        if (!parseSimpleSelector(tokens[tokens.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i--) {
          let found = false;
          while (cur) {
            if (cur.matches(tokens[i])) {
              found = true;
              cur = cur.parentElement;
              break;
            }
            cur = cur.parentElement;
          }
          if (!found) return false;
        }
        return true;
      });
  }

  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    value: '',
    hidden: false,
    disabled: false,
    offsetParent: {},
    parentElement: null,
    children,
    dataset: {},
    style: styleProxy,
    get textContent() {
      if (children.length === 0) return ownText;
      return (ownText ? ownText : '') + children.map((c) => c.textContent).join('');
    },
    set textContent(val) {
      ownText = String(val || '');
      children.length = 0;
    },
    get innerHTML() {
      return rawHtml;
    },
    set innerHTML(val) {
      rawHtml = String(val || '');
      children.length = 0;
      const tagRe = /<(div|form|input|button|span|p)([^>]*)>/gi;
      let m;
      while ((m = tagRe.exec(rawHtml)) !== null) {
        const attrStr = m[2] || '';
        const idMatch = attrStr.match(/\bid="([^"]+)"/);
        const sub = makeNode(m[1], idMatch ? idMatch[1] : '');
        const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
          if (am[1] === 'class') sub.className = am[2];
          else if (am[1] !== 'id') sub.setAttribute(am[1], am[2]);
        }
        sub.parentElement = el;
        children.push(sub);
      }
    },
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
        cur = cur.parentElement;
      }
      return false;
    },
    get className() {
      return Array.from(classes).join(' ');
    },
    set className(val) {
      classes.clear();
      String(val || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classes.add(c));
    },
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, force) =>
        force === undefined
          ? classes.has(c)
            ? (classes.delete(c), false)
            : (classes.add(c), true)
          : force
            ? (classes.add(c), true)
            : (classes.delete(c), false),
      contains: (c) => classes.has(c)
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') el.id = String(v);
      if (k === 'class') el.className = String(v);
    },
    getAttribute(k) {
      if (k === 'id') return el.id || null;
      if (k === 'class') return el.className || null;
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    appendChild(child) {
      if (child.parentElement) child.remove();
      child.parentElement = el;
      children.push(child);
      return child;
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx !== -1) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    contains(target) {
      if (target === el) return true;
      return children.some((c) => c.contains(target));
    },
    matches: matchesSelector,
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      for (const c of children) {
        if (c.matches(sel)) return c;
        const found = c.querySelector(sel);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      for (const c of children) {
        if (c.matches(sel)) out.push(c);
        out.push(...c.querySelectorAll(sel));
      }
      return out;
    },
    scrollIntoView() {},
    focus() {},
    select() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(
        type,
        listeners.get(type).filter((f) => f !== fn)
      );
    },
    dispatchEvent(evt) {
      const event = {
        preventDefault() {},
        stopPropagation() {},
        target: el,
        currentTarget: el,
        ...evt
      };
      for (const fn of listeners.get(event.type) || []) fn(event);
      return true;
    },
    click() {
      el.dispatchEvent({ type: 'click', target: el, currentTarget: el });
    }
  };

  return el;
}

function setupForkerHarness(
  t,
  {
    convId = 'forked_999',
    rowTitle = 'Branche • API Design | FORK 14/12 09:30',
    pendingFork = null,
    omitSidebarRow = false,
    withTopBarActions = false
  } = {}
) {
  const htmlEl = makeNode('html');
  const bodyEl = makeNode('body');
  htmlEl.appendChild(bodyEl);

  const chatApp = makeNode('chat-app', '', { class: 'side-nav-open' });
  const bardSidenav = makeNode('bard-sidenav', '', { class: 'sidenav-open' });
  const sideNav = makeNode('div', '', {
    'data-test-id': 'side-nav',
    'data-collapsed': 'false'
  });
  const convNav = makeNode('nav', '', { 'aria-label': 'Discussions récentes' });
  const convRow = makeNode('div', '', { 'data-test-id': 'conversation' });
  const convLink = makeNode('a', '', {
    href: `/u/1/app/${convId}`,
    'data-conversation-id': `c_${convId}`,
    'aria-current': 'page'
  });
  const titleSpan = makeNode('span', '', { 'data-test-id': 'conversation-title' }, rowTitle);
  convLink.appendChild(titleSpan);
  convRow.appendChild(convLink);

  const actionsBtn = makeNode('button', '', {
    'data-test-id': 'actions-menu-button',
    'aria-haspopup': 'menu'
  });
  convRow.appendChild(actionsBtn);
  if (!omitSidebarRow) {
    convNav.appendChild(convRow);
  }
  sideNav.appendChild(convNav);
  bardSidenav.appendChild(sideNav);
  chatApp.appendChild(bardSidenav);

  let topBarActionsBtn = null;
  if (withTopBarActions) {
    const topBar = makeNode('div');
    topBarActionsBtn = makeNode('button', '', {
      'data-test-id': 'conversation-actions-menu-icon-button',
      'aria-haspopup': 'menu'
    });
    topBar.appendChild(topBarActionsBtn);
    chatApp.appendChild(topBar);
  }

  const modelResponse = makeNode('div', '', { 'data-test-id': 'model-response' });
  chatApp.appendChild(modelResponse);
  bodyEl.appendChild(chatApp);

  const appliedTitles = [];
  const docListeners = new Map();

  const wireActionsMenu = (btn) => {
    btn.addEventListener('click', () => {
      const portal = makeNode('div', '', { 'data-base-ui-portal': '' });
      const menu = makeNode('div', '', { role: 'menu', 'data-open': '' });
      const renameItem = makeNode(
        'button',
        '',
        { role: 'menuitem', 'data-test-id': 'rename-button' },
        'Rename'
      );
      renameItem.addEventListener('click', () => {
        portal.remove();
        const dialogPortal = makeNode('div', '', { 'data-base-ui-portal': '' });
        const dialog = makeNode('div', '', { role: 'dialog', 'aria-modal': 'true', 'data-open': '' });
        const nativeInput = makeNode('input', '', { type: 'text' });
        const confirmBtn = makeNode('button', '', {}, 'Save');
        confirmBtn.addEventListener('click', () => {
          appliedTitles.push(nativeInput.value);
          titleSpan.textContent = nativeInput.value;
          dialogPortal.remove();
        });
        dialog.appendChild(nativeInput);
        dialog.appendChild(confirmBtn);
        dialogPortal.appendChild(dialog);
        bodyEl.appendChild(dialogPortal);
      });
      menu.appendChild(renameItem);
      portal.appendChild(menu);
      bodyEl.appendChild(portal);
    });
  };

  wireActionsMenu(actionsBtn);
  if (topBarActionsBtn) wireActionsMenu(topBarActionsBtn);

  const doc = {
    readyState: 'complete',
    hidden: false,
    documentElement: htmlEl,
    body: bodyEl,
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => htmlEl.querySelector(`#${id}`),
    querySelector: (sel) => htmlEl.querySelector(sel),
    querySelectorAll: (sel) => htmlEl.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!docListeners.has(type)) return;
      docListeners.set(
        type,
        docListeners.get(type).filter((f) => f !== fn)
      );
    },
    dispatchEvent(evt) {
      const event = { preventDefault() {}, stopPropagation() {}, ...evt };
      for (const fn of docListeners.get(event.type) || []) fn(event);
      return true;
    }
  };

  const winListeners = new Map();
  const env = createExtensionSandbox({
    chromeOptions: {
      localStorage: {
        customizerSettings: {
          schemaVersion: 14,
          modules: { quickForkEnabled: true, foldersEnabled: true },
          fork: { autoRenameModal: true, nestedTitleMode: 'chain', hideResponseActions: false }
        }
      },
      sessionStorage: pendingFork ? { pendingForkRename: pendingFork } : {}
    },
    document: doc,
    location: {
      href: `https://gemini.google.com/u/1/app/${convId}`,
      pathname: `/u/1/app/${convId}`,
      search: ''
    },
    scripts: []
  });

  Object.assign(env.context, {
    window: env.context,
    top: env.context,
    innerWidth: 1280,
    innerHeight: 800,
    requestAnimationFrame: (cb) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: (el) => {
      const hiddenPortalByCss =
        htmlEl.classList.contains('gem-fork-hide-overlays') &&
        el.matches?.('[data-base-ui-portal], .cdk-overlay-container, .cdk-overlay-popover, gem-menu');
      return {
        display: el.style.display || 'block',
        visibility: el.style.visibility || 'visible',
        opacity: hiddenPortalByCss ? '0' : el.style.opacity || '1'
      };
    },
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} },
    InputEvent: class MockInputEvent {
      constructor(type, opts = {}) {
        this.type = type;
        Object.assign(this, opts);
      }
      preventDefault() {}
      stopPropagation() {}
    },
    Event: class MockEvent {
      constructor(type, opts = {}) {
        this.type = type;
        Object.assign(this, opts);
      }
      preventDefault() {}
      stopPropagation() {}
    },
    CustomEvent: class MockCustomEvent {
      constructor(type, opts = {}) {
        this.type = type;
        this.detail = opts.detail;
      }
    },
    MouseEvent: class MockMouseEvent {
      constructor(type, opts = {}) {
        this.type = type;
        Object.assign(this, opts);
      }
      preventDefault() {}
      stopPropagation() {}
    },
    KeyboardEvent: class MockKeyboardEvent {
      constructor(type, opts = {}) {
        this.type = type;
        Object.assign(this, opts);
      }
      preventDefault() {}
      stopPropagation() {}
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners.has(type)) return;
      winListeners.set(
        type,
        winListeners.get(type).filter((f) => f !== fn)
      );
    },
    dispatchEvent(evt) {
      for (const fn of winListeners.get(evt.type) || []) fn(evt);
      return true;
    }
  });

  for (const s of [
    'src/shared/utils.js',
    'src/shared/settings.js',
    'src/content/dom-adapter.js',
    'src/content/forker-utils.js',
    'src/content/forker-menu.js',
    'src/content/forker.js'
  ]) {
    env.loadScript(s);
  }
  t.after(() => {
    try {
      env.context.window.__gemForkerTeardown?.();
    } catch (_) {}
    env.cleanup();
  });

  const renamedEvents = [];
  env.context.window.addEventListener('gem-conv-renamed', (e) => {
    renamedEvents.push(e.detail);
  });

  return { env, doc, appliedTitles, renamedEvents };
}

async function waitUntil(pred, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = pred();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}

describe('forker.js post-fork modal dismissal', () => {
  it('auto-applies the default chained fork title when clicking the backdrop, ignoring drags that start inside the modal', async (t) => {
    const { doc, appliedTitles, renamedEvents } = setupForkerHarness(t, {
      pendingFork: {
        id: 'fork_backdrop_1',
        sourceConvId: 'orig_123',
        sourceTitle: 'API Design | FORK 14/12 09:30',
        accountIndex: '1',
        createdAt: Date.now()
      }
    });

    const backdrop = await waitUntil(() => {
      const el = doc.getElementById('gem-fork-rename-backdrop');
      return el && el.classList.contains('active') ? el : null;
    });
    assert.ok(backdrop, 'Fork rename modal should open automatically');

    const modal = doc.getElementById('gem-fork-rename-modal');
    const input = doc.getElementById('gem-fork-rename-input');
    const expectedDefault = input.value;
    assert.match(expectedDefault, /^API Design \| FORK 14\/12 09:30 → \d{2}\/\d{2} \d{2}:\d{2}$/);

    // Dragging selection from inside modal onto backdrop must NOT dismiss
    backdrop.dispatchEvent({ type: 'mousedown', target: modal });
    backdrop.dispatchEvent({ type: 'click', target: backdrop });
    assert.equal(backdrop.classList.contains('active'), true);
    assert.equal(appliedTitles.length, 0);

    // User even edits the input, then clicks cleanly on the backdrop -> closes immediately & applies automatic fork title
    input.value = 'Temporary draft';
    backdrop.dispatchEvent({ type: 'mousedown', target: backdrop });
    backdrop.dispatchEvent({ type: 'click', target: backdrop });

    assert.equal(backdrop.classList.contains('active'), false, 'Modal should close immediately on backdrop click');
    const applied = await waitUntil(() => appliedTitles[0]);
    assert.equal(applied, expectedDefault);
    assert.equal(renamedEvents.length, 1);
    assert.equal(renamedEvents[0].newTitle, expectedDefault);
  });

  it('auto-applies the default fork title when pressing Escape in fork mode', async (t) => {
    const { doc, appliedTitles } = setupForkerHarness(t, {
      convId: 'forked_esc_1',
      rowTitle: 'Branche • Roadmap',
      pendingFork: {
        id: 'fork_esc_1',
        sourceConvId: 'orig_456',
        sourceTitle: 'Roadmap',
        accountIndex: '1',
        createdAt: Date.now()
      }
    });

    const backdrop = await waitUntil(() => {
      const el = doc.getElementById('gem-fork-rename-backdrop');
      return el && el.classList.contains('active') ? el : null;
    });
    assert.ok(backdrop);

    const expectedDefault = doc.getElementById('gem-fork-rename-input').value;
    assert.match(expectedDefault, /^Roadmap \| FORK \d{2}\/\d{2} \d{2}:\d{2}$/);

    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(backdrop.classList.contains('active'), false);

    const applied = await waitUntil(() => appliedTitles[0]);
    assert.equal(applied, expectedDefault);
  });

  it('auto-applies the default fork title when clicking the close (×) button in fork mode', async (t) => {
    const { doc, appliedTitles } = setupForkerHarness(t, {
      convId: 'forked_close_1',
      rowTitle: 'Branche • Architecture',
      pendingFork: {
        id: 'fork_close_1',
        sourceConvId: 'orig_789',
        sourceTitle: 'Architecture',
        accountIndex: '1',
        createdAt: Date.now()
      }
    });

    const backdrop = await waitUntil(() => {
      const el = doc.getElementById('gem-fork-rename-backdrop');
      return el && el.classList.contains('active') ? el : null;
    });
    assert.ok(backdrop);

    const expectedDefault = doc.getElementById('gem-fork-rename-input').value;
    const closeBtn = doc.getElementById('gem-fork-modal-close');
    closeBtn.click();
    assert.equal(backdrop.classList.contains('active'), false);

    const applied = await waitUntil(() => appliedTitles[0]);
    assert.equal(applied, expectedDefault);
  });

  it('does NOT auto-rename when dismissing manual rename mode (context menu Rename)', async (t) => {
    const { doc, appliedTitles } = setupForkerHarness(t, {
      convId: 'conv_manual_1',
      rowTitle: 'Manual Chat'
    });

    const convLink = doc.querySelector('[data-test-id="conversation"] a');
    doc.dispatchEvent({
      type: 'contextmenu',
      target: convLink,
      clientX: 40,
      clientY: 40,
      shiftKey: false
    });

    const renameCtxBtn = await waitUntil(() => doc.getElementById('gem-conv-ctx-rename'));
    assert.ok(renameCtxBtn, 'Conversation context menu should open');
    renameCtxBtn.click();

    const backdrop = await waitUntil(() => {
      const el = doc.getElementById('gem-fork-rename-backdrop');
      return el && el.classList.contains('active') ? el : null;
    });
    assert.ok(backdrop, 'Manual rename modal should open');

    backdrop.dispatchEvent({ type: 'mousedown', target: backdrop });
    backdrop.dispatchEvent({ type: 'click', target: backdrop });
    assert.equal(backdrop.classList.contains('active'), false);

    await new Promise((r) => setTimeout(r, 220));
    assert.equal(appliedTitles.length, 0, 'Manual rename dismissal must not trigger rename');
  });

  it('renames a newly forked conversation via the React top-bar actions menu even before it appears in the sidebar', async (t) => {
    const { doc, appliedTitles, renamedEvents } = setupForkerHarness(t, {
      convId: 'forked_topbar_1',
      omitSidebarRow: true,
      withTopBarActions: true,
      pendingFork: {
        id: 'fork_topbar_1',
        sourceConvId: 'orig_topbar_0',
        sourceTitle: 'API Design',
        accountIndex: '1',
        createdAt: Date.now()
      }
    });

    const backdrop = await waitUntil(() => {
      const el = doc.getElementById('gem-fork-rename-backdrop');
      return el && el.classList.contains('active') ? el : null;
    });
    assert.ok(backdrop, 'Fork rename modal should open even when sidebar row is absent');

    const input = doc.getElementById('gem-fork-rename-input');
    const form = doc.getElementById('gem-fork-rename-form');
    input.value = 'API Design | Custom Fork';
    form.dispatchEvent({ type: 'submit' });

    const applied = await waitUntil(() => appliedTitles[0]);
    assert.equal(applied, 'API Design | Custom Fork');
    assert.equal(renamedEvents.length, 1);
    assert.equal(renamedEvents[0].newTitle, 'API Design | Custom Fork');
  });
});
