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
- **Detailed Modal & Auto-Refresh**: 5-hour rolling window, weekly limit, configurable interval & prompt-count triggers (with optional per-model prompt frequency overrides using weighted cumulative progress), and automatic reset refresh via a short-lived background tab (no security headers stripped).

### 3. Dynamic Model & Thinking Level Switcher (`Models` menu)
- **URL GET Parameter (`?model=...`)**: Pass `?model=pro_high`, `?model=flash`, `?model=auto` (or `?model=pro&thinking=high`) in any Gemini link or bookmark to automatically select the matching model and thinking level on load — the parameter is then cleanly stripped from the address bar.
- **Dynamic Discovery**: Reads live options directly from Gemini's `<bard-mode-switcher>` menu & thinking-level submenu (with multilingual level mapping like `low`/`Bas`, `medium`/`Moyen`, `high`/`Élevé`) so model renames continue working automatically.
- **Default Model on Launch**: Optionally configure a saved default model & thinking level in the `Models` tab (applied on launch and on every New Chat, with live `Scan`, `Apply to current tab`, and 1-click bookmark URL copy).
- **Quick Switcher Pills**: Optional toggleable floating bar pinned to the bottom-right of Gemini chats displaying up to 6 customizable model (+ thinking level) pills with live active-model highlighting and one-click switching.

### 4. Response Context Menu & Quick Fork (`Modules` menu)
- **Right-Click Menu on Responses**: Right-click on a Gemini AI response (`model-response`) to open a minimal custom menu with **Copy** (plus **Copy selection** when text is highlighted), **Retry**, and **Fork from this response**. Native browser menus are preserved on links, images, media, inputs, and via `Shift + Right-Click`.
- **Hide Response Action Icons**: Opt-in toggle to hide the row of small icons below Gemini's responses (`message-actions`) while keeping Copy, Retry, and Fork accessible via right-click.
- **Instant Post-Fork Rename Modal**: As soon as Gemini finishes creating the branch, a modal opens automatically (pre-filled with a cleaned title without repeated `Branche •` / `Branch •` prefixes) so you can rename the forked chat immediately.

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
- `utils.js` — Shared utilities (date/quota calculations, account detection, sidebar state, optimized rAF-coalesced DOM waiter, `Navigation API` SPA router helper, shared non-overlapping toast manager, debug logging).
- `settings.js` — Shared schema, neutral defaults, presets, color/opacity & contrast helpers.
- `customizer.js` — Applies `customizerSettings` to `document.documentElement` CSS variables & attributes at `document_start` with zero runtime `MutationObserver` overhead.
- `forker.js` — Right-click context menu on AI responses, fork completion watcher, post-fork rename modal, and Gemini sidebar rename automation.
- `folders.js` / `bookmarks-sync.js` — Collapsible sidebar folders per Google account (opaque SHA-256 hash), drag & drop filing & folder reordering, folder right-click menu & custom delete confirmation modal, folder picker popover, live title sync, sharded `chrome.storage.sync` persistence, and opt-in two-way *Other Bookmarks* (`Customizer for Gemini Sync`) sync for folders and settings.
- `model-switcher.js` — Dynamic model & thinking-level discovery, `?model=` URL parameter switching, and default model launcher.
- `styles.css` — Extension widget styles (Light/Dark theme-aware, zero `:has()` on `chat-app`) and CSS overrides for Gemini user bubbles and model response containers.
- `popup.html` / `popup.css` / `popup.js` — Multi-menu popup UI (`Bubbles`, `Quota`, `Models`, `Modules`).
- `content.js` / `extractor.js` / `background.js` — Usage quota extraction, MV3 `chrome.storage.session` coordination, alarms, atomic prompt counter, and sidebar/header widgets.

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
- `tests/utils.test.mjs` — multilingual quota reset date parsing, 5h/weekly elapsed percentages, account detection, and `debounce`.
- `tests/customizer.test.mjs` — `documentElement` attributes & CSS variables (`chatWidth`, `hideResponseActions` tied to `quickForkEnabled`, `hideFiledInRecents`, `bubbleStylingEnabled`).
- `tests/bookmarks-sync.test.mjs` — two-way bookmark sync (`push`/`pull`/`merge`), Base32 case-folding resilience, `about:blank#gem-cfg=` → `about:blank#customizer-for-gemini-configuration=` migration, real-time `bookmarks.onChanged` auto-pull, duplicate root consolidation, untouched-default protection, deletion safeguards, and `storage.onChanged` tracking.
