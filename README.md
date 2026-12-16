# Customizer for Gemini - WebExtension

An unofficial, modular WebExtension (Manifest V3) for customizing the Google Gemini web interface (`gemini.google.com`), including custom message bubble styling, response context menu, default model switcher, and real-time usage quota tracking.

---

## Purpose

- **Personalize Gemini's Interface**: Modular customization controls accessible directly from the extension popup menus.
- **Clear Visual Separation**: Customize background colors, opacity, subtle borders, and text contrast independently for your prompts and Gemini's responses.
- **Usage Quota Tracking**: Keep track of your 5-hour rolling window and weekly quota right inside Gemini's sidebar/header (toggleable as a module).
- **Multi-Account Support**: Automatically detects your active Google account from the URL (`/u/0/`, `/u/1/`, etc.).
- **Privacy-First**: 100% local (`chrome.storage.local` / `chrome.storage.session`), zero telemetry, zero external servers, and zero modification of security headers (CSP / `X-Frame-Options`).

---

## Key Features

### 1. Message Bubble, Chat Width & Response Styling (`Bubbles` menu)
- **Customizable Chat Width**: Narrow or widen Gemini's centered chat column (25%–100% slider + quick `40%` / `55%` / `70%` / `85%` / `100%` presets) with an optional toggle to resize the prompt input bar to match.
- **Independent Styling**: Configure **Chat Background**, **Your Message Bubble** (`user-query`), and **Gemini Response** (`model-response`) separately.
- **Color, Swatches & Opacity**: Full color picker, hex input, quick swatches, and 0–100% opacity slider for translucent tints or solid cards.
- **Subtle Borders & Auto-Contrast Text**: Optional matching border and `Auto` / `Default` / `Custom` text color modes (preserving code block syntax highlighting).
- **1-Click Presets & Live Preview**: Built-in presets (`Default`, `Royal Dark`, `Ocean`, `Emerald`, `Violet`, `Amber`) and a Dark/Light live preview inside the popup. Changes apply instantaneously to open Gemini tabs.

### 2. Usage Quota Tracker (`Quota` menu)
- **Sidebar & Collapsed Header Integration**: Progress bar with elapsed-time pacing needle when the sidebar is open, or a compact circular gauge when collapsed.
- **Detailed Modal & Auto-Refresh**: 5-hour rolling window, weekly limit, configurable interval & prompt-count triggers (with optional per-model prompt frequency overrides using weighted cumulative progress), and automatic reset refresh via a silent authenticated `fetch()` of Gemini's `/usage` page (zero background tabs opened, no security headers stripped).

### 3. Dynamic Model & Thinking Level Switcher (`Models` menu)
- **URL GET Parameter (`?model=...`)**: Pass `?model=pro_high`, `?model=flash`, `?model=auto` (or `?model=pro&thinking=high`) in any Gemini link or bookmark to automatically select the matching model and thinking level on load — the parameter is then cleanly stripped from the address bar.
- **Dynamic Discovery**: Reads live options directly from Gemini's `<bard-mode-switcher>` menu & thinking-level submenu (with multilingual level mapping like `low`/`Bas`, `medium`/`Moyen`, `high`/`Élevé`) so model renames continue working automatically.
- **Default Model on Launch**: Optionally configure a saved default model & thinking level in the `Models` tab (applied on launch and on every New Chat, with live `Scan`, `Apply to current tab`, and 1-click bookmark URL copy).
- **Quick Switcher Pills**: Optional toggleable model pills bar docked in the top-right header of Gemini chats displaying up to 6 customizable model (+ thinking level) pills with live active-model highlighting and one-click switching.

