import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function makeNode(tag = 'div', id = '', attrsInit = {}) {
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
        const m = remaining.match(
          /^\[([a-zA-Z0-9_-]+)(?:(\*?=)"([^"]*)"(?:\s+i)?)?\]/
        );
        if (!m) return false;
        const attrName = m[1];
        const op = m[2];
        const expected = m[3];
        const caseInsensitive = /\s+i\]$/.test(m[0]);
        const actual = el.getAttribute(attrName);
        if (op === '=') {
          if (actual === null) return false;
          const a = caseInsensitive ? actual.toLowerCase() : actual;
          const e = caseInsensitive ? expected.toLowerCase() : expected;
          if (a !== e) return false;
        } else if (op === '*=') {
          if (actual === null) return false;
          const a = caseInsensitive ? actual.toLowerCase() : actual;
          const e = caseInsensitive ? expected.toLowerCase() : expected;
          if (!a.includes(e)) return false;
        } else {
          if (actual === null) return false;
        }
        remaining = remaining.slice(m[0].length);
        matchedAnything = true;
      } else if (remaining.startsWith(':not(')) {
        const end = remaining.indexOf(')');
        if (end === -1) return false;
        const inner = remaining.slice(5, end);
        if (parseSimpleSelector(inner)) return false;
        remaining = remaining.slice(end + 1);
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
        const cleaned = branch.replace(/^:scope\s*>\s*/, '');
        const tokens = cleaned.split(/\s+/).filter(Boolean);
        if (tokens.length === 0) return false;
        if (!parseSimpleSelector(tokens[tokens.length - 1])) return false;
        let cur = el.parentElement;
        for (let i = tokens.length - 2; i >= 0; i--) {
          const tok = tokens[i];
          if (tok === '>') {
            i--;
            if (!cur || !cur.matches(tokens[i])) return false;
            cur = cur.parentElement;
            continue;
          }
          let foundAncestor = false;
          while (cur) {
            if (cur.matches(tok)) {
              foundAncestor = true;
              cur = cur.parentElement;
              break;
            }
            cur = cur.parentElement;
          }
          if (!foundAncestor) return false;
        }
        return true;
      });
  }

  const el = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    parentElement: null,
    children,
    dataset: {},
    style: styleProxy,
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
        cur = cur.parentElement;
      }
      return false;
    },
    get previousElementSibling() {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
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
    get innerHTML() {
      return rawHtml;
    },
    set innerHTML(val) {
      rawHtml = String(val || '');
      children.length = 0;
      const tagRe = /<(div|form|input|button|span|p)([^>]*)>([\s\S]*?)<\/\1>|<(div|form|input|button|span|p)([^>]*)>/gi;
      let m;
      while ((m = tagRe.exec(rawHtml)) !== null) {
        const subTag = m[1] || m[4];
        const attrStr = m[2] || m[5] || '';
        const inner = m[3] || '';
        const idMatch = attrStr.match(/\bid="([^"]+)"/);
        const sub = makeNode(subTag, idMatch ? idMatch[1] : '');
        const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
          if (am[1] === 'class') sub.className = am[2];
          else if (am[1] === 'style') {
            for (const decl of am[2].split(';')) {
              const [k, v] = decl.split(':').map((s) => s && s.trim());
              if (k && v) sub.style[k] = v;
            }
          } else if (am[1] !== 'id') {
            sub.setAttribute(am[1], am[2]);
          }
        }
        if (inner) {
          sub.textContent = inner.replace(/<[^>]+>/g, '').trim();
        }
        sub.parentElement = el;
        children.push(sub);
      }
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
    hasChildNodes() {
      return children.length > 0;
    },
    appendChild(child) {
      if (child.parentElement) child.remove();
      child.parentElement = el;
      children.push(child);
      return child;
    },
    insertBefore(child, refNode) {
      if (child.parentElement) child.remove();
      child.parentElement = el;
      const idx = refNode ? children.indexOf(refNode) : -1;
      if (idx === -1) children.push(child);
      else children.splice(idx, 0, child);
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
      const directOnly = String(sel).trim().startsWith(':scope >');
      for (const c of children) {
        if (c.matches(sel)) return c;
        if (!directOnly) {
          const found = c.querySelector(sel);
          if (found) return found;
        }
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const directOnly = String(sel).trim().startsWith(':scope >');
      for (const c of children) {
        if (c.matches(sel)) out.push(c);
        if (!directOnly) {
          out.push(...c.querySelectorAll(sel));
        }
      }
      return out;
    },
    getBoundingClientRect: () => ({ width: 220, height: 36, left: 16, right: 236, top: 20 }),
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
      const list = listeners.get(evt.type) || [];
      for (const fn of list) fn(evt);
      return true;
    },
    click() {
      el.dispatchEvent({
        type: 'click',
        target: el,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {}
      });
    }
  };
  return el;
}

