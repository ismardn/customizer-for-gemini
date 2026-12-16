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
        const m = remaining.match(
          /^\[([a-zA-Z0-9_-]+)(?:([\^*$|~]?=)"([^"]*)"(?:\s+i)?)?\]/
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
        } else if (op === '^=') {
          if (actual === null) return false;
          const a = caseInsensitive ? actual.toLowerCase() : actual;
          const e = caseInsensitive ? expected.toLowerCase() : expected;
          if (!a.startsWith(e)) return false;
        } else if (op === '$=') {
          if (actual === null) return false;
          const a = caseInsensitive ? actual.toLowerCase() : actual;
          const e = caseInsensitive ? expected.toLowerCase() : expected;
          if (!a.endsWith(e)) return false;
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
    hidden: false,
    disabled: false,
    offsetParent: {},
    clientHeight: 500,
    scrollHeight: 600,
    scrollTop: 0,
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
      const idRe = /<([a-zA-Z0-9_-]+)([^>]*?\bid="([^"]+)"[^>]*)>/g;
      let m;
      while ((m = idRe.exec(rawHtml)) !== null) {
        const sub = makeNode(m[1], m[3]);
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
    prepend(child) {
      if (child.parentElement) child.remove();
      child.parentElement = el;
      children.unshift(child);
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
    blur() {},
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
      for (const fn of listeners.get(evt.type) || []) fn(evt);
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

function buildReactIslandsDom({ collapsed = false, zeroState = false } = {}) {
  const htmlEl = makeNode('html');
  const bodyEl = makeNode('body', '', {
    class: collapsed ? 'lr26 dark-theme' : 'lr26 chat-app-side-nav-open dark-theme'
  });
  htmlEl.appendChild(bodyEl);

  const chatApp = makeNode('chat-app', '', {
    class: collapsed ? 'lr26' : 'side-nav-open lr26'
  });
  const mainEl = makeNode('main', '', { class: 'chat-app' });
  const legacyHiddenMenu = makeNode('div', '', {
    'data-test-id': 'chat-app',
    class: 'side-nav-menu-button hidden'
  });
  mainEl.appendChild(legacyHiddenMenu);

  // React Sidebar Island
  const bardSidenav = makeNode('bard-sidenav', '', {
    class: collapsed ? 'collapsed' : 'sidenav-open'
  });
  const islandHost = makeNode('sidenav-island-host');
  const islandRoot = makeNode('div', '', { 'data-sidenav-island-root': '' });
  const sideNav = makeNode('div', '', {
    'data-test-id': 'side-nav',
    'data-collapsed': collapsed ? 'true' : 'false'
  });
  const sideNavInner = makeNode('div');

  // Header controls inside side-nav
  const headerBar = makeNode('div');
  const searchHeaderBtn = makeNode('button', '', { 'aria-label': 'Rechercher dans les discussions' });
  searchHeaderBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'search'));
  const toggleBtn = makeNode('button', '', {
    'data-test-id': collapsed ? 'side-nav-open-button' : 'side-nav-close-button',
    'aria-label': collapsed ? 'Ouvrir la barre latérale' : 'Fermer la barre latérale'
  });
  toggleBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'side_nav'));
  headerBar.appendChild(searchHeaderBtn);
  headerBar.appendChild(toggleBtn);
  sideNavInner.appendChild(headerBar);

  // Main <nav aria-label="Navigation">
  const navRoot = makeNode('nav', '', { 'aria-label': 'Navigation' });

  // Primary actions nav
  const primaryNav = makeNode('nav', '', { 'aria-label': "Menu d'actions principal" });
  const newChatWrap = makeNode('div');
  const newChatLink = makeNode('a', '', { 'data-test-id': 'new-chat-button', href: '/u/1/app' });
  newChatLink.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'gemini_chat'));
  newChatLink.appendChild(makeNode('bdi', '', {}, 'Nouvelle discussion'));
  newChatWrap.appendChild(newChatLink);
  const searchWrap = makeNode('div');
  const searchNavBtn = makeNode('button', '', { 'aria-haspopup': 'dialog' });
  searchNavBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'search'));
  searchNavBtn.appendChild(makeNode('bdi', '', {}, 'Rechercher dans les discussions'));
  searchWrap.appendChild(searchNavBtn);
  primaryNav.appendChild(newChatWrap);
  primaryNav.appendChild(searchWrap);
  navRoot.appendChild(primaryNav);

  // Scrollable viewport with extra nav, Notebooks section, and Chats section
  const viewport = makeNode('div', '', {
    'data-id': 'base-ui-_r_6_-viewport',
    'data-has-overflow-y': '',
    class: 'base-ui-disable-scrollbar'
  });

  // Extra shortcuts nav (Bibliothèque, Images (/image!), Planifié, Élèves, Plus)
  const extraNav = makeNode('nav', '', { 'aria-label': "Menu d'actions supplémentaire" });
  const addExtraLink = (href, icon, label) => {
    const wrap = makeNode('div');
    const a = makeNode('a', '', { href });
    a.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, icon));
    a.appendChild(makeNode('bdi', '', {}, label));
    wrap.appendChild(a);
    extraNav.appendChild(wrap);
    return { wrap, a };
  };
  const libItem = addExtraLink('/u/1/library', 'features', 'Bibliothèque');
  const imgItem = addExtraLink('/u/1/image', 'image_create', 'Images');
  const schedItem = addExtraLink('/u/1/scheduled', 'schedule', 'Planifié');
  const studItem = addExtraLink('/u/1/students', 'school', 'Élèves');
  const moreWrap = makeNode('div');
  const moreSpan = makeNode('span');
  const moreBtn = makeNode('button', '', { 'aria-label': "Plus d'options de navigation" });
  moreBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'more_horiz'));
  moreBtn.appendChild(makeNode('bdi', '', {}, 'Plus'));
  moreSpan.appendChild(moreBtn);
  moreWrap.appendChild(moreSpan);
  extraNav.appendChild(moreWrap);
  viewport.appendChild(extraNav);

  // Notebooks section
  const nbOuter = makeNode('div');
  const nbSection = makeNode('section');
  const nbHeader = makeNode('div');
  const nbTrigger = makeNode('button', '_r_2r_-trigger', {
    'aria-label': 'Activer/Désactiver Notebooks',
    'aria-expanded': 'true',
    'aria-controls': '_r_2r_-content'
  });
  nbTrigger.appendChild(makeNode('span', '', {}, 'Notebooks'));
  nbTrigger.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'keyboard_arrow_down'));
  nbHeader.appendChild(nbTrigger);
  const nbContent = makeNode('div', '_r_2r_-content');
  const nbNav = makeNode('nav', '', { 'aria-label': 'Notebooks' });
  const newNbBtn = makeNode('button');
  newNbBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'add_2'));
  newNbBtn.appendChild(makeNode('bdi', '', {}, 'Nouveau notebook'));
  nbNav.appendChild(newNbBtn);
  nbContent.appendChild(nbNav);
  nbSection.appendChild(nbHeader);
  nbSection.appendChild(nbContent);
  nbOuter.appendChild(nbSection);
  viewport.appendChild(nbOuter);

  // Chats section ("Tout" + Filter + Discussions récentes)
  const chatsSection = makeNode('section');
  const chatsHeader = makeNode('div');
  const chatsTrigger = makeNode('button', '_r_m_-trigger', {
    'aria-label': 'Activer/Désactiver Tout',
    'aria-expanded': 'true',
    'aria-controls': '_r_m_-content'
  });
  chatsTrigger.appendChild(makeNode('span', '', {}, 'Tout'));
  chatsHeader.appendChild(chatsTrigger);
  const filterBtn = makeNode('button', '', { 'aria-label': 'Filtrer' });
  filterBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'filter_alt'));
  chatsHeader.appendChild(filterBtn);

  const chatsContent = makeNode('div', '_r_m_-content');
  const convNav = makeNode('nav', '', { 'aria-label': 'Discussions récentes' });

  const makeConvRow = (convId, title, { pinned = false, active = false } = {}) => {
    const row = makeNode('div', '', { 'data-test-id': 'conversation' });
    const linkAttrs = {
      href: `/u/1/app/${convId}`,
      'data-conversation-id': `c_${convId}`
    };
    if (pinned) linkAttrs['aria-describedby'] = `pin-desc-${convId}`;
    if (active) {
      linkAttrs['aria-current'] = 'page';
      linkAttrs['data-status'] = 'active';
    }
    const a = makeNode('a', '', linkAttrs);
    const titleSpan = makeNode('span', '', { 'data-test-id': 'conversation-title' });
    titleSpan.appendChild(makeNode('bdi', '', {}, title));
    a.appendChild(titleSpan);
    row.appendChild(a);

    const actionsWrap = makeNode('div');
    let pinIcon = null;
    if (pinned) {
      pinIcon = makeNode('span', '', { 'aria-hidden': 'true' }, 'push_pin');
      actionsWrap.appendChild(pinIcon);
    }
    const actionsBtn = makeNode('button', '', {
      'data-test-id': 'actions-menu-button',
      'aria-label': `Autres options pour ${title}`,
      'aria-haspopup': 'menu'
    });
    actionsBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'more_vert'));
    actionsWrap.appendChild(actionsBtn);
    row.appendChild(actionsWrap);

    if (pinned) {
      row.appendChild(makeNode('span', `pin-desc-${convId}`, {}, 'Discussion épinglée'));
    }
    return { row, a, actionsBtn, pinIcon };
  };

  const convPinned = makeConvRow('4b4999cb200fff4', 'Pinned Project', { pinned: true });
  const convActive = makeConvRow('f456749c7bbc20bf', 'Active Chat', { active: true });
  convNav.appendChild(convPinned.row);
  convNav.appendChild(convActive.row);
  chatsContent.appendChild(convNav);
  chatsSection.appendChild(chatsHeader);
  chatsSection.appendChild(chatsContent);
  viewport.appendChild(chatsSection);
  navRoot.appendChild(viewport);

  // Activity & Location footer
  const footerWrap = makeNode('div');
  const activityLink = makeNode('a', '', {
    'data-test-id': 'desktop-bard-activity-control',
    href: 'https://myactivity.google.com/product/gemini?authuser=1',
    'aria-label': 'Activité dans les applications Gemini'
  });
  activityLink.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'history'));
  activityLink.appendChild(makeNode('bdi', '', {}, 'Activité'));
  const locFooter = makeNode('div', '', { 'data-test-id': 'location-footer' });
  footerWrap.appendChild(activityLink);
  footerWrap.appendChild(locFooter);
  navRoot.appendChild(footerWrap);

  sideNavInner.appendChild(navRoot);
  sideNav.appendChild(sideNavInner);
  islandRoot.appendChild(sideNav);
  islandHost.appendChild(islandRoot);
  bardSidenav.appendChild(islandHost);

  // React Chat Island
  const sidenavContent = makeNode('bard-sidenav-content');
  const routeIslandPage = makeNode('declared-route-island-page');
  const chatIslandRoot = makeNode('div', '', { 'data-chat-island-root': '' });
  const chatContainer = makeNode('div', '', {
    'data-test-id': 'chat-container',
    'data-zero-state': zeroState ? 'true' : 'false'
  });

  // Top-right 48px bar (temp-chat or conversation-actions)
  const topBar = makeNode('div');
  const topActionBtn = makeNode('button', '', {
    'data-test-id': zeroState ? 'temp-chat-button' : 'conversation-actions-menu-icon-button'
  });
  topBar.appendChild(topActionBtn);
  chatContainer.appendChild(topBar);

  const scrollport = makeNode('div', '', { 'data-chat-scrollport': '' });
  let userBubble = null;
  let modelResponse = null;
  let copyBtn = null;
  let retryBtn = null;
  let moreRespBtn = null;

  if (!zeroState) {
    const turnExchange = makeNode('div', '59105ee53f5824dc', {
      'data-testid': 'latest-turn-exchange'
    });
    const userSection = makeNode('section', '', { 'data-test-id': 'user-query' });
    userBubble = makeNode('div', '', { 'data-testid': 'user-prompt-bubble' });
    const userContent = makeNode('div', '', { 'data-testid': 'user-prompt-content' });
    userContent.appendChild(makeNode('p', '', {}, 'Hello Gemini'));
    userBubble.appendChild(userContent);
    userSection.appendChild(userBubble);

    modelResponse = makeNode('section', '', {
      'data-test-id': 'model-response',
      'data-turn-status': 'settled'
    });
    const contentHost = makeNode('div', '', {
      'data-model-response-turn-id': 'r_59105ee53f5824dc'
    });
    contentHost.appendChild(makeNode('p', '', {}, 'Here is the answer.'));
    const actionBar = makeNode('div', '', {
      'data-testid': 'chat-response-action-bar',
      role: 'toolbar'
    });
    retryBtn = makeNode('button', '', {
      'data-testid': 'response-regenerate-button',
      'aria-label': 'Rétablir'
    });
    retryBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'refresh'));
    copyBtn = makeNode('button', '', {
      'data-testid': 'response-copy-button',
      'aria-label': 'Copier la réponse'
    });
    copyBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'content_copy'));
    moreRespBtn = makeNode('button', 'base-ui-_r_7c_', {
      'data-testid': 'response-more-button',
      'aria-haspopup': 'menu',
      'aria-expanded': 'false'
    });
    moreRespBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'more_horiz'));

    actionBar.appendChild(retryBtn);
    actionBar.appendChild(copyBtn);
    actionBar.appendChild(moreRespBtn);
    modelResponse.appendChild(contentHost);
    modelResponse.appendChild(actionBar);

    turnExchange.appendChild(userSection);
    turnExchange.appendChild(modelResponse);
    scrollport.appendChild(turnExchange);
  }
  chatContainer.appendChild(scrollport);

  // Composer Dock with mode switcher button + mic ("Dicter") button
  const composerDock = makeNode('div', '', { 'data-chat-composer-dock': '' });
  const modeBtn = makeNode('button', 'base-ui-_r_39_', {
    'data-test-id': 'bard-mode-menu-button',
    'aria-label': 'Modèle sélectionné : Neon',
    'aria-expanded': 'false',
    'aria-haspopup': 'menu',
    jslog:
      '206752;track:impression;BardVeMetadataKey:W251bGwsWyJlNmZhNjA5YzNmYTI1NWMwIiwxXV0='
  });
  modeBtn.appendChild(makeNode('span', '', {}, 'Neon'));
  const arrowWrap = makeNode('span');
  arrowWrap.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'keyboard_arrow_down'));
  modeBtn.appendChild(arrowWrap);

  const micBtn = makeNode('button', '', { 'aria-label': 'Dicter' });
  micBtn.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'mic'));

  composerDock.appendChild(modeBtn);
  composerDock.appendChild(micBtn);
  chatContainer.appendChild(composerDock);

  chatIslandRoot.appendChild(chatContainer);
  routeIslandPage.appendChild(chatIslandRoot);
  sidenavContent.appendChild(routeIslandPage);

  mainEl.appendChild(bardSidenav);
  mainEl.appendChild(sidenavContent);
  chatApp.appendChild(mainEl);
  bodyEl.appendChild(chatApp);

  const doc = {
    readyState: 'complete',
    hidden: false,
    documentElement: htmlEl,
    body: bodyEl,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    getElementById: (id) => htmlEl.querySelector(`#${id}`),
    querySelector: (sel) => htmlEl.querySelector(sel),
    querySelectorAll: (sel) => htmlEl.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {}
  };

  return {
    htmlEl,
    bodyEl,
    doc,
    sideNav,
    navRoot,
    extraNav,
    libItem,
    imgItem,
    schedItem,
    studItem,
    moreWrap,
    moreBtn,
    nbOuter,
    nbSection,
    chatsSection,
    chatsHeader,
    convNav,
    convPinned,
    convActive,
    searchHeaderBtn,
    searchNavBtn,
    activityLink,
    locFooter,
    topBar,
    composerDock,
    modeBtn,
    micBtn,
    userBubble,
    modelResponse,
    copyBtn,
    retryBtn,
    moreRespBtn,
    toggleBtn
  };
}

