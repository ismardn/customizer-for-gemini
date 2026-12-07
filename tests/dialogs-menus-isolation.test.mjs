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
    attrs.set(k, String(v));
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

  const el = {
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
      const tagRe = /<(div|form|input|button|span|p)([^>]*)>/gi;
      let m;
      while ((m = tagRe.exec(rawHtml)) !== null) {
        const subTag = m[1];
        const attrStr = m[2] || '';
        const idMatch = attrStr.match(/\bid="([^"]+)"/);
        const sub = makeNode(subTag, idMatch ? idMatch[1] : '');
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
    },
    getAttribute(k) {
      if (k === 'id') return el.id || null;
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute: (k) => attrs.delete(k),
    hasAttribute: (k) => attrs.has(k),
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
    matches(sel) {
      return String(sel)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .some((part) => {
          // Support compound selectors like [role="dialog"][aria-modal="true"] or input[type="text"]
          let remaining = part;
          const tagMatch = remaining.match(/^([a-zA-Z0-9_-]+)/);
          if (tagMatch) {
            if (el.tagName.toLowerCase() !== tagMatch[1].toLowerCase()) return false;
            remaining = remaining.slice(tagMatch[1].length);
          }
          const idMatch = remaining.match(/^#([a-zA-Z0-9_-]+)/);
          if (idMatch) {
            if (el.id !== idMatch[1]) return false;
            remaining = remaining.slice(idMatch[0].length);
          }
          const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
          let am;
          let matchedAnyAttr = false;
          while ((am = attrRe.exec(remaining)) !== null) {
            matchedAnyAttr = true;
            const actual = el.getAttribute(am[1]);
            if (am[2] !== undefined) {
              if (actual !== am[2]) return false;
            } else if (actual === null) {
              return false;
            }
          }
          if (remaining.startsWith('.')) {
            return classes.has(remaining.slice(1));
          }
          return Boolean(tagMatch || idMatch || matchedAnyAttr);
        });
    },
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
    getBoundingClientRect: () => ({ width: 140, height: 80, left: 0, top: 0 }),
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
    }
  };
  return el;
}

function createCrossModuleEnv(t) {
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
      for (const fn of docListeners.get(evt.type) || []) {
        fn(evt);
      }
      return true;
    }
  };

  const env = createExtensionSandbox({
    chromeOptions: { localStorage: {} },
    document: documentMock,
    location: { href: 'https://gemini.google.com/u/0/app', pathname: '/u/0/app', search: '' },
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
    getComputedStyle: (el) => ({
      display: el.style.display || 'block',
      visibility: el.style.visibility || 'visible',
      opacity: el.style.opacity || '1'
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
      for (const fn of winListeners.get(evt.type) || []) {
        fn(evt);
      }
      return true;
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail ?? null;
      }
    }
  });

  env.loadScript('src/shared/utils.js');
  env.loadScript('src/content/model-matcher.js');
  env.loadScript('src/content/model-dom.js');
  env.loadScript('src/content/forker-utils.js');
  env.loadScript('src/content/forker-menu.js');
  env.loadScript('src/content/folders-dialogs.js');

  t.after(() => env.cleanup());

  return { env, bodyEl, documentMock };
}