### 4. Response Context Menu & Quick Fork (`Modules` menu)
- **Right-Click Menu on Responses**: Right-click on a Gemini AI response (`model-response`) to open a minimal custom menu with **Copy** (plus **Copy selection** when text is highlighted), **Retry**, and **Fork from this response**. Native browser menus are preserved on links, images, media, inputs, and via `Shift + Right-Click`.
- **Hide Response Action Icons**: Opt-in toggle to hide the row of small icons below Gemini's responses (`message-actions`) while keeping Copy, Retry, and Fork accessible via right-click.
- **Instant Post-Fork Rename Modal**: As soon as Gemini finishes creating the branch, a modal opens automatically (pre-filled with `<Title> | FORK DD/MM HH:mm` after stripping repeated `Branche •` / `Branch •` prefixes, with a configurable **Nested fork title** mode to either chain timestamps as `<Title> | FORK DD/MM HH:mm → DD/MM HH:mm` or replace the prior timestamp) so you can accept or rename the forked chat immediately; dismissing the modal (clicking outside, clicking `×`, or pressing `Esc`) automatically applies the default fork title.

### 5. Conversation Folders, Sidebar Cleanup & Modular Controls (`Modules` menu)
- **Conversation Folders**: Create colored collapsible folders in Gemini's sidebar, drag & drop conversations (or use the hover folder picker), reorder folders via drag & drop, rename/delete folders and conversations via right-click context menus (with custom confirmation modals), jump directly to older chats without infinite-scrolling, optionally hide folder chats from *Conversations*, and Export/Import JSON backups. Includes an opt-in **Sync via Other Bookmarks** mode (`optional_permissions: ["bookmarks"]`) that mirrors folders, folder colors, and global extension settings under a `Customizer for Gemini Sync` folder in *Other Bookmarks* so **Brave Sync** and Chrome Sync keep everything synced across profiles and devices without cluttering your Bookmarks Bar.
- **Sidebar Cleanup**: Optional toggle to hide clutter from Gemini's left sidebar (Notebooks section, extra shortcuts/filter/Plus, Activity button, and IP address location footer) while keeping New Chat, Conversations, Account, and Settings intact.
- **Modular Toggles**: Toggle individual features (`Message Bubble Styling`, `Usage Quota Tracker`, `Default Model & URL Switcher`, `Response Context Menu`, `Conversation Folders`, `Sidebar Cleanup`) on or off at any time, or reset all customizations back to defaults.

---

## Installation (Developer Mode)