function createDomEnv(t, { localStorage = {}, syncStorage = {}, scripts = [] } = {}) {
  const htmlEl = makeNode('html');
  const bodyEl = makeNode('body');
  htmlEl.appendChild(bodyEl);

  const docListeners = new Map();
  const winListeners = new Map();

  const documentMock = {
    readyState: 'complete',
    documentElement: htmlEl,
    body: bodyEl,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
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
      for (const fn of docListeners.get(evt.type) || []) fn(evt);
      return true;
    }
  };

  const env = createExtensionSandbox({
    chromeOptions: { localStorage, syncStorage },
    document: documentMock,
    location: { href: 'https://gemini.google.com/u/0/app', pathname: '/u/0/app', search: '' },
    scripts: []
  });

  Object.assign(env.context, {
    window: env.context,
    top: env.context,
    innerWidth: 1280,
    innerHeight: 800,
    Event,
    MouseEvent: class MouseEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.bubbles = Boolean(init.bubbles);
      }
    },
    KeyboardEvent: class KeyboardEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.key = init.key || '';
        this.bubbles = Boolean(init.bubbles);
      }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail ?? null;
      }
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: (cb) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: (el) => ({
      display: el.style.display || 'block',
      visibility: el.style.visibility || 'visible',
      opacity: el.style.opacity || '1',
      paddingLeft: '12px',
      paddingRight: '12px',
      overflowY: 'auto'
    }),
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

  for (const s of scripts) {
    env.loadScript(s);
  }
  t.after(() => {
    env.context.__gemFoldersTeardown?.();
    env.context.__gemForkerTeardown?.();
    env.cleanup();
  });

  return { env, htmlEl, bodyEl, documentMock };
}

