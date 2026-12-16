(() => {
  'use strict';

  const UTILS_VERSION = 14;
  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;

  // Always capture initial URL params synchronously at document_start before any SPA redirect
  if (typeof location !== 'undefined' && !globalRoot.__gemInitialLocationState) {
    globalRoot.__gemInitialLocationState = {
      href: location.href,
      pathname: location.pathname,
      search: location.search,
      capturedAt: Date.now()
    };
  }

  if (
    globalRoot.GeminiCustomizerUtils &&
    globalRoot.GeminiCustomizerUtils.version >= UTILS_VERSION
  ) {
    return;
  }

  const DEBUG = false;

  function log(...args) {
    if (DEBUG) {
      console.info('[Customizer for Gemini]', ...args);
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function debounce(fn, waitMs = 150) {
    let timerId = null;
    const debounced = (...args) => {
      if (timerId) clearTimeout(timerId);
      timerId = setTimeout(() => {
        timerId = null;
        fn(...args);
      }, waitMs);
    };
    debounced.cancel = () => {
      if (timerId) {
        clearTimeout(timerId);
        timerId = null;
      }
    };
    return debounced;
  }

  function escapeCssIdent(str) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(str);
    }
    return String(str).replace(/([^\w-])/g, '\\$1');
  }

  function normalizeLabelText(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  function getInitialLocationState() {
    return globalRoot.__gemInitialLocationState || null;
  }

  function extractAccountIndexFromUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const match = url.match(/\/u\/(\d+)(?:\/|\?|#|$)/);
    if (match) return match[1];
    if (/^https?:\/\/gemini\.google\.com(?:\/|\?|#|$)/i.test(url.trim())) {
      return '0';
    }
    return null;
  }

  function formatUsageRefreshError(reason) {
    const code = String(reason || '').trim();
    if (!code) return 'Could not refresh Gemini quota.';
    if (code === 'fetch_auth_redirect') {
      return 'Quota refresh failed: please sign in to Gemini.';
    }
    if (code === 'fetch_timeout') {
      return 'Quota refresh timed out. Try again.';
    }
    if (code === 'parse_failed') {
      return 'Could not read quota data from Gemini.';
    }
    if (code === 'cooldown') {
      return 'Quota was refreshed recently. Please wait a moment.';
    }
    if (code === 'in_progress') {
      return 'Quota refresh is already in progress.';
    }
    if (code === 'disabled') {
      return 'Usage Quota Tracker is disabled.';
    }
    const httpMatch = code.match(/^fetch_http_(\d+)$/);
    if (httpMatch) {
      return `Quota refresh failed (HTTP ${httpMatch[1]}).`;
    }
    return 'Could not refresh Gemini quota.';
  }

  function formatClockHHMM(epochMs) {
    if (!epochMs || !Number.isFinite(epochMs)) return '';
    const d = new Date(epochMs);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  const EXT_DIALOG_SELECTOR =
    '[data-gem-ext-dialog="true"], #gem-usage-modal, #gem-usage-modal-backdrop, #gem-fork-rename-modal, #gem-fork-rename-backdrop, #gem-folder-modal, #gem-folder-modal-backdrop, #gem-folder-delete-modal, #gem-folder-delete-backdrop';

  function isExtensionDialog(el) {
    if (!el || typeof el !== 'object') return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('data-gem-ext-dialog') === 'true') {
      return true;
    }
    if (typeof el.matches === 'function') {
      try {
        if (el.matches(EXT_DIALOG_SELECTOR)) return true;
      } catch (_) {}
    }
    if (typeof el.closest === 'function') {
      try {
        if (el.closest(EXT_DIALOG_SELECTOR)) return true;
      } catch (_) {}
    }
    return false;
  }

  const EXT_OVERLAY_HIDE_SELECTOR =
    '[data-base-ui-portal], .cdk-overlay-container, .cdk-overlay-popover, gem-menu';

  function isDialogElementVisible(el) {
    if (!el || typeof el !== 'object') return false;
    if (el.isConnected === false) return false;
    const htmlClasses =
      typeof document !== 'undefined' ? document.documentElement?.classList : null;
    const extOverlaysHidden = Boolean(
      htmlClasses &&
        (htmlClasses.contains('gem-fork-hide-overlays') ||
          htmlClasses.contains('gem-model-hide-overlays'))
    );
    let cur = el;
    let depth = 0;
    while (cur && depth < 4) {
      if (cur.hidden === true) return false;
      if (typeof cur.getAttribute === 'function' && cur.getAttribute('aria-hidden') === 'true') {
        return false;
      }
      if (cur.style) {
        if (
          cur.style.display === 'none' ||
          cur.style.visibility === 'hidden' ||
          cur.style.visibility === 'collapse'
        ) {
          return false;
        }
      }
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        try {
          const cs = window.getComputedStyle(cur);
          if (cs) {
            if (
              cs.display === 'none' ||
              cs.visibility === 'hidden' ||
              cs.visibility === 'collapse'
            ) {
              return false;
            }
            if (cs.opacity === '0') {
              const hiddenByExt =
                extOverlaysHidden &&
                typeof cur.matches === 'function' &&
                cur.matches(EXT_OVERLAY_HIDE_SELECTOR);
              if (!hiddenByExt) {
                return false;
              }
            }
          }
        } catch (_) {}
      }
      if (cur === document.body || cur === document.documentElement) break;
      cur = cur.parentElement || null;
      depth++;
    }
    return true;
  }

  function positionFloatingMenu(menu, clientX, clientY, margin = 8) {
    if (!menu) return;
    menu.classList.remove('visible');
    menu.style.left = `${clientX}px`;
    menu.style.top = `${clientY}px`;
    menu.style.display = 'block';

    const rect =
      typeof menu.getBoundingClientRect === 'function'
        ? menu.getBoundingClientRect()
        : { width: 0, height: 0 };
    const winW = typeof window !== 'undefined' ? window.innerWidth || 0 : 0;
    const winH = typeof window !== 'undefined' ? window.innerHeight || 0 : 0;
    const maxLeft = Math.max(margin, winW - (rect.width || 0) - margin);
    const maxTop = Math.max(margin, winH - (rect.height || 0) - margin);
    menu.style.left = `${Math.min(Math.max(margin, clientX), maxLeft)}px`;
    menu.style.top = `${Math.min(Math.max(margin, clientY), maxTop)}px`;

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        menu.classList.add('visible');
      });
    } else {
      menu.classList.add('visible');
    }
  }

  function getActiveAccountIndex() {
    if (typeof location === 'undefined') return '0';
    const pathnameMatch = location.pathname.match(/\/u\/(\d+)/);
    if (pathnameMatch) return pathnameMatch[1];
    if (typeof document !== 'undefined') {
      const baseHref = document.querySelector('base')?.getAttribute('href') || '';
      const baseMatch = baseHref.match(/\/u\/(\d+)/);
      if (baseMatch) return baseMatch[1];
    }
    return '0';
  }

  const STRICT_EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
  const EMBEDDED_EMAIL_RE = /([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)/;
  const PAREN_EMAIL_RE = /\(([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)\)/;
  const CHAT_CONTENT_EXCLUDE_SELECTOR =
    'chat-window, main, conversations-list, message-content, user-query, model-response, [data-test-id="conversation"], [data-test-id="chat-container"], [data-test-id="user-query"], [data-test-id="model-response"]';

  function normalizeDetectedEmail(raw) {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim().toLowerCase();
    if (!cleaned || cleaned.length > 120) return null;
    return STRICT_EMAIL_RE.test(cleaned) ? cleaned : null;
  }

  function extractEmailFromAccountLabel(text) {
    if (typeof text !== 'string' || !text.includes('@')) return null;
    const parenMatch = text.match(PAREN_EMAIL_RE);
    if (parenMatch) {
      const valid = normalizeDetectedEmail(parenMatch[1]);
      if (valid) return valid;
    }
    const plainMatch = text.match(EMBEDDED_EMAIL_RE);
    if (plainMatch) {
      return normalizeDetectedEmail(plainMatch[1]);
    }
    return null;
  }

  function getActiveAccountEmail() {
    if (typeof document === 'undefined') return null;

    // 1. Live Google OneBar account button (reflects active DOM account across all locales)
    const oneBarSelectors = [
      'a[href*="SignOutOptions"][aria-label*="@"]',
      'a[href*="accounts.google.com"][aria-label*="@"]',
      'a.gb_B[aria-label*="@"]',
      'a.gb_A[aria-label*="@"]',
      '#gb [aria-label*="@"]',
      '[data-ogsr-up] [aria-label*="@"]',
      'header [aria-label*="@"]',
      'button[aria-label*="@"][aria-label*="Google"]'
    ];

    for (const selector of oneBarSelectors) {
      let nodes;
      try {
        nodes = document.querySelectorAll(selector);
      } catch (_) {
        continue;
      }
      for (const el of nodes) {
        if (el.closest(CHAT_CONTENT_EXCLUDE_SELECTOR)) continue;
        const fromData = normalizeDetectedEmail(el.getAttribute('data-email'));
        if (fromData) return fromData;
        const fromAria = extractEmailFromAccountLabel(el.getAttribute('aria-label') || '');
        if (fromAria) return fromAria;
        const fromTitle = extractEmailFromAccountLabel(el.getAttribute('title') || '');
        if (fromTitle) return fromTitle;
      }
    }

    return null;
  }

  function findNewChatControlFromTarget(target) {
    if (!target || typeof target.closest !== 'function') return null;
    const byTestId = target.closest(
      '[data-test-id="new-chat-button"], [data-test-id="side-nav-sparkle-button"], a.side-nav-sparkle-button, side-nav-action-button[data-test-id*="new-chat" i], a[data-test-id*="new-chat" i], button[data-test-id*="new-chat" i]'
    );
    if (byTestId) return byTestId;

    const sidebarItem = target.closest(
      '[data-test-id="side-nav"] a[href], [data-test-id="side-nav"] button, bard-sidenav a[href], bard-sidenav button, bard-sidenav side-nav-action-button, .sidenav-with-history-container a[href], .sidenav-with-history-container button, header a[href], bard-logo a[href], .top-bar-actions a[href]'
    );
    if (
      !sidebarItem ||
      sidebarItem.closest(
        'conversations-list, [data-test-id="conversation"], #gem-folders-section, message-content'
      )
    ) {
      return null;
    }

    const href = (
      sidebarItem.getAttribute('href') ||
      sidebarItem.querySelector?.('a[href]')?.getAttribute('href') ||
      ''
    ).toLowerCase();
    if (
      href &&
      /^(?:https:\/\/gemini\.google\.com)?\/(?:u\/\d+\/)?(?:app\/?)?$/.test(href)
    ) {
      return sidebarItem;
    }

    const dom = globalRoot.GeminiDomAdapter;
    const iconName = dom?.getIconName
      ? dom.getIconName(sidebarItem)
      : (() => {
          const icon = sidebarItem.querySelector?.('mat-icon, gem-icon');
          return (
            icon?.getAttribute('fonticon') ||
            icon?.getAttribute('fonticonname') ||
            icon?.getAttribute('data-mat-icon-name') ||
            ''
          )
            .trim()
            .toLowerCase();
        })();
    if (iconName === 'edit_square' || iconName === 'gemini_chat') {
      return sidebarItem;
    }

    const ariaNorm = normalizeLabelText(sidebarItem.getAttribute('aria-label') || '');
    const visibleText = dom?.extractVisibleText
      ? dom.extractVisibleText(sidebarItem)
      : sidebarItem.textContent || '';
    const textNorm = normalizeLabelText(visibleText);
    if (
      /(?:^|[\s\-–—])(?:nouvelle discussion|new chat)(?:$|\s)/i.test(ariaNorm) ||
      /^(?:nouvelle discussion|new chat)$/i.test(textNorm)
    ) {
      return sidebarItem;
    }

    return null;
  }

  function isNavigationSidebarOpen() {
    if (typeof document === 'undefined') return false;
    if (globalRoot.GeminiDomAdapter?.isSidebarOpen) {
      return globalRoot.GeminiDomAdapter.isSidebarOpen(document);
    }

    const sideNav = document.querySelector('[data-test-id="side-nav"]');
    if (sideNav) {
      const collapsedAttr = sideNav.getAttribute?.('data-collapsed');
      if (collapsedAttr === 'true') return false;
      if (collapsedAttr === 'false') {
        const bardSidenav = document.querySelector('bard-sidenav');
        if (bardSidenav && bardSidenav.classList.contains('collapsed')) return false;
        const chatApp = document.querySelector('chat-app');
        if (chatApp && !chatApp.classList.contains('side-nav-open')) return false;
        return true;
      }
    }

    const chatAppElement = document.querySelector('chat-app');
    if (!chatAppElement || !chatAppElement.classList.contains('side-nav-open')) {
      return false;
    }

    const bardSidenavElement = document.querySelector('bard-sidenav');
    if (bardSidenavElement && bardSidenavElement.classList.contains('collapsed')) {
      return false;
    }

    const historyContainerElement = document.querySelector('.sidenav-with-history-container');
    if (historyContainerElement && historyContainerElement.classList.contains('collapsed')) {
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

  const PINNED_ICON_NAMES = new Set(['push_pin', 'keep', 'keep_public', 'pin']);
  const PINNED_INDICATOR_SELECTOR =
    '[data-test-id="pinned-icon"], [data-test-id="pin-icon"], [data-test-id="conversation-pin-icon"], [data-test-id*="pin-icon" i], [data-test-id*="pinned" i], .pin-icon, .pinned-icon, .conversation-pin-icon, .pin-icon-container';
  const PINNED_ICON_CANDIDATE_SELECTOR =
    'mat-icon, gem-icon, [fonticon], [fonticonname], [data-mat-icon-name], span[aria-hidden="true"]';
  const PINNED_EXCLUDED_ANCESTOR_SELECTOR =
    '.gem-recents-folder-btn, .gem-recents-pin-badge, [data-test-id="actions-menu-button"], gem-menu, [role="menu"], [data-test-id="conversation-title"]';
  const PINNED_LABEL_RE =
    /^(?:pinned(?:\s+(?:chat|conversation))?|discussion\s+epinglee|conversation\s+epinglee|epinglee?|angepinnt(?:er?\s+chat)?|angeheftet|fijad[oa]|anclad[oa]|fissat[oa]|fixad[oa]|vastgezet|przypiet[ae]|закреплен[ао]?|固定済み|ピン留め済み|已置顶|고정됨)$/i;

  function isElementExplicitlyHidden(el) {
    if (!el) return true;
    if (el.hidden === true) return true;
    if (el.style && el.style.display === 'none') return true;
    if (el.classList?.contains('hidden') || el.classList?.contains('ng-hide')) return true;
    return false;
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
    if (globalRoot.GeminiDomAdapter?.findNativePinIndicator) {
      return globalRoot.GeminiDomAdapter.findNativePinIndicator(row);
    }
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
        if (el.tagName === 'SPAN' && el.closest?.('a[href]')) continue;
        const iconName = (
          el.getAttribute?.('fonticon') ||
          el.getAttribute?.('fonticonname') ||
          el.getAttribute?.('data-mat-icon-name') ||
          el.getAttribute?.('icon') ||
          (el.tagName === 'MAT-ICON' ||
          el.tagName === 'GEM-ICON' ||
          (el.tagName === 'SPAN' && el.getAttribute?.('aria-hidden') === 'true')
            ? el.textContent
            : '') ||
          ''
        )
          .trim()
          .toLowerCase();
        if (PINNED_ICON_NAMES.has(iconName)) return el;
      }

      const labelledCandidates = root.querySelectorAll('[aria-label], [mattooltip]');
      for (const el of labelledCandidates) {
        if (isExcludedPinCandidate(el, row)) continue;
        if (
          el.tagName === 'A' ||
          el.classList?.contains('title-text') ||
          el.classList?.contains('conversation-title')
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

  function isConversationRowPinned(row) {
    if (globalRoot.GeminiDomAdapter?.isConversationRowPinned) {
      return globalRoot.GeminiDomAdapter.isConversationRowPinned(row);
    }
    if (!row) return false;

    if (
      row.getAttribute?.('data-pinned') === 'true' ||
      row.getAttribute?.('data-is-pinned') === 'true' ||
      (row.hasAttribute?.('pinned') && row.getAttribute?.('pinned') !== 'false') ||
      row.classList?.contains('pinned') ||
      row.classList?.contains('is-pinned') ||
      row.classList?.contains('conversation-pinned')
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

    const link = row.matches?.('a[aria-describedby]') ? row : row.querySelector?.('a[aria-describedby]');
    const describedBy = link?.getAttribute?.('aria-describedby') || '';
    if (describedBy) {
      for (const id of describedBy.split(/\s+/).filter(Boolean)) {
        const target =
          (typeof document !== 'undefined' && document.getElementById?.(id)) ||
          row.querySelector?.(`#${escapeCssIdent(id)}`);
        if (!target) continue;
        const norm = normalizeLabelText(target.textContent || '');
        if (norm && PINNED_LABEL_RE.test(norm)) return true;
      }
    }

    return false;
  }

  function getQuotaStatusClass(percentageValue) {
    if (percentageValue >= 85) return 'status-red';
    if (percentageValue >= 60) return 'status-orange';
    return 'status-green';
  }

  const MONTH_PATTERNS = [
    [/\b(?:janv|janvier|ene|enero|januar|gen|gennaio|janeiro)\b\.?/gi, 'Jan'],
    [/\b(?:f[ée]vr|f[ée]vrier|feb|febrero|februar|febbraio|fevereiro)\b\.?/gi, 'Feb'],
    [/\b(?:mars|mar|marzo|m[äa]rz|mar[çc]o)\b\.?/gi, 'Mar'],
    [/\b(?:avr|avril|abr|abril|april|aprile)\b\.?/gi, 'Apr'],
    [/\b(?:mai|mayo|maggio|maio)\b\.?/gi, 'May'],
    [/\b(?:juin|jun|junio|juni|giu|giugno|junho)\b\.?/gi, 'Jun'],
    [/\b(?:juil|juillet|jul|julio|juli|lug|luglio|julho)\b\.?/gi, 'Jul'],
    [/\b(?:ao[uû]t|ago|agosto|august)\b\.?/gi, 'Aug'],
    [/\b(?:sept|septembre|sep|septiembre|september|set|settembre|setembro)\b\.?/gi, 'Sep'],
    [/\b(?:oct|octobre|octubre|okt|oktober|ott|ottobre|out|outubro)\b\.?/gi, 'Oct'],
    [/\b(?:nov|novembre|noviembre|november|novembro)\b\.?/gi, 'Nov'],
    [/\b(?:d[ée]c|d[ée]cembre|dic|diciembre|dez|dezember|dicembre|dezembro)\b\.?/gi, 'Dec']
  ];

  const DAY_PATTERNS = [
    [/\b(?:lundi|lunes|montag|luned[ìi]|segunda(?:-feira)?)\b/gi, 'Monday'],
    [/\b(?:mardi|martes|dienstag|marted[ìi]|ter[çc]a(?:-feira)?)\b/gi, 'Tuesday'],
    [/\b(?:mercredi|mi[ée]rcoles|mittwoch|mercoled[ìi]|quarta(?:-feira)?)\b/gi, 'Wednesday'],
    [/\b(?:jeudi|jueves|donnerstag|gioved[ìi]|quinta(?:-feira)?)\b/gi, 'Thursday'],
    [/\b(?:vendredi|viernes|freitag|venerd[ìi]|sexta(?:-feira)?)\b/gi, 'Friday'],
    [/\b(?:samedi|s[áa]bado|samstag|sabato)\b/gi, 'Saturday'],
    [/\b(?:dimanche|domingo|sonntag|domenica)\b/gi, 'Sunday']
  ];

  const MONTH_INDEX = {
    jan: 0,
    feb: 1,
    mar: 2,
    apr: 3,
    may: 4,
    jun: 5,
    jul: 6,
    aug: 7,
    sep: 8,
    oct: 9,
    nov: 10,
    dec: 11
  };

  function formatToEnglishDateString(rawString) {
    if (!rawString) return '';
    let str = String(rawString).trim();
    str = str.replace(/\b(?:le|on|el|am|il|em)\s+/gi, '');
    for (const [pattern, enMonth] of MONTH_PATTERNS) {
      str = str.replace(pattern, enMonth);
    }
    for (const [pattern, enDay] of DAY_PATTERNS) {
      str = str.replace(pattern, enDay);
    }
    str = str.replace(/\s+(?:a las?|[àa]s|alle|um|[àa])\s+/gi, ' at ');
    str = str.replace(/^(?:a las?|[àa]s|alle|um|[àa])\s+/gi, '');
    str = str.replace(/(\d{1,2})h(\d{2})/gi, '$1:$2');
    str = str.replace(/\s*Uhr\b/gi, '');
    str = str.replace(/\s+de\s+/gi, ' ');
    const dateFirstMatch = str.match(/^(\d{1,2})\.?\s+([A-Za-z]+),?\s+at\s+(\d{1,2}:\d{2}.*)$/i);
    if (dateFirstMatch) {
      str = `${dateFirstMatch[2]} ${dateFirstMatch[1]} at ${dateFirstMatch[3]}`;
    }
    return str.trim();
  }

  function parseHourMinute(timeString) {
    if (!timeString) return null;
    const cleaned = String(timeString).trim();
    const match24Hour = cleaned.match(/^(\d{1,2})[:.](\d{2})$/);
    if (match24Hour) {
      const hour = parseInt(match24Hour[1], 10);
      const minute = parseInt(match24Hour[2], 10);
      if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
        return { hour, minute };
      }
      return null;
    }
    const match12Hour = cleaned.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*([AaPp][Mm])$/i);
    if (match12Hour) {
      let hour = parseInt(match12Hour[1], 10);
      const minute = match12Hour[2] ? parseInt(match12Hour[2], 10) : 0;
      if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return null;
      const isPm = match12Hour[3].toLowerCase() === 'pm';
      if (isPm && hour < 12) hour += 12;
      if (!isPm && hour === 12) hour = 0;
      return { hour, minute };
    }
    return null;
  }

  function calculateResetEpochMsFromTimeString(rawTimeString) {
    if (!rawTimeString) return null;
    const timeString = formatToEnglishDateString(rawTimeString);
    const parsed = parseHourMinute(timeString);
    if (!parsed) return null;

    const now = new Date();
    const targetDate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      parsed.hour,
      parsed.minute,
      0,
      0
    );

    const diffMs = targetDate.getTime() - now.getTime();
    if (diffMs <= 0) {
      const nextDayDiffMs = targetDate.getTime() + 24 * 3600 * 1000 - now.getTime();
      if (nextDayDiffMs > 0 && nextDayDiffMs <= 5.5 * 3600 * 1000) {
        return targetDate.getTime() + 24 * 3600 * 1000;
      }
      return targetDate.getTime();
    }

    if (diffMs <= 5.5 * 3600 * 1000) {
      return targetDate.getTime();
    }

    return targetDate.getTime() - 24 * 3600 * 1000;
  }

  function calculateResetEpochMs(currentMetrics) {
    if (!currentMetrics) return null;
    if (
      typeof currentMetrics.resetsAtEpochMs === 'number' &&
      !isNaN(currentMetrics.resetsAtEpochMs)
    ) {
      return currentMetrics.resetsAtEpochMs;
    }
    if (!currentMetrics.resetTime) return null;
    return calculateResetEpochMsFromTimeString(currentMetrics.resetTime);
  }

  function computeRemainingMs5h(currentUsageMetrics) {
    if (!currentUsageMetrics) return { ms: null, formattedTime: '' };

    if (currentUsageMetrics.resetsAtEpochMs) {
      return { ms: currentUsageMetrics.resetsAtEpochMs - Date.now(), formattedTime: '' };
    }

    if (!currentUsageMetrics.resetTime) return { ms: null, formattedTime: '' };

    const timeString = formatToEnglishDateString(currentUsageMetrics.resetTime);
    const parsed = parseHourMinute(timeString);
    if (!parsed) return { ms: null, formattedTime: timeString };

    const now = new Date();
    const targetDate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      parsed.hour,
      parsed.minute,
      0
    );

    let differenceMs = targetDate.getTime() - now.getTime();
    if (differenceMs <= 0) {
      const nextDayDiffMs = targetDate.getTime() + 24 * 3600 * 1000 - now.getTime();
      if (nextDayDiffMs > 0 && nextDayDiffMs <= 5.5 * 3600 * 1000) {
        differenceMs = nextDayDiffMs;
      } else {
        differenceMs = 0;
      }
    } else if (differenceMs > 5.5 * 3600 * 1000) {
      differenceMs = 0;
    }

    return { ms: differenceMs, formattedTime: timeString };
  }

  function formatRemainingTime(currentUsageMetrics) {
    if (!currentUsageMetrics) return '--';
    const { ms, formattedTime } = computeRemainingMs5h(currentUsageMetrics);

    if (ms === null) {
      return formattedTime ? `Resets at ${formattedTime}` : '--';
    }
    if (ms <= 0) {
      if (
        typeof currentUsageMetrics.percentage === 'number' &&
        !isNaN(currentUsageMetrics.percentage) &&
        currentUsageMetrics.percentage <= 0
      ) {
        return '--';
      }
      return 'Ready to reset';
    }

    const totalMinutes = Math.floor(ms / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0) return `${hours}h ${minutes}m remaining`;
    if (minutes > 0) return `${minutes}m remaining`;
    return '< 1m remaining';
  }

  function calculateElapsedPercentage5h(currentUsageMetrics) {
    const { ms } = computeRemainingMs5h(currentUsageMetrics);
    if (ms === null) return null;

    const WINDOW_5H_MS = 5 * 3600 * 1000;
    if (ms <= 0) {
      if (
        typeof currentUsageMetrics?.percentage === 'number' &&
        !isNaN(currentUsageMetrics.percentage) &&
        currentUsageMetrics.percentage <= 0
      ) {
        return null;
      }
      return 100;
    }
    if (ms >= WINDOW_5H_MS) return 0;

    const elapsedMs = WINDOW_5H_MS - ms;
    return Math.min(100, Math.max(0, Math.round((elapsedMs / WINDOW_5H_MS) * 100)));
  }

  function parseWeeklyTargetEpochMs(rawResetTime) {
    const timeString = formatToEnglishDateString(rawResetTime);
    if (!timeString) return null;

    const now = new Date();
    const cleaned = timeString.replace(/\bat\b/gi, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();

    const monthDayMatch =
      cleaned.match(
        /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})(?:\s+(\d{4}))?(?:\s+(\d{1,2}(?:[:.]\d{2})?(?:\s*[AaPp][Mm])?))?$/i
      ) ||
      cleaned.match(
        /^(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)(?:\s+(\d{4}))?(?:\s+(\d{1,2}(?:[:.]\d{2})?(?:\s*[AaPp][Mm])?))?$/i
      );

    if (monthDayMatch) {
      const firstIsMonth = isNaN(parseInt(monthDayMatch[1], 10));
      const monthStr = (firstIsMonth ? monthDayMatch[1] : monthDayMatch[2]).toLowerCase();
      const dayNum = parseInt(firstIsMonth ? monthDayMatch[2] : monthDayMatch[1], 10);
      const explicitYear = monthDayMatch[3] ? parseInt(monthDayMatch[3], 10) : null;
      const timePart = monthDayMatch[4] ? parseHourMinute(monthDayMatch[4]) : { hour: 0, minute: 0 };

      if (monthStr in MONTH_INDEX && dayNum >= 1 && dayNum <= 31 && timePart) {
        const target = new Date(
          explicitYear || now.getFullYear(),
          MONTH_INDEX[monthStr],
          dayNum,
          timePart.hour,
          timePart.minute,
          0,
          0
        );
        if (!explicitYear && target.getTime() < now.getTime() - 24 * 3600 * 1000) {
          target.setFullYear(now.getFullYear() + 1);
        }
        return target.getTime();
      }
    }

    const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const dayMatch = cleaned.match(
      /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+(\d{1,2}(?:[:.]\d{2})?(?:\s*[AaPp][Mm])?)$/i
    );
    if (dayMatch) {
      const targetDayIndex = days.indexOf(dayMatch[1].toLowerCase());
      const timePart = parseHourMinute(dayMatch[2]);
      if (targetDayIndex !== -1 && timePart) {
        let daysUntil = (targetDayIndex - now.getDay() + 7) % 7;
        if (daysUntil === 0) {
          const todayTarget = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate(),
            timePart.hour,
            timePart.minute,
            0,
            0
          );
          if (todayTarget.getTime() <= now.getTime()) {
            daysUntil = 7;
          }
        }
        const target = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + daysUntil,
          timePart.hour,
          timePart.minute,
          0,
          0
        );
        return target.getTime();
      }
    }

    const hasDateToken =
      /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(cleaned) ||
      /\d{1,4}[-/]\d{1,2}/.test(cleaned);
    if (hasDateToken) {
      const parsedEpoch = Date.parse(`${cleaned} ${now.getFullYear()}`);
      if (!isNaN(parsedEpoch)) {
        const target = new Date(parsedEpoch);
        if (target.getTime() < now.getTime() - 24 * 3600 * 1000) {
          target.setFullYear(now.getFullYear() + 1);
        }
        return target.getTime();
      }
    }

    return null;
  }

  function calculateElapsedPercentageWeekly(weeklyMetrics) {
    if (!weeklyMetrics) return null;

    const targetTime =
      typeof weeklyMetrics.resetsAtEpochMs === 'number' &&
      Number.isFinite(weeklyMetrics.resetsAtEpochMs)
        ? weeklyMetrics.resetsAtEpochMs
        : weeklyMetrics.resetTime
          ? parseWeeklyTargetEpochMs(weeklyMetrics.resetTime)
          : null;
    if (!targetTime) return null;

    const WINDOW_WEEKLY_MS = 7 * 24 * 3600 * 1000;
    const differenceMs = targetTime - Date.now();
    if (differenceMs <= 0) {
      if (
        typeof weeklyMetrics.percentage === 'number' &&
        !isNaN(weeklyMetrics.percentage) &&
        weeklyMetrics.percentage <= 0
      ) {
        return null;
      }
      return 100;
    }
    if (differenceMs >= WINDOW_WEEKLY_MS) return 0;

    const elapsedMs = WINDOW_WEEKLY_MS - differenceMs;
    return Math.min(100, Math.max(0, Math.round((elapsedMs / WINDOW_WEEKLY_MS) * 100)));
  }

  /**
   * Optimized condition waiter:
   * - Scopes MutationObserver to `options.root` (default document.body)
   * - Disables attribute observation by default unless explicitly requested
   * - Coalesces rapid DOM mutations via requestAnimationFrame to prevent streaming CPU spikes
   */
  function waitForCondition(predicate, timeoutMs = 2500, pollIntervalMs = 60, options = {}) {
    return new Promise((resolve) => {
      try {
        const immediate = predicate();
        if (immediate) {
          resolve(immediate);
          return;
        }
      } catch (_) {}

      let settled = false;
      let observer = null;
      let pollId = null;
      let timeoutId = null;
      let scheduledFrame = null;

      const finish = (value) => {
        if (settled) return;
        settled = true;
        if (observer) observer.disconnect();
        if (pollId) clearInterval(pollId);
        if (timeoutId) clearTimeout(timeoutId);
        if (scheduledFrame !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(scheduledFrame);
        }
        resolve(value);
      };

      const check = () => {
        if (settled) return;
        try {
          const val = predicate();
          if (val) finish(val);
        } catch (_) {}
      };

      const scheduleCheck = () => {
        if (settled || scheduledFrame !== null) return;
        if (typeof requestAnimationFrame === 'function') {
          scheduledFrame = requestAnimationFrame(() => {
            scheduledFrame = null;
            check();
          });
        } else {
          check();
        }
      };

      const root =
        options.root || (typeof document !== 'undefined' ? document.body || document.documentElement : null);

      if (root && typeof MutationObserver !== 'undefined') {
        const observeOpts = {
          childList: true,
          subtree: true
        };
        if (options.attributes) {
          observeOpts.attributes = true;
          if (Array.isArray(options.attributeFilter) && options.attributeFilter.length > 0) {
            observeOpts.attributeFilter = options.attributeFilter;
          }
        }
        observer = new MutationObserver(scheduleCheck);
        observer.observe(root, observeOpts);
      }

      const safePollMs = observer ? Math.max(pollIntervalMs, 90) : Math.max(pollIntervalMs, 35);
      pollId = setInterval(check, safePollMs);
      timeoutId = setTimeout(() => finish(null), timeoutMs);
    });
  }

  /**
   * Shared single-bus SPA navigation subscriber.
   * Attaches at most ONE set of Navigation API / popstate listeners per window and fans out
   * to all extension subscribers, eliminating duplicate listeners across content scripts.
   */
  const spaSubscribers = new Set();
  let spaBusAttached = false;
  let spaLastHref = '';
  let spaLastPathname = '';
  let spaFallbackId = null;
  let spaFallbackMs = 1500;

  function emitSpaIfChanged() {
    if (typeof window === 'undefined') return;
    const currentHref = window.location.href;
    if (currentHref === spaLastHref) return;
    const prevHref = spaLastHref;
    const prevPathname = spaLastPathname;
    spaLastHref = currentHref;
    spaLastPathname = window.location.pathname;
    const payload = { href: currentHref, prevHref, pathname: spaLastPathname, prevPathname };
    for (const sub of Array.from(spaSubscribers)) {
      try {
        sub.cb(payload);
      } catch (_) {}
    }
  }

  function onSpaNavEvent() {
    Promise.resolve().then(emitSpaIfChanged);
  }

  function attachSpaBus() {
    if (spaBusAttached || typeof window === 'undefined') return;
    spaBusAttached = true;
    spaLastHref = window.location.href;
    spaLastPathname = window.location.pathname;

    const hasNavApi =
      typeof window.navigation === 'object' &&
      window.navigation !== null &&
      typeof window.navigation.addEventListener === 'function';

    if (hasNavApi) {
      window.navigation.addEventListener('currententrychange', onSpaNavEvent);
      window.navigation.addEventListener('navigatesuccess', onSpaNavEvent);
    }
    window.addEventListener('gem-spa-url-change', onSpaNavEvent);
    window.addEventListener('popstate', emitSpaIfChanged);

    if (!hasNavApi) {
      spaFallbackId = setInterval(() => {
        if (typeof document === 'undefined' || !document.hidden) emitSpaIfChanged();
      }, spaFallbackMs);
    }
  }

  function detachSpaBusIfIdle() {
    if (!spaBusAttached || spaSubscribers.size > 0 || typeof window === 'undefined') return;
    spaBusAttached = false;
    const hasNavApi =
      typeof window.navigation === 'object' &&
      window.navigation !== null &&
      typeof window.navigation.removeEventListener === 'function';
    if (hasNavApi) {
      window.navigation.removeEventListener('currententrychange', onSpaNavEvent);
      window.navigation.removeEventListener('navigatesuccess', onSpaNavEvent);
    }
    window.removeEventListener('gem-spa-url-change', onSpaNavEvent);
    window.removeEventListener('popstate', emitSpaIfChanged);
    if (spaFallbackId) {
      clearInterval(spaFallbackId);
      spaFallbackId = null;
    }
  }

  function onSpaNavigate(callback, fallbackIntervalMs = 1500) {
    if (typeof window === 'undefined' || typeof callback !== 'function') {
      return () => {};
    }
    const sub = { cb: callback, fallbackIntervalMs };
    spaSubscribers.add(sub);
    if (fallbackIntervalMs < spaFallbackMs) {
      spaFallbackMs = fallbackIntervalMs;
    }
    attachSpaBus();
    return () => {
      spaSubscribers.delete(sub);
      detachSpaBusIfIdle();
    };
  }

  // --- Shared Non-Overlapping Toast Manager ---
  let sharedToastEl = null;
  let sharedToastTimer = null;

  function ensureSharedToast() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (sharedToastEl && sharedToastEl.isConnected) return sharedToastEl;
    const existing = document.getElementById('gem-shared-toast');
    if (existing) {
      sharedToastEl = existing;
      return sharedToastEl;
    }
    sharedToastEl = document.createElement('div');
    sharedToastEl.id = 'gem-shared-toast';
    sharedToastEl.setAttribute('role', 'status');
    sharedToastEl.setAttribute('aria-live', 'polite');
    document.body.appendChild(sharedToastEl);
    return sharedToastEl;
  }

  function showToast(message, options = {}) {
    const { duration = 2400, persistent = false, variant = 'info' } = options;
    const el = ensureSharedToast();
    if (!el) return;

    if (sharedToastTimer) {
      clearTimeout(sharedToastTimer);
      sharedToastTimer = null;
    }

    el.className = `gem-toast-${variant}`;
    el.textContent = '';

    if (variant === 'loading') {
      const spinner = document.createElement('span');
      spinner.className = 'gem-toast-spinner';
      el.appendChild(spinner);
    }

    const label = document.createElement('span');
    label.textContent = String(message || '');
    el.appendChild(label);

    requestAnimationFrame(() => {
      el.classList.add('visible');
    });

    if (!persistent && duration > 0) {
      sharedToastTimer = setTimeout(() => {
        hideToast();
      }, duration);
    }
  }

  function hideToast() {
    if (sharedToastTimer) {
      clearTimeout(sharedToastTimer);
      sharedToastTimer = null;
    }
    if (sharedToastEl) {
      sharedToastEl.classList.remove('visible');
    }
  }

  // --- Model Key & Weighted Prompt Quota Helpers ---
  function normalizeModelKey(raw) {
    return String(raw || '')
      .replace(/\u00a0/g, ' ')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80);
  }

  function hasContiguousTokens(haystackTokens, needleTokens) {
    if (!needleTokens.length || needleTokens.length > haystackTokens.length) return false;
    for (let i = 0; i <= haystackTokens.length - needleTokens.length; i++) {
      let ok = true;
      for (let j = 0; j < needleTokens.length; j++) {
        if (haystackTokens[i + j] !== needleTokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  }

  function resolveModelPromptThreshold(modelInfo, modelPromptThresholds, globalThreshold = 3) {
    const parsedGlobal = parseInt(globalThreshold, 10);
    const fallback = !isNaN(parsedGlobal) && parsedGlobal >= 0 ? parsedGlobal : 3;

    if (!modelPromptThresholds || typeof modelPromptThresholds !== 'object') {
      return { threshold: fallback, isOverride: false, matchedKey: null };
    }

    const entries = [];
    for (const [rawKey, rawVal] of Object.entries(modelPromptThresholds)) {
      const normKey = normalizeModelKey(rawKey);
      const val = typeof rawVal === 'number' ? rawVal : parseInt(String(rawVal), 10);
      if (!normKey || !Number.isFinite(val) || isNaN(val) || val < 0 || val > 1000) continue;
      entries.push([normKey, Math.round(val)]);
    }
    if (entries.length === 0) {
      return { threshold: fallback, isOverride: false, matchedKey: null };
    }

    const rawCandidates = [];
    if (typeof modelInfo === 'string') {
      rawCandidates.push(modelInfo);
    } else if (modelInfo && typeof modelInfo === 'object') {
      rawCandidates.push(
        modelInfo.modelSlug,
        modelInfo.slug,
        modelInfo.modeId,
        modelInfo.shortBase,
        modelInfo.sublabel,
        modelInfo.label,
        modelInfo.buttonLabel
      );
    }

    const candidates = [];
    const seen = new Set();
    for (const raw of rawCandidates) {
      const norm = normalizeModelKey(raw);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        candidates.push(norm);
      }
      const stripped = norm.replace(/^\d+(?:_\d+)?_/, '');
      if (stripped && stripped !== norm && !seen.has(stripped)) {
        seen.add(stripped);
        candidates.push(stripped);
      }
    }

    if (candidates.length === 0) {
      return { threshold: fallback, isOverride: false, matchedKey: null };
    }

    const map = new Map(entries);

    for (const cand of candidates) {
      if (map.has(cand)) {
        return { threshold: map.get(cand), isOverride: true, matchedKey: cand };
      }
    }

    let bestMatch = null;
    for (const cand of candidates) {
      const candTokens = cand.split('_').filter(Boolean);
      for (const [overrideKey, val] of entries) {
        const keyTokens = overrideKey.split('_').filter(Boolean);
        if (
          hasContiguousTokens(candTokens, keyTokens) ||
          hasContiguousTokens(keyTokens, candTokens)
        ) {
          const score = Math.min(candTokens.length, keyTokens.length) * 100 + overrideKey.length;
          if (!bestMatch || score > bestMatch.score) {
            bestMatch = { threshold: val, matchedKey: overrideKey, score };
          }
        }
      }
    }

    if (bestMatch) {
      return { threshold: bestMatch.threshold, isOverride: true, matchedKey: bestMatch.matchedKey };
    }

    return { threshold: fallback, isOverride: false, matchedKey: null };
  }

  function advanceWeightedPromptProgress(currentProgress, threshold) {
    const safeProgress =
      typeof currentProgress === 'number' && Number.isFinite(currentProgress) && currentProgress > 0
        ? Math.min(0.999999, currentProgress)
        : 0;
    const parsedThreshold = typeof threshold === 'number' ? threshold : parseInt(threshold, 10);
    if (!Number.isFinite(parsedThreshold) || isNaN(parsedThreshold) || parsedThreshold <= 0) {
      return {
        progress: Math.round(safeProgress * 1e9) / 1e9,
        triggered: false,
        delta: 0
      };
    }

    const delta = 1 / parsedThreshold;
    const next = safeProgress + delta;
    if (next >= 1 - 1e-6) {
      return { progress: 0, triggered: true, delta };
    }

    return {
      progress: Math.round(next * 1e9) / 1e9,
      triggered: false,
      delta
    };
  }

  function formatPromptProgressSummary(progress, effectiveThreshold, hasOverrides = false) {
    const safeProgress =
      typeof progress === 'number' && Number.isFinite(progress) && progress > 0
        ? Math.min(0.999999, progress)
        : 0;
    const parsedThreshold =
      typeof effectiveThreshold === 'number'
        ? effectiveThreshold
        : parseInt(effectiveThreshold, 10);

    if (!Number.isFinite(parsedThreshold) || isNaN(parsedThreshold) || parsedThreshold <= 0) {
      return hasOverrides ? 'Disabled (this model)' : 'Disabled';
    }

    const scaled = safeProgress * parsedThreshold;
    const roundedCount = Math.round(scaled);
    if (!hasOverrides || Math.abs(scaled - roundedCount) < 1e-3) {
      return `${roundedCount} / ${parsedThreshold}`;
    }

    const pct = Math.min(99, Math.round(safeProgress * 100));
    const remaining = Math.max(1, Math.ceil((1 - safeProgress - 1e-6) * parsedThreshold));
    return `${pct}% (~${remaining} left)`;
  }

  globalRoot.GeminiCustomizerUtils = {
    version: UTILS_VERSION,
    DEBUG,
    log,
    sleep,
    debounce,
    escapeCssIdent,
    normalizeLabelText,
    getInitialLocationState,
    extractAccountIndexFromUrl,
    formatUsageRefreshError,
    formatClockHHMM,
    isExtensionDialog,
    isDialogElementVisible,
    positionFloatingMenu,
    getActiveAccountIndex,
    getActiveAccountEmail,
    findNewChatControlFromTarget,
    isNavigationSidebarOpen,
    findNativePinIndicator,
    isConversationRowPinned,
    getQuotaStatusClass,
    formatToEnglishDateString,
    calculateResetEpochMsFromTimeString,
    calculateResetEpochMs,
    formatRemainingTime,
    calculateElapsedPercentage5h,
    calculateElapsedPercentageWeekly,
    normalizeModelKey,
    resolveModelPromptThreshold,
    advanceWeightedPromptProgress,
    formatPromptProgressSummary,
    waitForCondition,
    onSpaNavigate,
    showToast,
    hideToast
  };
})();