describe('Cross-module dialog & context menu isolation (B2, B3, B7)', () => {
  it('B2 & B3: opening and closing folder modals never tricks isNativeDialogOpen() or findNativeRenameDialog()', (t) => {
    const { env, bodyEl, documentMock } = createCrossModuleEnv(t);
    const modelDom = env.context.GeminiModelDom;
    const forkerUtils = env.context.GeminiForkerUtils;

    const foldersDialogs = env.context.GeminiFoldersDialogs.createFoldersDialogs({
      FOLDER_COLORS: ['#3b82f6'],
      T: {
        createFolderTitle: 'Create folder',
        editFolderTitle: 'Edit folder',
        folderNamePlaceholder: 'Folder name',
        cancel: 'Cancel',
        save: 'Save',
        create: 'Create',
        rename: 'Rename',
        delete: 'Delete',
        deleteFolderTitle: 'Delete folder',
        deleteConfirmTitle: (n) => `Delete ${n}?`,
        deleteConfirmNote: (c) => `${c} items`
      },
      store: {
        getFoldersById: () => new Map(),
        getFolderOrder: () => [],
        createFolder: async () => null,
        updateFolderMeta: async () => {},
        deleteFolder: async () => {}
      },
      ICONS: {},
      createSvg: () => makeNode('svg'),
      isTornDown: () => false
    });
    t.after(() => foldersDialogs.teardown());

    // Open and close BOTH folder modals (leaving them mounted in document.body!)
    foldersDialogs.openFolderModal({ mode: 'create' });
    foldersDialogs.closeFolderModal();
    foldersDialogs.openDeleteModal({ id: 'f1', name: 'Work', items: [] });
    foldersDialogs.closeDeleteModal();

    assert.ok(documentMock.getElementById('gem-folder-modal'), 'folder modal stays in DOM');
    assert.ok(documentMock.getElementById('gem-folder-delete-modal'), 'delete modal stays in DOM');

    // B2: isNativeDialogOpen must remain false after folder modals were created/closed
    assert.equal(modelDom.isNativeDialogOpen(), false);

    // B3: findNativeRenameDialog must NOT match hidden #gem-folder-modal / #gem-folder-name-input
    assert.equal(forkerUtils.findNativeRenameDialog(null), null);

    // Hidden native dialog (visibility: hidden) must also be ignored
    const hiddenNative = makeNode('mat-dialog-container', 'native-hidden');
    hiddenNative.style.visibility = 'hidden';
    const hiddenInput = makeNode('input', 'hidden-input', { type: 'text' });
    hiddenNative.appendChild(hiddenInput);
    bodyEl.appendChild(hiddenNative);
    assert.equal(modelDom.isNativeDialogOpen(), false);
    assert.equal(forkerUtils.findNativeRenameDialog(null), null);

    // Real visible Gemini native rename dialog IS detected accurately
    const realNative = makeNode('mat-dialog-container', 'native-rename');
    const realInput = makeNode('input', 'real-title-input', {
      type: 'text',
      'data-test-id': 'edit-title-input'
    });
    realNative.appendChild(realInput);
    bodyEl.appendChild(realNative);

    assert.equal(modelDom.isNativeDialogOpen(), true);
    const found = forkerUtils.findNativeRenameDialog(null);
    assert.ok(found, 'visible native rename dialog should be found');
    assert.equal(found.dialog.id, 'native-rename');
    assert.equal(found.input.id, 'real-title-input');
  });

  it('B7: opening folder context menu cleanly closes forker menu state via shared event', (t) => {
    const { env, bodyEl, documentMock } = createCrossModuleEnv(t);
    const utils = env.context.GeminiCustomizerUtils;
    const fUtils = env.context.GeminiForkerUtils;

    const forkerMenu = env.context.GeminiForkerMenu.createForkerMenuController({
      utils,
      fUtils,
      getSettings: () => ({ quickForkEnabled: true, foldersEnabled: true }),
      callbacks: {
        onTriggerQuickFork: () => {},
        onOpenRenameModal: () => {},
        onTriggerDeleteConversation: () => {}
      }
    });
    t.after(() => forkerMenu.destroy());

    const foldersDialogs = env.context.GeminiFoldersDialogs.createFoldersDialogs({
      FOLDER_COLORS: ['#3b82f6'],
      T: {
        createFolderTitle: 'Create',
        editFolderTitle: 'Edit',
        folderNamePlaceholder: 'Name',
        cancel: 'Cancel',
        save: 'Save',
        create: 'Create',
        rename: 'Rename',
        delete: 'Delete',
        deleteFolderTitle: 'Delete',
        deleteConfirmTitle: (n) => n,
        deleteConfirmNote: (c) => String(c)
      },
      store: { getFoldersById: () => new Map() },
      ICONS: {},
      createSvg: () => makeNode('svg'),
      isTornDown: () => false
    });
    t.after(() => foldersDialogs.teardown());

    // Open response context menu via real right-click on a <model-response>
    const modelResponse = makeNode('model-response');
    bodyEl.appendChild(modelResponse);
    documentMock.dispatchEvent({
      type: 'contextmenu',
      target: modelResponse,
      clientX: 200,
      clientY: 200,
      shiftKey: false,
      preventDefault() {},
      stopPropagation() {}
    });
    assert.equal(forkerMenu.isAnyMenuOpen(), true, 'forker context menu should be open');

    // Opening folder context menu MUST reset forkerMenu.isAnyMenuOpen() via gem-close-context-menus
    foldersDialogs.showFolderContextMenu('f1', 100, 120);
    assert.equal(
      forkerMenu.isAnyMenuOpen(),
      false,
      'forkerMenu internal open flag must be cleared when folder menu opens'
    );
    assert.equal(documentMock.getElementById('gem-folder-context-menu').style.display, 'block');

    // Right-clicking <model-response> again closes the folder context menu cleanly
    documentMock.dispatchEvent({
      type: 'contextmenu',
      target: modelResponse,
      clientX: 220,
      clientY: 220,
      shiftKey: false,
      preventDefault() {},
      stopPropagation() {}
    });
    assert.equal(forkerMenu.isAnyMenuOpen(), true);
    assert.equal(documentMock.getElementById('gem-folder-context-menu').style.display, 'none');
  });
});