describe('Pinned conversation detection, folder badges & right-click Unpin', () => {
  it('detects pinned native rows across Gemini DOM patterns without false positives', (t) => {
    const { env, bodyEl } = createDomEnv(t, { scripts: ['src/shared/utils.js'] });
    const utils = env.context.GeminiCustomizerUtils;

    // 1. Material Symbols fonticon="keep"
    const rowKeep = makeNode('gem-nav-list-item', '', { 'data-conversation-id': 'c_keep1' });
    rowKeep.appendChild(makeNode('mat-icon', '', { fonticon: 'keep' }));
    assert.equal(utils.isConversationRowPinned(rowKeep), true);
    assert.ok(utils.findNativePinIndicator(rowKeep));

    // 2. Legacy push_pin ligature inside mat-icon
    const rowPushPin = makeNode('gem-nav-list-item', '', { 'data-conversation-id': 'c_pin2' });
    const pushPinIcon = makeNode('mat-icon');
    pushPinIcon.textContent = 'push_pin';
    rowPushPin.appendChild(pushPinIcon);
    assert.equal(utils.isConversationRowPinned(rowPushPin), true);

    // 3. gem-icon with fonticonname="keep"
    const rowGemIcon = makeNode('gem-nav-list-item');
    rowGemIcon.appendChild(makeNode('gem-icon', '', { fonticonname: 'keep' }));
    assert.equal(utils.isConversationRowPinned(rowGemIcon), true);

    // 4. Localized aria-label badge ("Épinglée")
    const rowAria = makeNode('gem-nav-list-item');
    rowAria.appendChild(makeNode('span', '', { 'aria-label': 'Épinglée' }));
    assert.equal(utils.isConversationRowPinned(rowAria), true);

    // 5. Pinned section container without inline icon
    const pinnedGroup = makeNode('div', '', { class: 'pinned-conversations' });
    const rowInGroup = makeNode('gem-nav-list-item');
    pinnedGroup.appendChild(rowInGroup);
    bodyEl.appendChild(pinnedGroup);
    assert.equal(utils.isConversationRowPinned(rowInGroup), true);
    assert.equal(utils.findNativePinIndicator(rowInGroup), null);

    // 6. False positive guards: unpinned row titled "Pinned" or "keep", keep_off, or own data-gem-pinned
    const rowFalse = makeNode('gem-nav-list-item', '', { 'data-gem-pinned': 'true' });
    const link = makeNode('a', '', { href: '/app/false1', 'aria-label': 'Pinned' });
    const title = makeNode('span', '', { class: 'title-text' });
    title.textContent = 'Pinned';
    link.appendChild(title);
    rowFalse.appendChild(link);
    const actionsBtn = makeNode('button', '', { 'data-test-id': 'actions-menu-button' });
    actionsBtn.appendChild(makeNode('mat-icon', '', { fonticon: 'keep' }));
    rowFalse.appendChild(actionsBtn);
    const fallbackBadge = makeNode('span', '', { class: 'gem-recents-pin-badge' });
    fallbackBadge.appendChild(makeNode('span', '', { 'aria-label': 'Pinned' }));
    rowFalse.appendChild(fallbackBadge);
    const keepOffIcon = makeNode('mat-icon', '', { fonticon: 'keep_off' });
    rowFalse.appendChild(keepOffIcon);
    const hiddenPin = makeNode('mat-icon', '', { fonticon: 'keep' });
    hiddenPin.style.display = 'none';
    rowFalse.appendChild(hiddenPin);

    assert.equal(utils.isConversationRowPinned(rowFalse), false);
    assert.equal(utils.findNativePinIndicator(rowFalse), null);
  });

  it('findUnpinMenuItem locates Unpin across locales/icons and never clicks Pin', (t) => {
    const { env, bodyEl } = createDomEnv(t, {
      scripts: ['src/shared/utils.js', 'src/content/forker-utils.js']
    });
    const fUtils = env.context.GeminiForkerUtils;

    const overlay = makeNode('div', '', { class: 'cdk-overlay-container' });
    bodyEl.appendChild(overlay);

    // Case A: menu with "Pin" (unpinned conversation) -> must return null even with assumeRowPinned
    const pinMenu = makeNode('div', '', { class: 'mat-mdc-menu-panel', role: 'menu' });
    const pinBtn = makeNode('button', 'btn-pin', {
      class: 'mat-mdc-menu-item',
      role: 'menuitem',
      'data-test-id': 'pin-button'
    });
    pinBtn.textContent = 'Épingler';
    pinMenu.appendChild(pinBtn);
    overlay.appendChild(pinMenu);
    assert.equal(fUtils.findUnpinMenuItem({ assumeRowPinned: true }), null);

    // Case B: menu with keep_off icon inside gem-menu-item
    pinMenu.remove();
    const unpinMenu = makeNode('gem-menu', '', { 'data-visible': 'true' });
    const unpinItem = makeNode('gem-menu-item', 'btn-unpin-icon', { role: 'menuitem' });
    unpinItem.appendChild(makeNode('mat-icon', '', { fonticon: 'keep_off' }));
    unpinMenu.appendChild(unpinItem);
    overlay.appendChild(unpinMenu);
    assert.equal(fUtils.findUnpinMenuItem(), unpinItem);

    // Case C: French "Désépingler" text label
    unpinMenu.remove();
    const frMenu = makeNode('div', '', { class: 'mat-mdc-menu-panel', role: 'menu' });
    const frBtn = makeNode('button', 'btn-fr-unpin', {
      class: 'mat-mdc-menu-item',
      role: 'menuitem'
    });
    frBtn.textContent = 'Désépingler';
    frMenu.appendChild(frBtn);
    overlay.appendChild(frMenu);
    assert.equal(fUtils.findUnpinMenuItem(), frBtn);

    // Case D: Unknown locale on [data-test-id="pin-button"] with assumeRowPinned=true
    frMenu.remove();
    const unknownMenu = makeNode('div', '', { class: 'mat-mdc-menu-panel', role: 'menu' });
    const unknownBtn = makeNode('button', 'btn-cs-unpin', {
      class: 'mat-mdc-menu-item',
      role: 'menuitem',
      'data-test-id': 'pin-button'
    });
    unknownBtn.textContent = 'Odepnout';
    unknownMenu.appendChild(unknownBtn);
    overlay.appendChild(unknownMenu);
    assert.equal(fUtils.findUnpinMenuItem({ assumeRowPinned: false }), null);
    assert.equal(fUtils.findUnpinMenuItem({ assumeRowPinned: true }), unknownBtn);
  });

  it('shows pin badges in collapsed/expanded folders and unpins via right-click context menu', async (t) => {
    const { env, bodyEl, documentMock } = createDomEnv(t, {
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          modules: { foldersEnabled: true, quickForkEnabled: true },
          folders: { hideFiledInRecents: true }
        }
      },
      syncStorage: {
        gem_f_meta_u0: { v: 1, order: ['f1'] },
        gem_f_item_f1: {
          id: 'f1',
          acc: '0',
          name: 'Important',
          color: '#3b82f6',
          items: [
            { id: 'conv_pinned_in_folder', title: 'Pinned Chat', path: '/app/conv_pinned_in_folder' },
            { id: 'conv_normal_in_folder', title: 'Normal Chat', path: '/app/conv_normal_in_folder' }
          ]
        }
      },
      scripts: [
        'src/shared/utils.js',
        'src/shared/settings.js',
        'src/content/forker-utils.js',
        'src/content/forker-menu.js',
        'src/content/forker.js',
        'src/shared/folders-common.js',
        'src/content/folders-store.js',
        'src/content/folders-dialogs.js',
        'src/content/folders-ui.js',
        'src/content/folders.js'
      ]
    });

    // Build native Gemini sidebar with 3 conversations (2 filed, 1 unfiled pinned in group without icon)
    const chatApp = makeNode('chat-app', '', { class: 'side-nav-open' });
    const sidenav = makeNode('bard-sidenav');
    const convList = makeNode('conversations-list');
    sidenav.appendChild(convList);
    chatApp.appendChild(sidenav);
    bodyEl.appendChild(chatApp);

    const overlay = makeNode('div', '', { class: 'cdk-overlay-container' });
    bodyEl.appendChild(overlay);

    // Helper to create a native Gemini conversation row
    function createNativeRow(convId, title, { withPinIcon = false } = {}) {
      const row = makeNode('gem-nav-list-item', '', { 'data-conversation-id': `c_${convId}` });
      const link = makeNode('a', '', { href: `/u/0/app/${convId}` });
      const titleEl = makeNode('span', '', { class: 'title-text' });
      titleEl.textContent = title;
      link.appendChild(titleEl);
      row.appendChild(link);

      let pinIcon = null;
      if (withPinIcon) {
        pinIcon = makeNode('mat-icon', '', { fonticon: 'keep' });
        row.appendChild(pinIcon);
      }

      const actionsBtn = makeNode('button', '', { 'data-test-id': 'actions-menu-button' });
      actionsBtn.addEventListener('click', () => {
        // Simulate Gemini opening its native actions menu with an Unpin button
        const panel = makeNode('div', '', { class: 'mat-mdc-menu-panel', role: 'menu' });
        const unpinMenuBtn = makeNode('button', '', {
          class: 'mat-mdc-menu-item',
          role: 'menuitem',
          'data-test-id': 'pin-button'
        });
        unpinMenuBtn.appendChild(makeNode('mat-icon', '', { fonticon: 'keep_off' }));
        unpinMenuBtn.textContent = 'Désépingler';
        unpinMenuBtn.addEventListener('click', () => {
          if (pinIcon) {
            pinIcon.remove();
            pinIcon = null;
          }
          panel.remove();
        });
        panel.appendChild(unpinMenuBtn);
        overlay.appendChild(panel);
      });
      row.appendChild(actionsBtn);
      return row;
    }

    const nativePinnedFiled = createNativeRow('conv_pinned_in_folder', 'Pinned Chat', {
      withPinIcon: true
    });
    const nativeNormalFiled = createNativeRow('conv_normal_in_folder', 'Normal Chat', {
      withPinIcon: false
    });
    const pinnedGroup = makeNode('div', '', { class: 'pinned-conversations' });
    const nativePinnedFallback = createNativeRow('conv_pinned_recent', 'Pinned Recent', {
      withPinIcon: false
    });
    pinnedGroup.appendChild(nativePinnedFallback);

    convList.appendChild(nativePinnedFiled);
    convList.appendChild(nativeNormalFiled);
    convList.appendChild(pinnedGroup);

    // Wait for folders.js async storage load + mount + syncRecentsList
    await new Promise((r) => setTimeout(r, 80));

    // Native rows tagged accurately: no duplicate badge when native icon exists, fallback badge when absent
    assert.equal(nativePinnedFiled.getAttribute('data-gem-pinned'), 'true');
    assert.equal(nativePinnedFiled.getAttribute('data-gem-filed'), 'true');
    assert.equal(nativePinnedFiled.querySelector('.gem-recents-pin-badge'), null);
    assert.equal(nativeNormalFiled.getAttribute('data-gem-pinned'), null);
    assert.equal(nativePinnedFallback.getAttribute('data-gem-pinned'), 'true');
    assert.ok(nativePinnedFallback.querySelector('.gem-recents-pin-badge'));

    // Folder header row must NOT display any pin icon (pins belong only on conversations)
    const folderRow = documentMock.querySelector('#gem-folders-section .gem-folder-row');
    assert.ok(folderRow, 'folder row should be mounted');
    assert.equal(folderRow.querySelector('.gem-folder-pinned-badge'), null);

    // Expand folder -> pinned item shows pin badge AND keeps its remove button; normal item has no pin badge
    folderRow.click();
    const folderItems = documentMock.querySelectorAll('#gem-folders-section .gem-folder-item');
    assert.equal(folderItems.length, 2);
    const pinnedFolderItem = folderItems.find((el) => el.dataset.convId === 'conv_pinned_in_folder');
    const normalFolderItem = folderItems.find((el) => el.dataset.convId === 'conv_normal_in_folder');

    assert.equal(pinnedFolderItem.classList.contains('is-pinned'), true);
    assert.equal(pinnedFolderItem.dataset.gemPinned, 'true');
    assert.ok(pinnedFolderItem.querySelector('.gem-folder-item-pin'));
    assert.ok(pinnedFolderItem.querySelector('.gem-folder-item-remove'));
    assert.equal(normalFolderItem.classList.contains('is-pinned'), false);
    assert.equal(normalFolderItem.querySelector('.gem-folder-item-pin'), null);

    // Right-click on UNPINNED folder item -> Unpin action must be hidden
    documentMock.dispatchEvent({
      type: 'contextmenu',
      target: normalFolderItem,
      clientX: 120,
      clientY: 160,
      shiftKey: false,
      preventDefault() {},
      stopPropagation() {}
    });
    const unpinCtxBtn = documentMock.getElementById('gem-conv-ctx-unpin');
    assert.ok(unpinCtxBtn, 'Unpin context menu item should exist');
    assert.equal(unpinCtxBtn.style.display, 'none', 'Unpin must be hidden on unpinned conversation');

    // Right-click on PINNED folder item -> Unpin action must be visible
    documentMock.dispatchEvent({
      type: 'contextmenu',
      target: pinnedFolderItem,
      clientX: 120,
      clientY: 130,
      shiftKey: false,
      preventDefault() {},
      stopPropagation() {}
    });
    assert.equal(unpinCtxBtn.style.display, 'flex', 'Unpin must be visible on pinned conversation');

    // Click Unpin -> triggers Gemini native menu unpin, clears pin badges in folder item & folder row
    unpinCtxBtn.click();
    await new Promise((r) => setTimeout(r, 250));

    assert.equal(env.context.GeminiCustomizerUtils.isConversationRowPinned(nativePinnedFiled), false);
    assert.equal(pinnedFolderItem.classList.contains('is-pinned'), false);
    assert.equal(pinnedFolderItem.querySelector('.gem-folder-item-pin'), null);
    assert.equal(folderRow.querySelector('.gem-folder-pinned-badge'), null);

    // Right-clicking that conversation again -> Unpin must now be hidden
    documentMock.dispatchEvent({
      type: 'contextmenu',
      target: pinnedFolderItem,
      clientX: 120,
      clientY: 130,
      shiftKey: false,
      preventDefault() {},
      stopPropagation() {}
    });
    assert.equal(unpinCtxBtn.style.display, 'none', 'Unpin must hide after conversation is unpinned');
  });
});
