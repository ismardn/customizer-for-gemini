(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const ADAPTER_VERSION = 3;
  if (
    globalRoot.GeminiDomAdapter &&
    globalRoot.GeminiDomAdapter.version >= ADAPTER_VERSION
  ) {
    return;
  }

  const utils = globalRoot.GeminiCustomizerUtils;
  const escapeCssIdent =
    utils && typeof utils.escapeCssIdent === 'function'
      ? utils.escapeCssIdent
      : (str) => {
          if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
            return CSS.escape(str);
          }
          return String(str).replace(/([^\w-])/g, '\\$1');
        };
  const normalizeLabelText =
    utils && typeof utils.normalizeLabelText === 'function'
      ? utils.normalizeLabelText
      : (raw) =>
          String(raw || '')
            .replace(/\u00a0/g, ' ')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .replace(/\s+/g, ' ')
            .trim();

  const CONV_ROW_SELECTOR = 'gem-nav-list-item, [data-test-id="conversation"]';
  const MODEL_RESPONSE_SELECTOR = 'model-response, [data-test-id="model-response"]';
  const USER_BUBBLE_SELECTOR = '.user-query-bubble-with-background, [data-testid="user-prompt-bubble"]';
  const MODE_SWITCHER_BTN_SELECTOR =
    'button[data-test-id="bard-mode-menu-button"], ' +
    'bard-mode-switcher button[data-test-id="bard-mode-menu-button"], ' +
    'bard-mode-switcher button[aria-haspopup="menu"], ' +
    'bard-mode-switcher button[aria-controls]';
  const SIDEBAR_TOGGLE_SELECTOR =
    '[data-test-id="side-nav-open-button"], [data-test-id="side-nav-close-button"], ' +
    'button[aria-label*="barre latérale" i], button[aria-label*="sidebar" i], ' +
    'button[aria-label*="sidenav" i], .close-sidenav-button, .side-nav-sparkle-button, ' +
    '[data-test-id="side-nav-sparkle-button"], [data-test-id="side-nav-menu-button"]';

  const LIGATURE_ICON_RE = /^[a-z][a-z0-9_]{1,34}$/;
  const PINNED_ICON_NAMES = new Set(['push_pin', 'keep', 'keep_public', 'pin']);
  const PINNED_INDICATOR_SELECTOR =
    '[data-test-id="pinned-icon"], [data-test-id="pin-icon"], [data-test-id="conversation-pin-icon"], ' +
    '[data-test-id*="pin-icon" i], [data-test-id*="pinned" i], .pin-icon, .pinned-icon, ' +
    '.conversation-pin-icon, .pin-icon-container';
  const PINNED_ICON_CANDIDATE_SELECTOR =
    'mat-icon, gem-icon, [fonticon], [fonticonname], [data-mat-icon-name], span[aria-hidden="true"]';
  const PINNED_EXCLUDED_ANCESTOR_SELECTOR =
    '.gem-recents-folder-btn, .gem-recents-pin-badge, [data-test-id="actions-menu-button"], ' +
    'gem-menu, [role="menu"], [data-test-id="conversation-title"]';
  const PINNED_LABEL_RE =
    /^(?:pinned(?:\s+(?:chat|conversation))?|discussion\s+epinglee|conversation\s+epinglee|epinglee?|angepinnt(?:er?\s+chat)?|angeheftet|fijad[oa]|anclad[oa]|fissat[oa]|fixad[oa]|vastgezet|przypiet[ae]|закреплен[ао]?|固定済み|ピン留め済み|已置顶|고정됨)$/i;

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isElementExplicitlyHidden(el) {
    if (!el) return true;
    if (el.hidden === true) return true;
    if (el.style && el.style.display === 'none') return true;
    if (el.classList?.contains('hidden') || el.classList?.contains('ng-hide')) return true;
    return false;
  }

  function isReactIslandDom(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    return Boolean(
      doc.querySelector(
        '[data-sidenav-island-root], [data-chat-island-root], [data-test-id="side-nav"], [data-chat-composer-dock]'
      )
    );
  }

  /**
   * Extracts human-readable text from an element while stripping icon ligatures
   * (both legacy <mat-icon>/<gem-icon> and React <span aria-hidden="true">ligature</span>).
   */
  function extractVisibleText(rootEl) {
    if (!rootEl) return '';

    if (
      typeof document !== 'undefined' &&
      typeof document.createTreeWalker === 'function' &&
      typeof NodeFilter !== 'undefined' &&
      rootEl.nodeType === 1
    ) {
      try {
        const parts = [];
        const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (parent.closest?.('mat-icon, gem-icon, svg, .cdk-visually-hidden, [aria-hidden="true"]')) {
              return NodeFilter.FILTER_REJECT;
            }
            return cleanText(node.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          }
        });
        let current = walker.nextNode();
        while (current) {
          const txt = cleanText(current.nodeValue);
          if (txt) parts.push(txt);
          current = walker.nextNode();
        }
        return cleanText(parts.join(' '));
      } catch (_) {}
    }

    // Fallback for lightweight DOM mocks without createTreeWalker
    const walkMock = (node, out) => {
      if (!node) return;
      const tag = String(node.tagName || '').toLowerCase();
      if (tag === 'mat-icon' || tag === 'gem-icon' || tag === 'svg') return;
      if (node.getAttribute?.('aria-hidden') === 'true') return;
      if (node.classList?.contains?.('cdk-visually-hidden')) return;
      const kids = Array.isArray(node.children) ? node.children : [];
      if (kids.length === 0) {
        const t = cleanText(node.textContent || '');
        if (t) out.push(t);
        return;
      }
      for (const ch of kids) walkMock(ch, out);
    };
    const collected = [];
    walkMock(rootEl, collected);
    return cleanText(collected.join(' '));
  }

  /**
   * Returns the ligature / Material Symbols icon name from an icon node OR any control containing one.
   * Handles <mat-icon>, <gem-icon>, [fonticon], [data-mat-icon-name], and React <span aria-hidden="true">icon_name</span>.
   */
  function readSingleIconNodeName(el) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    const attrName = (
      el.getAttribute('fonticon') ||
      el.getAttribute('fonticonname') ||
      el.getAttribute('data-mat-icon-name') ||
      el.getAttribute('icon') ||
      ''
    )
      .trim()
      .toLowerCase();
    if (attrName) return attrName;

    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'MAT-ICON' || tag === 'GEM-ICON') {
      return (el.textContent || '').trim().toLowerCase();
    }
    if (tag === 'SPAN' && el.getAttribute('aria-hidden') === 'true') {
      if (el.children && el.children.length > 0) return '';
      const raw = (el.textContent || '').trim();
      if (raw && LIGATURE_ICON_RE.test(raw)) {
        return raw.toLowerCase();
      }
    }
    return '';
  }

  function getIconName(el) {
    if (!el) return '';
    const direct = readSingleIconNodeName(el);
    if (direct) return direct;
    if (typeof el.querySelectorAll !== 'function') return '';
    const candidates = el.querySelectorAll(
      'mat-icon, gem-icon, [fonticon], [fonticonname], [data-mat-icon-name], span[aria-hidden="true"]'
    );
    for (const c of candidates) {
      const name = readSingleIconNodeName(c);
      if (name) return name;
    }
    return '';
  }

  function getAllIconNames(el) {
    if (!el) return [];
    const out = [];
    const direct = readSingleIconNodeName(el);
    if (direct) out.push(direct);
    if (typeof el.querySelectorAll === 'function') {
      const candidates = el.querySelectorAll(
        'mat-icon, gem-icon, [fonticon], [fonticonname], [data-mat-icon-name], span[aria-hidden="true"]'
      );
      for (const c of candidates) {
        const name = readSingleIconNodeName(c);
        if (name) out.push(name);
      }
    }
    return out;
  }

  // --- Sidebar & Navigation ---
  function getSidebarRoot(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return (
      doc.querySelector('[data-test-id="side-nav"]') ||
      doc.querySelector('bard-sidenav') ||
      doc.querySelector('.sidenav-with-history-container') ||
      null
    );
  }

  function getSidebarHost(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return (
      doc.querySelector('bard-sidenav') ||
      doc.querySelector('[data-test-id="side-nav"]') ||
      doc.querySelector('.sidenav-with-history-container') ||
      null
    );
  }

  function isSidebarOpen(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return false;

    const sideNav = doc.querySelector('[data-test-id="side-nav"]');
    if (sideNav) {
      const collapsedAttr = sideNav.getAttribute?.('data-collapsed');
      if (collapsedAttr === 'true') return false;
      if (collapsedAttr === 'false') {
        const bardSidenav = doc.querySelector('bard-sidenav');
        if (bardSidenav && bardSidenav.classList?.contains('collapsed')) return false;
        const chatApp = doc.querySelector('chat-app');
        if (chatApp && !chatApp.classList?.contains('side-nav-open')) return false;
        return true;
      }
    }

    const chatAppElement = doc.querySelector('chat-app');
    if (!chatAppElement || !chatAppElement.classList?.contains('side-nav-open')) {
      return false;
    }

    const bardSidenavElement = doc.querySelector('bard-sidenav');
    if (bardSidenavElement && bardSidenavElement.classList?.contains('collapsed')) {
      return false;
    }

    const historyContainerElement = doc.querySelector('.sidenav-with-history-container');
    if (historyContainerElement && historyContainerElement.classList?.contains('collapsed')) {
      return false;
    }

    if (bardSidenavElement) {
      const width = bardSidenavElement.offsetWidth;
      if (width > 0 && width < 140) {
        return false;
      }
    }

    return true;
  }

  function isElementVisiblyRendered(el) {
    if (!el || el.isConnected === false) return false;
    if (isElementExplicitlyHidden(el)) return false;
    if (el.closest?.('.hidden, [hidden], [aria-hidden="true"]')) return false;
    if ('offsetParent' in el && el.offsetParent === null) {
      if (typeof el.getBoundingClientRect === 'function') {
        try {
          const r = el.getBoundingClientRect();
          if (r && (r.width > 0 || r.height > 0)) return true;
        } catch (_) {}
      }
      return false;
    }
    return true;
  }

  const EXT_FOLDERS_SELECTOR = '#gem-folders-section, #gem-folders-root';

  function getSidebarOpenButton(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const selectors = [
      'button[data-test-id="side-nav-open-button"]',
      '[data-test-id="side-nav-open-button"]',
      'chat-app-side-nav-menu-button button[data-test-id="side-nav-sparkle-button"]',
      'side-nav-sparkle-button button',
      'button[data-test-id="side-nav-menu-button"]',
      'button[aria-label*="Ouvrir la barre latérale" i]',
      'button[aria-label*="Afficher la barre latérale" i]',
      'button[aria-label*="Développer le menu" i]',
      'button[aria-label*="Ouvrir le menu" i]',
      'button[aria-label*="Open sidebar" i]',
      'button[aria-label*="Expand menu" i]',
      'button[aria-label*="Main menu" i]',
      'button[aria-label*="Menu principal" i]'
    ];
    for (const sel of selectors) {
      for (const btn of doc.querySelectorAll(sel)) {
        if (btn && !btn.closest?.(EXT_FOLDERS_SELECTOR) && isElementVisiblyRendered(btn)) {
          return btn;
        }
      }
    }
    const sideNav = getSidebarRoot(doc) || doc;
    for (const btn of sideNav.querySelectorAll?.('button') || []) {
      if (btn.closest?.(EXT_FOLDERS_SELECTOR) || btn.closest?.(CONV_ROW_SELECTOR)) continue;
      if (!isElementVisiblyRendered(btn)) continue;
      const iconName = getIconName(btn);
      if (
        iconName === 'side_nav_expand' ||
        iconName === 'side_nav' ||
        iconName === 'left_panel_open' ||
        iconName === 'dock_to_right' ||
        iconName === 'menu'
      ) {
        return btn;
      }
    }
    const icon = doc.querySelector(
      'mat-icon[fonticon="side_nav_expand"], mat-icon[fonticon="menu"]'
    );
    const btn = icon?.closest?.('button');
    return btn && isElementVisiblyRendered(btn) ? btn : null;
  }

  function getSidebarCloseButton(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const selectors = [
      'button[data-test-id="side-nav-close-button"]',
      '[data-test-id="side-nav-close-button"]',
      'gem-icon-button.close-sidenav-button button',
      'button[aria-label*="Fermer la barre latérale" i]',
      'button[aria-label*="Masquer la barre latérale" i]',
      'button[aria-label*="Réduire le menu" i]',
      'button[aria-label*="Close sidebar" i]',
      'button[aria-label*="Collapse menu" i]'
    ];
    for (const sel of selectors) {
      for (const btn of doc.querySelectorAll(sel)) {
        if (btn && !btn.closest?.(EXT_FOLDERS_SELECTOR) && isElementVisiblyRendered(btn)) {
          return btn;
        }
      }
    }
    const sideNav = getSidebarRoot(doc);
    if (sideNav) {
      for (const btn of sideNav.querySelectorAll?.('button') || []) {
        if (btn.closest?.(EXT_FOLDERS_SELECTOR) || btn.closest?.(CONV_ROW_SELECTOR)) continue;
        if (!isElementVisiblyRendered(btn)) continue;
        const iconName = getIconName(btn);
        if (
          iconName === 'side_nav_collapse' ||
          iconName === 'side_nav' ||
          iconName === 'left_panel_close'
        ) {
          return btn;
        }
      }
    }
    return null;
  }

  function getCollapsedChatsToggleButton(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;

    const legacySection = doc.querySelector(
      'expandable-section[storagekey="chats"], [data-test-id="chats-expandable-section"]'
    );
    if (legacySection) {
      const btn = legacySection.querySelector(
        'button[aria-expanded="false"], [role="button"][aria-expanded="false"]'
      );
      if (btn && isElementVisiblyRendered(btn)) return btn;
    }

    const sideNav = getSidebarRoot(doc);
    if (!sideNav) return null;
    const sections = sideNav.querySelectorAll('section');
    for (const sec of sections) {
      if (sec.closest?.(EXT_FOLDERS_SELECTOR)) continue;
      const btn = sec.querySelector(
        'button[aria-expanded="false"][aria-controls], button[aria-expanded="false"]'
      );
      if (!btn || !isElementVisiblyRendered(btn)) continue;
      const label = normalizeLabelText(
        `${btn.getAttribute?.('aria-label') || ''} ${extractVisibleText(btn)}`
      );
      if (/\b(notebooks?|carnets?)\b/i.test(label)) continue;
      return btn;
    }

    return null;
  }

  /**
   * Resolves mount points for the Usage Quota widgets.
   * In React Islands, the sidebar collapses into a visible 52px rail ([data-test-id="side-nav"]),
   * so BOTH the open bar and the collapsed circle mount cleanly inside the same rail container.
   */
  function getSidebarQuotaMount(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;

    const sideNav = doc.querySelector('[data-test-id="side-nav"]');
    if (sideNav) {
      const mainNav = sideNav.querySelector('nav');
      if (mainNav && mainNav.parentElement) {
        return {
          mode: 'island',
          sidebarContainer: mainNav.parentElement,
          beforeNode: mainNav,
          circleContainer: mainNav.parentElement,
          circleBeforeNode: mainNav
        };
      }
      return {
        mode: 'island',
        sidebarContainer: sideNav,
        beforeNode: null,
        circleContainer: sideNav,
        circleBeforeNode: null
      };
    }

    const sidebarContainer =
      doc.querySelector('.sidenav-with-history-container .top-action-list') ||
      doc.querySelector('.sidenav-with-history-container .overflow-container') ||
      doc.querySelector('.sidenav-with-history-container');
    const menuButtonContainer = doc.querySelector('.side-nav-menu-button');

    if (!sidebarContainer && !menuButtonContainer) return null;

    return {
      mode: 'legacy',
      sidebarContainer: sidebarContainer || null,
      beforeNode: null,
      circleContainer: menuButtonContainer || null,
      circleBeforeNode: null
    };
  }

  // --- Conversations List & Rows (Relational Discovery) ---
  function getConversationsContainer(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;

    const legacy = doc.querySelector('conversations-list');
    if (legacy) return legacy;

    const sideNav = doc.querySelector('[data-test-id="side-nav"]') || doc.querySelector('bard-sidenav');
    if (!sideNav) return null;

    // Relational tier: find a conversation leaf and walk up to its <nav> list container
    const firstRow = sideNav.querySelector('[data-test-id="conversation"]');
    if (firstRow) {
      return firstRow.closest?.('nav') || firstRow.parentElement || null;
    }

    // Fallback when user has 0 conversations yet: locate the Chats <section>'s <nav>
    const sections = sideNav.querySelectorAll('section');
    for (let i = sections.length - 1; i >= 0; i--) {
      const sec = sections[i];
      const nav = sec.querySelector('nav');
      if (!nav) continue;
      const aria = normalizeLabelText(nav.getAttribute?.('aria-label') || '');
      if (aria === 'notebooks' || aria === 'carnets') continue;
      return nav;
    }

    return null;
  }

  function getChatsExpandableSection(convList) {
    if (!convList) return null;

    const legacySection = convList.closest?.(
      'expandable-section[storagekey="chats"], [data-test-id="chats-expandable-section"]'
    );
    if (legacySection) {
      const headerRow = legacySection.querySelector?.(':scope > .expandable-section-header-row') || null;
      return { section: legacySection, headerRow, isLegacy: true };
    }

    const reactSection = convList.closest?.('section');
    if (reactSection && reactSection.parentElement) {
      const directChildren = Array.from(reactSection.children || []);
      const headerRow =
        directChildren.find(
          (ch) =>
            !ch.contains?.(convList) &&
            Boolean(ch.querySelector?.('button[aria-controls], button[aria-expanded]'))
        ) || null;
      return { section: reactSection, headerRow, isLegacy: false };
    }

    return null;
  }

  function getConversationRows(container) {
    const root = container || getConversationsContainer();
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return Array.from(root.querySelectorAll(CONV_ROW_SELECTOR)).filter(
      (row) => !row.parentElement?.closest?.(CONV_ROW_SELECTOR)
    );
  }

  function getConversationTitle(row) {
    if (!row) return '';
    const titleEl = row.querySelector?.(
      '[data-test-id="conversation-title"], .title-text, .conversation-title'
    );
    if (titleEl && titleEl.textContent) {
      const txt = cleanText(titleEl.textContent);
      if (txt) return txt;
    }
    const link = row.matches?.('a[aria-label]') ? row : row.querySelector?.('a[aria-label]');
    if (link) {
      const aria = cleanText(link.getAttribute('aria-label') || '');
      if (aria) return aria;
    }
    const visible = extractVisibleText(row.querySelector?.('a[href]') || row);
    return visible;
  }

  function extractConversationIdFromHref(href) {
    if (typeof href !== 'string' || !href) return '';
    let pathname = href;
    try {
      const base =
        typeof window !== 'undefined' && window.location?.origin
          ? window.location.origin
          : 'https://gemini.google.com';
      pathname = new URL(href, base).pathname;
    } catch (_) {}
    const appMatch = pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
    if (appMatch) return appMatch[1];
    const gemMatch = pathname.match(/\/gem\/[^/]+\/([a-zA-Z0-9_-]+)/);
    if (gemMatch) return gemMatch[1];
    return '';
  }

  function getConversationIdFromRow(row) {
    if (!row) return '';
    const directAttr = row.getAttribute?.('data-conversation-id') || '';
    if (directAttr) return directAttr.replace(/^c_/, '');
    const nestedAttr =
      row.querySelector?.('[data-conversation-id]')?.getAttribute?.('data-conversation-id') || '';
    if (nestedAttr) return nestedAttr.replace(/^c_/, '');
    const link = row.matches?.('a[href]') ? row : row.querySelector?.('a[href]');
    const href = link?.getAttribute?.('href') || '';
    return extractConversationIdFromHref(href);
  }

  function findConversationRowById(
    convId,
    { allowActiveFallback = false, currentConvId = null, doc = typeof document !== 'undefined' ? document : null } = {}
  ) {
    if (!doc || typeof doc.querySelector !== 'function') return null;

    const convContainer = getConversationsContainer(doc);
    const sidebarRoot = getSidebarRoot(doc) || getSidebarHost(doc);
    const scopes = [];
    if (convContainer) scopes.push(convContainer);
    if (sidebarRoot && sidebarRoot !== convContainer) scopes.push(sidebarRoot);
    if (scopes.length === 0) scopes.push(doc);

    const isInsideExtFolders = (el) => Boolean(el?.closest?.(EXT_FOLDERS_SELECTOR));
    const resolveRow = (el) => {
      if (!el || isInsideExtFolders(el)) return null;
      const row = el.closest?.(CONV_ROW_SELECTOR);
      if (row && !isInsideExtFolders(row)) return row;
      if (el.matches?.(CONV_ROW_SELECTOR)) return el;
      const parent = el.parentElement;
      if (
        parent &&
        !isInsideExtFolders(parent) &&
        parent.querySelector?.('[data-test-id="actions-menu-button"], button[aria-haspopup="menu"]')
      ) {
        return parent;
      }
      return null;
    };

    if (convId) {
      const safeId = escapeCssIdent(convId);
      const attrSel = `[data-conversation-id="c_${safeId}"], [data-conversation-id="${safeId}"]`;
      for (const scope of scopes) {
        const matches = scope.querySelectorAll?.(attrSel) || [];
        for (const el of matches) {
          const row = resolveRow(el);
          if (row) return row;
        }
      }

      const globalAttrMatches =
        doc.querySelectorAll?.(
          `conversations-list [data-conversation-id="c_${safeId}"], ` +
            `conversations-list [data-conversation-id="${safeId}"], ` +
            `[data-test-id="conversation"][data-conversation-id="c_${safeId}"], ` +
            `[data-test-id="conversation"][data-conversation-id="${safeId}"], ` +
            `[data-test-id="conversation"] [data-conversation-id="c_${safeId}"], ` +
            `[data-test-id="conversation"] [data-conversation-id="${safeId}"], ` +
            `gem-nav-list-item[data-conversation-id="c_${safeId}"], ` +
            `gem-nav-list-item[data-conversation-id="${safeId}"]`
        ) || [];
      for (const el of globalAttrMatches) {
        const row = resolveRow(el);
        if (row) return row;
      }

      const hrefSel = `a[href*="/${safeId}"]`;
      for (const scope of scopes) {
        const matches = scope.querySelectorAll?.(hrefSel) || [];
        for (const el of matches) {
          const row = resolveRow(el);
          if (row) return row;
        }
      }

      const globalHrefMatches =
        doc.querySelectorAll?.(
          `conversations-list a[href*="/${safeId}"], ` +
            `[data-test-id="conversation"] a[href*="/${safeId}"], ` +
            `[data-test-id="side-nav"] a[href*="/${safeId}"], ` +
            `bard-sidenav a[href*="/${safeId}"]`
        ) || [];
      for (const el of globalHrefMatches) {
        const row = resolveRow(el);
        if (row) return row;
      }

      if (!allowActiveFallback || (currentConvId && currentConvId !== convId)) {
        return null;
      }
    }

    const activeSel =
      '[data-test-id="conversation"] a[aria-current="page"], ' +
      '[data-test-id="conversation"] a[data-status="active"], ' +
      'a.is-active, a[aria-current="page"][data-conversation-id], ' +
      'a[data-status="active"][data-conversation-id], ' +
      'a[aria-current="page"][href*="/app/"], ' +
      'a[aria-current="page"][href*="/gem/"], ' +
      'a[data-status="active"][href*="/app/"], ' +
      'a[data-status="active"][href*="/gem/"]';
    for (const scope of scopes) {
      const matches = scope.querySelectorAll?.(activeSel) || [];
      for (const el of matches) {
        const row = resolveRow(el);
        if (row) return row;
      }
    }

    const globalActiveMatches =
      doc.querySelectorAll?.(
        'conversations-list a.is-active, conversations-list a[aria-current="page"], ' +
          '[data-test-id="side-nav"] [data-test-id="conversation"] a[aria-current="page"], ' +
          '[data-test-id="side-nav"] [data-test-id="conversation"] a[data-status="active"]'
      ) || [];
    for (const el of globalActiveMatches) {
      const row = resolveRow(el);
      if (row) return row;
    }

    return null;
  }

  function getConversationActionsButton(row) {
    if (!row || typeof row.querySelector !== 'function') return null;
    const host = row.querySelector('[data-test-id="actions-menu-button"]');
    if (host) {
      return host.matches?.('button') ? host : host.querySelector?.('button') || host;
    }
    return row.querySelector('button.mat-mdc-menu-trigger, button[aria-haspopup="menu"]');
  }

  function getActiveConversationActionsButton(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const selectors = [
      'button[data-test-id="conversation-actions-menu-icon-button"]',
      '[data-test-id="conversation-actions-menu-icon-button"] button',
      '[data-test-id="conversation-actions-menu-icon-button"]',
      'conversation-actions-menu button[aria-haspopup="menu"]',
      '.conversation-actions-container button[aria-haspopup="menu"]',
      'top-bar-actions button[data-test-id*="actions-menu" i]'
    ];
    for (const sel of selectors) {
      for (const el of doc.querySelectorAll(sel)) {
        if (!el || !isElementVisiblyRendered(el)) continue;
        if (el.closest?.('[data-test-id="side-nav"], bard-sidenav, #gem-folders-section, #gem-folders-root')) {
          continue;
        }
        const btn = el.matches?.('button') ? el : el.querySelector?.('button') || el;
        if (btn && isElementVisiblyRendered(btn)) return btn;
      }
    }
    return null;
  }

  function isExcludedPinCandidate(el, row) {
    if (!el || isElementExplicitlyHidden(el)) return true;
    if (typeof el.closest === 'function') {
      const excluded = el.closest(PINNED_EXCLUDED_ANCESTOR_SELECTOR);
      if (excluded && excluded !== row) return true;
    }
    return false;
  }

  function findNativePinIndicator(row) {
    if (!row || typeof row.querySelectorAll !== 'function') return null;

    const roots = row.shadowRoot ? [row, row.shadowRoot] : [row];
    for (const root of roots) {
      if (typeof root.querySelectorAll !== 'function') continue;

      const explicitCandidates = root.querySelectorAll(PINNED_INDICATOR_SELECTOR);
      for (const el of explicitCandidates) {
        if (!isExcludedPinCandidate(el, row)) return el;
      }

      const iconCandidates = root.querySelectorAll(PINNED_ICON_CANDIDATE_SELECTOR);
      for (const el of iconCandidates) {
        if (isExcludedPinCandidate(el, row)) continue;
        // Skip spans inside the conversation title link to avoid matching chat titles literally named "pin"
        if (el.tagName === 'SPAN' && el.closest?.('a[href]')) continue;
        const iconName = readSingleIconNodeName(el);
        if (iconName && PINNED_ICON_NAMES.has(iconName)) return el;
      }

      const labelledCandidates = root.querySelectorAll('[aria-label], [mattooltip]');
      for (const el of labelledCandidates) {
        if (isExcludedPinCandidate(el, row)) continue;
        if (
          el.tagName === 'A' ||
          el.classList?.contains?.('title-text') ||
          el.classList?.contains?.('conversation-title')
        ) {
          continue;
        }
        const aria = normalizeLabelText(el.getAttribute?.('aria-label') || '');
        const tip = normalizeLabelText(el.getAttribute?.('mattooltip') || '');
        if ((aria && PINNED_LABEL_RE.test(aria)) || (tip && PINNED_LABEL_RE.test(tip))) {
          return el;
        }
      }
    }

    return null;
  }

  function hasPinnedDescribedBy(row) {
    if (!row || typeof row.querySelector !== 'function') return false;
    const link = row.matches?.('a[aria-describedby]') ? row : row.querySelector('a[aria-describedby]');
    const describedBy = link?.getAttribute?.('aria-describedby') || '';
    if (!describedBy) return false;
    for (const id of describedBy.split(/\s+/).filter(Boolean)) {
      const target =
        (typeof document !== 'undefined' && document.getElementById?.(id)) ||
        row.querySelector?.(`#${escapeCssIdent(id)}`);
      if (!target) continue;
      const norm = normalizeLabelText(target.textContent || '');
      if (norm && PINNED_LABEL_RE.test(norm)) return true;
    }
    return false;
  }

  function isConversationRowPinned(row) {
    if (!row) return false;

    if (
      row.getAttribute?.('data-pinned') === 'true' ||
      row.getAttribute?.('data-is-pinned') === 'true' ||
      (row.hasAttribute?.('pinned') && row.getAttribute?.('pinned') !== 'false') ||
      row.classList?.contains?.('pinned') ||
      row.classList?.contains?.('is-pinned') ||
      row.classList?.contains?.('conversation-pinned')
    ) {
      return true;
    }

    if (
      typeof row.closest === 'function' &&
      row.closest(
        '[data-test-id="pinned-conversations"], [data-test-id*="pinned-chat" i], .pinned-conversations, .pinned-chats'
      )
    ) {
      return true;
    }

    if (findNativePinIndicator(row)) return true;
    return hasPinnedDescribedBy(row);
  }

  // --- Portals & Menus (Base UI + CDK + <gem-menu>) ---
  function isMenuContainerOpen(el, triggerBtn = null) {
    if (!el) return false;
    if (el.getAttribute?.('data-visible') === 'false') return false;
    if (el.hasAttribute?.('data-closed') && !el.hasAttribute?.('data-open')) return false;
    if (el.hasAttribute?.('data-open')) return true;
    if (el.getAttribute?.('data-visible') === 'true') return true;
    try {
      if (typeof el.matches === 'function' && el.matches(':popover-open')) return true;
    } catch (_) {}
    if (el.querySelector?.('gem-menu[data-visible="true"]')) return true;
    if (el.closest?.('[data-base-ui-portal]') && el.getAttribute?.('role') === 'menu') return true;
    if (el.closest?.('.cdk-overlay-container')) return true;
    if (triggerBtn && triggerBtn.getAttribute?.('aria-expanded') === 'true') return true;
    return false;
  }

  function getOverlayWaitRoot(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc) return null;
    if (isReactIslandDom(doc)) {
      return doc.body || doc.documentElement;
    }
    return (
      doc.querySelector?.('.cdk-overlay-container') ||
      doc.querySelector?.('bard-mode-switcher') ||
      doc.body ||
      doc.documentElement
    );
  }

  function getOpenMenus({
    controlledId = null,
    scope = null,
    triggerBtn = null,
    doc = typeof document !== 'undefined' ? document : null
  } = {}) {
    if (!doc) return [];
    const seen = new Set();
    const out = [];
    const addIfOpen = (el, trig = null) => {
      if (!el || seen.has(el)) return;
      if (isMenuContainerOpen(el, trig)) {
        seen.add(el);
        out.push(el);
      }
    };

    if (controlledId && typeof doc.getElementById === 'function') {
      addIfOpen(doc.getElementById(controlledId), triggerBtn);
    }

    if (scope && typeof scope.querySelectorAll === 'function') {
      scope
        .querySelectorAll('.cdk-overlay-popover, gem-menu[data-visible="true"], [role="menu"][data-open]')
        .forEach((el) => addIfOpen(el));
    }

    if (typeof doc.querySelectorAll === 'function') {
      doc
        .querySelectorAll(
          '[data-base-ui-portal] [role="menu"][data-open], ' +
            '[data-base-ui-portal] [role="menu"], ' +
            'gem-menu[data-visible="true"], ' +
            '.cdk-overlay-popover, ' +
            '.cdk-overlay-container .mat-mdc-menu-panel, ' +
            '.cdk-overlay-container [role="menu"]'
        )
        .forEach((el) => addIfOpen(el));
    }

    return out;
  }

  function getMenuItems(container, { radioOnly = false, includeDisabled = false } = {}) {
    if (!container || typeof container.querySelectorAll !== 'function') return [];
    const selector = radioOnly
      ? 'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]'
      : 'gem-menu-item, [role="menuitem"], [role="menuitemradio"], button.mat-mdc-menu-item';
    const items = Array.from(container.querySelectorAll(selector));
    if (includeDisabled) return items;
    return items.filter(
      (item) => !item.disabled && item.getAttribute?.('aria-disabled') !== 'true'
    );
  }

  /**
   * Reads primary & secondary text labels from a menu item across both:
   * - Legacy Angular: .label / .sublabel / .mat-mdc-menu-item-text
   * - Base UI React: leaf visible <span>s (ignoring <span aria-hidden="true"> icon ligatures)
   */
  function readMenuItemLabels(item) {
    if (!item) return { label: '', sublabel: '' };

    const legacyLabel = item.querySelector?.('.label, .mat-mdc-menu-item-text');
    const legacySublabel = item.querySelector?.('.sublabel');
    if (legacyLabel || legacySublabel) {
      return {
        label: cleanText(legacyLabel?.textContent || ''),
        sublabel: cleanText(legacySublabel?.textContent || '')
      };
    }

    // React / Base UI: collect visible leaf spans (excluding aria-hidden icon spans)
    if (typeof item.querySelectorAll === 'function') {
      const spans = Array.from(item.querySelectorAll('span'));
      const visibleTexts = [];
      for (const sp of spans) {
        if (sp.getAttribute?.('aria-hidden') === 'true') continue;
        if (sp.closest?.('[aria-hidden="true"], mat-icon, gem-icon, svg')) continue;
        if (sp.children && sp.children.length > 0) {
          const hasChildSpanWithText = Array.from(sp.children).some(
            (ch) => cleanText(ch.textContent || '').length > 0
          );
          if (hasChildSpanWithText) continue;
        }
        const txt = cleanText(sp.textContent || '');
        if (txt) visibleTexts.push(txt);
      }
      if (visibleTexts.length >= 2) {
        return { label: visibleTexts[0], sublabel: visibleTexts[1] };
      }
      if (visibleTexts.length === 1) {
        return { label: visibleTexts[0], sublabel: '' };
      }
    }

    return {
      label: extractVisibleText(item) || cleanText(item.getAttribute?.('aria-label') || ''),
      sublabel: ''
    };
  }

  // --- Chat Area, Composer, Top Bar & Responses ---
  function getChatContainer(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return (
      doc.querySelector('[data-test-id="chat-container"]') ||
      doc.querySelector('[data-chat-container]') ||
      doc.querySelector('chat-window') ||
      null
    );
  }

  function getChatScrollport(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return (
      doc.querySelector('[data-chat-scrollport]') ||
      doc.querySelector('infinite-scroller.chat-history') ||
      doc.querySelector('#chat-history') ||
      doc.querySelector('.chat-history-scroll-container') ||
      null
    );
  }

  function getComposerDock(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;
    return (
      doc.querySelector('[data-chat-composer-dock]') ||
      doc.querySelector('input-container') ||
      null
    );
  }

  function getTopBarDockTarget(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') return null;

    // 1. Legacy top-bar-actions (also present on some hybrid routes)
    const legacy =
      doc.querySelector('.top-bar-actions .right-section') ||
      doc.querySelector('.top-bar-actions .center-section') ||
      doc.querySelector('.top-bar-actions');
    if (legacy) return legacy;

    // 2. React Island top-right 48px bar holding temp-chat-button or conversation-actions-menu-icon-button
    const chatContainer = doc.querySelector('[data-test-id="chat-container"]') || doc;
    const actionBtn = chatContainer.querySelector?.(
      'button[data-test-id="temp-chat-button"], button[data-test-id="conversation-actions-menu-icon-button"]'
    );
    if (actionBtn && actionBtn.parentElement && actionBtn.parentElement !== doc.body) {
      return actionBtn.parentElement;
    }

    return null;
  }

  function getModelResponseFromTarget(target) {
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest(MODEL_RESPONSE_SELECTOR) || null;
  }

  function getAllModelResponses(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    return Array.from(doc.querySelectorAll(MODEL_RESPONSE_SELECTOR));
  }

  function getAllUserBubbles(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return [];
    return Array.from(doc.querySelectorAll(USER_BUBBLE_SELECTOR));
  }

  function getResponseActionBar(modelResponse) {
    if (!modelResponse || typeof modelResponse.querySelector !== 'function') return null;
    return (
      modelResponse.querySelector('[data-testid="chat-response-action-bar"]') ||
      modelResponse.querySelector('message-actions') ||
      modelResponse.querySelector('.response-footer') ||
      modelResponse.querySelector('.response-container-footer') ||
      modelResponse.querySelector('.actions-container-v2') ||
      modelResponse.querySelector('.buttons-container-v2') ||
      null
    );
  }

  function getResponseContentElement(modelResponse) {
    if (!modelResponse || typeof modelResponse.querySelector !== 'function') return null;
    return (
      modelResponse.querySelector('[data-model-response-turn-id]') ||
      modelResponse.querySelector('.markdown') ||
      modelResponse.querySelector('message-content') ||
      modelResponse.querySelector('.response-container-content') ||
      null
    );
  }

  function getTurnContainerFromResponse(modelResponse) {
    if (!modelResponse || typeof modelResponse.closest !== 'function') return null;
    return (
      modelResponse.closest('[data-testid="latest-turn-exchange"], .conversation-container') ||
      modelResponse.parentElement?.closest?.('[id]') ||
      null
    );
  }

  function getSidebarScrollContainer(convList) {
    if (!convList) return null;
    const innerScroller = convList.querySelector?.(
      'infinite-scroller, .overflow-container, [data-id$="-viewport"][data-has-overflow-y], .base-ui-disable-scrollbar'
    );
    if (innerScroller && innerScroller.clientHeight > 0) {
      return innerScroller;
    }

    let fallback = null;
    let cur = convList;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const isKnownScroller =
        typeof cur.matches === 'function' &&
        cur.matches(
          'infinite-scroller, .overflow-container, .conversations-container, ' +
            '[data-id$="-viewport"], .base-ui-disable-scrollbar'
        );
      let hasScrollableOverflow = false;
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          const ovY = window.getComputedStyle(cur)?.overflowY || '';
          hasScrollableOverflow = ovY === 'auto' || ovY === 'scroll' || ovY === 'overlay';
        } catch (_) {}
      }
      if (isKnownScroller || hasScrollableOverflow) {
        if (cur.clientHeight > 0) return cur;
        if (!fallback) fallback = cur;
      }
      if (
        typeof cur.matches === 'function' &&
        cur.matches('[data-test-id="side-nav"], bard-sidenav, .sidenav-with-history-container')
      ) {
        break;
      }
      cur = cur.parentElement;
    }
    return fallback;
  }

  // --- DOM Contract Health Check (zero runtime cost; on-demand diagnostic) ---
  function diagnose(doc = typeof document !== 'undefined' ? document : null) {
    if (!doc || typeof doc.querySelector !== 'function') {
      return { architecture: 'unknown', ok: false, checks: {}, missing: ['document'] };
    }

    const isReact = isReactIslandDom(doc);
    const isLegacy = Boolean(
      doc.querySelector('conversations-list, bard-mode-switcher, input-container, chat-window')
    );
    const architecture = isReact ? 'react-islands' : isLegacy ? 'angular-legacy' : 'unknown';
    const chatContainer = getChatContainer(doc);
    const isZeroState = chatContainer?.getAttribute?.('data-zero-state') === 'true';

    const convList = getConversationsContainer(doc);
    const convRows = convList ? getConversationRows(convList) : [];
    const quotaMount = getSidebarQuotaMount(doc);
    const modeBtn = doc.querySelector(MODE_SWITCHER_BTN_SELECTOR);

    const checks = {
      sidebarRoot: Boolean(getSidebarRoot(doc)),
      sidebarOpen: isSidebarOpen(doc),
      quotaMount: Boolean(quotaMount && (quotaMount.sidebarContainer || quotaMount.circleContainer)),
      conversationsContainer: Boolean(convList),
      conversationRowsCount: convRows.length,
      chatContainer: Boolean(chatContainer),
      chatScrollport: Boolean(getChatScrollport(doc)),
      composerDock: Boolean(getComposerDock(doc)),
      modeButton: Boolean(modeBtn),
      modeButtonLabel: modeBtn ? extractVisibleText(modeBtn) : '',
      topBarDock: Boolean(getTopBarDockTarget(doc)),
      isZeroState
    };

    const requiredKeys = [
      'sidebarRoot',
      'quotaMount',
      'conversationsContainer',
      'chatContainer',
      'chatScrollport',
      'composerDock',
      'modeButton'
    ];

    if (!isZeroState) {
      const userBubbles = getAllUserBubbles(doc);
      const responses = getAllModelResponses(doc);
      checks.userBubblesCount = userBubbles.length;
      checks.modelResponsesCount = responses.length;
      checks.responseActionBar = Boolean(
        responses.length === 0 || getResponseActionBar(responses[responses.length - 1])
      );
      if (responses.length > 0) {
        requiredKeys.push('responseActionBar');
      }
    }

    const missing = requiredKeys.filter((k) => !checks[k]);
    return {
      architecture,
      ok: missing.length === 0,
      checks,
      missing
    };
  }

  globalRoot.GeminiDomAdapter = {
    version: ADAPTER_VERSION,
    CONV_ROW_SELECTOR,
    MODEL_RESPONSE_SELECTOR,
    USER_BUBBLE_SELECTOR,
    MODE_SWITCHER_BTN_SELECTOR,
    SIDEBAR_TOGGLE_SELECTOR,
    PINNED_ICON_NAMES,
    cleanText,
    isElementExplicitlyHidden,
    isReactIslandDom,
    extractVisibleText,
    readSingleIconNodeName,
    getIconName,
    getAllIconNames,
    getSidebarRoot,
    getSidebarHost,
    isSidebarOpen,
    isElementVisiblyRendered,
    getSidebarOpenButton,
    getSidebarCloseButton,
    getCollapsedChatsToggleButton,
    getSidebarQuotaMount,
    getConversationsContainer,
    getChatsExpandableSection,
    getConversationRows,
    getConversationTitle,
    extractConversationIdFromHref,
    getConversationIdFromRow,
    findConversationRowById,
    getConversationActionsButton,
    getActiveConversationActionsButton,
    findNativePinIndicator,
    hasPinnedDescribedBy,
    isConversationRowPinned,
    isMenuContainerOpen,
    getOverlayWaitRoot,
    getOpenMenus,
    getMenuItems,
    readMenuItemLabels,
    getChatContainer,
    getChatScrollport,
    getComposerDock,
    getTopBarDockTarget,
    getModelResponseFromTarget,
    getAllModelResponses,
    getAllUserBubbles,
    getResponseActionBar,
    getResponseContentElement,
    getTurnContainerFromResponse,
    getSidebarScrollContainer,
    diagnose
  };
})();
