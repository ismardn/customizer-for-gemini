(() => {
  'use strict';

  if (window.self !== window.top) return;
  const CUSTOMIZER_VERSION = 17;
  if (window.__gemCustomizerVersion >= CUSTOMIZER_VERSION) return;
  if (typeof window.__gemCustomizerTeardown === 'function') {
    try {
      window.__gemCustomizerTeardown();
    } catch (_) {}
  }

  const settingsLib = window.GeminiCustomizerSettings;
  if (!settingsLib) return;
  const utils = window.GeminiCustomizerUtils;
  const dom = window.GeminiDomAdapter || null;
  const log = utils ? utils.log : () => {};
  const getActiveAccountIndex = utils ? utils.getActiveAccountIndex : () => '0';
  const normalizeLabel =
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
  const findNewChatControlFromTarget =
    utils && typeof utils.findNewChatControlFromTarget === 'function'
      ? utils.findNewChatControlFromTarget
      : () => null;

  window.__gemCustomizerVersion = CUSTOMIZER_VERSION;
  window.__gemCustomizerLoaded = true;

  let sidebarCleanupActive = false;
  let sidebarObserver = null;
  let observedSidebarRoot = null;
  let sidebarScanTimer = null;
  let sidebarAttachTimer = null;
  let lastAppliedSig = '';
  let tornDown = false;

  function computeChatBgStyle(chatBgConfig, masterEnabled) {
    if (!masterEnabled || !chatBgConfig || !chatBgConfig.enabled) {
      return null;
    }
    return { color: chatBgConfig.color || '#0f0f0f' };
  }

  function computeBgPatternStyle(settings, masterEnabled) {
    const chatBg = settings?.chatBg;
    if (!masterEnabled || !chatBg || !chatBg.pattern || chatBg.pattern === 'none') {
      return null;
    }
    const accentHex =
      chatBg.patternColorMode === 'custom'
        ? chatBg.patternColor || '#60a5fa'
        : settings.bubbles?.user?.enabled
          ? settings.bubbles.user.bgColor
          : '#60a5fa';
    const { r, g, b } = settingsLib.parseHexRgb(accentHex);
    const intensityPct = Math.min(100, Math.max(5, Math.round(Number(chatBg.patternIntensity) || 45)));
    return {
      pattern: chatBg.pattern,
      accentRgb: `${r}, ${g}, ${b}`,
      accentAltRgb: settingsLib.computeCompanionRgb(r, g, b),
      intensity: +(intensityPct / 100).toFixed(2),
      animate: Boolean(chatBg.patternAnimate)
    };
  }

  function computeChatWidthStyle(chatWidthConfig) {
    if (!chatWidthConfig || !chatWidthConfig.enabled) {
      return null;
    }
    const percent = Math.min(100, Math.max(25, Math.round(Number(chatWidthConfig.percent) || 85)));
    return {
      percent,
      widenInput: chatWidthConfig.widenInput !== false
    };
  }

  function computeRoleStyle(bubbleConfig, masterEnabled) {
    if (!masterEnabled || !bubbleConfig || !bubbleConfig.enabled) {
      return null;
    }
    return {
      bgRgba: settingsLib.hexToRgba(bubbleConfig.bgColor, bubbleConfig.opacity),
      borderRgba: settingsLib.resolveBorderColor(bubbleConfig),
      resolvedText: settingsLib.resolveTextColor(bubbleConfig)
    };
  }

  // --- Lightweight, Sidebar-Scoped Element Classifier (runs ONLY when Sidebar Cleanup is enabled) ---
  const ACCOUNT_SELECTOR =
    'img[src*="googleusercontent.com"], img[alt*="account" i], img[alt*="compte" i], img[class*="avatar" i], img[class*="gb_"], a[href*="accounts.google.com"], [href*="SignOutOptions"], [data-test-id*="account" i], [data-test-id*="profile" i], [data-test-id*="avatar" i], [aria-label*="compte google" i], [aria-label*="google account" i], [aria-label*="changer de compte" i], [aria-label*="switch account" i]';

  const PROTECTED_LABEL_RE =
    /^(?:nouvelle discussion|new chat|rechercher(?:\s+dans\s+les\s+discussions)?|search(?:\s+(?:for\s+)?chats?)?|parametres(?: et aide)?|settings(?: & help)?|discussion temporaire|temporary chat|menu principal|main menu|fermer la barre laterale|ouvrir la barre laterale|close sidebar|open sidebar)$/i;

  function readSidebarVisibleText(el) {
    if (!el) return '';
    if (dom?.extractVisibleText) return dom.extractVisibleText(el);
    return el.textContent || '';
  }

  function readSidebarIconName(el) {
    if (!el) return '';
    if (dom?.getIconName) return dom.getIconName(el);
    const icon = el.querySelector?.('mat-icon, gem-icon');
    return (
      icon?.getAttribute?.('fonticon') ||
      icon?.getAttribute?.('fonticonname') ||
      icon?.getAttribute?.('data-mat-icon-name') ||
      ''
    )
      .trim()
      .toLowerCase();
  }

  function isAccountElement(el) {
    if (!el) return false;
    if (el.matches?.(ACCOUNT_SELECTOR) || el.closest?.(ACCOUNT_SELECTOR)) {
      return true;
    }
    if (el.querySelector && el.querySelector(ACCOUNT_SELECTOR)) {
      return true;
    }
    const cls = typeof el.className === 'string' ? el.className.toLowerCase() : '';
    if (/(?:account|profile|avatar|user-info|gb_)/.test(cls)) {
      return true;
    }
    const aria = normalizeLabel(el.getAttribute('aria-label') || '');
    if (
      aria.includes('compte google') ||
      aria.includes('google account') ||
      aria.includes('changer de compte') ||
      aria.includes('switch account')
    ) {
      return true;
    }
    if (/\S+@\S+\.\S+/.test(el.textContent || '')) {
      return true;
    }
    return false;
  }

  function isProtectedSidebarElement(el) {
    if (!el) return true;
    if (
      el.id === 'gem-usage-sidebar-widget' ||
      el.id === 'gem-usage-circle-widget' ||
      el.id === 'gem-folders-section' ||
      el.id === 'gem-conversations-heading' ||
      el.closest?.(
        '#gem-usage-sidebar-widget, #gem-usage-circle-widget, #gem-folders-section, #gem-conversations-heading, conversations-list, [data-test-id="conversation"]'
      )
    ) {
      return true;
    }
    if (isAccountElement(el)) return true;
    if (
      el.querySelector &&
      el.querySelector(
        '#gem-usage-sidebar-widget, #gem-folders-section, conversations-list, [data-test-id="conversation"], [data-test-id="new-chat-button"], [data-test-id="settings-and-help-button"], [data-test-id="side-nav-open-button"], [data-test-id="side-nav-close-button"]'
      )
    ) {
      return true;
    }

    const testId = (el.getAttribute('data-test-id') || '').toLowerCase();
    if (
      testId === 'new-chat-button' ||
      testId === 'temp-chat-button' ||
      testId === 'search-nav-button' ||
      testId === 'settings-and-help-button' ||
      testId === 'side-nav-menu-button' ||
      testId === 'side-nav-open-button' ||
      testId === 'side-nav-close-button' ||
      testId === 'side-nav-sparkle-button' ||
      testId === 'conversation' ||
      testId.includes('new-chat') ||
      testId.includes('settings')
    ) {
      return true;
    }

    const href = (
      el.getAttribute('href') ||
      el.querySelector?.('a[href]')?.getAttribute('href') ||
      ''
    ).toLowerCase();
    if (href && /^\/(?:u\/\d+\/)?app\/?$/.test(href)) {
      return true;
    }

    const iconName = readSidebarIconName(el);
    if (
      iconName === 'edit_square' ||
      iconName === 'gemini_chat' ||
      iconName === 'search' ||
      iconName === 'settings' ||
      iconName === 'menu' ||
      iconName === 'side_nav' ||
      iconName === 'side_nav_expand' ||
      iconName === 'side_nav_collapse' ||
      iconName === 'chat_bubble_outline' ||
      iconName === 'maps_ugc'
    ) {
      return true;
    }

    const ariaNorm = normalizeLabel(el.getAttribute('aria-label') || '');
    const textNorm = normalizeLabel(readSidebarVisibleText(el));
    return Boolean(
      (ariaNorm && PROTECTED_LABEL_RE.test(ariaNorm)) ||
        (textNorm && PROTECTED_LABEL_RE.test(textNorm))
    );
  }

  function resolveSidebarItemHost(el, sidebarRoot) {
    const legacyHost = el.closest?.(
      'side-nav-action-button, side-nav-entry-button, gem-nav-list-item, [role="listitem"], li'
    );
    if (legacyHost && legacyHost !== sidebarRoot && !isProtectedSidebarElement(legacyHost)) {
      return legacyHost;
    }

    // In React Islands, each nav <a>/<button> sits inside a single-child wrapper <div> inside <nav>
    const parent = el.parentElement;
    if (
      parent &&
      parent !== sidebarRoot &&
      parent.tagName === 'DIV' &&
      parent.children.length === 1 &&
      !isProtectedSidebarElement(parent)
    ) {
      const grandParent = parent.parentElement;
      const isNavChildWrapper =
        grandParent?.tagName === 'NAV' ||
        (grandParent?.tagName === 'DIV' && grandParent.parentElement?.tagName === 'NAV');
      if (isNavChildWrapper && parent.querySelectorAll?.('a[href], button').length <= 1) {
        return parent;
      }
    }
    // React "More" button sits inside <div><span><button></span></div> directly under <nav>
    if (
      parent?.tagName === 'SPAN' &&
      parent.children.length === 1 &&
      parent.parentElement?.tagName === 'DIV' &&
      parent.parentElement.children.length === 1 &&
      parent.parentElement.parentElement?.tagName === 'NAV' &&
      parent.parentElement !== sidebarRoot &&
      !isProtectedSidebarElement(parent.parentElement) &&
      parent.parentElement.querySelectorAll?.('a[href], button').length <= 1
    ) {
      return parent.parentElement;
    }

    return isProtectedSidebarElement(el) ? null : el;
  }

  function tagSidebarElement(el, role) {
    if (!el || isProtectedSidebarElement(el)) return;
    if (el.getAttribute('data-gem-sb-role') !== role) {
      el.setAttribute('data-gem-sb-role', role);
    }
  }

  function scanAndTagSidebarItems() {
    if (!sidebarCleanupActive || !document.body) return;
    const sidebarRoot =
      dom?.getSidebarHost?.() ||
      document.querySelector('bard-sidenav') ||
      document.querySelector('[data-test-id="side-nav"]') ||
      document.querySelector('.sidenav-with-history-container');
    if (!sidebarRoot) return;

    sidebarRoot.querySelectorAll('[data-gem-sb-role]').forEach((el) => {
      if (isProtectedSidebarElement(el)) {
        el.removeAttribute('data-gem-sb-role');
      }
    });

    const chatsContainer = dom?.getConversationsContainer?.() || document.querySelector('conversations-list');
    const chatsSectionInfo = chatsContainer ? dom?.getChatsExpandableSection?.(chatsContainer) : null;
    const chatsSectionEl = chatsSectionInfo?.section || null;

    // 1. Notebooks containers / sections (both legacy Angular & React Islands <section>)
    const notebookContainers = sidebarRoot.querySelectorAll(
      'notebooks-list, side-nav-notebooks, notebook-list-container, notebooks-container, [data-test-id*="notebook" i], a[href*="notebooklm"], a[href*="/notebooks"]'
    );
    for (const el of notebookContainers) {
      const host = el.matches('a, button') ? resolveSidebarItemHost(el, sidebarRoot) : el;
      tagSidebarElement(host, 'notebooks');
    }

    const reactSections = sidebarRoot.querySelectorAll('section');
    for (const sec of reactSections) {
      if (sec === chatsSectionEl || isProtectedSidebarElement(sec)) continue;
      const triggerBtn = sec.querySelector('button[aria-controls], button[aria-expanded]');
      const navEl = sec.querySelector('nav[aria-label]');
      const triggerAria = normalizeLabel(triggerBtn?.getAttribute?.('aria-label') || '');
      const triggerText = normalizeLabel(readSidebarVisibleText(triggerBtn));
      const navAria = normalizeLabel(navEl?.getAttribute?.('aria-label') || '');
      const isNotebooksSection =
        /\b(?:notebooks?|carnets?)\b/i.test(triggerAria) ||
        /^(?:notebooks?|carnets?)$/i.test(triggerText) ||
        /^(?:notebooks?|carnets?)$/i.test(navAria);
      if (isNotebooksSection) {
        let target = sec;
        // Collapse single-child React wrapper divs around the <section> so no stray gap remains
        for (let depth = 0; depth < 2; depth++) {
          const p = target.parentElement;
          if (
            p &&
            p !== sidebarRoot &&
            p.tagName === 'DIV' &&
            p.children.length === 1 &&
            !isProtectedSidebarElement(p) &&
            !p.hasAttribute?.('data-id')
          ) {
            target = p;
          } else {
            break;
          }
        }
        tagSidebarElement(target, 'notebooks');
      }
    }

    // 2. Location footer (IP address)
    const locationNodes = sidebarRoot.querySelectorAll(
      'location-footer, .location-footer, [data-test-id="location-footer"]'
    );
    for (const el of locationNodes) {
      tagSidebarElement(el, 'location');
    }

    const footerCandidates = sidebarRoot.querySelectorAll(
      'footer, [class*="location" i], [class*="footer" i] div, [class*="footer" i] span, [class*="footer" i] p'
    );
    const locationTextRe =
      /(?:d['’]apres votre adresse ip|from your ip address|mettre a jour la position|update location|based on your places|d['’]apres vos lieux)/i;
    for (const node of footerCandidates) {
      if (node.hasAttribute('data-gem-sb-role') || node.children.length > 5) continue;
      if (node.closest('conversations-list, [data-test-id="conversation"], #gem-usage-sidebar-widget, #gem-folders-section')) {
        continue;
      }
      const rawTxt = node.textContent || '';
      if (!rawTxt || rawTxt.length > 180) continue;
      const text = normalizeLabel(rawTxt);
      if (!text || !locationTextRe.test(text)) continue;
      if (isProtectedSidebarElement(node)) continue;
      let target = node;
      while (
        target.parentElement &&
        target.parentElement !== sidebarRoot &&
        (target.parentElement.textContent || '').length <= 180 &&
        !isProtectedSidebarElement(target.parentElement) &&
        target.parentElement.querySelectorAll('a, button').length <= 1 &&
        !target.parentElement.querySelector(
          'side-nav-action-button, side-nav-entry-button, [data-test-id="activity-button"], [data-test-id="desktop-bard-activity-control"]'
        )
      ) {
        target = target.parentElement;
      }
      tagSidebarElement(target, 'location');
    }

    // 3. Section headings (e.g. legacy "Notebooks" collapsible block)
    const headingCandidates = sidebarRoot.querySelectorAll(
      'h1, h2, h3, h4, .title, .section-title, .header, [role="heading"]'
    );
    for (const heading of headingCandidates) {
      if (heading.children.length > 3) continue;
      if (heading.closest('conversations-list, [data-test-id="conversation"], #gem-usage-sidebar-widget, #gem-folders-section')) {
        continue;
      }
      const rawTxt = readSidebarVisibleText(heading);
      if (!rawTxt || rawTxt.length > 32) continue;
      const txt = normalizeLabel(rawTxt);
      if (txt === 'notebooks' || txt === 'notebook' || txt === 'carnets') {
        let section =
          heading.closest(
            'notebooks-list, mat-expansion-panel, .notebooks-section, .sidenav-section, section, expandable-section'
          ) || heading.parentElement;
        if (section && section !== sidebarRoot && !isProtectedSidebarElement(section)) {
          if (
            section.parentElement &&
            section.parentElement !== sidebarRoot &&
            !isProtectedSidebarElement(section.parentElement) &&
            !section.parentElement.classList.contains('overflow-container') &&
            !section.parentElement.classList.contains('sidenav-with-history-container') &&
            section.parentElement.children.length <= 3
          ) {
            section = section.parentElement;
          }
          tagSidebarElement(section, 'notebooks');
        } else {
          tagSidebarElement(resolveSidebarItemHost(heading, sidebarRoot), 'notebooks');
        }
      }
    }

    // 4. Nav buttons / links (Activity, Notebooks, Extra Nav shortcuts + "Plus / More" button)
    const navItems = sidebarRoot.querySelectorAll(
      'side-nav-action-button, side-nav-entry-button, gem-nav-list-item, a[href], button'
    );

    const extraHrefRe =
      /\/(?:mystuff|my-stuff|library|images?|scheduled|students|gems|explore|saved-info|discover|extensions|apps)(?:\/|\?|$)/i;
    const extraTestIdRe =
      /(?:my-?stuff|library|images?|scheduled|student|gem-?manager|gems|explore|bot-list|saved-info|discover|more-nav|show-more|expand-more|filter)/i;
    const extraIconSet = new Set([
      'features',
      'image_create',
      'more_horiz',
      'photo_library',
      'perm_media',
      'collections',
      'image',
      'imagesmode',
      'schedule',
      'event_repeat',
      'calendar_clock',
      'alarm',
      'school',
      'diamond',
      'explore',
      'auto_awesome_mosaic',
      'folder_special',
      'inventory_2',
      'gallery_thumbnail',
      'auto_stories',
      'menu_book',
      'book',
      'bookmarks',
      'expand_more',
      'expand_less',
      'keyboard_arrow_down',
      'keyboard_arrow_up',
      'filter_list',
      'filter_alt',
      'tune',
      'sort'
    ]);
    const extraLabelRe =
      /^(?:bibliotheque|library|mes contenus|my stuff|images|galerie|gallery|actions? planifiees?|planifiee?s?|scheduled(?: actions?)?|etudiants?|eleves?|students?|gems|explorer les gems|explore gems|gestionnaire de gems|gem manager|decouvrir|discover|infos? enregistrees?|saved info|extensions|applications|apps|plus|more|moins|less|afficher plus|show more|afficher moins|show less|plus d['’]options de navigation|more navigation options|filtrer(?: les discussions| les conversations)?|filter(?: chats| conversations)?|trier|sort)$/i;
    const notebookLabelRe = /^(?:notebooks?|nouveau notebook|new notebook|notebooklm|carnets?)$/i;
    const activityLabelRe =
      /^(?:activite|activity|aktivitat|actividad|attivita|mon activite|my activity|activite dans les applications gemini|gemini apps activity)$/i;

    for (const item of navItems) {
      if (
        item.closest(
          'conversations-list, [data-test-id="conversation"], #gem-usage-sidebar-widget, #gem-folders-section, expandable-section[storagekey="chats"], [data-test-id="chats-expandable-section"]'
        )
      ) {
        continue;
      }
      if (chatsSectionEl && chatsSectionEl.contains?.(item)) {
        continue;
      }
      if (isProtectedSidebarElement(item)) continue;

      const testId = (item.getAttribute('data-test-id') || '').toLowerCase();
      const href = (
        item.getAttribute('href') ||
        item.querySelector?.('a[href]')?.getAttribute('href') ||
        ''
      ).toLowerCase();
      const iconName = readSidebarIconName(item);
      const rawText =
        item.querySelector?.('.title-text, .label, .gds-label-l, bdi')?.textContent ||
        readSidebarVisibleText(item) ||
        item.getAttribute('aria-label') ||
        '';
      const label = normalizeLabel(rawText);
      const ariaNorm = normalizeLabel(item.getAttribute('aria-label') || '');

      if (
        testId.includes('activity') ||
        href.includes('myactivity.google.com') ||
        iconName === 'history' ||
        iconName === 'manage_history' ||
        activityLabelRe.test(label) ||
        activityLabelRe.test(ariaNorm)
      ) {
        tagSidebarElement(resolveSidebarItemHost(item, sidebarRoot), 'activity');
        continue;
      }

      if (
        testId.includes('notebook') ||
        href.includes('notebooklm') ||
        href.includes('/notebooks') ||
        notebookLabelRe.test(label) ||
        notebookLabelRe.test(ariaNorm)
      ) {
        tagSidebarElement(resolveSidebarItemHost(item, sidebarRoot), 'notebooks');
        continue;
      }

      if (
        extraTestIdRe.test(testId) ||
        extraHrefRe.test(href) ||
        extraIconSet.has(iconName) ||
        extraLabelRe.test(label) ||
        extraLabelRe.test(ariaNorm)
      ) {
        tagSidebarElement(resolveSidebarItemHost(item, sidebarRoot), 'extra-nav');
      }
    }

    // 5. Filter / sort icon button above conversations (both Angular mat-icon & React span ligatures)
    const filterCandidates = sidebarRoot.querySelectorAll(
      '[data-test-id*="filter" i], button[aria-label*="filtr" i], button[aria-label*="filter" i], mat-icon[fonticon="filter_list"], mat-icon[data-mat-icon-name="filter_list"], mat-icon[fonticon="filter_alt"], mat-icon[data-mat-icon-name="filter_alt"], mat-icon[fonticon="tune"], mat-icon[data-mat-icon-name="tune"], mat-icon[fonticon="sort"], mat-icon[data-mat-icon-name="sort"]'
    );
    const filterBtnSet = new Set(filterCandidates);
    if (chatsSectionInfo?.headerRow) {
      chatsSectionInfo.headerRow.querySelectorAll?.('button').forEach((btn) => {
        const iconName = readSidebarIconName(btn);
        if (iconName === 'filter_alt' || iconName === 'filter_list' || iconName === 'tune' || iconName === 'sort') {
          filterBtnSet.add(btn);
        }
      });
    }
    for (const el of filterBtnSet) {
      if (el.closest('gem-nav-list-item, [data-test-id="conversation"], #gem-usage-sidebar-widget')) {
        continue;
      }
      const btnHost = el.closest('gem-icon-button, button, [role="button"]') || el;
      if (btnHost && !isAccountElement(btnHost)) {
        if (btnHost.getAttribute('data-gem-sb-role') !== 'extra-nav') {
          btnHost.setAttribute('data-gem-sb-role', 'extra-nav');
        }
      }
    }

    // 6. Collapse extra-shortcuts list container when every entry inside it is hidden
    const scrollableExtraLists = sidebarRoot.querySelectorAll(
      'mat-nav-list.top-action-list-scrollable'
    );
    for (const list of scrollableExtraLists) {
      if (
        list.querySelector('[data-test-id="new-chat-button"], conversations-list') ||
        isProtectedSidebarElement(list)
      ) {
        list.removeAttribute('data-gem-sb-role');
        continue;
      }
      const listItems = Array.from(list.querySelectorAll('gem-nav-list-item'));
      const allHidden =
        listItems.length > 0 &&
        listItems.every((li) => li.getAttribute('data-gem-sb-role') === 'extra-nav');
      if (allHidden) {
        list.setAttribute('data-gem-sb-role', 'extra-nav');
      } else {
        list.removeAttribute('data-gem-sb-role');
      }
    }

    // React Islands: collapse <nav> container of extra shortcuts when all its items are extra-nav
    const navContainers = sidebarRoot.querySelectorAll('nav');
    for (const nav of navContainers) {
      if (
        nav === chatsContainer ||
        nav.querySelector(
          'nav, [data-test-id="new-chat-button"], [data-test-id="conversation"], conversations-list, #gem-folders-section'
        ) ||
        isProtectedSidebarElement(nav)
      ) {
        continue;
      }
      const controls = Array.from(nav.querySelectorAll('a[href], button'));
      if (controls.length === 0) continue;
      const allExtra = controls.every((ctrl) => {
        const tagged = ctrl.closest('[data-gem-sb-role="extra-nav"]');
        return Boolean(tagged && nav.contains(tagged));
      });
      if (allExtra) {
        nav.setAttribute('data-gem-sb-role', 'extra-nav');
      } else if (nav.getAttribute('data-gem-sb-role') === 'extra-nav') {
        nav.removeAttribute('data-gem-sb-role');
      }
    }

    try {
      window.dispatchEvent(new CustomEvent('gem-sidebar-cleanup-applied'));
    } catch (_) {}
  }

  function isConversationRowNode(node) {
    if (!node) return true;
    if (node.nodeType !== 1) return true;
    if (
      typeof node.matches === 'function' &&
      node.matches(
        '[data-test-id="conversation"], gem-nav-list-item, #gem-folders-section, #gem-usage-sidebar-widget'
      )
    ) {
      return true;
    }
    return Boolean(
      typeof node.closest === 'function' &&
        node.closest(
          'conversations-list, [data-test-id="conversation"], #gem-folders-section, #gem-usage-sidebar-widget'
        )
    );
  }

  function isIrrelevantSidebarMutation(mutations) {
    if (!Array.isArray(mutations) || mutations.length === 0) return false;
    for (const m of mutations) {
      const targetEl = m.target?.nodeType === 1 ? m.target : m.target?.parentElement;
      if (
        targetEl &&
        targetEl.closest(
          'conversations-list, [data-test-id="conversation"], #gem-folders-section, #gem-usage-sidebar-widget'
        )
      ) {
        continue;
      }
      // React Islands: adding/removing conversation rows mutates their parent <nav> / list container
      if (m.type === 'childList') {
        const added = Array.from(m.addedNodes || []);
        const removed = Array.from(m.removedNodes || []);
        if (
          (added.length > 0 || removed.length > 0) &&
          added.every(isConversationRowNode) &&
          removed.every(isConversationRowNode)
        ) {
          continue;
        }
      }
      return false;
    }
    return true;
  }

  function scheduleSidebarScan(mutations) {
    if (!sidebarCleanupActive || tornDown) return;
    if (mutations && isIrrelevantSidebarMutation(mutations)) return;
    if (sidebarScanTimer) return;
    sidebarScanTimer = setTimeout(() => {
      sidebarScanTimer = null;
      if (!tornDown) scanAndTagSidebarItems();
    }, 140);
  }

  function stopSidebarObserver() {
    if (sidebarObserver) {
      sidebarObserver.disconnect();
      sidebarObserver = null;
    }
    observedSidebarRoot = null;
    if (sidebarScanTimer) {
      clearTimeout(sidebarScanTimer);
      sidebarScanTimer = null;
    }
    if (sidebarAttachTimer) {
      clearTimeout(sidebarAttachTimer);
      sidebarAttachTimer = null;
    }
  }

  function ensureSidebarObserverAttached(retries = 0) {
    if (!sidebarCleanupActive || tornDown) {
      stopSidebarObserver();
      return;
    }

    const sidebarRoot =
      dom?.getSidebarHost?.() ||
      document.querySelector('bard-sidenav') ||
      document.querySelector('[data-test-id="side-nav"]') ||
      document.querySelector('.sidenav-with-history-container');

    if (!sidebarRoot) {
      if (sidebarAttachTimer) {
        clearTimeout(sidebarAttachTimer);
        sidebarAttachTimer = null;
      }
      if (retries < 15) {
        sidebarAttachTimer = setTimeout(() => {
          sidebarAttachTimer = null;
          ensureSidebarObserverAttached(retries + 1);
        }, 350);
      }
      return;
    }

    if (observedSidebarRoot === sidebarRoot && sidebarObserver) {
      scheduleSidebarScan();
      return;
    }

    if (sidebarObserver) {
      sidebarObserver.disconnect();
    }

    observedSidebarRoot = sidebarRoot;
    sidebarObserver = new MutationObserver(scheduleSidebarScan);
    sidebarObserver.observe(sidebarRoot, {
      childList: true,
      subtree: true
    });
    scanAndTagSidebarItems();
  }

  function applyRootAttributes(root, settings, computed) {
    root.setAttribute(
      'data-gem-usage-enabled',
      settings.modules.usageTrackerEnabled ? 'true' : 'false'
    );
    root.setAttribute(
      'data-gem-folders-enabled',
      settings.modules.foldersEnabled !== false ? 'true' : 'false'
    );
    root.setAttribute(
      'data-gem-hide-filed-recents',
      settings.modules.foldersEnabled !== false && Boolean(settings.folders?.hideFiledInRecents)
        ? 'true'
        : 'false'
    );
    root.setAttribute(
      'data-gem-hide-response-actions',
      settings.modules.quickForkEnabled !== false && Boolean(settings.fork?.hideResponseActions)
        ? 'true'
        : 'false'
    );
    root.setAttribute(
      'data-gem-disable-periodic',
      settings.modules.modelSwitcherEnabled !== false &&
        settings.modelSwitcher?.disableLongPressEasterEgg !== false
        ? 'true'
        : 'false'
    );
    root.setAttribute(
      'data-gem-hide-disclaimer',
      settings.modules.hideDisclaimerEnabled ? 'true' : 'false'
    );
    root.setAttribute(
      'data-gem-hide-chat-scrollbar',
      settings.modules.hideChatScrollbarEnabled ? 'true' : 'false'
    );

    const isChatBgActive = Boolean(computed.chatBg);
    root.setAttribute('data-gem-custom-chat-bg', isChatBgActive ? 'true' : 'false');
    if (isChatBgActive) {
      root.style.setProperty('--gem-chat-bg', computed.chatBg.color);
    } else {
      root.style.removeProperty('--gem-chat-bg');
    }

    const bgPattern = computed.bgPattern;
    root.setAttribute('data-gem-bg-pattern', bgPattern ? bgPattern.pattern : 'none');
    root.setAttribute(
      'data-gem-bg-pattern-animate',
      bgPattern && bgPattern.animate ? 'true' : 'false'
    );
    if (bgPattern) {
      root.style.setProperty('--gem-bg-accent-rgb', bgPattern.accentRgb);
      root.style.setProperty('--gem-bg-accent-alt-rgb', bgPattern.accentAltRgb);
      root.style.setProperty('--gem-bg-intensity', String(bgPattern.intensity));
    } else {
      root.style.removeProperty('--gem-bg-accent-rgb');
      root.style.removeProperty('--gem-bg-accent-alt-rgb');
      root.style.removeProperty('--gem-bg-intensity');
    }

    const isChatWidthActive = Boolean(computed.chatWidth);
    const isChatWidthInputActive = Boolean(computed.chatWidth && computed.chatWidth.widenInput);
    root.setAttribute('data-gem-custom-chat-width', isChatWidthActive ? 'true' : 'false');
    root.setAttribute(
      'data-gem-custom-chat-width-input',
      isChatWidthInputActive ? 'true' : 'false'
    );
    if (isChatWidthActive) {
      root.style.setProperty('--gem-chat-width', `${computed.chatWidth.percent}%`);
    } else {
      root.style.removeProperty('--gem-chat-width');
    }

    const sbMaster = Boolean(settings.modules.sidebarCleanupEnabled);
    const sbCfg = settings.sidebarCleanup || {};
    const hideNotebooks = sbMaster && sbCfg.hideNotebooks !== false;
    const hideExtra = sbMaster && sbCfg.hideExtraNav !== false;
    const hideActivity = sbMaster && Boolean(sbCfg.hideActivity);
    const hideLocation = sbMaster && Boolean(sbCfg.hideLocation);

    root.setAttribute('data-gem-hide-sb-notebooks', hideNotebooks ? 'true' : 'false');
    root.setAttribute('data-gem-hide-sb-extra', hideExtra ? 'true' : 'false');
    root.setAttribute('data-gem-hide-sb-activity', hideActivity ? 'true' : 'false');
    root.setAttribute('data-gem-hide-sb-location', hideLocation ? 'true' : 'false');

    sidebarCleanupActive = hideNotebooks || hideExtra || hideActivity || hideLocation;

    if (sidebarCleanupActive) {
      ensureSidebarObserverAttached(0);
    } else {
      stopSidebarObserver();
    }

    for (const [roleKey, styleCfg] of [
      ['user', computed.user],
      ['model', computed.model]
    ]) {
      const isBgActive = Boolean(styleCfg);
      const isBorderActive = Boolean(styleCfg && styleCfg.borderRgba);
      const hasText = Boolean(styleCfg && styleCfg.resolvedText);

      root.setAttribute(`data-gem-custom-${roleKey}-bg`, isBgActive ? 'true' : 'false');
      root.setAttribute(`data-gem-custom-${roleKey}-border`, isBorderActive ? 'true' : 'false');
      root.setAttribute(`data-gem-custom-${roleKey}-text`, hasText ? 'true' : 'false');

      if (isBgActive) {
        root.style.setProperty(`--gem-${roleKey}-bg`, styleCfg.bgRgba);
      } else {
        root.style.removeProperty(`--gem-${roleKey}-bg`);
      }

      if (isBorderActive) {
        root.style.setProperty(`--gem-${roleKey}-border`, styleCfg.borderRgba);
      } else {
        root.style.removeProperty(`--gem-${roleKey}-border`);
      }

      if (hasText) {
        root.style.setProperty(`--gem-${roleKey}-text`, styleCfg.resolvedText);
      } else {
        root.style.removeProperty(`--gem-${roleKey}-text`);
      }
    }
  }

  function applyCustomizerSettings(rawSettings) {
    const root = document.documentElement;
    if (!root) return;

    const settings = settingsLib.mergeSettings(rawSettings);
    const sig = JSON.stringify(settings);
    if (sig === lastAppliedSig) return;
    lastAppliedSig = sig;

    const bubblesMaster = Boolean(settings.modules.bubbleStylingEnabled);

    const computed = {
      chatBg: computeChatBgStyle(settings.chatBg, bubblesMaster),
      bgPattern: computeBgPatternStyle(settings, bubblesMaster),
      chatWidth: computeChatWidthStyle(settings.chatWidth),
      user: computeRoleStyle(settings.bubbles.user, bubblesMaster),
      model: computeRoleStyle(settings.bubbles.model, bubblesMaster)
    };

    applyRootAttributes(root, settings, computed);
    log('customizer applied:', {
      chatBgEnabled: Boolean(computed.chatBg),
      chatWidthPercent: computed.chatWidth ? computed.chatWidth.percent : null,
      sidebarCleanupActive,
      userEnabled: Boolean(computed.user),
      modelEnabled: Boolean(computed.model)
    });
  }

  function loadAndApplySettings() {
    chrome.storage.local.get([settingsLib.STORAGE_KEY], (result) => {
      if (tornDown || chrome.runtime.lastError) return;
      applyCustomizerSettings(result[settingsLib.STORAGE_KEY]);
    });
  }

  function onStorageChanged(changes, areaName) {
    if (areaName !== 'local') return;
    if (changes[settingsLib.STORAGE_KEY]) {
      applyCustomizerSettings(changes[settingsLib.STORAGE_KEY].newValue);
    }
  }

  function countStyledNodes() {
    if (dom?.getAllUserBubbles && dom?.getAllModelResponses) {
      return {
        userCount: dom.getAllUserBubbles().length,
        modelCount: dom.getAllModelResponses().length
      };
    }
    return {
      userCount: document.querySelectorAll(
        '.user-query-bubble-with-background, [data-testid="user-prompt-bubble"]'
      ).length,
      modelCount: document.querySelectorAll(
        'model-response .response-container, [data-test-id="model-response"]'
      ).length
    };
  }

  function onRuntimeMessage(message, sender, sendResponse) {
    if (!message || !message.action) return;

    if (message.action === 'PING_CUSTOMIZER') {
      sendResponse({
        ok: true,
        ...countStyledNodes()
      });
      return;
    }

    if (
      message.action === 'APPLY_CUSTOMIZER_SETTINGS' ||
      message.action === 'PREVIEW_CUSTOMIZER_SETTINGS'
    ) {
      applyCustomizerSettings(message.settings);
      sendResponse({
        ok: true,
        ...countStyledNodes()
      });
    }
  }

  // --- Preserve Active Account (/u/X) when Opening "New Chat" in a New Tab ---
  function buildAccountNewChatHref() {
    return `/u/${getActiveAccountIndex()}/app`;
  }

  function syncNewChatLinkHref(controlEl) {
    if (!controlEl) return null;
    const anchor = controlEl.matches?.('a[href]')
      ? controlEl
      : controlEl.querySelector?.('a[href]') || controlEl.closest?.('a[href]');
    if (!anchor) return null;

    const desiredHref = buildAccountNewChatHref();
    const currentHref = (anchor.getAttribute('href') || '').trim();
    if (
      currentHref !== desiredHref &&
      /^(?:https:\/\/gemini\.google\.com)?\/(?:u\/\d+\/)?app\/?$/i.test(currentHref)
    ) {
      anchor.setAttribute('href', desiredHref);
    }
    return anchor;
  }

  function onNewChatPointerOrContext(e) {
    if (e.type === 'pointerdown' && e.button !== 1 && !e.ctrlKey && !e.metaKey) {
      return;
    }
    const control = findNewChatControlFromTarget(e.target);
    if (!control) return;
    syncNewChatLinkHref(control);
  }

  function onNewChatOpenInNewTab(e) {
    const isMiddleClick = e.type === 'auxclick' && e.button === 1;
    const isModifiedLeftClick = e.type === 'click' && e.button === 0 && (e.ctrlKey || e.metaKey);
    if (!isMiddleClick && !isModifiedLeftClick) return;

    const control = findNewChatControlFromTarget(e.target);
    if (!control) return;

    const anchor = syncNewChatLinkHref(control);
    if (anchor && anchor.getAttribute('href') === buildAccountNewChatHref()) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    const targetUrl = `https://gemini.google.com${buildAccountNewChatHref()}`;
    try {
      chrome.runtime.sendMessage({
        action: 'OPEN_GEMINI_NEW_TAB',
        url: targetUrl,
        active: false
      });
    } catch (_) {
      window.open(targetUrl, '_blank', 'noopener');
    }
  }

  chrome.storage.onChanged.addListener(onStorageChanged);
  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  document.addEventListener('pointerdown', onNewChatPointerOrContext, true);
  document.addEventListener('contextmenu', onNewChatPointerOrContext, true);
  document.addEventListener('auxclick', onNewChatOpenInNewTab, true);
  document.addEventListener('click', onNewChatOpenInNewTab, true);

  window.__gemCustomizerTeardown = () => {
    tornDown = true;
    stopSidebarObserver();
    chrome.storage.onChanged.removeListener(onStorageChanged);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    document.removeEventListener('pointerdown', onNewChatPointerOrContext, true);
    document.removeEventListener('contextmenu', onNewChatPointerOrContext, true);
    document.removeEventListener('auxclick', onNewChatOpenInNewTab, true);
    document.removeEventListener('click', onNewChatOpenInNewTab, true);
  };

  log(`customizer.js v${CUSTOMIZER_VERSION} initialized on`, window.location.href);
  loadAndApplySettings();
})();
