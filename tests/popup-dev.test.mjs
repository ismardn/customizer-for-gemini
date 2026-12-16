import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createExtensionSandbox, REPO_ROOT, toHost } from './helpers/sandbox.mjs';

function makeEl(id, { dataset = {}, hidden = false, checked = false } = {}) {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  return {
    id,
    dataset: { ...dataset },
    hidden,
    checked,
    disabled: false,
    style: {},
    textContent: '',
    classList: {
      add(...names) {
        names.forEach((n) => classes.add(n));
      },
      remove(...names) {
        names.forEach((n) => classes.delete(n));
      },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains: (name) => classes.has(name)
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get('click') || []) fn();
    },
    dispatchChange() {
      for (const fn of listeners.get('change') || []) fn();
    }
  };
}

function createPopupDevHarness(t, { devResponse, existingTabs = [], localStorage = {} } = {}) {
  const tabBtns = [
    makeEl('tab-btn-appearance', { dataset: { tab: 'appearance' } }),
    makeEl('tab-btn-quota', { dataset: { tab: 'quota' } }),
    makeEl('tab-btn-models', { dataset: { tab: 'models' } }),
    makeEl('tab-btn-modules', { dataset: { tab: 'modules' } }),
    makeEl('tab-btn-dev', { dataset: { tab: 'dev' }, hidden: true })
  ];
  const elements = {
    'menu-tabs': makeEl('menu-tabs'),
    'reload-tab-banner': makeEl('reload-tab-banner'),
    'reload-gemini-tab-btn': makeEl('reload-gemini-tab-btn'),
    'panel-appearance': makeEl('panel-appearance'),
    'panel-quota': makeEl('panel-quota'),
    'panel-models': makeEl('panel-models'),
    'panel-modules': makeEl('panel-modules'),
    'panel-dev': makeEl('panel-dev'),
    'tab-btn-dev': tabBtns[4],
    'dev-quota-lab-mode-pill': makeEl('dev-quota-lab-mode-pill'),
    'dev-quota-lab-meta': makeEl('dev-quota-lab-meta'),
    'dev-open-quota-lab-btn': makeEl('dev-open-quota-lab-btn'),
    'dev-dump-dom-btn': makeEl('dev-dump-dom-btn'),
    'dev-dump-compact': makeEl('dev-dump-compact', { checked: true }),
    'dev-dump-redact': makeEl('dev-dump-redact', { checked: false }),
    'dev-dump-status': makeEl('dev-dump-status')
  };

  const documentMock = {
    visibilityState: 'visible',
    getElementById: (id) => elements[id] || null,
    querySelector: (sel) => (sel === '.menu-tabs' ? elements['menu-tabs'] : null),
    querySelectorAll: (sel) => (sel === '.menu-tab-btn' ? tabBtns : []),
    addEventListener: () => {}
  };

  const createdTabs = [];
  const updatedTabs = [];
  const focusedWindows = [];
  const sentMessages = [];
  const executedScripts = [];
  let currentDevResponse = devResponse;
  let currentExistingTabs = existingTabs;
  let currentActiveGeminiTabs = [];
  let nextDumpExecResult = {
    ok: true,
    filename: 'body-1700000000000_full.txt',
    sizeBytes: 245760,
    capturedCount: 6,
    totalSections: 7
  };

  const env = createExtensionSandbox({
    chromeOptions: { localStorage },
    document: documentMock,
    scripts: []
  });
  t.after(() => env.cleanup());

  env.context.window = env.context;
  env.context.addEventListener = () => {};
  env.chrome.runtime.getURL = (relPath) => `chrome-extension://test-ext-id/${relPath}`;
  env.chrome.runtime.sendMessage = (msg, cb) => {
    sentMessages.push(msg);
    if (typeof cb === 'function') cb(currentDevResponse);
  };
  env.chrome.tabs.query = (queryInfo, cb) => {
    const matched =
      queryInfo?.url === 'chrome-extension://test-ext-id/dev/quota-lab.html'
        ? currentExistingTabs
        : queryInfo?.url === 'https://gemini.google.com/*'
          ? currentActiveGeminiTabs
          : [];
    if (typeof cb === 'function') cb(matched);
    return Promise.resolve(matched);
  };
  env.chrome.scripting = {
    async executeScript(opts) {
      executedScripts.push(opts);
      if (typeof opts.func === 'function') {
        return [{ result: nextDumpExecResult }];
      }
      return [{ result: true }];
    }
  };
  env.chrome.tabs.create = (opts, cb) => {
    createdTabs.push(opts);
    if (typeof cb === 'function') cb({ id: 99, ...opts });
    return Promise.resolve({ id: 99, ...opts });
  };
  env.chrome.tabs.update = (tabId, opts, cb) => {
    updatedTabs.push({ tabId, opts });
    if (typeof cb === 'function') cb({ id: tabId, ...opts });
    return Promise.resolve({ id: tabId, ...opts });
  };
  env.chrome.windows = {
    update(windowId, opts, cb) {
      focusedWindows.push({ windowId, opts });
      if (typeof cb === 'function') cb({ id: windowId, ...opts });
    }
  };

  env.loadScript('src/shared/utils.js');
  env.loadScript('src/shared/settings.js');
  env.loadScript('src/popup/popup-state.js');
  env.loadScript('src/popup/popup-dev.js');

  const ctx = env.context.GeminiPopupState.createPopupState();
  const devTab = env.context.GeminiPopupDev.initPopupDev(ctx);

  return {
    ctx,
    devTab,
    elements,
    tabBtns,
    createdTabs,
    updatedTabs,
    focusedWindows,
    sentMessages,
    executedScripts,
    setDevResponse(next) {
      currentDevResponse = next;
    },
    setExistingTabs(next) {
      currentExistingTabs = next;
    },
    setActiveGeminiTabs(next) {
      currentActiveGeminiTabs = next;
    },
    setNextDumpExecResult(next) {
      nextDumpExecResult = next;
    },
    chrome: env.chrome,
    popupDevLib: env.context.GeminiPopupDev
  };
}

