import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function makeDomNode(tag = 'div', id = '', attrsInit = {}) {
  const classes = new Set();
  const attrs = new Map();
  const styleProps = new Map();
  const children = [];
  const listeners = new Map();

  for (const [k, v] of Object.entries(attrsInit)) {
    attrs.set(k, String(v));
  }

  let rawInnerHtml = '';
  const styleProxy = new Proxy(
    {
      setProperty(k, v) {
        styleProps.set(k, String(v));
      },
      removeProperty(k) {
        styleProps.delete(k);
      },
      getPropertyValue(k) {
        return styleProps.get(k) || '';
      }
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return styleProps.get(String(prop)) || '';
      },
      set(target, prop, value) {
        styleProps.set(String(prop), String(value));
        return true;
      }
    }
  );

  const el = {
    tagName: tag.toUpperCase(),
    id,
    title: '',
    value: '',
    textContent: '',
    innerText: '',
    hidden: false,
    parentElement: null,
    children,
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
      return rawInnerHtml;
    },
    set innerHTML(val) {
      rawInnerHtml = String(val || '');
      // Lightweight parse of key id/attribute tags needed for modal/widget queries
      children.length = 0;
      const tagRe = /<(div|span|button|select|strong|svg|circle|p|input)([^>]*)>/gi;
      let m;
      while ((m = tagRe.exec(rawInnerHtml)) !== null) {
        const subTag = m[1];
        const attrStr = m[2] || '';
        const idMatch = attrStr.match(/\bid="([^"]+)"/);
        const sub = makeDomNode(subTag, idMatch ? idMatch[1] : '');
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
    contains(target) {
      if (target === el) return true;
      for (const c of children) {
        if (c.contains(target)) return true;
      }
      return false;
    },
    matches(sel) {
      const parts = String(sel)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return parts.some((p) => {
        if (p.startsWith('#')) return el.id === p.slice(1);
        if (p.startsWith('.')) return classes.has(p.slice(1));
        const attrMatch = p.match(/^\[([a-zA-Z0-9_-]+)="([^"]*)"\]$/);
        if (attrMatch) return el.getAttribute(attrMatch[1]) === attrMatch[2];
        return el.tagName.toLowerCase() === p.toLowerCase();
      });
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches && cur.matches(sel)) return cur;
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
      for (const fn of listeners.get(evt.type) || []) {
        fn(evt);
      }
      return true;
    },
    click() {
      for (const fn of listeners.get('click') || []) {
        fn({ target: el, preventDefault() {}, stopPropagation() {} });
      }
    }
  };
  return el;
}

function createUsageTrackerEnv(t, { localStorage = {}, sendMessageHandler = null } = {}) {
  const htmlEl = makeDomNode('html');
  const bodyEl = makeDomNode('body');
  htmlEl.appendChild(bodyEl);

  const sidebarContainer = makeDomNode('div', '');
  sidebarContainer.className = 'sidenav-with-history-container';
  const topActionList = makeDomNode('div', '');
  topActionList.className = 'top-action-list';
  sidebarContainer.appendChild(topActionList);
  bodyEl.appendChild(sidebarContainer);

  const menuBtnContainer = makeDomNode('div', '');
  menuBtnContainer.className = 'side-nav-menu-button';
  bodyEl.appendChild(menuBtnContainer);

  const docListeners = new Map();
  const documentMock = {
    readyState: 'complete',
    hidden: false,
    documentElement: htmlEl,
    body: bodyEl,
    createElement: (tag) => makeDomNode(tag),
    getElementById(id) {
      return htmlEl.querySelector(`#${id}`);
    },
    querySelector(sel) {
      if (sel.includes('.top-action-list')) return topActionList;
      if (sel.includes('.side-nav-menu-button')) return menuBtnContainer;
      return htmlEl.querySelector(sel);
    },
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

  const winListeners = new Map();
  const env = createExtensionSandbox({
    chromeOptions: { localStorage },
    document: documentMock,
    location: { href: 'https://gemini.google.com/u/0/app', pathname: '/u/0/app', search: '' },
    scripts: []
  });
  const chrome = env.chrome;
  const sentMessages = [];
  chrome.runtime.sendMessage = (msg, cb) => {
    sentMessages.push(msg);
    if (sendMessageHandler) {
      sendMessageHandler(msg, (resp) => {
        if (typeof cb === 'function') cb(resp);
      });
    } else if (typeof cb === 'function') {
      cb({ started: true, mode: 'fetch', accountIndex: '0' });
    }
  };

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
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    }
  });

  env.loadScript('src/shared/utils.js');
  env.loadScript('src/content/usage-modal.js');
  env.loadScript('src/content/usage-tracker.js');

  t.after(() => {
    try {
      env.context.__gemContentTeardown?.();
    } catch (_) {}
    env.cleanup();
  });

  return { env, chrome, documentMock, sentMessages };
}