describe('React / Base UI / StyleX Islands DOM Adapter & Module Integration', () => {
  it('diagnoses React Islands DOM cleanly and resolves all core slots (open & collapsed rail)', (t) => {
    const openDom = buildReactIslandsDom({ collapsed: false, zeroState: false });
    const env = createExtensionSandbox({
      document: openDom.doc,
      location: {
        href: 'https://gemini.google.com/u/1/app/f456749c7bbc20bf',
        pathname: '/u/1/app/f456749c7bbc20bf',
        search: ''
      },
      scripts: ['src/shared/utils.js', 'src/content/dom-adapter.js']
    });
    t.after(() => env.cleanup());

    const dom = env.context.GeminiDomAdapter;
    const report = dom.diagnose(openDom.doc);
    assert.equal(report.architecture, 'react-islands');
    assert.equal(report.ok, true, `Unexpected missing contracts: ${report.missing.join(', ')}`);
    assert.equal(report.checks.sidebarOpen, true);
    assert.equal(report.checks.conversationRowsCount, 2);
    assert.equal(report.checks.modeButtonLabel, 'Neon', 'must strip aria-hidden keyboard_arrow_down');
    assert.equal(report.checks.userBubblesCount, 1);
    assert.equal(report.checks.modelResponsesCount, 1);
    assert.equal(dom.getTopBarDockTarget(openDom.doc), openDom.topBar);
    assert.equal(dom.getSidebarCloseButton(openDom.doc), openDom.toggleBtn);

    // Pinned detection on React span[aria-hidden="true"] push_pin + aria-describedby
    assert.equal(dom.isConversationRowPinned(openDom.convPinned.row), true);
    assert.equal(dom.findNativePinIndicator(openDom.convPinned.row), openDom.convPinned.pinIcon);
    assert.equal(dom.isConversationRowPinned(openDom.convActive.row), false);

    // Active row lookup via [data-conversation-id] on inner <a> and aria-current="page"
    assert.equal(dom.findConversationRowById('4b4999cb200fff4', { doc: openDom.doc }), openDom.convPinned.row);
    assert.equal(
      dom.findConversationRowById(null, { allowActiveFallback: true, doc: openDom.doc }),
      openDom.convActive.row
    );
    assert.equal(dom.getConversationTitle(openDom.convPinned.row), 'Pinned Project');

    // Collapsed 52px rail: sidebarOpen=false, open button found, quota mounts inside side-nav rail
    const colDom = buildReactIslandsDom({ collapsed: true, zeroState: false });
    assert.equal(dom.isSidebarOpen(colDom.doc), false);
    assert.equal(dom.getSidebarOpenButton(colDom.doc), colDom.toggleBtn);
    const quotaMount = dom.getSidebarQuotaMount(colDom.doc);
    assert.equal(quotaMount.mode, 'island');
    assert.equal(quotaMount.circleContainer, colDom.navRoot.parentElement);
    assert.equal(quotaMount.circleBeforeNode, colDom.navRoot);
  });

  it('extracts Base UI portal model options, locked state, and nested thinking submenu accurately', (t) => {
    const domCtx = buildReactIslandsDom({ collapsed: false, zeroState: true });

    // Attach Base UI mode menu portal + nested thinking submenu portal under body
    const modePortal = makeNode('div', '_r_46_', { 'data-base-ui-portal': '' });
    const modeMenu = makeNode('div', '_r_37_', { role: 'menu', 'data-open': '' });

    const addModeOption = (idSuffix, label, sublabel, { checked = false, locked = false } = {}) => {
      const item = makeNode('div', '', {
        'data-test-id': `bard-mode-option-${idSuffix}`,
        role: 'menuitemradio',
        'aria-checked': checked ? 'true' : 'false'
      });
      if (checked) item.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'check_small'));
      if (locked) item.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'lock'));
      const textWrap = makeNode('div');
      textWrap.appendChild(makeNode('span', '', {}, label));
      textWrap.appendChild(makeNode('span', '', {}, sublabel));
      item.appendChild(textWrap);
      modeMenu.appendChild(item);
      return item;
    };

    addModeOption('8c46e95b1a07cecc', 'Auto', "S'adapte à vos besoins");
    addModeOption('56fdd199312815e2', 'Aide au quotidien', '4 Hydrogen');
    addModeOption('e6fa609c3fa255c0', 'Analyse plus approfondie', '4 Neon', { checked: true });
    addModeOption('upsell_MODE_CATEGORY_ULTRA', 'Code et tâches complexes', '4 Carbon', { locked: true });

    const thinkingTrigger = makeNode('div', 'base-ui-_r_4i_', {
      role: 'menuitem',
      'aria-haspopup': 'menu',
      'aria-controls': '_r_4g_',
      'aria-expanded': 'true',
      'data-popup-open': ''
    });
    const trigTexts = makeNode('div');
    trigTexts.appendChild(makeNode('span', '', {}, 'Niveau de réflexion'));
    trigTexts.appendChild(makeNode('span', '', {}, 'Bas'));
    thinkingTrigger.appendChild(trigTexts);
    thinkingTrigger.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'keyboard_arrow_right'));
    modeMenu.appendChild(thinkingTrigger);
    modePortal.appendChild(modeMenu);
    domCtx.bodyEl.appendChild(modePortal);

    // Nested thinking submenu portal
    const subPortal = makeNode('div', '_r_4r_', { 'data-base-ui-portal': '' });
    const subMenu = makeNode('div', '_r_4g_', { role: 'menu', 'data-open': '', 'data-nested': '' });
    const addLevel = (label, sublabel, checked) => {
      const item = makeNode('div', '', {
        role: 'menuitemradio',
        'aria-checked': checked ? 'true' : 'false'
      });
      if (checked) item.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'check_small'));
      const tw = makeNode('div');
      tw.appendChild(makeNode('span', '', {}, label));
      tw.appendChild(makeNode('span', '', {}, sublabel));
      item.appendChild(tw);
      subMenu.appendChild(item);
    };
    addLevel('Bas', 'Rapide et efficace', true);
    addLevel('Moyen', 'Équilibré', false);
    addLevel('Élevé', 'Très poussé', false);
    subPortal.appendChild(subMenu);
    domCtx.bodyEl.appendChild(subPortal);

    domCtx.modeBtn.setAttribute('aria-controls', '_r_37_');
    domCtx.modeBtn.setAttribute('aria-expanded', 'true');

    const env = createExtensionSandbox({
      document: domCtx.doc,
      location: { href: 'https://gemini.google.com/u/1/app', pathname: '/u/1/app', search: '' },
      scripts: [
        'src/shared/utils.js',
        'src/content/dom-adapter.js',
        'src/content/model-matcher.js',
        'src/content/model-dom.js'
      ]
    });
    t.after(() => env.cleanup());

    const mDom = env.context.GeminiModelDom;
    assert.equal(mDom.getCurrentButtonLabel(domCtx.modeBtn), 'Neon');
    assert.equal(mDom.extractModeIdFromButton(domCtx.modeBtn), 'e6fa609c3fa255c0');

    const foundMenu = mDom.findOpenModeMenu(domCtx.modeBtn);
    assert.equal(foundMenu, modeMenu);

    const items = mDom.extractModeItems(foundMenu);
    assert.equal(items.length, 4);
    assert.equal(items[0].slug, 'auto');
    assert.equal(items[1].sublabel, '4 Hydrogen');
    assert.equal(items[2].modeId, 'e6fa609c3fa255c0');
    assert.equal(items[2].sublabel, '4 Neon');
    assert.equal(items[2].selected, true);
    assert.equal(items[2].isLocked, false);
    assert.equal(items[3].isLocked, true, 'upsell_MODE_CATEGORY_ULTRA with lock span must be locked');

    const trig = mDom.findThinkingTrigger(foundMenu);
    assert.equal(trig, thinkingTrigger);
    const trigLevel = mDom.readThinkingLevelFromTrigger(trig);
    assert.equal(trigLevel?.canonical, 'low');

    const openSub = mDom.findOpenThinkingSubmenu(trig, foundMenu, true);
    assert.equal(openSub, subMenu);
    const levels = mDom.extractThinkingItems(openSub);
    assert.deepEqual(
      [...levels.map((l) => l.canonical)],
      ['low', 'medium', 'high']
    );
    assert.equal(levels[0].selected, true);
  });

  it('finds response Copy/Retry/More controls and Base UI portal Fork, Rename, Delete & Unpin items', (t) => {
    const domCtx = buildReactIslandsDom({ collapsed: false, zeroState: false });

    // Response more menu portal with branch-button (network_node icon)
    const forkPortal = makeNode('div', '_r_8r_', { 'data-base-ui-portal': '' });
    const forkMenu = makeNode('div', '_r_7a_', { role: 'menu', 'data-open': '' });
    const branchItem = makeNode('div', '', { 'data-test-id': 'branch-button', role: 'menuitem' });
    branchItem.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'network_node'));
    branchItem.appendChild(makeNode('span', '', {}, 'Créer une branche dans une nouvelle discussion'));
    forkMenu.appendChild(branchItem);
    forkPortal.appendChild(forkMenu);
    domCtx.bodyEl.appendChild(forkPortal);

    domCtx.moreRespBtn.setAttribute('aria-controls', '_r_7a_');
    domCtx.moreRespBtn.setAttribute('aria-expanded', 'true');

    const env = createExtensionSandbox({
      document: domCtx.doc,
      location: {
        href: 'https://gemini.google.com/u/1/app/f456749c7bbc20bf',
        pathname: '/u/1/app/f456749c7bbc20bf',
        search: ''
      },
      scripts: ['src/shared/utils.js', 'src/content/dom-adapter.js', 'src/content/forker-utils.js']
    });
    t.after(() => env.cleanup());

    const fUtils = env.context.GeminiForkerUtils;
    assert.equal(fUtils.findResponseCopyButton(domCtx.modelResponse), domCtx.copyBtn);
    assert.equal(fUtils.findResponseRetryControl(domCtx.modelResponse)?.button, domCtx.retryBtn);
    assert.equal(fUtils.findMoreMenuControl(domCtx.modelResponse)?.button, domCtx.moreRespBtn);
    assert.equal(fUtils.findBranchButton('_r_7a_', domCtx.modelResponse), branchItem);

    // Swap portal to conversation actions menu (no data-test-id on Rename / Pin-Unpin)
    forkPortal.remove();
    const convPortal = makeNode('div', '_r_9f_', { 'data-base-ui-portal': '' });
    const convMenu = makeNode('div', '_r_9d_', { role: 'menu', 'data-open': '' });

    const unpinItem = makeNode('div', '', { role: 'menuitem' });
    unpinItem.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'push_pin'));
    unpinItem.appendChild(makeNode('span', '', {}, 'Désépingler'));

    const renameItem = makeNode('div', '', { role: 'menuitem' });
    renameItem.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'edit'));
    renameItem.appendChild(makeNode('span', '', {}, 'Renommer'));

    const deleteItem = makeNode('div', '', { 'data-test-id': 'delete-button', role: 'menuitem' });
    deleteItem.appendChild(makeNode('span', '', { 'aria-hidden': 'true' }, 'delete'));
    deleteItem.appendChild(makeNode('span', '', {}, 'Supprimer'));

    convMenu.appendChild(unpinItem);
    convMenu.appendChild(renameItem);
    convMenu.appendChild(deleteItem);
    convPortal.appendChild(convMenu);
    domCtx.bodyEl.appendChild(convPortal);

    assert.equal(fUtils.findUnpinMenuItem({ assumeRowPinned: true }), unpinItem);
    assert.equal(fUtils.findRenameMenuItem(), renameItem);
    assert.equal(fUtils.findDeleteMenuItem(), deleteItem);
  });

  it('sidebar cleanup hides Notebooks, Images (/image), Plus & Filter while protecting Search & New Chat', (t) => {
    const domCtx = buildReactIslandsDom({ collapsed: false, zeroState: true });

    const env = createExtensionSandbox({
      document: domCtx.doc,
      location: { href: 'https://gemini.google.com/u/1/app', pathname: '/u/1/app', search: '' },
      chromeOptions: {
        localStorage: {
          customizerSettings: {
            schemaVersion: 13,
            modules: { sidebarCleanupEnabled: true },
            sidebarCleanup: {
              hideNotebooks: true,
              hideExtraNav: true,
              hideActivity: true,
              hideLocation: true
            }
          }
        }
      },
      scripts: ['src/shared/utils.js', 'src/shared/settings.js', 'src/content/dom-adapter.js']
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

    assert.equal(domCtx.nbOuter.getAttribute('data-gem-sb-role'), 'notebooks');
    assert.equal(domCtx.imgItem.wrap.getAttribute('data-gem-sb-role'), 'extra-nav');
    assert.equal(domCtx.moreWrap.getAttribute('data-gem-sb-role'), 'extra-nav');
    assert.equal(domCtx.extraNav.getAttribute('data-gem-sb-role'), 'extra-nav');
    assert.equal(domCtx.locFooter.getAttribute('data-gem-sb-role'), 'location');
    assert.equal(domCtx.activityLink.getAttribute('data-gem-sb-role'), 'activity');

    // Protected controls must never be hidden
    assert.equal(domCtx.searchHeaderBtn.getAttribute('data-gem-sb-role'), null);
    assert.equal(domCtx.searchNavBtn.getAttribute('data-gem-sb-role'), null);
    assert.equal(domCtx.chatsSection.getAttribute('data-gem-sb-role'), null);
  });

  it('mounts Folders section & Usage Tracker widgets cleanly on React Islands sidebar (no conversations-list)', async (t) => {
    const domCtx = buildReactIslandsDom({ collapsed: false, zeroState: false });
    const env = createExtensionSandbox({
      document: domCtx.doc,
      location: {
        href: 'https://gemini.google.com/u/1/app/f456749c7bbc20bf',
        pathname: '/u/1/app/f456749c7bbc20bf',
        search: ''
      },
      chromeOptions: {
        localStorage: {
          customizerSettings: {
            schemaVersion: 13,
            modules: { foldersEnabled: true, usageTrackerEnabled: true },
            folders: { hideFiledInRecents: true }
          }
        },
        syncStorage: {
          gem_f_meta_u1: { v: 1, order: ['f1'] },
          gem_f_item_f1: {
            id: 'f1',
            acc: '1',
            name: 'Work',
            color: '#3b82f6',
            items: [
              { id: '4b4999cb200fff4', title: 'Pinned Project', path: '/app/4b4999cb200fff4' }
            ]
          }
        }
      },
      scripts: []
    });
    t.after(() => {
      env.context.__gemFoldersTeardown?.();
      env.context.__gemContentTeardown?.();
      env.cleanup();
    });

    const winListeners = new Map();
    Object.assign(env.context, {
      window: env.context,
      top: env.context,
      Event,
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
      getComputedStyle: () => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        paddingLeft: '12px',
        paddingRight: '12px',
        overflowY: 'auto'
      }),
      addEventListener: (type, fn) => {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(fn);
      },
      removeEventListener: (type, fn) => {
        winListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (evt) => {
        for (const fn of winListeners.get(evt?.type) || []) fn(evt);
        return true;
      }
    });

    for (const s of [
      'src/shared/utils.js',
      'src/shared/settings.js',
      'src/content/dom-adapter.js',
      'src/shared/folders-common.js',
      'src/content/folders-store.js',
      'src/content/folders-dialogs.js',
      'src/content/folders-ui.js',
      'src/content/folders.js',
      'src/content/usage-modal.js',
      'src/content/usage-tracker.js'
    ]) {
      env.loadScript(s);
    }

    await new Promise((r) => setTimeout(r, 120));

    // Folders mounted cleanly before React Chats <section> and tagged native header row
    const foldersSection = domCtx.doc.getElementById('gem-folders-section');
    assert.ok(foldersSection, '#gem-folders-section must mount on React Islands');
    assert.equal(domCtx.chatsHeader.getAttribute('data-gem-chats-header-row'), 'true');

    // Sidebar cleanup re-alignment must not throw (regression for removed lastAlignKey)
    assert.doesNotThrow(() => {
      env.context.dispatchEvent(new env.context.CustomEvent('gem-sidebar-cleanup-applied'));
    });

    // Filed & pinned row tagged cleanly with native pin icon highlighted
    assert.equal(domCtx.convPinned.row.getAttribute('data-gem-filed'), 'true');
    assert.equal(domCtx.convPinned.row.getAttribute('data-gem-pinned'), 'true');
    assert.equal(domCtx.convPinned.pinIcon.getAttribute('data-gem-native-pin-icon'), 'true');
    assert.equal(domCtx.convActive.row.getAttribute('data-gem-filed'), null);

    // Usage Tracker bar + collapsed circle mounted inside React [data-test-id="side-nav"] rail
    const sidebarWidget = domCtx.doc.getElementById('gem-usage-sidebar-widget');
    const circleWidget = domCtx.doc.getElementById('gem-usage-circle-widget');
    const circleTooltip = domCtx.doc.getElementById('gem-circle-tooltip');
    assert.ok(sidebarWidget && domCtx.sideNav.contains(sidebarWidget));
    assert.ok(circleWidget && domCtx.sideNav.contains(circleWidget));
    assert.equal(circleWidget.tagName, 'BUTTON');
    // Tooltip is mounted on document.body (outside side-nav) so 52px rail overflow never clips it
    assert.ok(circleTooltip && circleTooltip.parentElement === domCtx.bodyEl);
    assert.equal(domCtx.htmlEl.getAttribute('data-gem-sidebar-open'), 'true');

    // Hovering collapsed circle shows fixed tooltip positioned to its right; click stops propagation
    circleWidget.getBoundingClientRect = () => ({
      left: 12,
      right: 40,
      top: 64,
      bottom: 92,
      width: 28,
      height: 28
    });
    circleWidget.dispatchEvent({ type: 'mouseenter', target: circleWidget });
    assert.equal(circleTooltip.classList.contains('visible'), true);
    assert.equal(circleTooltip.style.left, '50px');
    assert.equal(circleTooltip.style.top, '78px');

    let stopped = false;
    let prevented = false;
    circleWidget.dispatchEvent({
      type: 'click',
      target: circleWidget,
      stopPropagation() {
        stopped = true;
      },
      stopImmediatePropagation() {
        stopped = true;
      },
      preventDefault() {
        prevented = true;
      }
    });
    assert.equal(stopped, true, 'Circle widget click must stopPropagation so collapsed rail stays collapsed');
    assert.equal(prevented, true, 'Circle widget click must preventDefault');
    assert.equal(circleTooltip.classList.contains('visible'), false);
    const modalBackdrop = domCtx.doc.getElementById('gem-usage-modal-backdrop');
    assert.ok(modalBackdrop && modalBackdrop.classList.contains('active'));

    // Teardown cleans up body-mounted tooltip as well as widgets
    env.context.window.__gemContentTeardown();
    assert.equal(domCtx.doc.getElementById('gem-circle-tooltip'), null);
  });

  it('locates conversations across separate React sidebar navs, skips extension folders, and finds collapsed sidebar/chats toggles', (t) => {
    const domCtx = buildReactIslandsDom({ collapsed: false });
    const env = createExtensionSandbox({
      document: domCtx.doc,
      location: {
        href: 'https://gemini.google.com/u/1/app/forked_conv_777',
        pathname: '/u/1/app/forked_conv_777',
        search: ''
      },
      scripts: ['src/shared/utils.js', 'src/content/dom-adapter.js']
    });
    t.after(() => env.cleanup());

    const dom = env.context.GeminiDomAdapter;

    // Add a second <nav> inside chatsSection (e.g. Recent chats below a Pinned <nav>)
    // containing a newly forked conversation that only has href (no data-conversation-id)
    const secondNav = makeNode('nav', '', { 'aria-label': 'Discussions récentes' });
    const forkedRow = makeNode('div', '', { 'data-test-id': 'conversation' });
    const forkedLink = makeNode('a', '', {
      href: '/u/1/app/forked_conv_777',
      'aria-current': 'page'
    });
    forkedLink.appendChild(makeNode('span', '', { 'data-test-id': 'conversation-title' }, 'Branche • API Design'));
    forkedRow.appendChild(forkedLink);
    forkedRow.appendChild(makeNode('button', '', { 'data-test-id': 'actions-menu-button', 'aria-haspopup': 'menu' }));
    secondNav.appendChild(forkedRow);
    domCtx.chatsSection.appendChild(secondNav);

    // Also place a fake folder link with the same convId inside #gem-folders-section
    const extFolders = makeNode('div', 'gem-folders-section');
    const folderLink = makeNode('a', '', { href: '/u/1/app/forked_conv_777' });
    extFolders.appendChild(folderLink);
    domCtx.sideNav.prepend(extFolders);

    // Must find the native sidebar row in the second <nav>, never the folder link
    assert.equal(
      dom.findConversationRowById('forked_conv_777', {
        allowActiveFallback: true,
        currentConvId: 'forked_conv_777',
        doc: domCtx.doc
      }),
      forkedRow
    );

    // Collapsed Chats section toggle must be found while skipping collapsed Notebooks
    const nbTrigger = domCtx.nbSection.querySelector('button[aria-expanded]');
    const chatsTrigger = domCtx.chatsHeader.querySelector('button[aria-expanded]');
    nbTrigger.setAttribute('aria-expanded', 'false');
    chatsTrigger.setAttribute('aria-expanded', 'false');
    assert.equal(dom.getCollapsedChatsToggleButton(domCtx.doc), chatsTrigger);

    // Collapsed sidebar open button skips hidden legacy matches and finds React icon toggle
    const collapsedCtx = buildReactIslandsDom({ collapsed: true });
    collapsedCtx.toggleBtn.removeAttribute('data-test-id');
    collapsedCtx.toggleBtn.setAttribute('aria-label', 'Développer le menu');
    const hiddenLegacy = makeNode('button', '', {
      'data-test-id': 'side-nav-open-button',
      class: 'hidden'
    });
    collapsedCtx.bodyEl.prepend(hiddenLegacy);
    assert.equal(dom.getSidebarOpenButton(collapsedCtx.doc), collapsedCtx.toggleBtn);
  });
});
