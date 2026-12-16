(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiTabInjector) return;

  const USAGE_URL_RE = /\/(?:u\/\d+\/)?usage(?:\/|\?|#|$)/i;
  const STYLESHEET_FILE = 'styles.css';
  const STYLESHEET_FILES = ['styles.css', 'gemini-overrides.css'];
  const MAIN_WORLD_SCRIPTS = ['src/content/periodic-guard.js'];
  const FULL_CONTENT_SCRIPTS = [
    'src/shared/utils.js',
    'src/shared/settings.js',
    'src/content/dom-adapter.js',
    'src/content/customizer.js',
    'src/content/forker-utils.js',
    'src/content/forker-menu.js',
    'src/content/forker.js',
    'src/content/model-matcher.js',
    'src/content/model-dom.js',
    'src/content/model-pills.js',
    'src/content/model-switcher.js',
    'src/shared/folders-common.js',
    'src/content/folders-store.js',
    'src/content/folders-dialogs.js',
    'src/content/folders-ui.js',
    'src/content/folders.js',
    'src/content/usage-modal.js',
    'src/content/usage-tracker.js'
  ];
  const MODEL_SWITCHER_SCRIPTS = [
    'src/shared/utils.js',
    'src/shared/settings.js',
    'src/content/dom-adapter.js',
    'src/content/model-matcher.js',
    'src/content/model-dom.js',
    'src/content/model-pills.js',
    'src/content/model-switcher.js'
  ];

  async function injectIntoTab(tabId, { files = FULL_CONTENT_SCRIPTS, includeMainWorld = true } = {}) {
    if (!chrome.scripting || !tabId) return false;
    try {
      const probe = await chrome.scripting.executeScript({
        target: { tabId },
        func: () =>
          Boolean(
            getComputedStyle(document.documentElement)
              .getPropertyValue('--gem-tracker-modal-bg')
              .trim()
          )
      });
      const hasCss = Boolean(probe?.[0]?.result);
      if (!hasCss) {
        await chrome.scripting.insertCSS({
          target: { tabId },
          files: STYLESHEET_FILES
        });
      }
      if (includeMainWorld && MAIN_WORLD_SCRIPTS.length > 0) {
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN',
            files: MAIN_WORLD_SCRIPTS
          });
        } catch (_) {}
      }
      if (Array.isArray(files) && files.length > 0) {
        await chrome.scripting.executeScript({
          target: { tabId },
          files
        });
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  globalRoot.GeminiTabInjector = {
    USAGE_URL_RE,
    STYLESHEET_FILE,
    STYLESHEET_FILES,
    MAIN_WORLD_SCRIPTS,
    FULL_CONTENT_SCRIPTS,
    MODEL_SWITCHER_SCRIPTS,
    injectIntoTab
  };
})();