describe('usage-tracker.js + usage-modal.js + popup-quota.js', () => {
  it('B1: does NOT re-lock isExtractionInProgress or restart spinners when silent fetch responds after SYNC_USAGE_DATA', (t) => {
    const t0 = Date.now();
    let callCount = 0;
    const { env, chrome, documentMock, sentMessages } = createUsageTrackerEnv(t, {
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } },
        usage_0: {
          timestamp: t0,
          accountIndex: '0',
          current: { percentage: 10, resetTime: '18:00', resetsAtEpochMs: t0 + 3600000 },
          weekly: { percentage: 5, resetTime: 'Monday at 09:00' }
        }
      },
      sendMessageHandler(msg, respond) {
        if (msg.action === 'REQUEST_USAGE_REFRESH') {
          callCount++;
          // Simulate exact silent-fetch ordering: SYNC_USAGE_DATA arrives BEFORE sendMessage callback
          chrome.runtime.onMessage.emit({
            action: 'SYNC_USAGE_DATA',
            accountIndex: '0',
            data: {
              timestamp: Date.now(),
              accountIndex: '0',
              current: { percentage: 25, resetTime: '18:00', resetsAtEpochMs: t0 + 3600000 },
              weekly: { percentage: 12, resetTime: 'Monday at 09:00' }
            }
          });
          respond({ started: true, mode: 'fetch', accountIndex: '0' });
        }
      }
    });

    const refreshBtn = documentMock.getElementById('gem-sidebar-refresh-btn');
    assert.ok(refreshBtn, 'sidebar refresh button should be mounted');

    // First manual refresh
    refreshBtn.click();
    assert.equal(callCount, 1);
    assert.equal(
      refreshBtn.classList.contains('spinning'),
      false,
      'spinner must NOT be restarted after silent fetch callback'
    );

    const modalRefreshBtn = documentMock.getElementById('gem-modal-refresh-btn');
    assert.equal(
      modalRefreshBtn.classList.contains('spinning'),
      false,
      'modal spinner must NOT be restarted after silent fetch callback'
    );

    // Second refresh (non-forced via modal or subsequent click) must NOT be blocked by stuck lock
    refreshBtn.click();
    assert.equal(callCount, 2, 'subsequent refresh must proceed without being locked for 18s');
    assert.equal(sentMessages.filter((m) => m.action === 'REQUEST_USAGE_REFRESH').length, 2);

    // Ensure modal backdrop carries data-gem-ext-dialog="true"
    assert.equal(
      documentMock.getElementById('gem-usage-modal-backdrop')?.getAttribute('data-gem-ext-dialog'),
      'true'
    );
    void env;
  });

  it('B5: shows an error toast when a manual Refresh fails (HTTP 503 / auth redirect)', (t) => {
    const t0 = Date.now();
    const { documentMock } = createUsageTrackerEnv(t, {
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } },
        usage_0: {
          timestamp: t0,
          accountIndex: '0',
          current: { percentage: 10, resetTime: '18:00', resetsAtEpochMs: t0 + 3600000 }
        }
      },
      sendMessageHandler(msg, respond) {
        if (msg.action === 'REQUEST_USAGE_REFRESH') {
          respond({ started: false, mode: 'fetch', reason: 'fetch_http_503', accountIndex: '0' });
        }
      }
    });

    const refreshBtn = documentMock.getElementById('gem-sidebar-refresh-btn');
    refreshBtn.click();

    assert.equal(refreshBtn.classList.contains('spinning'), false);
    const toast = documentMock.getElementById('gem-shared-toast');
    assert.ok(toast, 'error toast should be shown on manual refresh failure');
    const toastText =
      toast.textContent || toast.children.map((c) => c.textContent || '').join(' ');
    assert.match(toastText, /HTTP 503/);
  });

  it('P3: __gemContentTeardown removes sidebar widget, circle widget, and usage modal backdrop from DOM', (t) => {
    const t0 = Date.now();
    const { env, documentMock } = createUsageTrackerEnv(t, {
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } },
        usage_0: {
          timestamp: t0,
          accountIndex: '0',
          current: { percentage: 15, resetTime: '18:00', resetsAtEpochMs: t0 + 3600000 }
        }
      }
    });

    assert.ok(documentMock.getElementById('gem-usage-sidebar-widget'));
    assert.ok(documentMock.getElementById('gem-usage-circle-widget'));
    assert.ok(documentMock.getElementById('gem-usage-modal-backdrop'));

    env.context.__gemContentTeardown();

    assert.equal(documentMock.getElementById('gem-usage-sidebar-widget'), null);
    assert.equal(documentMock.getElementById('gem-usage-circle-widget'), null);
    assert.equal(documentMock.getElementById('gem-usage-modal-backdrop'), null);
    assert.equal(documentMock.documentElement.getAttribute('data-gem-sidebar-open'), null);
  });

  it('B7: disabling and re-enabling Usage Tracker at runtime hides widgets and triggers stale refresh on re-enable', async (t) => {
    const { chrome, documentMock, sentMessages } = createUsageTrackerEnv(t, {
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } }
      }
    });

    // Disable at runtime
    await chrome.storage.local.set({
      customizerSettings: { modules: { usageTrackerEnabled: false } }
    });
    assert.equal(documentMock.getElementById('gem-usage-sidebar-widget').style.display, 'none');

    // Re-enable at runtime with no cached usage -> should schedule initial refresh (~500ms)
    const beforeCount = sentMessages.filter((m) => m.action === 'REQUEST_USAGE_REFRESH').length;
    await chrome.storage.local.set({
      customizerSettings: { modules: { usageTrackerEnabled: true } }
    });
    await new Promise((r) => setTimeout(r, 600));
    const afterCount = sentMessages.filter((m) => m.action === 'REQUEST_USAGE_REFRESH').length;
    assert.ok(afterCount > beforeCount, 're-enabling with missing usage data should trigger fetch');
  });

  it('B5 (popup): stops spinner on mode=fetch and displays inline error message on failed manual refresh', (t) => {
    const elements = {};
    const ids = [
      'popup-acc',
      'popup-cur-tag',
      'popup-cur-fill',
      'popup-countdown',
      'popup-reset-clock',
      'popup-week-tag',
      'popup-week-fill',
      'popup-week-reset',
      'popup-refresh-btn',
      'popup-refresh-status',
      'popup-interval-select',
      'popup-prompt-select',
      'quota-models-scan-btn',
      'quota-model-overrides-list',
      'popup-cur-marker',
      'popup-week-marker'
    ];
    for (const id of ids) {
      elements[id] = makeDomNode('div', id);
    }

    const documentMock = {
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => makeDomNode(tag)
    };

    let nextResponse = { started: false, mode: 'fetch', reason: 'fetch_auth_redirect' };
    const env = createExtensionSandbox({
      chromeOptions: { localStorage: {} },
      document: documentMock,
      scripts: []
    });
    env.chrome.runtime.sendMessage = (_msg, cb) => {
      if (typeof cb === 'function') cb(nextResponse);
    };
    env.context.window = env.context;
    env.loadScript('src/shared/utils.js');
    env.loadScript('src/popup/popup-quota.js');
    t.after(() => env.cleanup());

    const ctx = {
      utils: env.context.GeminiCustomizerUtils,
      activeAccountForUrl: '0',
      currentSettings: { quota: { modelPromptThresholds: {} } },
      discoveredCatalog: { models: [] },
      modules: {},
      ensureQuotaSettings: () => ({ modelPromptThresholds: {} }),
      saveSettings: () => {},
      resolveActivePopupAccount: (cb) => cb('0')
    };

    env.context.GeminiPopupQuota.initPopupQuota(ctx);

    // 1. Failure -> spinner stops and inline error is displayed
    elements['popup-refresh-btn'].click();
    assert.equal(elements['popup-refresh-btn'].classList.contains('spinning'), false);
    assert.equal(elements['popup-refresh-status'].classList.contains('is-error'), true);
    assert.match(elements['popup-refresh-status'].textContent, /sign in/i);

    // 2. Success with mode === 'fetch' -> spinner stops and error clears immediately
    nextResponse = { started: true, mode: 'fetch', accountIndex: '0' };
    elements['popup-refresh-btn'].click();
    assert.equal(elements['popup-refresh-btn'].classList.contains('spinning'), false);
    assert.equal(elements['popup-refresh-status'].textContent, '');
  });

  it('auto-refreshes with trigger=stale_focus on tab return when last update is >= 1h old, without overlapping Ready to reset', (t) => {
    const now = Date.now();
    // 1. Fresh (< 1h old, 25 min ago) -> returning to tab must NOT trigger refresh
    const { documentMock: freshDoc, sentMessages: freshMsgs } = createUsageTrackerEnv(t, {
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } },
        usage_0: {
          timestamp: now - 25 * 60 * 1000,
          accountIndex: '0',
          current: { percentage: 20, resetTime: '23:00', resetsAtEpochMs: now + 4 * 3600 * 1000 }
        }
      }
    });
    freshDoc.hidden = false;
    freshDoc.dispatchEvent({ type: 'visibilitychange' });
    assert.equal(freshMsgs.filter((m) => m.trigger === 'stale_focus').length, 0);

    // 2. Stale (> 1h old, 75 min ago) -> returning to tab MUST trigger stale_focus refresh
    const { documentMock: staleDoc, sentMessages: staleMsgs } = createUsageTrackerEnv(t, {
      localStorage: {
        customizerSettings: { modules: { usageTrackerEnabled: true } },
        usage_0: {
          timestamp: now - 75 * 60 * 1000,
          accountIndex: '0',
          current: { percentage: 20, resetTime: '23:00', resetsAtEpochMs: now + 3 * 3600 * 1000 }
        }
      }
    });
    staleDoc.hidden = false;
    staleDoc.dispatchEvent({ type: 'visibilitychange' });
    const staleReqs = staleMsgs.filter((m) => m.trigger === 'stale_focus');
    assert.equal(staleReqs.length, 1);
    assert.equal(staleReqs[0].force, false);
  });

  it('disables modal global prompt select and labels progress when per-model override is active, and re-enables when toggle is OFF', async (t) => {
    const now = Date.now();
    const { env, chrome, documentMock } = createUsageTrackerEnv(t, {
      localStorage: {
        promptRefreshThreshold: 3,
        promptProgress: 0.2,
        customizerSettings: {
          modules: { usageTrackerEnabled: true },
          quota: {
            perModelOverridesEnabled: true,
            modelPromptThresholds: { pro: 5 }
          }
        },
        usage_0: {
          timestamp: now,
          accountIndex: '0',
          current: { percentage: 10, resetTime: '23:00', resetsAtEpochMs: now + 4 * 3600 * 1000 }
        }
      }
    });

    env.context.GeminiModelSwitcher = {
      getActiveModelInfo: () => ({ modelSlug: 'pro', label: 'Pro', buttonLabel: 'Pro' })
    };

    // Re-sync modal with active model Pro -> override (5) disables global select & tags progress
    await chrome.storage.local.set({ promptProgress: 0.4 });
    const promptSelect = documentMock.getElementById('gem-modal-prompt-select');
    const promptProgress = documentMock.getElementById('gem-modal-prompt-progress');
    assert.equal(promptSelect.disabled, true);
    assert.match(promptProgress.textContent, /2 \/ 5 \(Pro\)/);

    // Turning perModelOverridesEnabled OFF re-enables global select & falls back to global 3
    await chrome.storage.local.set({
      customizerSettings: {
        modules: { usageTrackerEnabled: true },
        quota: {
          perModelOverridesEnabled: false,
          modelPromptThresholds: { pro: 5 }
        }
      }
    });
    assert.equal(promptSelect.disabled, false);
    assert.equal(promptProgress.textContent, '1 / 3');
  });
});
