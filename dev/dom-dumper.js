(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const DUMPER_VERSION = 3;
  if (
    globalRoot.GeminiDevDomDumper &&
    globalRoot.GeminiDevDomDumper.version >= DUMPER_VERSION
  ) {
    return;
  }

  const USAGE_PATH_RE = /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;
  const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  const DATA_URI_RE = /data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?[^"'\s)]*/gi;

  const USER_TEXT_SELECTORS =
    '.user-query-bubble-with-background, [data-testid="user-prompt-bubble"], user-query-content, .query-text';
  const MODEL_TEXT_SELECTORS =
    '[data-model-response-turn-id], .markdown, message-content, .response-container-content';
  const TITLE_SELECTORS =
    '[data-test-id="conversation-title"], .title-text, .conversation-title, .gem-folder-name, .gem-folder-chat-title';
  const CONV_ROW_SELECTORS = '[data-test-id="conversation"], gem-nav-list-item';
  const COMPACT_MAX_CONV_ROWS = 4;

  let isDumpInProgress = false;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function cleanText(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function showProgressToast(message, variant = 'info', durationMs = 2600) {
    const utils = globalRoot.GeminiCustomizerUtils;
    if (utils && typeof utils.showToast === 'function') {
      utils.showToast(message, { variant, durationMs });
    }
  }

  function sanitizePathname(pathname) {
    return String(pathname || '/').replace(/(\/(?:app|gem)\/)([^/?#]+)/gi, '$1[REDACTED_ID]');
  }

  function redactEmails(str) {
    return String(str || '').replace(EMAIL_RE, '[REDACTED_EMAIL]');
  }

  function truncateDataUris(str) {
    return String(str || '').replace(DATA_URI_RE, (match, mime) => {
      if (match.length <= 120) return match;
      return `data:${mime || 'unknown'};[truncated len=${match.length}]`;
    });
  }

  function redactTextNodesInside(rootEl, placeholderPrefix) {
    if (!rootEl) return;
    if (typeof document !== 'undefined' && typeof document.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const val = cleanText(node.nodeValue);
        if (val) {
          node.nodeValue = `[${placeholderPrefix} len=${val.length}]`;
        }
        node = walker.nextNode();
      }
      return;
    }
    if (typeof rootEl.textContent === 'string' && cleanText(rootEl.textContent)) {
      rootEl.textContent = `[${placeholderPrefix} len=${cleanText(rootEl.textContent).length}]`;
    }
  }

  function redactConversationIdsInText(str) {
    return String(str || '')
      .replace(/\bc_[0-9a-f]{8,}\b/gi, 'c_[REDACTED_ID]')
      .replace(/\brc_[0-9a-f]{8,}\b/gi, 'rc_[REDACTED_ID]');
  }

  function truncateConversationRowsInClone(clone) {
    if (!clone || typeof clone.querySelectorAll !== 'function') return 0;
    const rows = Array.from(clone.querySelectorAll(CONV_ROW_SELECTORS));
    if (rows.length <= COMPACT_MAX_CONV_ROWS) return 0;

    // Group rows by parent container so we preserve structure per list
    const byParent = new Map();
    for (const row of rows) {
      const parent = row.parentElement;
      if (!parent) continue;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(row);
    }

    let removedTotal = 0;
    for (const [parent, group] of byParent.entries()) {
      if (group.length <= COMPACT_MAX_CONV_ROWS) continue;

      const keep = new Set();
      // 1. Keep first active row if any
      const activeRow = group.find((r) =>
        Boolean(r.querySelector?.('a[aria-current="page"], a[data-status="active"], a.is-active'))
      );
      if (activeRow) keep.add(activeRow);

      // 2. Keep first pinned row if any
      const pinnedRow = group.find(
        (r) =>
          r.getAttribute?.('data-pinned') === 'true' ||
          Boolean(r.querySelector?.('[data-test-id*="pin" i], [fonticon="push_pin"], [fonticon="keep"]')) ||
          (r.innerHTML || '').includes('push_pin')
      );
      if (pinnedRow) keep.add(pinnedRow);

      // 3. Fill remaining slots up to COMPACT_MAX_CONV_ROWS with first unkept rows (normal examples)
      for (const r of group) {
        if (keep.size >= COMPACT_MAX_CONV_ROWS) break;
        keep.add(r);
      }

      let removedInGroup = 0;
      let insertAfter = null;
      for (const r of group) {
        if (keep.has(r)) {
          insertAfter = r;
        } else {
          r.remove?.();
          removedInGroup++;
          removedTotal++;
        }
      }

      if (
        removedInGroup > 0 &&
        typeof document !== 'undefined' &&
        typeof document.createComment === 'function'
      ) {
        try {
          const comment = document.createComment(
            ` compact: truncated ${removedInGroup} additional conversation row(s) `
          );
          if (insertAfter && insertAfter.parentElement === parent) {
            parent.insertBefore(comment, insertAfter.nextSibling || null);
          } else {
            parent.appendChild(comment);
          }
        } catch (_) {}
      }
    }

    return removedTotal;
  }

  function serializeNode(rootEl, { compact = true, redact = false } = {}) {
    if (!rootEl) return '';

    const canClone = typeof rootEl.cloneNode === 'function';
    const clone = canClone ? rootEl.cloneNode(true) : rootEl;

    if (canClone && typeof clone.querySelectorAll === 'function') {
      if (compact) {
        let strippedScripts = 0;
        let strippedStyles = 0;
        for (const el of Array.from(clone.querySelectorAll('script, noscript'))) {
          strippedScripts++;
          el.remove?.();
        }
        for (const el of Array.from(clone.querySelectorAll('style'))) {
          strippedStyles++;
          el.remove?.();
        }
        for (const svg of Array.from(clone.querySelectorAll('svg'))) {
          if (typeof svg.innerHTML === 'string' && svg.innerHTML.length > 200) {
            svg.innerHTML = '<!-- svg paths stripped -->';
          }
        }
        const truncatedRows = truncateConversationRowsInClone(clone);
        if (
          (strippedScripts > 0 || strippedStyles > 0 || truncatedRows > 0) &&
          typeof document !== 'undefined' &&
          typeof document.createComment === 'function'
        ) {
          try {
            clone.insertBefore(
              document.createComment(
                ` compact: stripped ${strippedScripts} script(s), ${strippedStyles} style(s), truncated ${truncatedRows} conv row(s) `
              ),
              clone.firstChild
            );
          } catch (_) {}
        }
      }

      if (redact) {
        for (const el of Array.from(clone.querySelectorAll(USER_TEXT_SELECTORS))) {
          redactTextNodesInside(el, 'REDACTED_USER_TEXT');
        }
        for (const el of Array.from(clone.querySelectorAll(MODEL_TEXT_SELECTORS))) {
          redactTextNodesInside(el, 'REDACTED_MODEL_TEXT');
        }
        for (const el of Array.from(clone.querySelectorAll(TITLE_SELECTORS))) {
          redactTextNodesInside(el, 'REDACTED_TITLE');
        }
        for (const el of Array.from(
          clone.querySelectorAll('[data-conversation-id], [data-model-response-turn-id]')
        )) {
          if (el.hasAttribute?.('data-conversation-id')) {
            el.setAttribute('data-conversation-id', 'c_[REDACTED_ID]');
          }
          if (el.hasAttribute?.('data-model-response-turn-id')) {
            el.setAttribute('data-model-response-turn-id', '[REDACTED_TURN_ID]');
          }
        }
        for (const link of Array.from(clone.querySelectorAll('a[href]'))) {
          const href = link.getAttribute?.('href') || '';
          if (/\/(?:app|gem)\/[^/?#]+/i.test(href)) {
            link.setAttribute('href', href.replace(/(\/(?:app|gem)\/)([^/?#]+)/gi, '$1[REDACTED_ID]'));
            if (link.getAttribute('aria-label')) {
              link.setAttribute('aria-label', '[REDACTED_TITLE]');
            }
            if (link.getAttribute('title')) {
              link.setAttribute('title', '[REDACTED_TITLE]');
            }
          }
        }
        for (const el of Array.from(clone.querySelectorAll('[aria-label], [title], [alt]'))) {
          for (const attr of ['aria-label', 'title', 'alt']) {
            const val = el.getAttribute?.(attr);
            if (val && EMAIL_RE.test(val)) {
              EMAIL_RE.lastIndex = 0;
              el.setAttribute(attr, redactEmails(val));
            }
          }
        }
        // Redact conversation-scoped action button labels ("More options for <Title>") and encoded conv IDs in jslog
        for (const row of Array.from(clone.querySelectorAll(CONV_ROW_SELECTORS))) {
          for (const btn of Array.from(row.querySelectorAll?.('button[aria-label], button[title]') || [])) {
            if (btn.getAttribute?.('aria-label')) {
              btn.setAttribute('aria-label', '[REDACTED_ACTION_LABEL]');
            }
            if (btn.getAttribute?.('title')) {
              btn.setAttribute('title', '[REDACTED_ACTION_LABEL]');
            }
          }
          for (const logged of Array.from(row.querySelectorAll?.('[jslog]') || [])) {
            const jslog = logged.getAttribute?.('jslog');
            if (jslog && jslog.includes('BardVeMetadataKey:')) {
              logged.setAttribute(
                'jslog',
                jslog.replace(/BardVeMetadataKey:[A-Za-z0-9+/_=-]+/g, 'BardVeMetadataKey:[REDACTED]')
              );
            }
          }
        }
      }

      if (compact) {
        for (const el of Array.from(clone.querySelectorAll('[src], [style], [href]'))) {
          for (const attr of ['src', 'style', 'href']) {
            const val = el.getAttribute?.(attr);
            if (val && val.includes('data:') && val.length > 120) {
              el.setAttribute(attr, truncateDataUris(val));
            }
          }
        }
      }
    }

    let html = typeof clone.outerHTML === 'string' ? clone.outerHTML : String(clone.innerHTML || '');
    if (compact) {
      html = truncateDataUris(html);
      html = html.replace(/>\s{2,}</g, '>\n<');
    }
    if (redact) {
      html = redactEmails(html);
      html = redactConversationIdsInText(html);
    }
    return html;
  }

  function isInertBaseUiPortal(el) {
    if (!el) return false;
    const portal = el.hasAttribute?.('data-base-ui-portal')
      ? el
      : el.closest?.('[data-base-ui-portal]');
    if (!portal) return false;
    return portal.hasAttribute?.('data-base-ui-inert') || false;
  }

  function findOpenOverlayRoots(doc = document) {
    const dom = globalRoot.GeminiDomAdapter;
    const rawCandidates = [];

    if (dom?.getOpenMenus) {
      for (const el of dom.getOpenMenus({ doc })) {
        if (!isInertBaseUiPortal(el)) rawCandidates.push(el);
      }
    }

    if (typeof doc.querySelectorAll === 'function') {
      const portals = doc.querySelectorAll(
        '[data-base-ui-portal], gem-menu[data-visible="true"], [role="menu"][data-open], .cdk-overlay-popover'
      );
      for (const el of portals) {
        if (isInertBaseUiPortal(el)) continue;
        if (el.hasAttribute?.('data-base-ui-portal')) {
          const hasOpenContent = Boolean(
            el.querySelector?.(
              '[role="menu"][data-open], [role="dialog"][data-open], [data-open]'
            )
          );
          if (!hasOpenContent) continue;
        }
        rawCandidates.push(el);
      }

      const cdkContainer = doc.querySelector('.cdk-overlay-container');
      if (cdkContainer && cdkContainer.children && cdkContainer.children.length > 0) {
        const hasOverlayContent = Boolean(
          cdkContainer.querySelector(
            '.cdk-overlay-pane [role="menu"], .cdk-overlay-pane .mat-mdc-menu-panel, .cdk-overlay-pane gem-menu, .cdk-overlay-pane [role="dialog"]'
          )
        );
        if (hasOverlayContent) rawCandidates.push(cdkContainer);
      }
    }

    // Deduplicate and keep highest-level portal wrapper (skip elements contained in another)
    const unique = [];
    for (const el of rawCandidates) {
      if (!el) continue;
      const portalWrapper = el.closest?.('[data-base-ui-portal]') || el;
      if (isInertBaseUiPortal(portalWrapper)) continue;
      if (!unique.includes(portalWrapper)) {
        unique.push(portalWrapper);
      }
    }

    return unique.filter(
      (candidate) =>
        !unique.some((other) => other !== candidate && typeof other.contains === 'function' && other.contains(candidate))
    );
  }

  function summarizeMenuItems(containers, { redact = false } = {}) {
    const dom = globalRoot.GeminiDomAdapter;
    const itemsOut = [];
    const seen = new Set();

    for (const container of containers) {
      const items = dom?.getMenuItems
        ? dom.getMenuItems(container, { includeDisabled: true })
        : Array.from(
            container.querySelectorAll?.(
              'gem-menu-item, [role="menuitem"], [role="menuitemradio"], button.mat-mdc-menu-item'
            ) || []
          );

      for (const item of items) {
        if (!item || seen.has(item)) continue;
        seen.add(item);
        const labels = dom?.readMenuItemLabels
          ? dom.readMenuItemLabels(item)
          : { label: cleanText(item.textContent || ''), sublabel: '' };
        const icons = dom?.getAllIconNames ? dom.getAllIconNames(item) : [];
        const entry = {
          tag: (item.tagName || '').toLowerCase(),
          role: item.getAttribute?.('role') || '',
          label: redact ? redactEmails(labels.label) : labels.label,
          sublabel: redact ? redactEmails(labels.sublabel) : labels.sublabel,
          icons,
          testId: item.getAttribute?.('data-test-id') || item.getAttribute?.('data-testid') || '',
          value: item.getAttribute?.('value') || '',
          hasPopup: item.getAttribute?.('aria-haspopup') || '',
          checked: item.getAttribute?.('aria-checked') || '',
          disabled: Boolean(item.disabled || item.getAttribute?.('aria-disabled') === 'true')
        };
        itemsOut.push(entry);
      }
    }

    return itemsOut;
  }

  async function waitUntil(predicate, timeoutMs = 800, intervalMs = 45) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const res = predicate();
        if (res) return res;
      } catch (_) {}
      await sleep(intervalMs);
    }
    try {
      return predicate();
    } catch (_) {
      return null;
    }
  }

  async function closeAllOverlays(doc = document) {
    const dispatchEscape = (target) => {
      if (!target || typeof target.dispatchEvent !== 'function' || typeof KeyboardEvent !== 'function') {
        return;
      }
      for (const type of ['keydown', 'keyup']) {
        target.dispatchEvent(
          new KeyboardEvent(type, {
            key: 'Escape',
            code: 'Escape',
            keyCode: 27,
            which: 27,
            bubbles: true,
            cancelable: true
          })
        );
      }
    };

    for (let i = 0; i < 3; i++) {
      const openRoots = findOpenOverlayRoots(doc);
      const menuTarget = openRoots[0]?.querySelector?.('[role="menu"]') || openRoots[0] || null;
      dispatchEscape(menuTarget);
      dispatchEscape(doc.activeElement);
      dispatchEscape(doc);
      if (typeof window !== 'undefined') dispatchEscape(window);

      if (typeof doc.querySelectorAll === 'function') {
        for (const pop of doc.querySelectorAll('[popover]')) {
          try {
            if (typeof pop.matches === 'function' && pop.matches(':popover-open')) {
              pop.hidePopover?.();
            }
          } catch (_) {}
        }
      }
      await sleep(110);
      if (findOpenOverlayRoots(doc).length === 0) break;

      // Fallback for Base UI outside-press dismissal: dispatch pointerdown/mousedown on document.body
      if (doc.body && typeof doc.body.dispatchEvent === 'function') {
        try {
          if (typeof PointerEvent === 'function') {
            doc.body.dispatchEvent(
              new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
            );
          }
          if (typeof MouseEvent === 'function') {
            doc.body.dispatchEvent(
              new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
            );
            doc.body.dispatchEvent(
              new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
            );
          }
        } catch (_) {}
        await sleep(110);
        if (findOpenOverlayRoots(doc).length === 0) break;
      }
    }
  }

  function findSidebarToggleButton(doc, wantOpen) {
    const dom = globalRoot.GeminiDomAdapter;
    if (wantOpen && dom?.getSidebarOpenButton) {
      const btn = dom.getSidebarOpenButton(doc);
      if (btn) return btn;
    }
    if (!wantOpen && dom?.getSidebarCloseButton) {
      const btn = dom.getSidebarCloseButton(doc);
      if (btn) return btn;
    }
    const sel = wantOpen
      ? '[data-test-id="side-nav-open-button"], [data-test-id="side-nav-menu-button"], [data-test-id="side-nav-sparkle-button"]'
      : '[data-test-id="side-nav-close-button"], .close-sidenav-button, [data-test-id="side-nav-menu-button"]';
    return doc.querySelector?.(sel) || null;
  }

  function captureSidebarSubtree(doc, options) {
    const dom = globalRoot.GeminiDomAdapter;
    const host =
      dom?.getSidebarHost?.(doc) ||
      dom?.getSidebarRoot?.(doc) ||
      doc.querySelector?.('[data-sidenav-island-root], [data-test-id="side-nav"], bard-sidenav') ||
      null;
    const topBar = dom?.getTopBarDockTarget?.(doc) || doc.querySelector?.('.top-bar-actions') || null;
    const chunks = [];
    if (host) {
      chunks.push(`<!-- SIDEBAR ROOT -->\n${serializeNode(host, options)}`);
    }
    if (topBar && (!host || !host.contains?.(topBar))) {
      chunks.push(`<!-- TOP BAR -->\n${serializeNode(topBar, options)}`);
    }
    return chunks.join('\n\n');
  }

  function findThinkingTriggerInMenus(containers) {
    for (const container of containers) {
      if (!container || typeof container.querySelector !== 'function') continue;
      const trigger =
        container.querySelector('gem-menu-item[value="thinking_level"]') ||
        container.querySelector('[role="menuitem"][aria-haspopup="menu"]') ||
        container.querySelector('gem-menu-item[aria-haspopup="true"]') ||
        container.querySelector('[role="menuitem"][aria-haspopup="true"]');
      if (trigger && !trigger.disabled && trigger.getAttribute?.('aria-disabled') !== 'true') {
        return trigger;
      }
    }
    return null;
  }

  function findResponseMoreButton(modelResponse) {
    if (!modelResponse || typeof modelResponse.querySelector !== 'function') return null;
    const dom = globalRoot.GeminiDomAdapter;
    const actionBar = dom?.getResponseActionBar?.(modelResponse) || modelResponse;
    const selectors = [
      'button[data-testid="response-more-button"]',
      '[data-testid="response-more-button"]',
      'gem-icon-button[data-test-id="more-menu-button"]',
      '[data-test-id="more-menu-button"]'
    ];
    for (const root of [actionBar, modelResponse]) {
      if (!root) continue;
      for (const sel of selectors) {
        const host = root.querySelector(sel);
        if (!host) continue;
        return host.matches?.('button') ? host : host.querySelector?.('button') || host;
      }
    }
    return null;
  }

  function collectMetadata(doc = document, win = window, { compact, redact }) {
    const dom = globalRoot.GeminiDomAdapter;
    const htmlAttrs = {};
    if (doc.documentElement?.attributes) {
      for (const attr of Array.from(doc.documentElement.attributes)) {
        htmlAttrs[attr.name] = redact ? redactEmails(attr.value) : attr.value;
      }
    }

    const rawPath = win?.location?.pathname || '/';
    const rawSearch = win?.location?.search || '';
    const isDark = Boolean(
      doc.body?.classList?.contains?.('dark-theme') ||
        doc.documentElement?.classList?.contains?.('dark-theme') ||
        (typeof win?.matchMedia === 'function' && win.matchMedia('(prefers-color-scheme: dark)').matches)
    );

    return {
      capturedAt: new Date().toISOString(),
      dumperVersion: DUMPER_VERSION,
      options: { compact: Boolean(compact), redact: Boolean(redact) },
      pathname: redact ? sanitizePathname(rawPath) : rawPath,
      search: redact ? (rawSearch ? '?[REDACTED]' : '') : rawSearch,
      isUsagePage: USAGE_PATH_RE.test(rawPath),
      viewport: {
        width: win?.innerWidth || 0,
        height: win?.innerHeight || 0
      },
      themeGuess: isDark ? 'dark' : 'light',
      htmlAttributes: htmlAttrs,
      diagnose: dom?.diagnose ? dom.diagnose(doc) : null
    };
  }

  function buildDumpReport({ metadata, sections }) {
    const lines = [
      '================================================================================',
      'CUSTOMIZER FOR GEMINI — DEV DOM DEBUG SNAPSHOT',
      '================================================================================',
      '',
      '--- METADATA & DIAGNOSTICS ---',
      JSON.stringify(metadata, null, 2),
      ''
    ];

    for (const sec of sections) {
      lines.push('================================================================================');
      lines.push(`SECTION: ${sec.name} [${sec.status}]`);
      lines.push('================================================================================');
      if (sec.meta && Object.keys(sec.meta).length > 0) {
        lines.push('--- META ---');
        lines.push(JSON.stringify(sec.meta, null, 2));
      }
      if (sec.html) {
        lines.push('--- HTML ---');
        lines.push(sec.html);
      }
      lines.push('');
    }

    return lines.join('\n');
  }

  function triggerTextFileDownload(filename, text, doc = document) {
    if (typeof Blob !== 'function' || typeof URL === 'undefined' || !URL.createObjectURL) {
      return false;
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = doc.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    (doc.body || doc.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }, 2500);
    return true;
  }

  async function runDomDump({
    compact = true,
    redact = false,
    download = true,
    doc = typeof document !== 'undefined' ? document : null,
    win = typeof window !== 'undefined' ? window : null
  } = {}) {
    if (!doc || !doc.body) {
      return { ok: false, error: 'no_document' };
    }
    if (isDumpInProgress) {
      return { ok: false, error: 'already_running' };
    }
    isDumpInProgress = true;

    const options = { compact: Boolean(compact), redact: Boolean(redact) };
    const dom = globalRoot.GeminiDomAdapter;
    const sections = [];
    const metadata = collectMetadata(doc, win, options);
    const isUsagePage = metadata.isUsagePage;

    const wasSidebarOpen = dom?.isSidebarOpen ? dom.isSidebarOpen(doc) : true;
    let sidebarToggled = false;

    const capturePortalSection = (name, beforeSet, extraMeta = {}) => {
      const currentPortals = findOpenOverlayRoots(doc);
      const newlyOpened = currentPortals.filter((el) => !beforeSet.has(el));
      const targets = newlyOpened.length > 0 ? newlyOpened : currentPortals;
      if (targets.length === 0) {
        sections.push({
          name,
          status: 'not_opened',
          meta: extraMeta,
          html: ''
        });
        return [];
      }
      const items = summarizeMenuItems(targets, options);
      sections.push({
        name,
        status: 'captured',
        meta: {
          ...extraMeta,
          portalCount: targets.length,
          menuItems: items
        },
        html: targets.map((el) => serializeNode(el, options)).join('\n\n')
      });
      return targets;
    };

    const captureSidebarConvActionsMenu = async () => {
      const convList = dom?.getConversationsContainer?.(doc) || doc;
      const rows = dom?.getConversationRows ? dom.getConversationRows(convList) : [];
      const hideFiledActive = doc.documentElement?.getAttribute?.('data-gem-hide-filed-recents') === 'true';
      let targetRow = null;
      let actionsBtn = null;

      for (const row of rows) {
        if (hideFiledActive && row.getAttribute?.('data-gem-filed') === 'true') continue;
        if (dom?.isElementVisiblyRendered && !dom.isElementVisiblyRendered(row)) continue;

        row.scrollIntoView?.({ block: 'nearest' });
        if (typeof row.dispatchEvent === 'function' && typeof MouseEvent === 'function') {
          row.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        }
        await sleep(40);
        const btn = dom?.getConversationActionsButton?.(row);
        if (btn) {
          targetRow = row;
          actionsBtn = btn;
          break;
        }
      }

      if (!actionsBtn) {
        sections.push({
          name: 'SIDEBAR_CONVERSATION_ACTIONS_MENU',
          status: 'skipped',
          meta: {
            reason:
              rows.length === 0
                ? 'no_conversations_found'
                : 'no_visible_conversation_with_actions_button'
          },
          html: ''
        });
        return;
      }

      const before = new Set(findOpenOverlayRoots(doc));
      actionsBtn.click();
      let opened = await waitUntil(
        () => findOpenOverlayRoots(doc).some((el) => !before.has(el)),
        450,
        40
      );
      if (!opened) {
        // Retry once in case a dismissing overlay absorbed the first click
        actionsBtn.click();
        opened = await waitUntil(
          () => findOpenOverlayRoots(doc).some((el) => !before.has(el)),
          650,
          40
        );
      }
      await sleep(80);
      capturePortalSection('SIDEBAR_CONVERSATION_ACTIONS_MENU', before, {
        conversationRowPinned: Boolean(dom?.isConversationRowPinned?.(targetRow))
      });
      await closeAllOverlays(doc);
    };

    try {
      showProgressToast('Dev DOM Dump: capturing base DOM…', 'info', 4000);

      // 1. Base DOM snapshot
      sections.push({
        name: 'BASE_BODY',
        status: 'captured',
        meta: {
          sidebarInitiallyOpen: wasSidebarOpen
        },
        html: serializeNode(doc.body, options)
      });

      if (!isUsagePage) {
        // Make sure no stale menu interferes
        await closeAllOverlays(doc);

        // 2. Model Switcher & Thinking Submenu
        showProgressToast('Dev DOM Dump: capturing model picker…', 'info', 4000);
        const modeBtnSel =
          dom?.MODE_SWITCHER_BTN_SELECTOR ||
          'button[data-test-id="bard-mode-menu-button"], bard-mode-switcher button[aria-haspopup="menu"]';
        const modeBtn = doc.querySelector?.(modeBtnSel) || null;
        if (modeBtn) {
          // Guard against Periodic Table easter egg sound during click
          doc.documentElement?.setAttribute?.('data-gem-audio-mute-until', String(Date.now() + 2500));
          const beforeModel = new Set(findOpenOverlayRoots(doc));
          modeBtn.click();
          await waitUntil(
            () => findOpenOverlayRoots(doc).some((el) => !beforeModel.has(el)),
            850,
            40
          );
          await sleep(80);
          const modelPortals = capturePortalSection('MODEL_SWITCHER_MENU', beforeModel, {
            triggerLabel: dom?.extractVisibleText ? dom.extractVisibleText(modeBtn) : cleanText(modeBtn.textContent)
          });

          // Try opening Thinking Level Submenu if present
          const thinkingTrigger = findThinkingTriggerInMenus(modelPortals);
          if (thinkingTrigger) {
            const beforeSub = new Set(findOpenOverlayRoots(doc));
            thinkingTrigger.click();
            if (typeof thinkingTrigger.dispatchEvent === 'function' && typeof MouseEvent === 'function') {
              thinkingTrigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
              thinkingTrigger.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            }
            await waitUntil(
              () =>
                findOpenOverlayRoots(doc).some((el) => !beforeSub.has(el)) ||
                Boolean(doc.querySelector?.('[data-base-ui-portal] [role="menu"][data-nested][data-open], .submenu-container gem-menu[data-visible="true"]')),
              700,
              40
            );
            await sleep(80);
            const nestedExplicit = doc.querySelector?.(
              '[data-base-ui-portal] [role="menu"][data-nested][data-open], .submenu-container gem-menu[data-visible="true"]'
            );
            const subPortals = findOpenOverlayRoots(doc).filter((el) => !beforeSub.has(el));
            if (subPortals.length > 0) {
              capturePortalSection('THINKING_LEVEL_SUBMENU', beforeSub, {});
            } else if (nestedExplicit) {
              sections.push({
                name: 'THINKING_LEVEL_SUBMENU',
                status: 'captured',
                meta: { menuItems: summarizeMenuItems([nestedExplicit], options) },
                html: serializeNode(nestedExplicit, options)
              });
            } else {
              sections.push({
                name: 'THINKING_LEVEL_SUBMENU',
                status: 'not_opened',
                meta: { triggerFound: true },
                html: ''
              });
            }
          } else {
            sections.push({
              name: 'THINKING_LEVEL_SUBMENU',
              status: 'skipped',
              meta: { reason: 'no_thinking_submenu_trigger' },
              html: ''
            });
          }
          await closeAllOverlays(doc);
        } else {
          sections.push({
            name: 'MODEL_SWITCHER_MENU',
            status: 'skipped',
            meta: { reason: 'mode_button_not_found' },
            html: ''
          });
        }

        // 3. Top-bar active conversation actions menu (if in an active chat)
        const topBarActionsBtn = dom?.getActiveConversationActionsButton?.(doc) || null;
        if (topBarActionsBtn) {
          showProgressToast('Dev DOM Dump: capturing top-bar chat menu…', 'info', 4000);
          const beforeTop = new Set(findOpenOverlayRoots(doc));
          topBarActionsBtn.click();
          await waitUntil(
            () => findOpenOverlayRoots(doc).some((el) => !beforeTop.has(el)),
            750,
            40
          );
          await sleep(80);
          capturePortalSection('TOP_BAR_CONVERSATION_ACTIONS_MENU', beforeTop, {});
          await closeAllOverlays(doc);
        }

        // 4. Response "More" menu (if on a conversation with model responses)
        const responses = dom?.getAllModelResponses ? dom.getAllModelResponses(doc) : [];
        const lastResponse = responses.length > 0 ? responses[responses.length - 1] : null;
        const moreBtn = findResponseMoreButton(lastResponse);
        if (moreBtn) {
          showProgressToast('Dev DOM Dump: capturing response More menu…', 'info', 4000);
          const beforeMore = new Set(findOpenOverlayRoots(doc));
          moreBtn.click();
          await waitUntil(
            () => findOpenOverlayRoots(doc).some((el) => !beforeMore.has(el)),
            750,
            40
          );
          await sleep(80);
          capturePortalSection('RESPONSE_MORE_MENU', beforeMore, {
            responsesCount: responses.length
          });
          await closeAllOverlays(doc);
        } else {
          sections.push({
            name: 'RESPONSE_MORE_MENU',
            status: 'skipped',
            meta: { reason: responses.length === 0 ? 'no_model_responses' : 'more_button_not_found' },
            html: ''
          });
        }

        // 5 & 6. Sidebar Open / Collapsed + Sidebar Conversation Actions Menu
        showProgressToast('Dev DOM Dump: capturing sidebar states…', 'info', 4000);
        if (wasSidebarOpen) {
          if (options.compact) {
            sections.push({
              name: 'SIDEBAR_OPEN',
              status: 'included_in_base_body',
              meta: { initial: true, note: 'Sidebar open DOM is already included in BASE_BODY' },
              html: ''
            });
          } else {
            sections.push({
              name: 'SIDEBAR_OPEN',
              status: 'captured',
              meta: { initial: true },
              html: captureSidebarSubtree(doc, options)
            });
          }

          await captureSidebarConvActionsMenu();

          const closeBtn = findSidebarToggleButton(doc, false);
          if (closeBtn) {
            closeBtn.click();
            sidebarToggled = true;
            await waitUntil(() => dom?.isSidebarOpen && !dom.isSidebarOpen(doc), 800, 45);
            await sleep(160);
            sections.push({
              name: 'SIDEBAR_COLLAPSED',
              status: 'captured',
              meta: { sidebarOpenAfterToggle: dom?.isSidebarOpen ? dom.isSidebarOpen(doc) : null },
              html: captureSidebarSubtree(doc, options)
            });
          } else {
            sections.push({
              name: 'SIDEBAR_COLLAPSED',
              status: 'skipped',
              meta: { reason: 'close_button_not_found' },
              html: ''
            });
          }
        } else {
          sections.push({
            name: 'SIDEBAR_COLLAPSED',
            status: 'captured',
            meta: { initial: true },
            html: captureSidebarSubtree(doc, options)
          });

          const openBtn = findSidebarToggleButton(doc, true);
          if (openBtn) {
            openBtn.click();
            sidebarToggled = true;
            await waitUntil(() => dom?.isSidebarOpen && dom.isSidebarOpen(doc), 800, 45);
            await sleep(180);
            sections.push({
              name: 'SIDEBAR_OPEN',
              status: 'captured',
              meta: { sidebarOpenAfterToggle: dom?.isSidebarOpen ? dom.isSidebarOpen(doc) : null },
              html: captureSidebarSubtree(doc, options)
            });

            await captureSidebarConvActionsMenu();
          } else {
            sections.push({
              name: 'SIDEBAR_OPEN',
              status: 'skipped',
              meta: { reason: 'open_button_not_found' },
              html: ''
            });
          }
        }
      }

      const report = buildDumpReport({ metadata, sections });
      const suffix = isUsagePage ? '_usage' : metadata.diagnose?.checks?.isZeroState ? '_home' : '_full';
      const filename = `body-${Date.now()}${suffix}.txt`;
      const sizeBytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(report).length : report.length;
      const capturedCount = sections.filter((s) => s.status === 'captured').length;

      if (download) {
        triggerTextFileDownload(filename, report, doc);
      }

      const kb = Math.max(1, Math.round(sizeBytes / 1024));
      showProgressToast(`DOM dump saved: ${filename} (${kb} KB)`, 'success', 3200);

      return {
        ok: true,
        filename,
        sizeBytes,
        capturedCount,
        totalSections: sections.length,
        sectionSummary: sections.map((s) => ({ name: s.name, status: s.status })),
        report: download ? undefined : report
      };
    } catch (err) {
      showProgressToast('Dev DOM Dump failed.', 'error', 3000);
      return {
        ok: false,
        error: err && err.message ? err.message : String(err)
      };
    } finally {
      try {
        await closeAllOverlays(doc);
      } catch (_) {}
      // Restore initial sidebar state if we toggled it
      if (sidebarToggled) {
        try {
          const currentlyOpen = dom?.isSidebarOpen ? dom.isSidebarOpen(doc) : wasSidebarOpen;
          if (currentlyOpen !== wasSidebarOpen) {
            const restoreBtn = findSidebarToggleButton(doc, wasSidebarOpen);
            restoreBtn?.click();
            await waitUntil(() => dom?.isSidebarOpen && dom.isSidebarOpen(doc) === wasSidebarOpen, 600, 45);
          }
        } catch (_) {}
      }
      isDumpInProgress = false;
    }
  }

  globalRoot.GeminiDevDomDumper = {
    version: DUMPER_VERSION,
    serializeNode,
    buildDumpReport,
    findOpenOverlayRoots,
    summarizeMenuItems,
    runDomDump
  };
})();
