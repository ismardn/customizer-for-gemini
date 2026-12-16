(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const FORKER_UTILS_VERSION = 8;
  if (
    globalRoot.GeminiForkerUtils &&
    globalRoot.GeminiForkerUtils.version >= FORKER_UTILS_VERSION
  ) {
    return;
  }

  const utils = globalRoot.GeminiCustomizerUtils;
  const dom = globalRoot.GeminiDomAdapter || null;
  const escapeCssIdent =
    utils && typeof utils.escapeCssIdent === 'function'
      ? utils.escapeCssIdent
      : (str) => String(str).replace(/([^\w-])/g, '\\$1');

  function getCurrentConversationId(
    pathname = typeof window !== 'undefined' ? window.location.pathname : ''
  ) {
    if (typeof pathname !== 'string') return null;
    const appMatch = pathname.match(/\/app\/([a-zA-Z0-9_-]+)/);
    if (appMatch) return appMatch[1];
    const gemMatch = pathname.match(/\/gem\/[^/]+\/([a-zA-Z0-9_-]+)/);
    if (gemMatch) return gemMatch[1];
    return null;
  }

  function stripBranchPrefixes(title) {
    if (!title) return '';
    return String(title)
      .replace(/^(?:(?:branche|branch)\s*[•:\-–—]\s*)+/i, '')
      .trim();
  }

  function formatForkTimestamp(now = new Date()) {
    let d;
    if (now && typeof now.getTime === 'function') {
      d = !Number.isNaN(now.getTime()) ? now : new Date();
    } else if (typeof now === 'number' || typeof now === 'string') {
      const parsed = new Date(now);
      d = !Number.isNaN(parsed.getTime()) ? parsed : new Date();
    } else {
      d = new Date();
    }
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dd}/${mm} ${hh}:${min}`;
  }

  const FORK_TS_REAL = '\\d{2,4}[-/]\\d{2}(?:[-/]\\d{2,4})?(?:\\s+\\d{1,2}:\\d{2})?';
  const FORK_CHAIN_BODY = `${FORK_TS_REAL}(?:\\s*(?:→|>)\\s*(?:${FORK_TS_REAL}|…|\\.\\.\\.))*`;
  const TRAILING_FORK_TAG_RE = new RegExp(
    `\\s*\\|\\s*FORK(?:\\s+(${FORK_CHAIN_BODY}))?\\s*$`,
    'i'
  );
  const STANDALONE_FORK_TAG_RE = new RegExp(`^FORK(?:\\s+(${FORK_CHAIN_BODY}))?$`, 'i');

  function extractForkChainTokens(chainStr) {
    if (!chainStr) return [];
    return chainStr
      .split(/\s*(?:→|>)\s*/)
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => (part === '...' ? '…' : part));
  }

  function parseForkTitle(raw) {
    let text = stripBranchPrefixes(raw);
    if (!text) return { base: '', timestamps: [] };

    const collectedGroups = [];
    while (true) {
      const match = text.match(TRAILING_FORK_TAG_RE);
      if (!match) break;
      collectedGroups.unshift(extractForkChainTokens(match[1]));
      text = text.slice(0, match.index).trim();
    }

    const standaloneMatch = text.match(STANDALONE_FORK_TAG_RE);
    if (standaloneMatch) {
      collectedGroups.unshift(extractForkChainTokens(standaloneMatch[1]));
      text = '';
    }

    const timestamps = [];
    for (const group of collectedGroups) {
      for (const token of group) {
        if (token === '…' && timestamps[timestamps.length - 1] === '…') continue;
        timestamps.push(token);
      }
    }

    return { base: text, timestamps };
  }

  function buildDefaultForkTitle(
    currentTitle,
    sourceTitle = '',
    { now = new Date(), maxLength = 200, nestedMode = 'chain' } = {}
  ) {
    const parsedCurrent = parseForkTitle(currentTitle);
    const parsedSource = parseForkTitle(sourceTitle);
    const base = parsedCurrent.base || parsedSource.base;
    const priorTimestamps =
      parsedCurrent.timestamps.length > 0
        ? parsedCurrent.timestamps
        : !parsedCurrent.base || parsedCurrent.base === parsedSource.base
          ? parsedSource.timestamps
          : [];

    const currentTs = formatForkTimestamp(now);
    const useChain = nestedMode !== 'replace';
    const chain = useChain ? [...priorTimestamps, currentTs] : [currentTs];
    const limit = Number.isFinite(maxLength) && maxLength > 0 ? maxLength : 200;

    const formatChainTag = (hops) => `FORK ${hops.join(' → ')}`;

    const compressChainToFit = (hops, targetMaxLen) => {
      const current = hops.slice();
      while (formatChainTag(current).length > targetMaxLen && current.length > 2) {
        if (current[1] === '…') {
          if (current.length <= 3) break;
          current.splice(2, 1);
        } else {
          current.splice(1, 1, '…');
        }
      }
      return current;
    };

    if (!base) {
      const fitted = compressChainToFit(chain, limit);
      const tag = formatChainTag(fitted);
      if (tag.length <= limit) return tag;
      return formatChainTag([currentTs]).slice(0, limit);
    }

    const minBaseLen = Math.min(base.length, 40);
    let activeChain = chain;
    let suffix = ` | ${formatChainTag(activeChain)}`;

    if (base.length + suffix.length > limit) {
      const maxSuffixLen = Math.max(0, limit - minBaseLen);
      if (suffix.length > maxSuffixLen && activeChain.length > 2) {
        activeChain = compressChainToFit(activeChain, Math.max(0, maxSuffixLen - 3));
        suffix = ` | ${formatChainTag(activeChain)}`;
      }
    }

    if (base.length + suffix.length <= limit) {
      return `${base}${suffix}`;
    }

    const allowedBaseLen = Math.max(0, limit - suffix.length);
    const truncatedBase = base.slice(0, allowedBaseLen).trimEnd();
    if (truncatedBase) {
      return `${truncatedBase}${suffix}`;
    }

    const fallbackTag = formatChainTag(compressChainToFit(activeChain, limit));
    if (fallbackTag.length <= limit) return fallbackTag;
    return formatChainTag([currentTs]).slice(0, limit);
  }

  function getOverlayRoot() {
    if (dom?.getOverlayWaitRoot) return dom.getOverlayWaitRoot(document);
    if (
      document.querySelector?.(
        '[data-sidenav-island-root], [data-chat-island-root], [data-base-ui-portal]'
      )
    ) {
      return document.body || document.documentElement;
    }
    return document.querySelector('.cdk-overlay-container') || document.body;
  }

  function getSidebarRoot() {
    if (dom?.getSidebarHost) return dom.getSidebarHost(document) || document.body;
    return (
      document.querySelector('bard-sidenav') ||
      document.querySelector('[data-test-id="side-nav"]') ||
      document.querySelector('.sidenav-with-history-container') ||
      document.body
    );
  }

  function findConversationSidebarItem(convId, { allowActiveFallback = false } = {}) {
    if (dom?.findConversationRowById) {
      return dom.findConversationRowById(convId, {
        allowActiveFallback,
        currentConvId: getCurrentConversationId(),
        doc: document
      });
    }

    if (convId) {
      const safeId = escapeCssIdent(convId);
      const byDataId = document.querySelector(
        `gem-nav-list-item[data-conversation-id="c_${safeId}"], ` +
          `gem-nav-list-item[data-conversation-id="${safeId}"], ` +
          `[data-test-id="conversation"] [data-conversation-id="c_${safeId}"], ` +
          `[data-test-id="conversation"] [data-conversation-id="${safeId}"]`
      );
      if (byDataId) {
        return byDataId.closest('gem-nav-list-item, [data-test-id="conversation"]') || byDataId;
      }

      const byHref = document.querySelector(
        `conversations-list a[href*="/${safeId}"], [data-test-id="conversation"] a[href*="/${safeId}"]`
      );
      if (byHref) {
        return byHref.closest('gem-nav-list-item') || byHref.closest('[data-test-id="conversation"]');
      }

      if (!allowActiveFallback || getCurrentConversationId() !== convId) {
        return null;
      }
    }

    const activeLink = document.querySelector(
      '[data-test-id="conversation"] a[aria-current="page"], ' +
        '[data-test-id="conversation"] a[data-status="active"], ' +
        'conversations-list a.is-active, ' +
        'conversations-list a[aria-current="page"]'
    );
    return (
      activeLink?.closest('gem-nav-list-item') ||
      activeLink?.closest('[data-test-id="conversation"]') ||
      null
    );
  }

  function getConversationTitleFromItem(item) {
    if (!item) return '';
    if (dom?.getConversationTitle) {
      return dom.getConversationTitle(item);
    }
    const titleEl = item.querySelector(
      '[data-test-id="conversation-title"], .title-text, .conversation-title'
    );
    if (titleEl && titleEl.textContent) {
      const text = titleEl.textContent.trim();
      if (text) return text;
    }
    const link = item.querySelector('a[aria-label]');
    if (link) {
      return (link.getAttribute('aria-label') || '').trim();
    }
    return '';
  }

  function getActiveConversationTitle() {
    const item = findConversationSidebarItem(getCurrentConversationId(), {
      allowActiveFallback: true
    });
    return getConversationTitleFromItem(item);
  }

  function getResponseActionsContainer(modelResponse) {
    if (!modelResponse) return null;
    if (dom?.getResponseActionBar) {
      return dom.getResponseActionBar(modelResponse);
    }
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

  function isInsideResponseContent(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest(
        '[data-testid="code-block"], [data-model-response-turn-id], .markdown, message-content, code-block, pre'
      )
    );
  }

  function resolveClickableButton(el) {
    if (!el) return null;
    if (el.matches('button')) return el;
    return el.querySelector('button') || el;
  }

  function getMatIconName(el) {
    if (!el) return '';
    if (dom?.readSingleIconNodeName) {
      const viaAdapter = dom.readSingleIconNodeName(el);
      if (viaAdapter) return viaAdapter;
    }
    return (
      el.getAttribute('fonticon') ||
      el.getAttribute('fonticonname') ||
      el.getAttribute('data-mat-icon-name') ||
      el.getAttribute('icon') ||
      el.textContent ||
      ''
    )
      .trim()
      .toLowerCase();
  }

  function getElementIconName(el) {
    if (!el) return '';
    if (dom?.getIconName) {
      const viaAdapter = dom.getIconName(el);
      if (viaAdapter) return viaAdapter;
    }
    const iconEl = el.matches?.('mat-icon, gem-icon')
      ? el
      : el.querySelector?.('mat-icon, gem-icon, span[aria-hidden="true"]');
    const target = iconEl || el;
    const attrName = (
      target.getAttribute?.('fonticon') ||
      target.getAttribute?.('fonticonname') ||
      target.getAttribute?.('data-mat-icon-name') ||
      target.getAttribute?.('icon') ||
      ''
    )
      .trim()
      .toLowerCase();
    if (attrName) return attrName;
    if (iconEl) {
      return (iconEl.textContent || '').trim().toLowerCase();
    }
    return '';
  }

  function getMenuItemVisibleText(item) {
    if (!item) return '';
    if (dom?.readMenuItemLabels) {
      const { label, sublabel } = dom.readMenuItemLabels(item);
      const combined = [label, sublabel].filter(Boolean).join(' ').trim();
      if (combined) return combined;
    }
    const labelEl = item.querySelector?.('.label, .mat-mdc-menu-item-text');
    if (labelEl?.textContent) {
      return labelEl.textContent.replace(/\s+/g, ' ').trim();
    }
    if (dom?.extractVisibleText) {
      const vis = dom.extractVisibleText(item);
      if (vis) return vis;
    }
    return (item.textContent || item.getAttribute?.('aria-label') || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getControlLabelText(el) {
    if (!el) return '';
    const parentHost = el.closest('gem-icon-button, copy-button, regenerate-button, redo-button');
    return [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.getAttribute('mattooltip'),
      el.getAttribute('data-test-id'),
      el.getAttribute('data-testid'),
      parentHost?.getAttribute('aria-label'),
      parentHost?.getAttribute('title'),
      parentHost?.getAttribute('mattooltip'),
      parentHost?.getAttribute('data-test-id'),
      parentHost?.getAttribute('data-testid')
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  function findMoreMenuControl(modelResponse) {
    if (!modelResponse) return null;
    const actionsRoot = getResponseActionsContainer(modelResponse) || modelResponse;
    const host =
      actionsRoot.querySelector('button[data-testid="response-more-button"]') ||
      actionsRoot.querySelector('[data-testid="response-more-button"]') ||
      actionsRoot.querySelector('gem-icon-button[data-test-id="more-menu-button"]') ||
      actionsRoot.querySelector('[data-test-id="more-menu-button"]') ||
      modelResponse.querySelector('button[data-testid="response-more-button"]') ||
      modelResponse.querySelector('[data-testid="response-more-button"]') ||
      modelResponse.querySelector('gem-icon-button[data-test-id="more-menu-button"]') ||
      modelResponse.querySelector('[data-test-id="more-menu-button"]');
    if (!host) return null;
    const button = resolveClickableButton(host);
    return button ? { host, button } : null;
  }

  function findResponseCopyButton(modelResponse) {
    if (!modelResponse) return null;
    const actionsRoot = getResponseActionsContainer(modelResponse);
    const roots = actionsRoot ? [actionsRoot, modelResponse] : [modelResponse];

    const directSelectors = [
      'button[data-testid="response-copy-button"]',
      '[data-testid="response-copy-button"]',
      'copy-button button[data-test-id="copy-button"]',
      'gem-icon-button[data-test-id="copy-button"] button',
      'button[data-test-id="copy-button"]',
      '[data-test-id="copy-button"]',
      'copy-button button'
    ];

    for (const root of roots) {
      const requireOutsideContent = root === modelResponse;
      for (const sel of directSelectors) {
        for (const candidate of root.querySelectorAll(sel)) {
          if (requireOutsideContent && isInsideResponseContent(candidate)) continue;
          const btn = resolveClickableButton(candidate);
          if (btn) return btn;
        }
      }

      for (const icon of root.querySelectorAll('mat-icon, span[aria-hidden="true"]')) {
        if (requireOutsideContent && isInsideResponseContent(icon)) continue;
        const name = getMatIconName(icon);
        if (name === 'content_copy' || name === 'copy_all') {
          const btn = resolveClickableButton(icon.closest('button, gem-icon-button, copy-button'));
          if (btn) return btn;
        }
      }

      for (const el of root.querySelectorAll('button, gem-icon-button')) {
        if (requireOutsideContent && isInsideResponseContent(el)) continue;
        const label = getControlLabelText(el);
        if (/\b(copy|copier|kopieren|copiar|copia)\b/i.test(label)) {
          const btn = resolveClickableButton(el);
          if (btn) return btn;
        }
      }
    }

    return null;
  }

  function findResponseRetryControl(modelResponse) {
    if (!modelResponse) return null;
    const actionsRoot = getResponseActionsContainer(modelResponse);
    const roots = actionsRoot ? [actionsRoot, modelResponse] : [modelResponse];

    const directSelectors = [
      'button[data-testid="response-regenerate-button"]',
      '[data-testid="response-regenerate-button"]',
      'regenerate-button button',
      'redo-button button',
      'response-regenerate-button button',
      'gem-icon-button[data-test-id="regenerate-button"]',
      'button[data-test-id="regenerate-button"]',
      'gem-icon-button[data-test-id="redo-button"]',
      'button[data-test-id="redo-button"]',
      'gem-icon-button[data-test-id="retry-button"]',
      'button[data-test-id="retry-button"]',
      'gem-icon-button[data-test-id="regenerate-menu-button"]',
      'button[data-test-id="regenerate-menu-button"]',
      'gem-icon-button[data-test-id="redo-menu-button"]',
      'button[data-test-id="redo-menu-button"]',
      '[data-test-id*="regenerate" i]',
      '[data-test-id*="redo" i]',
      '[data-test-id*="retry" i]'
    ];

    for (const root of roots) {
      const requireOutsideContent = root === modelResponse;
      for (const sel of directSelectors) {
        for (const candidate of root.querySelectorAll(sel)) {
          if (requireOutsideContent && isInsideResponseContent(candidate)) continue;
          const host =
            candidate.closest('gem-icon-button, regenerate-button, redo-button') || candidate;
          const button = resolveClickableButton(host);
          if (button) return { host, button };
        }
      }

      for (const icon of root.querySelectorAll('mat-icon, span[aria-hidden="true"]')) {
        if (requireOutsideContent && isInsideResponseContent(icon)) continue;
        const name = getMatIconName(icon);
        if (
          name === 'refresh' ||
          name === 'autorenew' ||
          name === 'replay' ||
          name === 'cached' ||
          name === 'restart_alt' ||
          name === 'sync'
        ) {
          const host = icon.closest('gem-icon-button, regenerate-button, redo-button, button');
          const button = resolveClickableButton(host);
          if (button) return { host, button };
        }
      }

      for (const el of root.querySelectorAll('button, gem-icon-button')) {
        if (requireOutsideContent && isInsideResponseContent(el)) continue;
        const testId = (
          el.getAttribute('data-test-id') ||
          el.getAttribute('data-testid') ||
          ''
        ).toLowerCase();
        if (
          testId === 'more-menu-button' ||
          testId === 'response-more-button' ||
          testId === 'copy-button' ||
          testId === 'response-copy-button'
        ) {
          continue;
        }
        const label = getControlLabelText(el);
        if (
          /\b(redo|retry|regenerate|try again|r[ée]essayer|r[ée]tablir|reg[ée]n[ée]rer|refaire|recommencer|autre r[ée]ponse|erneut|reintentar|riprova)\b/i.test(
            label
          )
        ) {
          const host = el.closest('gem-icon-button, regenerate-button, redo-button') || el;
          const button = resolveClickableButton(host);
          if (button) return { host, button };
        }
      }
    }

    return null;
  }

  function isMenuContainerOpen(el) {
    if (dom?.isMenuContainerOpen) return dom.isMenuContainerOpen(el);
    if (!el) return false;
    if (el.getAttribute('data-visible') === 'false') return false;
    if (el.hasAttribute?.('data-closed') && !el.hasAttribute?.('data-open')) return false;
    if (el.hasAttribute?.('data-open')) return true;
    if (el.getAttribute('data-visible') === 'true') return true;
    try {
      if (typeof el.matches === 'function' && el.matches(':popover-open')) return true;
    } catch (_) {}
    if (el.querySelector && el.querySelector('gem-menu[data-visible="true"]')) return true;
    if (el.closest && el.closest('[data-base-ui-portal]') && el.getAttribute?.('role') === 'menu') {
      return true;
    }
    if (el.closest && el.closest('.cdk-overlay-container')) return true;
    return false;
  }

  function getOpenMenuContainers(controlledMenuId = null, scope = null) {
    if (dom?.getOpenMenus) {
      return dom.getOpenMenus({ controlledId: controlledMenuId, scope, doc: document });
    }
    const containers = [];
    const seen = new Set();
    const pushIfOpen = (el) => {
      if (el && !seen.has(el) && isMenuContainerOpen(el)) {
        seen.add(el);
        containers.push(el);
      }
    };
    if (controlledMenuId) {
      pushIfOpen(document.getElementById(controlledMenuId));
    }
    if (scope) {
      scope
        .querySelectorAll('.cdk-overlay-popover, gem-menu[data-visible="true"], [role="menu"][data-open]')
        .forEach(pushIfOpen);
    }
    document
      .querySelectorAll(
        '[data-base-ui-portal] [role="menu"][data-open], [data-base-ui-portal] [role="menu"], gem-menu[data-visible="true"], .cdk-overlay-popover, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]'
      )
      .forEach(pushIfOpen);
    return containers;
  }

  function findRetryMenuItem(controlledMenuId, modelResponse) {
    const containers = getOpenMenuContainers(controlledMenuId, modelResponse);
    const seen = new Set();
    const menuItems = [];
    for (const container of containers) {
      const items = container.querySelectorAll(
        'gem-menu-item, [role="menuitem"], button.mat-mdc-menu-item'
      );
      for (const item of items) {
        if (seen.has(item)) continue;
        seen.add(item);
        if (item.getAttribute('aria-disabled') === 'true' || item.disabled) continue;
        menuItems.push(item);
      }
    }
    if (menuItems.length === 0) return null;

    const getItemLabel = (item) => getMenuItemVisibleText(item);
    const isSubmenuTrigger = (item) =>
      item.getAttribute('aria-haspopup') === 'true' ||
      item.getAttribute('aria-haspopup') === 'menu';

    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      const testId = (
        item.getAttribute('data-test-id') ||
        item.getAttribute('data-testid') ||
        ''
      ).toLowerCase();
      const val = (item.getAttribute('value') || '').toLowerCase();
      if (
        ['regenerate-button', 'retry-button', 'redo-button', 'try-again-button'].includes(testId) ||
        ['regenerate', 'retry', 'redo', 'try_again'].includes(val)
      ) {
        return item;
      }
    }

    const exactRetryRe =
      /^(try again|retry|regenerate|redo|regenerate draft|try again without changes|r[ée]essayer|r[ée]tablir|reg[ée]n[ée]rer|refaire|recommencer|r[ée]essayer sans modification|erneut versuchen|volver a intentar|riprova)$/i;
    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      if (exactRetryRe.test(getItemLabel(item))) return item;
    }

    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      const iconName = getElementIconName(item);
      if (
        iconName === 'refresh' ||
        iconName === 'replay' ||
        iconName === 'autorenew' ||
        iconName === 'restart_alt'
      ) {
        return item;
      }
    }

    const partialRetryRe = /^(try again|retry|regenerate|redo|r[ée]essayer|r[ée]tablir|reg[ée]n[ée]rer)\b/i;
    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      if (partialRetryRe.test(getItemLabel(item))) return item;
    }

    return null;
  }

  function findBranchButton(controlledMenuId, modelResponse) {
    const selectors = [
      'gem-menu-item[data-test-id="branch-button"]',
      '[data-test-id="branch-button"]',
      '[data-testid="branch-button"]',
      'gem-menu-item[value="branch"]',
      '[role="menuitem"][value="branch"]'
    ].join(', ');

    const containers = getOpenMenuContainers(controlledMenuId, modelResponse);
    for (const container of containers) {
      const found = container.querySelector(selectors);
      if (found) return found;
    }

    // Fallback by icon ligature: React Islands uses "network_node", legacy Angular used "arrow_split"
    for (const container of containers) {
      const items = container.querySelectorAll('gem-menu-item, [role="menuitem"]');
      for (const item of items) {
        const iconName = getElementIconName(item);
        if (iconName === 'network_node' || iconName === 'arrow_split') {
          return item;
        }
      }
    }

    return null;
  }

  function findOpenSidebarButton() {
    if (dom?.getSidebarOpenButton) {
      return dom.getSidebarOpenButton(document);
    }
    const selectors = [
      'button[data-test-id="side-nav-open-button"]',
      '[data-test-id="side-nav-open-button"]',
      'chat-app-side-nav-menu-button button[data-test-id="side-nav-sparkle-button"]',
      'side-nav-sparkle-button button',
      'button[data-test-id="side-nav-menu-button"]',
      'button[aria-label*="Ouvrir la barre latérale" i]',
      'button[aria-label*="Open sidebar" i]',
      'button[aria-label*="Main menu" i]',
      'button[aria-label*="Menu principal" i]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null && !btn.closest?.('.hidden')) return btn;
    }
    const icon = document.querySelector(
      'mat-icon[fonticon="side_nav_expand"], mat-icon[fonticon="menu"]'
    );
    const btn = icon?.closest('button');
    return btn && btn.offsetParent !== null && !btn.closest?.('.hidden') ? btn : null;
  }

  function findCollapsedChatsToggleButton() {
    if (dom?.getCollapsedChatsToggleButton) {
      return dom.getCollapsedChatsToggleButton(document);
    }
    return null;
  }

  function findCloseSidebarButton() {
    if (dom?.getSidebarCloseButton) {
      return dom.getSidebarCloseButton(document);
    }
    const selectors = [
      'button[data-test-id="side-nav-close-button"]',
      '[data-test-id="side-nav-close-button"]',
      'gem-icon-button.close-sidenav-button button',
      'button[aria-label*="Fermer la barre latérale" i]',
      'button[aria-label*="Close sidebar" i]'
    ];
    for (const sel of selectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) return btn;
    }
    return null;
  }

  function findActiveConversationTopBarActionsButton() {
    if (dom?.getActiveConversationActionsButton) {
      return dom.getActiveConversationActionsButton(document);
    }
    const selectors = [
      'button[data-test-id="conversation-actions-menu-icon-button"]',
      '[data-test-id="conversation-actions-menu-icon-button"] button',
      '[data-test-id="conversation-actions-menu-icon-button"]',
      'conversation-actions-menu button[aria-haspopup="menu"]',
      '.conversation-actions-container button[aria-haspopup="menu"]'
    ];
    for (const sel of selectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (!el || el.offsetParent === null) continue;
        if (el.closest?.('[data-test-id="side-nav"], bard-sidenav, #gem-folders-section')) continue;
        const btn = el.matches?.('button') ? el : el.querySelector?.('button') || el;
        if (btn && btn.offsetParent !== null) return btn;
      }
    }
    return null;
  }

  function findConversationMenuItem({ testIdSelector, iconNames, labelRegex, controlledMenuId = null }) {
    const containers = getOpenMenuContainers(controlledMenuId);
    for (const container of containers) {
      const byTestId = container.querySelector(testIdSelector);
      if (byTestId) return byTestId;

      const items = container.querySelectorAll(
        '[role="menuitem"], button.mat-mdc-menu-item, gem-menu-item'
      );
      for (const item of items) {
        const iconName = getElementIconName(item);
        if (iconName && iconNames.includes(iconName)) return item;
        const label = `${getMenuItemVisibleText(item)} ${item.getAttribute('aria-label') || ''}`.trim();
        if (labelRegex.test(label)) return item;
      }
    }
    return null;
  }

  function findUnpinMenuItem({ assumeRowPinned = false } = {}) {
    const containers = getOpenMenuContainers();
    const unpinIconNames = ['keep_off', 'pin_off', 'push_pin_off', 'unpin'];
    const togglePinIconNames = ['push_pin', 'keep'];
    const unpinLabelRe =
      /\b(unpin|d[ée]s[ée]pingler|retirer l['’][ée]pingle|nicht mehr anpinnen|nicht mehr anheften|losl[öo]sen|desfijar|desanclar|rimuovi (?:dalle? )?(?:chat )?fissat[ei]|sblocca|desafixar|losmaken|odpinac|odpinać|открепить)\b|固定を解除|ピン留めを外す|ピン留めを解除|取消置顶|取消固定|고정 해제/i;
    const purePinLabelRe =
      /^(?:pin|épingler|epingler|anpinnen|anheften|fijar|anclar|fissa|fixar|vastmaken|przypnij|закрепить|固定|ピン留め|置顶|고정)$/i;

    for (const container of containers) {
      const byUnpinTestId = container.querySelector(
        '[data-test-id="unpin-button"], [data-test-id*="unpin" i], [data-testid="unpin-button"], [data-testid*="unpin" i]'
      );
      if (
        byUnpinTestId &&
        !byUnpinTestId.disabled &&
        byUnpinTestId.getAttribute('aria-disabled') !== 'true'
      ) {
        return byUnpinTestId;
      }

      const items = container.querySelectorAll(
        '[role="menuitem"], button.mat-mdc-menu-item, gem-menu-item'
      );
      for (const item of items) {
        if (item.disabled || item.getAttribute('aria-disabled') === 'true') continue;
        const iconName = getElementIconName(item);
        if (iconName && unpinIconNames.includes(iconName)) return item;
        const label = `${getMenuItemVisibleText(item)} ${item.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        if (unpinLabelRe.test(label)) return item;
      }

      // Check [data-test-id="pin-button"] or React Base UI item with push_pin/keep icon when row is known pinned
      const byPinTestId = container.querySelector('[data-test-id="pin-button"]');
      const pinCandidates = byPinTestId
        ? [byPinTestId]
        : Array.from(items).filter((item) => {
            if (item.disabled || item.getAttribute('aria-disabled') === 'true') return false;
            const iconName = getElementIconName(item);
            return Boolean(iconName && togglePinIconNames.includes(iconName));
          });

      for (const candidate of pinCandidates) {
        if (candidate.disabled || candidate.getAttribute('aria-disabled') === 'true') continue;
        const iconName = getElementIconName(candidate);
        if (iconName && unpinIconNames.includes(iconName)) return candidate;
        const label = getMenuItemVisibleText(candidate);
        if (unpinLabelRe.test(label)) return candidate;
        if (assumeRowPinned && (!label || !purePinLabelRe.test(label))) {
          return candidate;
        }
      }
    }
    return null;
  }

  function findRenameMenuItem(controlledMenuId = null) {
    return findConversationMenuItem({
      testIdSelector: '[data-test-id="rename-button"], [data-test-id*="rename" i]',
      iconNames: ['edit', 'drive_file_rename_outline', 'edit_square'],
      labelRegex: /\b(rename|renommer|umbenennen|renombrar|rinomina|renomear|名前を変更)\b/i,
      controlledMenuId
    });
  }

  function findDeleteMenuItem(controlledMenuId = null) {
    return findConversationMenuItem({
      testIdSelector: '[data-test-id="delete-button"], [data-test-id*="delete" i]',
      iconNames: ['delete', 'delete_outline', 'delete_forever'],
      labelRegex: /\b(delete|supprimer|löschen|eliminar|elimina|excluir|削除)\b/i,
      controlledMenuId
    });
  }

  function findNativeRenameDialog(convItem) {
    const utils = globalRoot.GeminiCustomizerUtils;
    const dialogs = document.querySelectorAll(
      'mat-dialog-container, [role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open], edit-title-dialog'
    );
    for (const dialog of dialogs) {
      if (
        utils?.isExtensionDialog
          ? utils.isExtensionDialog(dialog)
          : Boolean(
              dialog.closest?.(
                '[data-gem-ext-dialog="true"], #gem-usage-modal-backdrop, #gem-fork-rename-backdrop, #gem-folder-modal-backdrop, #gem-folder-delete-backdrop'
              )
            )
      ) {
        continue;
      }
      if (dialog.hasAttribute?.('data-closed') && !dialog.hasAttribute?.('data-open')) {
        continue;
      }
      if (utils?.isDialogElementVisible && !utils.isDialogElementVisible(dialog)) continue;
      const input = dialog.querySelector(
        'input[data-test-id="edit-title-input"], input[type="text"], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]), textarea'
      );
      if (input) return { dialog, input, isInline: false };
    }

    if (convItem && convItem.isConnected) {
      const inlineInput = convItem.querySelector(
        'input[type="text"], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea'
      );
      if (inlineInput) return { dialog: convItem, input: inlineInput, isInline: true };
    }

    return null;
  }

  function setNativeInputValue(input, value) {
    input.focus();
    const proto =
      input.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(input, value);
    } else {
      input.value = value;
    }
    input.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        data: value,
        inputType: 'insertReplacementText'
      })
    );
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
  }

  function findDialogConfirmButton(dialog) {
    const byTestId = dialog.querySelector(
      '[data-test-id="save-button"], [data-test-id="rename-confirm-button"], [data-test-id="confirm-button"]'
    );
    if (byTestId) {
      return byTestId.matches('button') ? byTestId : byTestId.querySelector('button') || byTestId;
    }

    const submitBtn = dialog.querySelector('button[type="submit"]');
    if (submitBtn) return submitBtn;

    const isCancelText = (txt) =>
      /\b(cancel|annuler|close|fermer|abbrechen|cancelar|annulla)\b/i.test(txt);

    const buttons = Array.from(dialog.querySelectorAll('button')).filter((b) => {
      const label = `${b.textContent || ''} ${b.getAttribute('aria-label') || ''}`.trim();
      return !b.classList.contains('close-button') && !isCancelText(label);
    });

    for (const btn of buttons) {
      const label = `${btn.textContent || ''} ${btn.getAttribute('aria-label') || ''}`.trim();
      if (
        /\b(rename|renommer|save|enregistrer|confirm|confirmer|ok|valider|speichern|guardar|salva)\b/i.test(
          label
        )
      ) {
        return btn;
      }
    }

    const actionButtons = Array.from(
      dialog.querySelectorAll(
        'mat-dialog-actions button, .mat-mdc-dialog-actions button, .dialog-actions button'
      )
    ).filter((b) => {
      const label = `${b.textContent || ''} ${b.getAttribute('aria-label') || ''}`.trim();
      return !isCancelText(label);
    });

    if (actionButtons.length > 0) return actionButtons[actionButtons.length - 1];
    return buttons.length > 0 ? buttons[buttons.length - 1] : null;
  }

  async function writeTextToClipboardFallback(text, html = null) {
    if (
      html &&
      navigator.clipboard &&
      typeof navigator.clipboard.write === 'function' &&
      typeof ClipboardItem !== 'undefined'
    ) {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/plain': new Blob([text], { type: 'text/plain' }),
            'text/html': new Blob([html], { type: 'text/html' })
          })
        ]);
        return true;
      } catch (_) {}
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {}
    }

    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      textarea.remove();
      return copied;
    } catch (_) {
      return false;
    }
  }

  globalRoot.GeminiForkerUtils = {
    version: FORKER_UTILS_VERSION,
    getCurrentConversationId,
    stripBranchPrefixes,
    formatForkTimestamp,
    buildDefaultForkTitle,
    getOverlayRoot,
    getSidebarRoot,
    findConversationSidebarItem,
    getConversationTitleFromItem,
    getActiveConversationTitle,
    findMoreMenuControl,
    findResponseCopyButton,
    findResponseRetryControl,
    findRetryMenuItem,
    findBranchButton,
    findOpenSidebarButton,
    findCloseSidebarButton,
    findCollapsedChatsToggleButton,
    findActiveConversationTopBarActionsButton,
    findRenameMenuItem,
    findDeleteMenuItem,
    findUnpinMenuItem,
    findNativeRenameDialog,
    setNativeInputValue,
    findDialogConfirmButton,
    writeTextToClipboardFallback
  };
})();
