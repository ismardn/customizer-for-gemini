(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const FORKER_UTILS_VERSION = 3;
  if (
    globalRoot.GeminiForkerUtils &&
    globalRoot.GeminiForkerUtils.version >= FORKER_UTILS_VERSION
  ) {
    return;
  }

  const utils = globalRoot.GeminiCustomizerUtils;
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

  function buildDefaultForkTitle(
    currentTitle,
    sourceTitle = '',
    { now = new Date(), maxLength = 200 } = {}
  ) {
    const cleanBase = (raw) => {
      let text = stripBranchPrefixes(raw);
      if (!text) return '';
      text = text
        .replace(
          /(?:\s*\|\s*FORK(?:\s+\d{2,4}[-/]\d{2}(?:[-/]\d{2,4})?(?:\s+\d{1,2}:\d{2})?)?)+\s*$/i,
          ''
        )
        .trim();
      if (/^FORK(?:\s+\d{2,4}[-/]\d{2}(?:[-/]\d{2,4})?(?:\s+\d{1,2}:\d{2})?)?$/i.test(text)) {
        return '';
      }
      return text;
    };

    const base = cleanBase(currentTitle) || cleanBase(sourceTitle);
    const tag = `FORK ${formatForkTimestamp(now)}`;
    const limit = Number.isFinite(maxLength) && maxLength > 0 ? maxLength : 200;

    if (!base) {
      return tag.slice(0, limit);
    }

    const suffix = ` | ${tag}`;
    if (base.length + suffix.length > limit) {
      const allowedBaseLen = Math.max(0, limit - suffix.length);
      const truncatedBase = base.slice(0, allowedBaseLen).trimEnd();
      return truncatedBase ? `${truncatedBase}${suffix}` : tag.slice(0, limit);
    }

    return `${base}${suffix}`;
  }

  function getOverlayRoot() {
    return document.querySelector('.cdk-overlay-container') || document.body;
  }

  function getSidebarRoot() {
    return (
      document.querySelector('bard-sidenav') ||
      document.querySelector('.sidenav-with-history-container') ||
      document.body
    );
  }

  function findConversationSidebarItem(convId, { allowActiveFallback = false } = {}) {
    if (convId) {
      const safeId = escapeCssIdent(convId);
      const byDataId = document.querySelector(
        `gem-nav-list-item[data-conversation-id="c_${safeId}"], ` +
          `gem-nav-list-item[data-conversation-id="${safeId}"]`
      );
      if (byDataId) return byDataId;

      const byHref = document.querySelector(`conversations-list a[href*="/${safeId}"]`);
      if (byHref) {
        return byHref.closest('gem-nav-list-item') || byHref.closest('[data-test-id="conversation"]');
      }

      if (!allowActiveFallback || getCurrentConversationId() !== convId) {
        return null;
      }
    }

    const activeLink = document.querySelector(
      'conversations-list a.is-active, conversations-list a[aria-current="page"]'
    );
    return (
      activeLink?.closest('gem-nav-list-item') ||
      activeLink?.closest('[data-test-id="conversation"]') ||
      null
    );
  }

  function getConversationTitleFromItem(item) {
    if (!item) return '';
    const titleEl = item.querySelector('.title-text');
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
    return (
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
    return Boolean(el.closest('.markdown, message-content, code-block, pre'));
  }

  function resolveClickableButton(el) {
    if (!el) return null;
    if (el.matches('button')) return el;
    return el.querySelector('button') || el;
  }

  function getMatIconName(el) {
    if (!el) return '';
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
    const iconEl =
      el.matches?.('mat-icon, gem-icon') ? el : el.querySelector?.('mat-icon, gem-icon');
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

  function getControlLabelText(el) {
    if (!el) return '';
    const parentHost = el.closest('gem-icon-button, copy-button, regenerate-button, redo-button');
    return [
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.getAttribute('mattooltip'),
      el.getAttribute('data-test-id'),
      parentHost?.getAttribute('aria-label'),
      parentHost?.getAttribute('title'),
      parentHost?.getAttribute('mattooltip'),
      parentHost?.getAttribute('data-test-id')
    ]
      .filter(Boolean)
      .join(' ')
      .trim();
  }

  function findMoreMenuControl(modelResponse) {
    if (!modelResponse) return null;
    const actionsRoot = getResponseActionsContainer(modelResponse) || modelResponse;
    const host =
      actionsRoot.querySelector('gem-icon-button[data-test-id="more-menu-button"]') ||
      actionsRoot.querySelector('[data-test-id="more-menu-button"]') ||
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

      for (const icon of root.querySelectorAll('mat-icon')) {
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

      for (const icon of root.querySelectorAll('mat-icon')) {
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
        const testId = (el.getAttribute('data-test-id') || '').toLowerCase();
        if (testId === 'more-menu-button' || testId === 'copy-button') continue;
        const label = getControlLabelText(el);
        if (
          /\b(redo|retry|regenerate|try again|r[ée]essayer|reg[ée]n[ée]rer|refaire|recommencer|autre r[ée]ponse|erneut|reintentar|riprova)\b/i.test(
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
    if (!el) return false;
    if (el.getAttribute('data-visible') === 'false') return false;
    if (el.getAttribute('data-visible') === 'true') return true;
    try {
      if (typeof el.matches === 'function' && el.matches(':popover-open')) return true;
    } catch (_) {}
    if (el.querySelector && el.querySelector('gem-menu[data-visible="true"]')) return true;
    if (el.closest && el.closest('.cdk-overlay-container')) return true;
    return false;
  }

  function findRetryMenuItem(controlledMenuId, modelResponse) {
    const containers = [];
    if (controlledMenuId) {
      const controlled = document.getElementById(controlledMenuId);
      if (controlled && isMenuContainerOpen(controlled)) containers.push(controlled);
    }
    if (modelResponse) {
      modelResponse
        .querySelectorAll('.cdk-overlay-popover, gem-menu[data-visible="true"]')
        .forEach((el) => {
          if (isMenuContainerOpen(el)) containers.push(el);
        });
    }
    document
      .querySelectorAll(
        'gem-menu[data-visible="true"], .cdk-overlay-popover, .cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"]'
      )
      .forEach((el) => {
        if (isMenuContainerOpen(el)) containers.push(el);
      });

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

    const getItemLabel = (item) => {
      const labelEl = item.querySelector('.label, .mat-mdc-menu-item-text');
      return (labelEl?.textContent || item.textContent || item.getAttribute('aria-label') || '')
        .replace(/\s+/g, ' ')
        .trim();
    };
    const isSubmenuTrigger = (item) =>
      item.getAttribute('aria-haspopup') === 'true' ||
      item.getAttribute('aria-haspopup') === 'menu';

    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      const testId = (item.getAttribute('data-test-id') || '').toLowerCase();
      const val = (item.getAttribute('value') || '').toLowerCase();
      if (
        ['regenerate-button', 'retry-button', 'redo-button', 'try-again-button'].includes(testId) ||
        ['regenerate', 'retry', 'redo', 'try_again'].includes(val)
      ) {
        return item;
      }
    }

    const exactRetryRe =
      /^(try again|retry|regenerate|redo|regenerate draft|try again without changes|r[ée]essayer|reg[ée]n[ée]rer|refaire|recommencer|r[ée]essayer sans modification|erneut versuchen|volver a intentar|riprova)$/i;
    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      if (exactRetryRe.test(getItemLabel(item))) return item;
    }

    for (const item of menuItems) {
      if (isSubmenuTrigger(item)) continue;
      for (const icon of item.querySelectorAll('mat-icon')) {
        const name = getMatIconName(icon);
        if (name === 'refresh' || name === 'replay' || name === 'autorenew' || name === 'restart_alt') {
          return item;
        }
      }
    }

    const partialRetryRe = /^(try again|retry|regenerate|redo|r[ée]essayer|reg[ée]n[ée]rer)\b/i;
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
      'gem-menu-item[value="branch"]',
      '[role="menuitem"][value="branch"]'
    ].join(', ');

    if (controlledMenuId) {
      const menuEl = document.getElementById(controlledMenuId);
      const found = menuEl?.querySelector(selectors);
      if (found) return found;
    }

    if (modelResponse) {
      const localPopover = modelResponse.querySelector(
        '.cdk-overlay-popover, gem-menu[data-visible="true"]'
      );
      const found = localPopover?.querySelector(selectors);
      if (found) return found;
    }

    for (const container of document.querySelectorAll(
      'gem-menu[data-visible="true"], .cdk-overlay-popover, .cdk-overlay-container'
    )) {
      const found = container.querySelector(selectors);
      if (found) return found;
    }

    for (const item of document.querySelectorAll(
      'gem-menu[data-visible="true"] gem-menu-item, .cdk-overlay-popover [role="menuitem"], .cdk-overlay-container [role="menuitem"]'
    )) {
      if (
        item.querySelector(
          'mat-icon[fonticon="arrow_split"], mat-icon[data-mat-icon-name="arrow_split"]'
        )
      ) {
        return item;
      }
    }

    return null;
  }

  function findOpenSidebarButton() {
    const selectors = [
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
      if (btn && btn.offsetParent !== null) return btn;
    }
    const icon = document.querySelector(
      'mat-icon[fonticon="side_nav_expand"], mat-icon[fonticon="menu"]'
    );
    const btn = icon?.closest('button');
    return btn && btn.offsetParent !== null ? btn : null;
  }

  function findCloseSidebarButton() {
    const selectors = [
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

  function findConversationMenuItem({ testIdSelector, iconNames, labelRegex }) {
    const containers = document.querySelectorAll(
      '.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"], .cdk-overlay-popover [role="menu"], gem-menu[data-visible="true"]'
    );
    for (const container of containers) {
      if (!isMenuContainerOpen(container)) continue;
      const byTestId = container.querySelector(testIdSelector);
      if (byTestId) return byTestId;

      const items = container.querySelectorAll(
        '[role="menuitem"], button.mat-mdc-menu-item, gem-menu-item'
      );
      for (const item of items) {
        const iconName = getElementIconName(item);
        if (iconName && iconNames.includes(iconName)) return item;
        const label = `${item.textContent || ''} ${item.getAttribute('aria-label') || ''}`.trim();
        if (labelRegex.test(label)) return item;
      }
    }
    return null;
  }

  function findUnpinMenuItem({ assumeRowPinned = false } = {}) {
    const containers = document.querySelectorAll(
      '.cdk-overlay-container .mat-mdc-menu-panel, .cdk-overlay-container [role="menu"], .cdk-overlay-popover [role="menu"], gem-menu[data-visible="true"]'
    );
    const unpinIconNames = ['keep_off', 'pin_off', 'push_pin_off', 'unpin'];
    const unpinLabelRe =
      /\b(unpin|d[ée]s[ée]pingler|retirer l['’][ée]pingle|nicht mehr anpinnen|nicht mehr anheften|losl[öo]sen|desfijar|desanclar|rimuovi (?:dalle? )?(?:chat )?fissat[ei]|sblocca|desafixar|losmaken|odpinac|odpinać|открепить)\b|固定を解除|ピン留めを外す|ピン留めを解除|取消置顶|取消固定|고정 해제/i;
    const purePinLabelRe =
      /^(?:pin|épingler|epingler|anpinnen|anheften|fijar|anclar|fissa|fixar|vastmaken|przypnij|закрепить|固定|ピン留め|置顶|고정)$/i;

    for (const container of containers) {
      if (!isMenuContainerOpen(container)) continue;

      const byUnpinTestId = container.querySelector(
        '[data-test-id="unpin-button"], [data-test-id*="unpin" i]'
      );
      if (byUnpinTestId && !byUnpinTestId.disabled && byUnpinTestId.getAttribute('aria-disabled') !== 'true') {
        return byUnpinTestId;
      }

      const items = container.querySelectorAll(
        '[role="menuitem"], button.mat-mdc-menu-item, gem-menu-item'
      );
      for (const item of items) {
        if (item.disabled || item.getAttribute('aria-disabled') === 'true') continue;
        const iconName = getElementIconName(item);
        if (iconName && unpinIconNames.includes(iconName)) return item;
        const label = `${item.textContent || ''} ${item.getAttribute('aria-label') || ''}`
          .replace(/\s+/g, ' ')
          .trim();
        if (unpinLabelRe.test(label)) return item;
      }

      const byPinTestId = container.querySelector('[data-test-id="pin-button"]');
      if (
        byPinTestId &&
        !byPinTestId.disabled &&
        byPinTestId.getAttribute('aria-disabled') !== 'true'
      ) {
        const iconName = getElementIconName(byPinTestId);
        if (iconName && unpinIconNames.includes(iconName)) return byPinTestId;
        const label = (
          byPinTestId.querySelector?.('.label, .mat-mdc-menu-item-text')?.textContent ||
          byPinTestId.textContent ||
          byPinTestId.getAttribute('aria-label') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim();
        if (unpinLabelRe.test(label)) return byPinTestId;
        if (assumeRowPinned && (!label || !purePinLabelRe.test(label))) {
          return byPinTestId;
        }
      }
    }
    return null;
  }

  function findRenameMenuItem() {
    return findConversationMenuItem({
      testIdSelector: '[data-test-id="rename-button"], [data-test-id*="rename" i]',
      iconNames: ['edit', 'drive_file_rename_outline', 'edit_square'],
      labelRegex: /\b(rename|renommer|umbenennen|renombrar|rinomina|renomear|名前を変更)\b/i
    });
  }

  function findDeleteMenuItem() {
    return findConversationMenuItem({
      testIdSelector: '[data-test-id="delete-button"], [data-test-id*="delete" i]',
      iconNames: ['delete', 'delete_outline', 'delete_forever'],
      labelRegex: /\b(delete|supprimer|löschen|eliminar|elimina|excluir|削除)\b/i
    });
  }

  function findNativeRenameDialog(convItem) {
    const utils = globalRoot.GeminiCustomizerUtils;
    const dialogs = document.querySelectorAll(
      'mat-dialog-container, [role="dialog"], [aria-modal="true"], dialog[open], edit-title-dialog'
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
    findRenameMenuItem,
    findDeleteMenuItem,
    findUnpinMenuItem,
    findNativeRenameDialog,
    setNativeInputValue,
    findDialogConfirmButton,
    writeTextToClipboardFallback
  };
})();