1. Open your browser's extensions page (e.g., `chrome://extensions`, `brave://extensions`, or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **"Load unpacked"**.
4. Select this directory (the root folder containing `manifest.json`).
5. Visit [gemini.google.com](https://gemini.google.com) or reload your tab.

---

## Architecture

- `manifest.json` — Manifest V3 configuration, popup, background service worker, and scoped content scripts (`document_start` for theming & initial URL capture, `document_end` for interactive modules, `exclude_matches` for `/usage*`).
- `background.js` — Lean MV3 service worker bootstrap importing `src/shared/*` and `src/background/*`.
- `src/shared/` — Cross-context utilities and schemas:
  - `utils.js` — Shared utilities (date/quota calculations, account detection, sidebar state, unified single-bus SPA navigation router, `escapeCssIdent`, New Chat control detector, `normalizeModelKey`, rAF-coalesced DOM waiter, shared non-overlapping toast manager).
  - `settings.js` — Shared schema, neutral defaults, presets, color/opacity & contrast helpers.
  - `folders-common.js` — Account key & email normalization, Gemini URL parsing/building, UTF-8 sync sizing, and JSON import merger.
  - `tab-injector.js` — Unified CSS probe & content script injector shared by the service worker and popup.
- `src/background/` — Service worker domain modules:
  - `storage-helpers.js` — MV3 `chrome.storage.session` lock/state helpers, settings readers, and tab resolution.
  - `quota-engine.js` — Usage quota extraction coordinator, alarms, weighted per-model prompt counter, and account-scoped refresh broadcasts.
  - `bookmarks-codec.js` / `bookmarks-tree.js` / `bookmarks-sync.js` — Base32/Base64URL settings codec, bookmark tree verification/reconciliation, and two-way *Other Bookmarks* (`Customizer for Gemini Sync`) sync orchestrator.
  - `dev-quota-lab.js` — Local-dev dry-run quota simulator and request stats logger.
- `src/content/` — Scoped content scripts for `gemini.google.com`:
  - `periodic-guard.js` — `MAIN`-world guard suppressing Gemini's Periodic Table easter egg audio/long-press.
  - `customizer.js` — Applies `customizerSettings` to `document.documentElement` CSS variables & attributes at `document_start`.
  - `usage-modal.js` / `usage-tracker.js` / `extractor.js` — Quota details modal, sidebar & collapsed header quota widgets, account-scoped refresh listeners, and `/usage` DOM extractor.
  - `model-matcher.js` / `model-dom.js` / `model-pills.js` / `model-switcher.js` — Pure model/thinking-level scoring engine, `<bard-mode-switcher>` DOM discovery & Periodic Table guard, event-driven Quick Switcher Pills, and `?model=` / default-model orchestration.
  - `forker-utils.js` / `forker-menu.js` / `forker.js` — Response & conversation context menus, Copy/Retry/Fork actions, post-fork rename modal, and Gemini sidebar rename automation.
  - `folders-store.js` / `folders-dialogs.js` / `folders-ui.js` / `folders.js` — Per-account sharded `chrome.storage.sync` folder store, picker/modal/context-menu dialogs, incremental-DOM sidebar section (preserving focus on expand/collapse), drag & drop filing/reordering, and recents sync.
- `src/popup/` — Modular popup UI (`popup-state.js`, `popup-appearance.js`, `popup-quota.js`, `popup-models.js`, `popup-modules.js`, `popup.js`) paired with `popup.html` and `popup.css`.
- `styles.css` — Extension widget styles (Light/Dark theme-aware, zero `:has()` on `chat-app`) and CSS overrides for Gemini user bubbles and model response containers.

---

## Testing

Zero-dependency unit tests built with Node.js's native test runner (`node:test`, Node 18+):

```bash
node --test tests/*.test.mjs
# or
npm test
```

Test suites live under `tests/` and cover:
- `tests/settings.test.mjs` — schema merging, `chatWidth` clamping (25%–100%), presets (including `Royal Dark`), hex/opacity & auto-contrast helpers.
- `tests/folders-common.test.mjs` — account key & email normalization, Gemini URL parsing/building, UTF-8 sync sizing, and storage wrappers.
- `tests/folders-store.test.mjs` — folder CRUD, cross-folder conversation moves, drag-and-drop reordering, 8 KB sync limit guard, legacy account migration, and multi-account isolation.
- `tests/utils.test.mjs` — multilingual quota reset date parsing, 5h/weekly elapsed percentages, account detection, `escapeCssIdent`, and `debounce`.
- `tests/customizer.test.mjs` — `documentElement` attributes & CSS variables (`chatWidth`, `hideResponseActions` tied to `quickForkEnabled`, `hideFiledInRecents`, `hideDisclaimerEnabled`, `bubbleStylingEnabled`).
- `tests/bookmarks-sync.test.mjs` — two-way bookmark sync (`push`/`pull`/`merge`), Base32 case-folding resilience, duplicate Settings bookmark tie-breaking, legacy prefix migration, real-time `bookmarks.onChanged` auto-pull, duplicate root consolidation, untouched-default protection, deletion safeguards, and `storage.onChanged` tracking.
- `tests/quota-flow.test.mjs` — weighted per-model prompt counter, per-account prompt progress isolation, cooldowns, reset/interval alarms, silent fetch error recovery, `USAGE_DATA_SAVED` handling, and account-scoped broadcasts.
- `tests/model-matcher.test.mjs` — model & thinking-level scoring, multilingual `splitModelAndLevelQuery`, and Quick Pill matching.
- `tests/model-dom.test.mjs` — click-first thinking submenu opening, spec-compliant hover fallback, and full menu/submenu/popover/focus cleanup.
- `tests/model-switcher-flow.test.mjs` — `?model=` URL stripping, New Chat default-model & typed-input guards, and top-bar vs floating Quick Switcher Pills docking.
- `tests/extractor.test.mjs` — multilingual `/usage` percentage & reset-time DOM extraction.
- `tests/forker-utils.test.mjs` — conversation ID parsing (`/app`, `/u/X/app`, `/gem/...`) and branch title prefix stripping.
- `tests/integrity.test.mjs` — `manifest.json`/`background.js`/`tab-injector.js`/`popup.html` asset & order parity, 4-stack boot/teardown smoke tests, `periodic-guard.js` audio mute window, and `tab-injector.js` CSS deduplication.
