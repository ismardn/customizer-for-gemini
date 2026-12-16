(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const DOM_HELPER_VERSION = 8;
  if (globalRoot.GeminiModelDom && globalRoot.GeminiModelDom.version >= DOM_HELPER_VERSION) {
    return;
  }

  const matcher = globalRoot.GeminiModelMatcher;
  const utils = globalRoot.GeminiCustomizerUtils;
  const dom = globalRoot.GeminiDomAdapter || null;
  if (!matcher) return;

  const {
    cleanText,
    normalizeText,
    slugify,
    stripLeadingNumber,
    getCanonicalLevelKey
  } = matcher;

  const sleep = utils
    ? utils.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const waitForCondition = utils ? utils.waitForCondition : null;

  function getOverlayWaitRoot() {
    if (dom?.getOverlayWaitRoot) return dom.getOverlayWaitRoot(document);
    if (
      document.querySelector?.(
        '[data-sidenav-island-root], [data-chat-island-root], [data-base-ui-portal]'
      )
    ) {
      return document.body || document.documentElement;
    }
    return (
      document.querySelector('.cdk-overlay-container') ||
      document.querySelector('bard-mode-switcher') ||
      document.body
    );
  }

  function getComposerWaitRoot() {
    if (dom?.getComposerDock) {
      const dock = dom.getComposerDock(document);
      if (dock) return dock;
    }
    return (
      document.querySelector('[data-chat-composer-dock]') ||
      document.querySelector('input-container') ||
      document.querySelector('main') ||
      document.body
    );
  }

  function isEditableElement(el) {
    if (!el || el === document.body || el === document.documentElement) return false;
    if (el.isContentEditable) return true;
    const tag = (el.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'INPUT';
  }

  function captureEditableFocus() {
    const active = document.activeElement;
    return isEditableElement(active) ? active : null;
  }

  function restoreEditableFocus(prevEl) {
    if (!prevEl || !prevEl.isConnected) return;
    if (document.activeElement === prevEl) return;
    try {
      prevEl.focus({ preventScroll: true });
    } catch (_) {
      try {
        prevEl.focus();
      } catch (_) {}
    }
  }

  // --- DOM Discovery for <bard-mode-switcher> ---
  const MODE_SWITCHER_BTN_SELECTOR =
    'bard-mode-switcher button[data-test-id="bard-mode-menu-button"], ' +
    'button[data-test-id="bard-mode-menu-button"], ' +
    'bard-mode-switcher button[aria-haspopup="menu"], ' +
    'bard-mode-switcher button[aria-controls]';

  function isLikelyVisibleButton(btn) {
    if (!btn || btn.isConnected === false) return false;
    if (btn.hidden === true || btn.getAttribute?.('aria-hidden') === 'true') return false;
    if (utils?.isDialogElementVisible && !utils.isDialogElementVisible(btn)) return false;
    if (typeof btn.getBoundingClientRect === 'function') {
      try {
        const rect = btn.getBoundingClientRect();
        if (rect && (rect.width > 0 || rect.height > 0)) return true;
        if (rect && rect.width === 0 && rect.height === 0 && btn.offsetParent === null) {
          return false;
        }
      } catch (_) {}
    }
    return true;
  }

  function findModeSwitcherButton({ includeDisabled = false } = {}) {
    let candidates = [];
    if (typeof document.querySelectorAll === 'function') {
      candidates = Array.from(document.querySelectorAll(MODE_SWITCHER_BTN_SELECTOR));
    }
    if (candidates.length === 0) {
      const single = document.querySelector(MODE_SWITCHER_BTN_SELECTOR);
      if (single) candidates = [single];
    }
    if (candidates.length === 0) return null;

    const eligible = candidates.filter(
      (btn) => includeDisabled || (!btn.disabled && btn.getAttribute?.('aria-disabled') !== 'true')
    );
    if (eligible.length === 0) return null;
    if (eligible.length === 1) return eligible[0];

    const visible = eligible.find((btn) => isLikelyVisibleButton(btn));
    return visible || eligible[0];
  }

  function isNativeDialogOpen() {
    const dialogs = document.querySelectorAll(
      'mat-dialog-container, [role="dialog"][aria-modal="true"], dialog[open]'
    );
    for (const d of dialogs) {
      if (
        utils?.isExtensionDialog
          ? utils.isExtensionDialog(d)
          : Boolean(
              d.closest?.(
                '[data-gem-ext-dialog="true"], #gem-usage-modal-backdrop, #gem-fork-rename-backdrop, #gem-folder-modal-backdrop, #gem-folder-delete-backdrop'
              )
            )
      ) {
        continue;
      }
      if (utils?.isDialogElementVisible && !utils.isDialogElementVisible(d)) continue;
      return true;
    }
    return false;
  }

  function extractSpacedText(rootEl) {
    if (!rootEl) return '';
    if (dom?.extractVisibleText) {
      return dom.extractVisibleText(rootEl);
    }
    if (typeof document.createTreeWalker === 'function' && typeof NodeFilter !== 'undefined') {
      const parts = [];
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;
          if (parent.closest('mat-icon, gem-icon, svg, .cdk-visually-hidden, [aria-hidden="true"]')) {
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
    }
    return cleanText(rootEl.textContent || '');
  }

  function getCurrentButtonParts(modeBtn) {
    if (!modeBtn) return { fullLabel: '', primary: '', secondary: '' };
    const primaryEl = modeBtn.querySelector(
      '[data-test-id="logo-pill-label-container"], .picker-primary-text'
    );
    const secondaryEl = modeBtn.querySelector('.picker-secondary-text');
    if (primaryEl && secondaryEl && !primaryEl.contains(secondaryEl)) {
      const p = extractSpacedText(primaryEl);
      const s = extractSpacedText(secondaryEl);
      return {
        fullLabel: cleanText([p, s].filter(Boolean).join(' ')),
        primary: p,
        secondary: s
      };
    }
    if (primaryEl && secondaryEl && primaryEl.contains(secondaryEl)) {
      const s = extractSpacedText(secondaryEl);
      const full = extractSpacedText(primaryEl);
      const primaryOnlyEl = primaryEl.querySelector('.picker-primary-text');
      const p = primaryOnlyEl
        ? extractSpacedText(primaryOnlyEl)
        : s && full.endsWith(s)
          ? cleanText(full.slice(0, full.length - s.length))
          : cleanText(full.replace(s, ''));
      return {
        fullLabel: full,
        primary: p,
        secondary: s
      };
    }
    const text = extractSpacedText(primaryEl || modeBtn);
    return { fullLabel: text, primary: text, secondary: '' };
  }

  function getCurrentButtonLabel(modeBtn) {
    return getCurrentButtonParts(modeBtn).fullLabel;
  }

  function extractModeIdFromButton(modeBtn) {
    if (!modeBtn || typeof modeBtn.getAttribute !== 'function') return '';
    const jslog = modeBtn.getAttribute('jslog') || '';
    if (!jslog) return '';
    const match = jslog.match(/BardVeMetadataKey:([A-Za-z0-9+/_=-]+)/);
    if (!match || !match[1]) return '';
    try {
      const normalized = match[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      const decoded = typeof atob === 'function' ? atob(padded) : '';
      if (!decoded) return '';
      const idMatch = decoded.match(/\["([0-9a-f]{12,32})"/i);
      return idMatch ? idMatch[1] : '';
    } catch (_) {
      return '';
    }
  }

  function isElementVisibleMenu(el, triggerBtn = null) {
    if (!el) return false;
    if (el.getAttribute('data-visible') === 'false') return false;
    if (el.hasAttribute?.('data-closed') && !el.hasAttribute?.('data-open')) return false;
    if (el.hasAttribute?.('data-open')) return true;
    if (el.getAttribute('data-visible') === 'true') return true;
    try {
      if (typeof el.matches === 'function' && el.matches(':popover-open')) return true;
    } catch (_) {}
    if (el.querySelector && el.querySelector('gem-menu[data-visible="true"]')) return true;
    if (triggerBtn && triggerBtn.getAttribute('aria-expanded') === 'true') {
      return true;
    }
    return false;
  }

  function readMenuItemLabelsLocal(el) {
    if (dom?.readMenuItemLabels) {
      return dom.readMenuItemLabels(el);
    }
    const legacyLabel = el.querySelector?.('.label');
    const legacySublabel = el.querySelector?.('.sublabel');
    if (legacyLabel || legacySublabel) {
      return {
        label: cleanText(legacyLabel?.textContent || ''),
        sublabel: cleanText(legacySublabel?.textContent || '')
      };
    }
    if (typeof el.querySelectorAll === 'function') {
      const visibleTexts = [];
      for (const sp of el.querySelectorAll('span')) {
        if (sp.getAttribute?.('aria-hidden') === 'true') continue;
        if (sp.closest?.('[aria-hidden="true"], mat-icon, gem-icon, svg')) continue;
        if (sp.children && sp.children.length > 0) {
          const hasTextChild = Array.from(sp.children).some((ch) => cleanText(ch.textContent || ''));
          if (hasTextChild) continue;
        }
        const txt = cleanText(sp.textContent || '');
        if (txt) visibleTexts.push(txt);
      }
      if (visibleTexts.length >= 2) return { label: visibleTexts[0], sublabel: visibleTexts[1] };
      if (visibleTexts.length === 1) return { label: visibleTexts[0], sublabel: '' };
    }
    return { label: extractSpacedText(el), sublabel: '' };
  }

  function hasLockIcon(el) {
    if (!el) return false;
    if (dom?.getAllIconNames) {
      return dom.getAllIconNames(el).includes('lock');
    }
    if (el.querySelector?.('mat-icon[fonticon="lock"], mat-icon[data-mat-icon-name="lock"]')) {
      return true;
    }
    if (typeof el.querySelectorAll === 'function') {
      for (const sp of el.querySelectorAll('span[aria-hidden="true"]')) {
        if ((sp.textContent || '').trim().toLowerCase() === 'lock') return true;
      }
    }
    return false;
  }

  function findOpenModeMenu(modeBtn) {
    const controlledId = modeBtn?.getAttribute('aria-controls');
    if (controlledId) {
      const byId = document.getElementById(controlledId);
      if (
        byId &&
        isElementVisibleMenu(byId, modeBtn) &&
        byId.querySelector('[role="menuitemradio"]')
      ) {
        return byId;
      }
    }

    // Base UI React portal menu (exclude nested thinking submenu)
    if (typeof document.querySelectorAll === 'function') {
      const portalMenus = document.querySelectorAll(
        '[data-base-ui-portal] [role="menu"][data-open], [data-base-ui-portal] [role="menu"]'
      );
      for (const m of portalMenus) {
        if (m.hasAttribute?.('data-nested')) continue;
        if (!isElementVisibleMenu(m, modeBtn)) continue;
        if (m.querySelector('[role="menuitemradio"][data-test-id^="bard-mode-option-"]')) {
          return m;
        }
      }
    }

    const byTestId = document.querySelector(
      'gem-menu[data-test-id="gem-mode-menu"][data-visible="true"], ' +
        '[data-test-id="bard-mode-desktop-gem-menu"] gem-menu[data-visible="true"], ' +
        'bard-mode-switcher gem-menu[data-visible="true"]'
    );
    if (byTestId && byTestId.querySelector('[role="menuitemradio"]')) {
      return byTestId;
    }

    try {
      const popoverOpen = document.querySelector(
        'bard-mode-switcher gem-menu:popover-open, gem-menu[data-test-id="gem-mode-menu"]:popover-open'
      );
      if (popoverOpen && popoverOpen.querySelector('[role="menuitemradio"]')) {
        return popoverOpen;
      }
    } catch (_) {}

    return null;
  }

  function extractModeItems(modeMenu) {
    if (!modeMenu) return [];
    let rawItems = Array.from(
      modeMenu.querySelectorAll(':scope > [role="menuitemradio"]')
    );
    if (rawItems.length === 0) {
      rawItems = Array.from(
        modeMenu.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"]')
      ).filter((el) => !el.closest('.submenu-container') && !el.closest('[data-nested]'));
    }

    const parsed = rawItems.map((el) => {
      const rawId = el.getAttribute('data-mode-id') || el.getAttribute('data-test-id') || '';
      const modeId = rawId.replace(/^bard-mode-option-/i, '');
      const { label, sublabel } = readMenuItemLabelsLocal(el);
      const selected =
        el.getAttribute('aria-checked') === 'true' || el.classList.contains('selected');
      const isLocked =
        /^upsell_/i.test(modeId) ||
        hasLockIcon(el) ||
        el.getAttribute('aria-disabled') === 'true';

      const subNorm = normalizeText(sublabel);
      const labelNorm = normalizeText(label);
      const subWords = subNorm ? subNorm.split(' ') : [];
      const subLooksLikeModelName =
        typeof matcher.doesSublabelLookLikeModelName === 'function'
          ? matcher.doesSublabelLookLikeModelName(sublabel, label)
          : Boolean(subNorm) &&
            subWords.length <= 4 &&
            !/['’]/.test(sublabel) &&
            labelNorm !== 'auto';

      const shortBase = subLooksLikeModelName
        ? stripLeadingNumber(subNorm) || subNorm
        : labelNorm;

      const displayName = subLooksLikeModelName
        ? `${sublabel} (${label})`
        : label || sublabel || modeId;

      return {
        el,
        modeId,
        label,
        sublabel,
        labelNorm,
        subNorm,
        shortBase,
        displayName,
        slug: slugify(shortBase || subNorm || labelNorm || modeId),
        selected,
        isLocked
      };
    });

    const slugCounts = new Map();
    for (const item of parsed) {
      if (item.isLocked) continue;
      slugCounts.set(item.slug, (slugCounts.get(item.slug) || 0) + 1);
    }
    for (const item of parsed) {
      if (!item.isLocked && (slugCounts.get(item.slug) || 0) > 1) {
        item.slug = slugify(item.subNorm || item.labelNorm || item.modeId);
      }
    }

    return parsed;
  }

  function findThinkingTrigger(modeMenu) {
    if (!modeMenu) return null;
    const candidates = [
      modeMenu.querySelector(':scope > gem-menu-item[value="thinking_level"]'),
      modeMenu.querySelector('gem-menu-item[value="thinking_level"]'),
      modeMenu.querySelector(':scope > [role="menuitem"][aria-haspopup="menu"]'),
      modeMenu.querySelector('[role="menuitem"][aria-haspopup="menu"]'),
      modeMenu.querySelector(':scope > gem-menu-item[aria-haspopup="true"]'),
      modeMenu.querySelector(':scope > [role="menuitem"][aria-haspopup="true"]')
    ].filter(Boolean);

    for (const el of candidates) {
      if (el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled')) {
        return null;
      }
      return el;
    }

    return null;
  }

  function readThinkingLevelFromTrigger(thinkingTrigger) {
    if (!thinkingTrigger) return null;
    const { sublabel } = readMenuItemLabelsLocal(thinkingTrigger);
    const subText = cleanText(sublabel);
    if (!subText) return null;
    const canonical = getCanonicalLevelKey(subText);
    if (canonical) {
      return {
        label: subText,
        sublabel: '',
        labelNorm: normalizeText(subText),
        subNorm: '',
        canonical,
        slug: canonical,
        selected: true
      };
    }
    return null;
  }

  function findOpenThinkingSubmenu(thinkingTrigger, modeMenu, requireVisible = false) {
    const controlledId = thinkingTrigger?.getAttribute('aria-controls');
    if (controlledId) {
      const byId = document.getElementById(controlledId);
      if (
        byId &&
        byId.querySelector('[role="menuitemradio"]') &&
        (!requireVisible || isElementVisibleMenu(byId, thinkingTrigger))
      ) {
        return byId;
      }
    }

    // Base UI React nested portal submenu
    const nestedPortal = document.querySelector(
      requireVisible
        ? '[data-base-ui-portal] [role="menu"][data-nested][data-open]'
        : '[data-base-ui-portal] [role="menu"][data-nested]'
    );
    if (nestedPortal && nestedPortal.querySelector('[role="menuitemradio"]')) {
      return nestedPortal;
    }

    const visibleContainer = (modeMenu || document).querySelector(
      '.submenu-container gem-menu[data-visible="true"]'
    );
    if (visibleContainer && visibleContainer.querySelector('[role="menuitemradio"]')) {
      return visibleContainer;
    }
    if (!requireVisible) {
      const anyContainer = (modeMenu || document).querySelector('.submenu-container gem-menu');
      if (anyContainer && anyContainer.querySelector('[role="menuitemradio"]')) {
        return anyContainer;
      }
    }
    return null;
  }

  function parseThinkingItem(el) {
    const { label, sublabel } = readMenuItemLabelsLocal(el);
    const labelNorm = normalizeText(label);
    const subNorm = normalizeText(sublabel);
    const canonical = getCanonicalLevelKey(labelNorm) || getCanonicalLevelKey(subNorm);
    const selected =
      el.getAttribute('aria-checked') === 'true' || el.classList.contains('selected');
    return {
      el,
      label,
      sublabel,
      labelNorm,
      subNorm,
      canonical,
      slug: canonical || slugify(labelNorm || subNorm),
      selected
    };
  }

  function extractThinkingItems(submenuEl) {
    if (!submenuEl) return [];
    const rawItems = Array.from(submenuEl.querySelectorAll('[role="menuitemradio"]'));
    return rawItems.map(parseThinkingItem);
  }

  function clickMenuItem(itemEl) {
    if (!itemEl) return;
    const target =
      itemEl.querySelector('button') ||
      itemEl.querySelector('gem-menu-item-content') ||
      itemEl;
    target.click();
  }

  function getControlledThinkingSubmenu(modeMenu) {
    const trigger = findThinkingTrigger(modeMenu);
    const controlledId = trigger?.getAttribute('aria-controls');
    if (controlledId) {
      return document.getElementById(controlledId);
    }
    return null;
  }

  function isModeSwitcherMenuItem(menuItem) {
    if (!menuItem) return false;
    if ((menuItem.getAttribute?.('data-test-id') || '').startsWith('bard-mode-option-')) {
      return true;
    }
    if (
      menuItem.closest(
        'bard-mode-switcher, [data-test-id="gem-mode-menu"], [data-test-id="bard-mode-desktop-gem-menu"]'
      )
    ) {
      return true;
    }
    const modeBtn = findModeSwitcherButton({ includeDisabled: true });
    const controlledId = modeBtn?.getAttribute('aria-controls');
    if (controlledId) {
      const controlled = document.getElementById(controlledId);
      if (controlled && controlled.contains(menuItem)) return true;
      const thinkingSubmenu = getControlledThinkingSubmenu(controlled);
      if (thinkingSubmenu && thinkingSubmenu.contains(menuItem)) return true;
    }
    const openMenu = findOpenModeMenu(modeBtn);
    if (openMenu) {
      if (openMenu.contains(menuItem)) return true;
      const thinkingSubmenu = getControlledThinkingSubmenu(openMenu);
      if (thinkingSubmenu && thinkingSubmenu.contains(menuItem)) return true;
    }
    const nestedPortal = menuItem.closest?.('[data-base-ui-portal] [role="menu"][data-nested]');
    if (nestedPortal && openMenu && findThinkingTrigger(openMenu)) {
      return true;
    }
    return false;
  }

  function isModeSwitcherTriggerTarget(target) {
    if (!target || typeof target.closest !== 'function') return false;
    if (
      target.closest(
        'gem-menu, [role="menu"], [role="menuitem"], [role="menuitemradio"], .popover-click-shield'
      )
    ) {
      return false;
    }
    return Boolean(
      target.closest(
        'bard-mode-switcher button[data-test-id="bard-mode-menu-button"], ' +
          'button[data-test-id="bard-mode-menu-button"], ' +
          'bard-mode-switcher button[aria-haspopup="menu"], ' +
          'bard-mode-switcher button[aria-controls], ' +
          'bard-mode-switcher'
      )
    );
  }

  async function openModeMenu(modeBtn, hooks = {}) {
    let activeBtn =
      modeBtn && modeBtn.isConnected === false ? findModeSwitcherButton() || modeBtn : modeBtn;
    if (!activeBtn) return null;
    const onBeforeOpen = typeof hooks.onBeforeOpen === 'function' ? hooks.onBeforeOpen : null;
    const onWaitTick = typeof hooks.onWaitTick === 'function' ? hooks.onWaitTick : null;
    const resolveLiveBtn = () => {
      if (activeBtn && activeBtn.isConnected !== false) return activeBtn;
      const fresh = findModeSwitcherButton();
      if (fresh) activeBtn = fresh;
      return activeBtn;
    };

    if (onBeforeOpen) onBeforeOpen(1800);
    if (onWaitTick) onWaitTick();
    const already = findOpenModeMenu(activeBtn);
    if (already) return already;

    const hadDialogBefore = isNativeDialogOpen();
    const waitOpts = {
      root: getOverlayWaitRoot(),
      attributes: true,
      attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
    };
    const findMenuOrDismissPeriodic = () => {
      if (onWaitTick) onWaitTick();
      return findOpenModeMenu(resolveLiveBtn());
    };

    activeBtn.click();
    let menu = await waitForCondition(findMenuOrDismissPeriodic, 900, 16, waitOpts);
    if (menu) return menu;

    if (!hadDialogBefore && isNativeDialogOpen()) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })
      );
      await sleep(120);
    }

    const retryBtn1 = resolveLiveBtn();
    if (retryBtn1 && retryBtn1.isConnected !== false && !findOpenModeMenu(retryBtn1)) {
      await sleep(80);
      if (onBeforeOpen) onBeforeOpen(1800);
      retryBtn1.click();
      menu = await waitForCondition(findMenuOrDismissPeriodic, 1000, 20, waitOpts);
      if (menu) return menu;
    }

    const retryBtn2 = resolveLiveBtn();
    if (retryBtn2 && retryBtn2.isConnected !== false && !findOpenModeMenu(retryBtn2)) {
      try {
        retryBtn2.focus({ preventScroll: true });
      } catch (_) {}
      if (onBeforeOpen) onBeforeOpen(1800);
      retryBtn2.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
      );
      retryBtn2.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })
      );
      menu = await waitForCondition(findMenuOrDismissPeriodic, 900, 20, waitOpts);
    }

    return menu;
  }

  function dispatchPointerEvents(el, eventNames) {
    if (!el || typeof el.dispatchEvent !== 'function') return;
    for (const evtName of eventNames) {
      const EventCtor =
        evtName.startsWith('pointer') && typeof PointerEvent === 'function'
          ? PointerEvent
          : MouseEvent;
      const bubbles = !evtName.endsWith('enter') && !evtName.endsWith('leave');
      try {
        el.dispatchEvent(new EventCtor(evtName, { bubbles, cancelable: true }));
      } catch (_) {}
    }
  }

  function dispatchFullClick(el) {
    if (!el) return;
    for (const evtName of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const EventCtor =
        evtName.startsWith('pointer') && typeof PointerEvent === 'function'
          ? PointerEvent
          : MouseEvent;
      try {
        el.dispatchEvent(
          new EventCtor(evtName, { bubbles: true, cancelable: true, button: 0, buttons: evtName.endsWith('down') ? 1 : 0 })
        );
      } catch (_) {}
    }
    try {
      el.click();
    } catch (_) {}
  }

  function resetSubmenuHoverState(thinkingTrigger, submenu = null) {
    const leaveEvents = ['pointerout', 'mouseout', 'pointerleave', 'mouseleave'];
    if (submenu) {
      dispatchPointerEvents(submenu, leaveEvents);
    }
    if (thinkingTrigger) {
      const inner = thinkingTrigger.querySelector('gem-menu-item-content');
      if (inner) dispatchPointerEvents(inner, leaveEvents);
      dispatchPointerEvents(thinkingTrigger, leaveEvents);
    }
  }

  function findAnyOpenThinkingSubmenu(modeBtn, thinkingTrigger = null, modeMenu = null) {
    const resolvedMenu = modeMenu || findOpenModeMenu(modeBtn);
    const resolvedTrigger = thinkingTrigger || findThinkingTrigger(resolvedMenu);
    if (resolvedTrigger) {
      const direct = findOpenThinkingSubmenu(resolvedTrigger, resolvedMenu, true);
      if (direct) return direct;
    }
    const visibleSub = document.querySelector(
      '[data-base-ui-portal] [role="menu"][data-nested][data-open], ' +
        'bard-mode-switcher .submenu-container gem-menu[data-visible="true"], ' +
        'gem-menu[data-test-id="gem-mode-menu"] .submenu-container gem-menu[data-visible="true"]'
    );
    if (visibleSub) return visibleSub;
    try {
      const popoverSub = document.querySelector(
        'bard-mode-switcher .submenu-container gem-menu:popover-open, ' +
          'gem-menu[data-test-id="gem-mode-menu"] .submenu-container gem-menu:popover-open'
      );
      if (popoverSub) return popoverSub;
    } catch (_) {}
    return null;
  }

  function hideOpenPopoversInSwitcher(modeBtn, thinkingTrigger = null, modeMenu = null, submenu = null) {
    const candidates = new Set();
    if (submenu) candidates.add(submenu);
    if (modeMenu) candidates.add(modeMenu);
    const modeControlledId = modeBtn?.getAttribute('aria-controls');
    if (modeControlledId) {
      const el = document.getElementById(modeControlledId);
      if (el) candidates.add(el);
    }
    const subControlledId = thinkingTrigger?.getAttribute('aria-controls');
    if (subControlledId) {
      const el = document.getElementById(subControlledId);
      if (el) candidates.add(el);
    }
    try {
      document
        .querySelectorAll('bard-mode-switcher gem-menu:popover-open, gem-menu[data-test-id="gem-mode-menu"]:popover-open')
        .forEach((el) => candidates.add(el));
    } catch (_) {}

    for (const el of candidates) {
      try {
        if (
          typeof el.hidePopover === 'function' &&
          typeof el.matches === 'function' &&
          el.matches(':popover-open')
        ) {
          el.hidePopover();
        }
      } catch (_) {}
    }
  }

  const MODE_SWITCHER_FOCUS_SELECTOR =
    'bard-mode-switcher, button[data-test-id="bard-mode-menu-button"], gem-menu, .cdk-overlay-popover, [data-base-ui-portal]';

  function blurFocusInsideSwitcher(modeBtn = null) {
    try {
      const liveBtn =
        modeBtn && modeBtn.isConnected !== false
          ? modeBtn
          : findModeSwitcherButton({ includeDisabled: true });
      const active = document.activeElement;
      const isSwitcherFocused = Boolean(
        active &&
          active !== document.body &&
          active !== document.documentElement &&
          ((liveBtn && (active === liveBtn || liveBtn.contains?.(active))) ||
            active.closest?.(MODE_SWITCHER_FOCUS_SELECTOR))
      );
      if (isSwitcherFocused && typeof active.blur === 'function') {
        active.blur();
      }
      if (
        liveBtn &&
        typeof liveBtn.blur === 'function' &&
        (document.activeElement === liveBtn || liveBtn.contains?.(document.activeElement))
      ) {
        liveBtn.blur();
      }
      if (liveBtn) {
        dispatchPointerEvents(liveBtn, ['pointerout', 'mouseout', 'pointerleave', 'mouseleave']);
      }
    } catch (_) {}
  }

  async function closeModeMenu(modeBtn, options = {}) {
    if (!modeBtn) return;
    const { thinkingTrigger = null, modeMenu = null, submenu = null } = options || {};
    const resolvedMenu = modeMenu || findOpenModeMenu(modeBtn);
    const resolvedTrigger = thinkingTrigger || findThinkingTrigger(resolvedMenu);
    const resolvedSubmenu = submenu || findAnyOpenThinkingSubmenu(modeBtn, resolvedTrigger, resolvedMenu);

    // Always clear synthetic hover state so no delayed Angular hover timer fires after close.
    resetSubmenuHoverState(resolvedTrigger, resolvedSubmenu);

    const isSubmenuStillOpen = () =>
      Boolean(findAnyOpenThinkingSubmenu(modeBtn, resolvedTrigger, resolvedMenu)) ||
      resolvedTrigger?.getAttribute('aria-expanded') === 'true';

    const isStillOpen = () =>
      modeBtn.getAttribute('aria-expanded') === 'true' ||
      Boolean(findOpenModeMenu(modeBtn)) ||
      isSubmenuStillOpen();

    if (isStillOpen()) {
      const closeWaitOpts = {
        root: modeBtn.closest('bard-mode-switcher') || getOverlayWaitRoot(),
        attributes: true,
        attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
      };

      // Close any lingering thinking-level submenu first so its internal state resets cleanly.
      const openSub = findAnyOpenThinkingSubmenu(modeBtn, resolvedTrigger, resolvedMenu);
      if (openSub || resolvedTrigger?.getAttribute('aria-expanded') === 'true') {
        const subTarget = openSub || resolvedTrigger;
        try {
          subTarget.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
          );
        } catch (_) {}
        await waitForCondition(() => !isSubmenuStillOpen(), 120, 16, closeWaitOpts);
      }

      if (isStillOpen()) {
        const shield = document.querySelector('bard-mode-switcher .popover-click-shield');
        if (shield) {
          dispatchFullClick(shield);
          await waitForCondition(() => !isStillOpen(), 160, 16, closeWaitOpts);
        }
      }

      if (isStillOpen()) {
        const escTarget = findOpenModeMenu(modeBtn) || resolvedMenu || modeBtn || document;
        try {
          escTarget.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
          );
        } catch (_) {}
        await waitForCondition(() => !isStillOpen(), 160, 16, closeWaitOpts);
      }

      if (isStillOpen() && document.body) {
        dispatchFullClick(document.body);
        await waitForCondition(() => !isStillOpen(), 160, 16, closeWaitOpts);
      }

      if (isStillOpen()) {
        modeBtn.click();
        await waitForCondition(() => !isStillOpen(), 160, 16, closeWaitOpts);
      }
    }

    hideOpenPopoversInSwitcher(modeBtn, resolvedTrigger, resolvedMenu, resolvedSubmenu);
    blurFocusInsideSwitcher(modeBtn);
  }

  async function openThinkingSubmenu(thinkingTrigger, modeMenu) {
    if (!thinkingTrigger) return null;
    const already = findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true);
    if (already) return already;

    const inner = thinkingTrigger.querySelector('gem-menu-item-content') || thinkingTrigger;
    const subRoot =
      modeMenu && !modeMenu.closest?.('[data-base-ui-portal]') ? modeMenu : getOverlayWaitRoot();
    const subWaitOpts = {
      root: subRoot,
      attributes: true,
      attributeFilter: ['data-visible', 'data-open', 'data-popup-open', 'aria-expanded']
    };

    // Prefer click first: avoids arming Gemini's delayed hover-open timer, which can otherwise
    // collide with click/close and leave the thinking-level submenu stuck on the next manual open.
    inner.click();
    let submenu = await waitForCondition(
      () => findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true),
      220,
      16,
      subWaitOpts
    );
    if (submenu) return submenu;

    // Fallback 1: spec-compliant hover events (enter/leave do not bubble; over/out bubble).
    dispatchPointerEvents(thinkingTrigger, ['pointerover', 'mouseover', 'pointerenter', 'mouseenter']);
    if (inner !== thinkingTrigger) {
      dispatchPointerEvents(inner, ['pointerover', 'mouseover', 'pointerenter', 'mouseenter']);
    }

    submenu = await waitForCondition(
      () => findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true),
      260,
      16,
      subWaitOpts
    );
    if (submenu) return submenu;

    // Clear hover state before keyboard fallback so no hover timer lingers.
    resetSubmenuHoverState(thinkingTrigger, null);

    // Fallback 2: keyboard ArrowRight on focused trigger.
    try {
      thinkingTrigger.focus({ preventScroll: true });
    } catch (_) {
      try {
        thinkingTrigger.focus();
      } catch (_) {}
    }
    thinkingTrigger.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true })
    );
    submenu = await waitForCondition(
      () => findOpenThinkingSubmenu(thinkingTrigger, modeMenu, true),
      260,
      16,
      subWaitOpts
    );
    if (submenu) return submenu;

    return findOpenThinkingSubmenu(thinkingTrigger, modeMenu, false);
  }

  // --- Periodic Table Easter Egg DOM & Long-Press Guard ---
  function createPeriodicPickerGuard({
    isEnabled,
    isOperationRunning,
    isTornDown,
    getLastUserMenuClickTs
  }) {
    let periodicPickerObserver = null;
    let observedPeriodicRoots = [];
    let periodicCheckRafId = null;
    let lastPeriodicDismissTs = 0;
    let periodicAutoCloseTimer = null;

    function syncDisablePeriodicAttr() {
      const root = document.documentElement;
      if (!root) return;
      const enabled = Boolean(isEnabled());
      root.setAttribute('data-gem-disable-periodic', enabled ? 'true' : 'false');
      if (!enabled) {
        root.removeAttribute('data-gem-audio-mute-until');
      }
    }

    function armPeriodicAudioMute(durationMs = 1800) {
      if (!isEnabled()) return;
      const root = document.documentElement;
      if (!root) return;
      const nextUntil = Date.now() + durationMs;
      const prevUntil = Number(root.getAttribute('data-gem-audio-mute-until') || 0);
      if (!Number.isFinite(prevUntil) || nextUntil > prevUntil) {
        root.setAttribute('data-gem-audio-mute-until', String(nextUntil));
      }
    }

    function dismissCompactPeriodicPickerIfOpen() {
      if (!isEnabled()) return false;
      const picker = document.querySelector(
        'compact-periodic-picker, .periodic-compact-container, .popover-menu.periodic-compact'
      );
      if (!picker) return false;

      armPeriodicAudioMute(1800);

      const now = Date.now();
      if (now - lastPeriodicDismissTs < 120) return true;

      const listViewBtn = document.querySelector(
        'compact-periodic-picker button.list-view-btn, .periodic-compact-container button.list-view-btn'
      );
      if (listViewBtn) {
        lastPeriodicDismissTs = now;
        listViewBtn.click();

        if (!isOperationRunning() && now - getLastUserMenuClickTs() < 900) {
          if (periodicAutoCloseTimer) clearTimeout(periodicAutoCloseTimer);
          periodicAutoCloseTimer = setTimeout(() => {
            periodicAutoCloseTimer = null;
            if (isTornDown() || isOperationRunning()) return;
            const modeBtn = findModeSwitcherButton({ includeDisabled: true });
            if (modeBtn && findOpenModeMenu(modeBtn)) {
              closeModeMenu(modeBtn);
            }
          }, 50);
        }
        return true;
      }

      return false;
    }

    function hasPotentialPeriodicNode(mutations) {
      if (!Array.isArray(mutations)) return true;
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          const tag = (node.tagName || '').toLowerCase();
          if (
            tag === 'compact-periodic-picker' ||
            node.classList?.contains('periodic-compact') ||
            node.classList?.contains('periodic-compact-container') ||
            node.querySelector?.(
              'compact-periodic-picker, .periodic-compact-container, .popover-menu.periodic-compact'
            )
          ) {
            return true;
          }
        }
      }
      return false;
    }

    function teardownObserver() {
      if (periodicPickerObserver) {
        periodicPickerObserver.disconnect();
        periodicPickerObserver = null;
      }
      observedPeriodicRoots = [];
      if (periodicCheckRafId !== null) {
        cancelAnimationFrame(periodicCheckRafId);
        periodicCheckRafId = null;
      }
      if (periodicAutoCloseTimer) {
        clearTimeout(periodicAutoCloseTimer);
        periodicAutoCloseTimer = null;
      }
    }

    function attachObserver() {
      if (isTornDown() || !isEnabled()) {
        teardownObserver();
        return;
      }

      const targets = [];
      const switcher = document.querySelector('bard-mode-switcher');
      const overlay = document.querySelector('.cdk-overlay-container');
      if (switcher) targets.push(switcher);
      if (overlay && (!switcher || !switcher.contains(overlay))) targets.push(overlay);

      if (targets.length === 0) return;

      const sameTargets =
        periodicPickerObserver &&
        observedPeriodicRoots.length === targets.length &&
        targets.every((el, idx) => observedPeriodicRoots[idx] === el);
      if (sameTargets) return;

      if (periodicPickerObserver) {
        periodicPickerObserver.disconnect();
      }

      observedPeriodicRoots = targets;
      periodicPickerObserver = new MutationObserver((mutations) => {
        if (!hasPotentialPeriodicNode(mutations)) return;
        if (periodicCheckRafId !== null) return;
        periodicCheckRafId = requestAnimationFrame(() => {
          periodicCheckRafId = null;
          if (!isTornDown()) dismissCompactPeriodicPickerIfOpen();
        });
      });

      for (const rootEl of targets) {
        periodicPickerObserver.observe(rootEl, {
          childList: true,
          subtree: true
        });
      }

      dismissCompactPeriodicPickerIfOpen();
    }

    function onLongPressGuard(e) {
      if (!isEnabled()) return;
      if (e.type !== 'touchstart' && e.button !== 0) return;

      const menuItem = e.target?.closest?.('gem-menu-item[role="menuitemradio"], [role="menuitemradio"]');
      if (menuItem && isModeSwitcherMenuItem(menuItem)) {
        armPeriodicAudioMute(1800);
        attachObserver();
        return;
      }

      if (!isModeSwitcherTriggerTarget(e.target)) return;
      armPeriodicAudioMute(1800);
      attachObserver();
      e.stopPropagation();
    }

    function onKeydownGuard(e) {
      if (!isEnabled()) return;
      if (!e.isTrusted || !e.repeat) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (!isModeSwitcherTriggerTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
    }

    function attachListeners() {
      window.addEventListener('pointerdown', onLongPressGuard, true);
      window.addEventListener('mousedown', onLongPressGuard, true);
      window.addEventListener('touchstart', onLongPressGuard, true);
      window.addEventListener('keydown', onKeydownGuard, true);
    }

    function detachListeners() {
      window.removeEventListener('pointerdown', onLongPressGuard, true);
      window.removeEventListener('mousedown', onLongPressGuard, true);
      window.removeEventListener('touchstart', onLongPressGuard, true);
      window.removeEventListener('keydown', onKeydownGuard, true);
    }

    return {
      syncDisablePeriodicAttr,
      armPeriodicAudioMute,
      dismissCompactPeriodicPickerIfOpen,
      attachObserver,
      teardownObserver,
      attachListeners,
      detachListeners
    };
  }

  globalRoot.GeminiModelDom = {
    version: DOM_HELPER_VERSION,
    getOverlayWaitRoot,
    getComposerWaitRoot,
    isEditableElement,
    captureEditableFocus,
    restoreEditableFocus,
    findModeSwitcherButton,
    isNativeDialogOpen,
    extractSpacedText,
    getCurrentButtonParts,
    getCurrentButtonLabel,
    extractModeIdFromButton,
    isElementVisibleMenu,
    findOpenModeMenu,
    extractModeItems,
    findThinkingTrigger,
    readThinkingLevelFromTrigger,
    findOpenThinkingSubmenu,
    parseThinkingItem,
    extractThinkingItems,
    clickMenuItem,
    getControlledThinkingSubmenu,
    isModeSwitcherMenuItem,
    isModeSwitcherTriggerTarget,
    openModeMenu,
    blurFocusInsideSwitcher,
    closeModeMenu,
    openThinkingSubmenu,
    createPeriodicPickerGuard
  };
})();