describe('popup-dev.js + popup-state.js Dev tab', () => {
  it('keeps the Dev tab hidden and blocks switching to it when dev mode is disabled', (t) => {
    const { ctx, devTab, elements } = createPopupDevHarness(t, {
      devResponse: { ok: false, error: 'dev_only' }
    });

    ctx.hasLoadedInitialSettings = true;
    ctx.currentSettings.ui.activePopupTab = 'dev';
    ctx.switchTab('dev', false);
    devTab.checkDevMode();

    assert.equal(ctx.isDevMode, false);
    assert.equal(elements['tab-btn-dev'].hidden, true);
    assert.equal(elements['menu-tabs'].classList.contains('has-dev-tab'), false);
    assert.equal(elements['panel-appearance'].classList.contains('active'), true);
    assert.equal(elements['panel-dev'].classList.contains('active'), false);
  });

  it('reveals the Dev tab, restores saved dev tab, and shows LIVE / MOCK ON status when dev mode is enabled', (t) => {
    const { ctx, devTab, elements, setDevResponse } = createPopupDevHarness(t, {
      devResponse: {
        ok: true,
        isDev: true,
        sim: { enabled: false, currentPct: 45, weeklyPct: 18 }
      }
    });

    ctx.hasLoadedInitialSettings = true;
    ctx.currentSettings.ui.activePopupTab = 'dev';
    // Initial switch before dev mode resolves falls back visually without mutating saved tab
    ctx.switchTab('dev', false);
    assert.equal(elements['panel-appearance'].classList.contains('active'), true);

    // Once dev mode resolves to true, Dev tab appears and restores the saved 'dev' tab
    devTab.checkDevMode();
    assert.equal(ctx.isDevMode, true);
    assert.equal(elements['tab-btn-dev'].hidden, false);
    assert.equal(elements['menu-tabs'].classList.contains('has-dev-tab'), true);
    assert.equal(elements['panel-dev'].classList.contains('active'), true);
    assert.equal(elements['dev-quota-lab-mode-pill'].textContent, 'LIVE');
    assert.equal(elements['dev-quota-lab-mode-pill'].classList.contains('is-live'), true);

    // When Quota Lab mock server turns on, pill switches to MOCK ON with live percentages
    setDevResponse({
      ok: true,
      isDev: true,
      sim: { enabled: true, currentPct: 72, weeklyPct: 34 }
    });
    devTab.refreshDevState();
    assert.equal(elements['dev-quota-lab-mode-pill'].textContent, 'MOCK ON');
    assert.equal(elements['dev-quota-lab-mode-pill'].classList.contains('is-sim'), true);
    assert.match(elements['dev-quota-lab-meta'].textContent, /5h: 72%.*Weekly: 34%/);
  });

  it('does not override tab selection if the user already clicked another tab before dev check returns', (t) => {
    const { ctx, devTab, elements, tabBtns } = createPopupDevHarness(t, {
      devResponse: { ok: true, isDev: true, sim: { enabled: false } }
    });

    ctx.hasLoadedInitialSettings = true;
    ctx.currentSettings.ui.activePopupTab = 'dev';
    ctx.switchTab('dev', false);

    // User clicks Quota before dev mode check finishes
    tabBtns[1].click();
    assert.equal(elements['panel-quota'].classList.contains('active'), true);

    devTab.checkDevMode();
    assert.equal(elements['tab-btn-dev'].hidden, false);
    assert.equal(elements['panel-quota'].classList.contains('active'), true);
    assert.equal(elements['panel-dev'].classList.contains('active'), false);
  });

  it('opens Quota Lab in a new tab when none is open, and focuses existing tab if already open', (t) => {
    const { devTab, elements, createdTabs, updatedTabs, focusedWindows, setExistingTabs } =
      createPopupDevHarness(t, {
        devResponse: { ok: true, isDev: true, sim: { enabled: false } },
        existingTabs: []
      });

    devTab.checkDevMode();

    // 1. No existing Quota Lab tab -> creates a new active tab
    elements['dev-open-quota-lab-btn'].click();
    assert.equal(createdTabs.length, 1);
    assert.deepEqual(toHost(createdTabs[0]), {
      url: 'chrome-extension://test-ext-id/dev/quota-lab.html',
      active: true
    });
    assert.equal(updatedTabs.length, 0);

    // 2. Existing Quota Lab tab found -> focuses existing tab & window without opening a duplicate
    setExistingTabs([{ id: 42, windowId: 7, url: 'chrome-extension://test-ext-id/dev/quota-lab.html' }]);
    elements['dev-open-quota-lab-btn'].click();
    assert.equal(createdTabs.length, 1);
    assert.deepEqual(toHost(updatedTabs), [{ tabId: 42, opts: { active: true } }]);
    assert.deepEqual(toHost(focusedWindows), [{ windowId: 7, opts: { focused: true } }]);
  });

  it('triggers on-demand DOM snapshot injection with compact/redact options and validates dumper files exist', async (t) => {
    const { devTab, elements, executedScripts, setActiveGeminiTabs, popupDevLib } =
      createPopupDevHarness(t, {
        devResponse: { ok: true, isDev: true, sim: { enabled: false } }
      });

    for (const file of popupDevLib.DOM_DUMPER_FILES) {
      assert.ok(fs.existsSync(path.join(REPO_ROOT, file)), `Missing DOM dumper file: ${file}`);
    }

    devTab.checkDevMode();

    // 1. No active Gemini tab -> shows clear message and skips executeScript
    await devTab.triggerDomDump();
    assert.equal(executedScripts.length, 0);
    assert.match(elements['dev-dump-status'].textContent, /gemini\.google\.com/i);

    // 2. Gemini home page (not inside a conversation) -> shows error and skips executeScript
    setActiveGeminiTabs([{ id: 77, url: 'https://gemini.google.com/u/0/app' }]);
    await devTab.triggerDomDump();
    assert.equal(executedScripts.length, 0);
    assert.match(elements['dev-dump-status'].textContent, /conversation/i);
    assert.equal(elements['dev-dump-status'].style.color, '#f87171');

    // 3. Active Gemini conversation -> injects dumper stack and runs dump with checkbox options
    setActiveGeminiTabs([{ id: 77, url: 'https://gemini.google.com/u/0/app/abc123' }]);
    elements['dev-dump-compact'].checked = true;
    elements['dev-dump-redact'].checked = true;
    await devTab.triggerDomDump();

    assert.equal(executedScripts.length, 2);
    assert.equal(executedScripts[0].target.tabId, 77);
    assert.deepEqual(toHost(executedScripts[0].files), toHost(popupDevLib.DOM_DUMPER_FILES));
    assert.equal(executedScripts[1].target.tabId, 77);
    assert.deepEqual(toHost(executedScripts[1].args), [{ compact: true, redact: true }]);
    assert.match(elements['dev-dump-status'].textContent, /body-1700000000000_full\.txt/);
    assert.match(elements['dev-dump-status'].textContent, /240 KB/);
    assert.equal(elements['dev-dump-dom-btn'].disabled, false);
  });

  it('persists and restores compact and anonymize checkbox states in chrome.storage.local', async (t) => {
    // 1. Toggling checkboxes saves prefs to local storage
    const h1 = createPopupDevHarness(t, {
      devResponse: { ok: true, isDev: true, sim: { enabled: false } }
    });
    h1.elements['dev-dump-compact'].checked = false;
    h1.elements['dev-dump-compact'].dispatchChange();
    h1.elements['dev-dump-redact'].checked = true;
    h1.elements['dev-dump-redact'].dispatchChange();

    const stored = await h1.chrome.storage.local.get([h1.popupDevLib.DEV_DUMP_PREFS_KEY]);
    assert.deepEqual(toHost(stored[h1.popupDevLib.DEV_DUMP_PREFS_KEY]), {
      compact: false,
      redact: true
    });

    // 2. Reopening popup restores saved checkbox states automatically
    const h2 = createPopupDevHarness(t, {
      devResponse: { ok: true, isDev: true, sim: { enabled: false } },
      localStorage: {
        [h1.popupDevLib.DEV_DUMP_PREFS_KEY]: { compact: false, redact: true }
      }
    });
    assert.equal(h2.elements['dev-dump-compact'].checked, false);
    assert.equal(h2.elements['dev-dump-redact'].checked, true);
  });
});

describe('dev/dom-dumper.js', () => {
  function makeMockNode(tag, { attrs = {}, text = '', children = [], html = null } = {}) {
    const attrMap = new Map(Object.entries(attrs));
    const node = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      parentElement: null,
      children: [],
      style: {},
      disabled: false,
      _text: text,
      _html: html,
      _removed: false,
      classList: {
        contains: (c) => (attrMap.get('class') || '').split(/\s+/).includes(c)
      },
      get textContent() {
        if (this.children.length > 0 && !this._text) {
          return this.children.map((c) => c.textContent).join(' ');
        }
        return this._text;
      },
      set textContent(v) {
        this._text = String(v);
        this.children = [];
      },
      get innerHTML() {
        if (this._html !== null) return this._html;
        if (this.children.length > 0) return this.children.map((c) => c.outerHTML).join('');
        return this._text;
      },
      set innerHTML(v) {
        this._html = String(v);
        this.children = [];
      },
      get outerHTML() {
        const attrsStr = [...attrMap.entries()]
          .map(([k, v]) => (v === '' ? k : `${k}="${v}"`))
          .join(' ');
        const open = attrsStr ? `<${tag} ${attrsStr}>` : `<${tag}>`;
        return `${open}${this.innerHTML}</${tag}>`;
      },
      get attributes() {
        return [...attrMap.entries()].map(([name, value]) => ({ name, value }));
      },
      get firstChild() {
        return this.children[0] || null;
      },
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => attrMap.set(k, String(v)),
      hasAttribute: (k) => attrMap.has(k),
      removeAttribute: (k) => attrMap.delete(k),
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        child.parentElement = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx === -1) this.children.push(child);
        else this.children.splice(idx, 0, child);
        return child;
      },
      remove() {
        this._removed = true;
        if (this.parentElement) {
          const idx = this.parentElement.children.indexOf(this);
          if (idx !== -1) this.parentElement.children.splice(idx, 1);
          this.parentElement = null;
        }
      },
      matches(sel) {
        return sel.split(',').some((rawPart) => {
          const part = rawPart.trim();
          if (!part) return false;
          if (part.includes(' ')) {
            const segments = part.split(/\s+/);
            if (!node.matches(segments[segments.length - 1])) return false;
            let cur = node.parentElement;
            for (let i = segments.length - 2; i >= 0; i--) {
              while (cur && !cur.matches(segments[i])) cur = cur.parentElement;
              if (!cur) return false;
              cur = cur.parentElement;
            }
            return true;
          }
          if (part.startsWith('.')) return node.classList.contains(part.slice(1));
          const tagMatch = part.match(/^([a-z0-9_-]+)/i);
          if (tagMatch && tagMatch[1].toLowerCase() !== tag.toLowerCase()) return false;
          const attrMatches = [...part.matchAll(/\[([a-z0-9_-]+)(?:="([^"]*)")?\]/gi)];
          if (attrMatches.length > 0) {
            return attrMatches.every(([, aName, aVal]) => {
              if (!attrMap.has(aName)) return false;
              return aVal === undefined ? true : attrMap.get(aName) === aVal;
            });
          }
          return Boolean(tagMatch);
        });
      },
      closest(sel) {
        let cur = this;
        while (cur) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      querySelectorAll(sel) {
        const res = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (ch.nodeType === 1 && ch.matches(sel)) res.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return res;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      cloneNode(deep) {
        const cloned = makeMockNode(tag, {
          attrs: Object.fromEntries(attrMap.entries()),
          text: this._text,
          html: this._html
        });
        if (deep) {
          for (const ch of this.children) {
            if (ch.nodeType === 1) cloned.appendChild(ch.cloneNode(true));
          }
        }
        return cloned;
      },
      dispatchEvent: () => true,
      click: () => {}
    };
    for (const ch of children) node.appendChild(ch);
    return node;
  }

  it('serializeNode() strips scripts/styles/large SVGs in compact mode and redacts PII in redact mode', (t) => {
    const env = createExtensionSandbox({ scripts: ['dev/dom-dumper.js'] });
    t.after(() => env.cleanup());
    const dumper = env.context.GeminiDevDomDumper;

    const root = makeMockNode('div', {
      children: [
        makeMockNode('script', { text: 'window.__SECRET__ = 123;' }),
        makeMockNode('style', { text: 'body { color: red; }' }),
        makeMockNode('svg', {
          attrs: { viewBox: '0 0 24 24' },
          html: `<path d="${'M0 0 '.repeat(60)}"/>`
        }),
        makeMockNode('div', {
          attrs: { 'data-testid': 'user-prompt-bubble' },
          text: 'My secret prompt for alice@example.com'
        }),
        makeMockNode('div', {
          attrs: { 'data-test-id': 'conversation' },
          children: [
            makeMockNode('a', {
              attrs: {
                href: '/u/0/app/conv987654',
                'aria-label': 'Private Project Chat',
                jslog: '186014;BardVeMetadataKey:W251bGwsImNfYWJjMTIzIl0=;mutable:true'
              },
              children: [
                makeMockNode('span', {
                  attrs: { 'data-test-id': 'conversation-title' },
                  text: 'Private Project Chat'
                })
              ]
            }),
            makeMockNode('button', {
              attrs: { 'aria-label': 'Autres options pour Private Project Chat' }
            })
          ]
        }),
        makeMockNode('button', {
          attrs: {
            'data-test-id': 'bard-mode-menu-button',
            jslog: '999;BardVeMetadataKey:KEEP_MODEL_KEY'
          }
        }),
        makeMockNode('div', {
          attrs: { 'data-conversation-id': 'c_deadbeef1234', 'data-model-response-turn-id': 'rc_abcdef987654' }
        }),
        makeMockNode('span', {
          attrs: { class: 'gem-folder-name' },
          text: 'Secret Work Folder'
        }),
        makeMockNode('img', {
          attrs: { src: `data:image/png;base64,${'A'.repeat(200)}`, alt: 'Profile alice@example.com' }
        })
      ]
    });

    const compactAndRedacted = dumper.serializeNode(root, { compact: true, redact: true });
    assert.ok(!compactAndRedacted.includes('window.__SECRET__'), 'script must be stripped');
    assert.ok(!compactAndRedacted.includes('color: red'), 'style must be stripped');
    assert.ok(compactAndRedacted.includes('<!-- svg paths stripped -->'), 'large svg paths stripped');
    assert.ok(compactAndRedacted.includes('data:image/png;[truncated'), 'huge data URI truncated');
    assert.ok(!compactAndRedacted.includes('My secret prompt'), 'user prompt text redacted');
    assert.ok(!compactAndRedacted.includes('Private Project Chat'), 'conversation title redacted everywhere including button aria-label');
    assert.ok(compactAndRedacted.includes('[REDACTED_ACTION_LABEL]'), 'conversation button aria-label replaced');
    assert.ok(!compactAndRedacted.includes('W251bGwsImNfYWJjMTIzIl0='), 'conversation jslog BardVeMetadataKey redacted');
    assert.ok(compactAndRedacted.includes('BardVeMetadataKey:KEEP_MODEL_KEY'), 'model button BardVeMetadataKey preserved');
    assert.ok(!compactAndRedacted.includes('Secret Work Folder'), 'folder name redacted');
    assert.ok(!compactAndRedacted.includes('conv987654'), 'conversation ID redacted in href');
    assert.ok(!compactAndRedacted.includes('c_deadbeef1234'), 'data-conversation-id redacted');
    assert.ok(!compactAndRedacted.includes('rc_abcdef987654'), 'turn ID redacted');
    assert.ok(!compactAndRedacted.includes('alice@example.com'), 'email redacted everywhere');
    assert.ok(compactAndRedacted.includes('[REDACTED_EMAIL]'));

    // Compact mode truncates long conversation lists to max 4 rows while keeping pinned/active rows
    const convList = makeMockNode('div', {
      children: Array.from({ length: 10 }, (_, idx) =>
        makeMockNode('div', {
          attrs: {
            'data-test-id': 'conversation',
            ...(idx === 7 ? { 'data-pinned': 'true' } : {})
          },
          text: `Chat ${idx}`
        })
      )
    });
    const compactListHtml = dumper.serializeNode(convList, { compact: true, redact: false });
    const keptRows = compactListHtml.match(/data-test-id="conversation"/g) || [];
    assert.equal(keptRows.length, 4, 'compact mode should keep at most 4 conversation rows per list');
    assert.ok(compactListHtml.includes('data-pinned="true"'), 'pinned example row should be preserved');
  });

  it('runDomDump() captures interactive menus & sidebar toggle and restores initial sidebar state', async (t) => {
    const body = makeMockNode('body');
    const htmlEl = makeMockNode('html', {
      attrs: { lang: 'en', 'data-gem-bubbles': 'true', 'data-gem-hide-filed-recents': 'true' }
    });

    let sidebarOpen = true;
    const sidebarHost = makeMockNode('div', { attrs: { 'data-test-id': 'side-nav' } });
    const closeSidebarBtn = makeMockNode('button', { attrs: { 'data-test-id': 'side-nav-close-button' } });
    const openSidebarBtn = makeMockNode('button', { attrs: { 'data-test-id': 'side-nav-open-button' } });
    closeSidebarBtn.click = () => {
      sidebarOpen = false;
    };
    openSidebarBtn.click = () => {
      sidebarOpen = true;
    };

    const modeBtn = makeMockNode('button', {
      attrs: { 'data-test-id': 'bard-mode-menu-button' },
      text: 'Gemini 4 Neon'
    });
    // First row is filed/hidden -> dumper must skip it and pick the visible row
    const hiddenFiledRow = makeMockNode('div', {
      attrs: { 'data-test-id': 'conversation', 'data-gem-filed': 'true' }
    });
    const hiddenFiledBtn = makeMockNode('button', { attrs: { 'data-test-id': 'actions-menu-button' } });
    let hiddenFiledBtnClicked = false;
    hiddenFiledBtn.click = () => {
      hiddenFiledBtnClicked = true;
    };
    hiddenFiledRow.appendChild(hiddenFiledBtn);

    const convRow = makeMockNode('div', { attrs: { 'data-test-id': 'conversation' } });
    const convActionsBtn = makeMockNode('button', { attrs: { 'data-test-id': 'actions-menu-button' } });
    convRow.appendChild(convActionsBtn);
    sidebarHost.appendChild(hiddenFiledRow);
    sidebarHost.appendChild(convRow);

    const modelResp = makeMockNode('div', { attrs: { 'data-test-id': 'model-response' } });
    const moreBtn = makeMockNode('button', { attrs: { 'data-testid': 'response-more-button' } });
    modelResp.appendChild(moreBtn);

    body.appendChild(sidebarHost);
    body.appendChild(modeBtn);
    body.appendChild(modelResp);

    const openPortals = [];
    const openPortal = (items) => {
      const portal = makeMockNode('div', { attrs: { 'data-base-ui-portal': '' } });
      const menu = makeMockNode('div', { attrs: { role: 'menu', 'data-open': '' } });
      for (const item of items) menu.appendChild(item);
      portal.appendChild(menu);
      body.appendChild(portal);
      openPortals.push(portal);
      return portal;
    };

    const clearPortals = () => {
      while (openPortals.length > 0) {
        openPortals.pop().remove();
      }
    };

    const thinkingTrigger = makeMockNode('div', {
      attrs: { role: 'menuitem', 'aria-haspopup': 'menu', value: 'thinking_level' },
      text: 'Thinking'
    });
    thinkingTrigger.click = () => {
      const subPortal = makeMockNode('div', { attrs: { 'data-base-ui-portal': '' } });
      const subMenu = makeMockNode('div', {
        attrs: { role: 'menu', 'data-nested': '', 'data-open': '' },
        children: [makeMockNode('div', { attrs: { role: 'menuitemradio', 'aria-checked': 'true' }, text: 'High' })]
      });
      subPortal.appendChild(subMenu);
      body.appendChild(subPortal);
      openPortals.push(subPortal);
    };

    modeBtn.click = () => {
      openPortal([
        makeMockNode('div', { attrs: { role: 'menuitemradio', 'aria-checked': 'true' }, text: 'Pro' }),
        thinkingTrigger
      ]);
    };
    convActionsBtn.click = () => {
      openPortal([
        makeMockNode('div', { attrs: { role: 'menuitem' }, text: 'Pin' }),
        makeMockNode('div', { attrs: { role: 'menuitem' }, text: 'Rename' })
      ]);
    };
    moreBtn.click = () => {
      openPortal([
        makeMockNode('div', { attrs: { role: 'menuitem', 'data-test-id': 'branch-button' }, text: 'Branch' })
      ]);
    };

    body.dispatchEvent = (ev) => {
      if (ev && ev.key === 'Escape') clearPortals();
      return true;
    };

    const docMock = {
      documentElement: htmlEl,
      body,
      activeElement: body,
      querySelector: (sel) => body.querySelector(sel),
      querySelectorAll: (sel) => body.querySelectorAll(sel),
      createElement: (tag) => makeMockNode(tag)
    };

    const env = createExtensionSandbox({ document: docMock, scripts: [] });
    t.after(() => env.cleanup());

    env.context.window = env.context;
    env.context.location = { pathname: '/u/0/app/chat123', search: '' };
    env.context.innerWidth = 1440;
    env.context.innerHeight = 900;
    env.context.KeyboardEvent = class {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    };
    env.context.MouseEvent = class {
      constructor(type, init = {}) {
        this.type = type;
        Object.assign(this, init);
      }
    };
    env.context.GeminiDomAdapter = {
      MODE_SWITCHER_BTN_SELECTOR: 'button[data-test-id="bard-mode-menu-button"]',
      isSidebarOpen: () => sidebarOpen,
      getSidebarHost: () => sidebarHost,
      getSidebarCloseButton: () => (sidebarOpen ? closeSidebarBtn : null),
      getSidebarOpenButton: () => (!sidebarOpen ? openSidebarBtn : null),
      getConversationsContainer: () => sidebarHost,
      getConversationRows: () => [hiddenFiledRow, convRow],
      getConversationActionsButton: (row) => (row === hiddenFiledRow ? hiddenFiledBtn : convActionsBtn),
      isElementVisiblyRendered: (row) => row !== hiddenFiledRow,
      isConversationRowPinned: () => false,
      getAllModelResponses: () => [modelResp],
      getResponseActionBar: () => modelResp,
      getActiveConversationActionsButton: () => null,
      getTopBarDockTarget: () => null,
      getOpenMenus: () => openPortals.map((p) => p.querySelector('[role="menu"]')).filter(Boolean),
      getMenuItems: (c) => c.querySelectorAll('[role="menuitem"], [role="menuitemradio"]'),
      readMenuItemLabels: (el) => ({ label: el.textContent, sublabel: '' }),
      getAllIconNames: () => [],
      extractVisibleText: (el) => el.textContent,
      diagnose: () => ({ architecture: 'react-islands', ok: true, checks: { isZeroState: false }, missing: [] })
    };

    env.loadScript('dev/dom-dumper.js');
    const result = await env.context.GeminiDevDomDumper.runDomDump({
      compact: true,
      redact: false,
      download: false,
      doc: docMock,
      win: env.context
    });

    assert.equal(result.ok, true);
    assert.match(result.filename, /^body-\d+_full\.txt$/);
    assert.equal(sidebarOpen, true, 'initial open sidebar state must be restored');
    assert.equal(openPortals.length, 0, 'all temporary overlays must be closed afterwards');

    const byName = Object.fromEntries(toHost(result.sectionSummary).map((s) => [s.name, s.status]));
    assert.equal(byName.BASE_BODY, 'captured');
    assert.equal(byName.MODEL_SWITCHER_MENU, 'captured');
    assert.equal(byName.THINKING_LEVEL_SUBMENU, 'captured');
    assert.equal(byName.RESPONSE_MORE_MENU, 'captured');
    assert.equal(byName.SIDEBAR_OPEN, 'included_in_base_body');
    assert.equal(byName.SIDEBAR_CONVERSATION_ACTIONS_MENU, 'captured');
    assert.equal(hiddenFiledBtnClicked, false, 'hidden filed row actions button must be skipped');
    assert.equal(byName.SIDEBAR_COLLAPSED, 'captured');

    // Verify inert Base UI portals are ignored by findOpenOverlayRoots
    const inertPortal = makeMockNode('div', {
      attrs: { 'data-base-ui-portal': '', 'data-base-ui-inert': '' },
      children: [makeMockNode('div', { attrs: { role: 'menu', 'data-open': '' }, text: 'Stale' })]
    });
    const activePortal = makeMockNode('div', {
      attrs: { 'data-base-ui-portal': '' },
      children: [makeMockNode('div', { attrs: { role: 'menu', 'data-open': '' }, text: 'Active' })]
    });
    body.appendChild(inertPortal);
    body.appendChild(activePortal);
    const detectedPortals = env.context.GeminiDevDomDumper.findOpenOverlayRoots(docMock);
    assert.equal(detectedPortals.length, 1);
    assert.equal(detectedPortals[0], activePortal);
    inertPortal.remove();
    activePortal.remove();
    assert.ok(result.report.includes('"architecture": "react-islands"'));
    assert.ok(result.report.includes('Branch'));
    assert.ok(result.report.includes('High'));
  });

  it('runDomDump() handles /usage pages cleanly without clicking chat menus', async (t) => {
    const body = makeMockNode('body', { text: 'Usage 42%' });
    const docMock = {
      documentElement: makeMockNode('html'),
      body,
      activeElement: body,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: (tag) => makeMockNode(tag)
    };
    const env = createExtensionSandbox({ document: docMock, scripts: ['dev/dom-dumper.js'] });
    t.after(() => env.cleanup());
    env.context.window = env.context;
    env.context.location = { pathname: '/u/0/usage', search: '' };

    const result = await env.context.GeminiDevDomDumper.runDomDump({
      compact: true,
      redact: false,
      download: false,
      doc: docMock,
      win: env.context
    });

    assert.equal(result.ok, true);
    assert.match(result.filename, /^body-\d+_usage\.txt$/);
    assert.equal(result.capturedCount, 1);
    assert.equal(result.totalSections, 1);
    assert.ok(result.report.includes('"isUsagePage": true'));
  });
});
