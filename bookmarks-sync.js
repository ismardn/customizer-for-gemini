(() => {
  'use strict';

  const ROOT_FOLDER_TITLE = '•';
  const LEGACY_ROOT_TITLES = ['Customizer for Gemini'];
  const SETTINGS_BOOKMARK_TITLE = 'Customizer for Gemini — Settings';
  const SETTINGS_URL_PREFIX = 'https://gemini.google.com/#gem-cfg=';
  const MAX_SETTINGS_URL_LENGTH = 48000;

  const STORAGE_KEY = 'customizerSettings';
  const ROOT_ID_KEY = 'gem_bookmarks_root_id';
  const SETTINGS_UPDATED_AT_KEY = 'gem_settings_updated_at';

  const META_PREFIX = 'gem_f_meta_u';
  const ITEM_PREFIX = 'gem_f_item_';
  const FOLDER_COLORS = [
    '#3b82f6',
    '#10b981',
    '#8b5cf6',
    '#f59e0b',
    '#ef4444',
    '#ec4899',
    '#06b6d4',
    '#94a3b8'
  ];

  let syncQueue = Promise.resolve();
  let ignoreBookmarkEventsUntil = 0;
  let ignoreStorageEventsUntil = 0;
  let ignoreLocalSettingsEventsUntil = 0;
  let pushDebounceTimer = null;
  let pullDebounceTimer = null;
  let bookmarkListenersAttached = false;

  function getSettingsLib() {
    return globalThis.GeminiCustomizerSettings || null;
  }

  function getFolderStorage() {
    return chrome.storage && chrome.storage.sync ? chrome.storage.sync : chrome.storage.local;
  }

  function storageGet(area, keys) {
    return new Promise((resolve) => {
      area.get(keys, (res) => {
        if (chrome.runtime.lastError || !res) {
          resolve({});
          return;
        }
        resolve(res);
      });
    });
  }

  function storageSet(area, payload) {
    return new Promise((resolve) => {
      area.set(payload, () => {
        resolve(!chrome.runtime.lastError);
      });
    });
  }

  function storageRemove(area, keys) {
    return new Promise((resolve) => {
      if (!keys || keys.length === 0) {
        resolve(true);
        return;
      }
      area.remove(keys, () => {
        resolve(!chrome.runtime.lastError);
      });
    });
  }

  async function isBookmarksSyncEnabledAndGranted() {
    if (!chrome.bookmarks) return false;
    const local = await storageGet(chrome.storage.local, [STORAGE_KEY]);
    const cfg = local[STORAGE_KEY];
    const enabled = Boolean(cfg?.folders?.bookmarksSyncEnabled);
    if (!enabled) return false;

    if (chrome.permissions && chrome.permissions.contains) {
      return new Promise((resolve) => {
        chrome.permissions.contains({ permissions: ['bookmarks'] }, (granted) => {
          resolve(Boolean(!chrome.runtime.lastError && granted));
        });
      });
    }
    return true;
  }

  function normalizeName(str) {
    return String(str || '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function sanitizeTitle(raw, maxLen = 90) {
    return String(raw || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen);
  }

  function isValidHexColor(val) {
    return typeof val === 'string' && /^#[0-9a-f]{6}$/i.test(val);
  }

  function pickDeterministicColor(name, idx = 0) {
    let hash = idx;
    const norm = normalizeName(name);
    for (let i = 0; i < norm.length; i++) {
      hash = (hash * 31 + norm.charCodeAt(i)) >>> 0;
    }
    return FOLDER_COLORS[hash % FOLDER_COLORS.length];
  }

  function generateFolderId() {
    return `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function parseGeminiConversationUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    if (rawUrl.startsWith(SETTINGS_URL_PREFIX)) return null;
    try {
      const u = new URL(rawUrl);
      if (u.hostname !== 'gemini.google.com') return null;
      const cleanPath = u.pathname.replace(/^\/u\/\d+/, '');
      const appMatch = cleanPath.match(/^\/app\/([a-zA-Z0-9_-]+)/);
      if (appMatch) {
        return { id: appMatch[1], path: `/app/${appMatch[1]}` };
      }
      const gemMatch = cleanPath.match(/^\/gem\/([^/]+)\/([a-zA-Z0-9_-]+)/);
      if (gemMatch) {
        return { id: gemMatch[2], path: `/gem/${gemMatch[1]}/${gemMatch[2]}` };
      }
    } catch (_) {}
    return null;
  }

  function buildGeminiBookmarkUrl(acc, path) {
    const cleanPath = typeof path === 'string' && path.startsWith('/') ? path : `/app/${path}`;
    return `https://gemini.google.com/u/${acc}${cleanPath}`;
  }

  // --- Settings Serialization (Base64URL UTF-8 inside a single technical bookmark) ---
  function stableStringify(value) {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map((v) => stableStringify(v)).join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    const parts = [];
    for (const k of keys) {
      if (value[k] === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${stableStringify(value[k])}`);
    }
    return `{${parts.join(',')}}`;
  }

  function stripDeviceLocalFields(rawSettings) {
    const settingsLib = getSettingsLib();
    const normalized =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(rawSettings)
        : rawSettings && typeof rawSettings === 'object'
          ? JSON.parse(JSON.stringify(rawSettings))
          : null;
    if (!normalized || typeof normalized !== 'object') return null;
    if (normalized.folders && typeof normalized.folders === 'object') {
      delete normalized.folders.bookmarksSyncEnabled;
    }
    return normalized;
  }

  function buildSettingsSignature(rawSettings) {
    const stripped = stripDeviceLocalFields(rawSettings);
    return stripped ? stableStringify(stripped) : '';
  }

  function extractFolderColors(accounts) {
    const colors = {};
    const sortedAccs = Object.keys(accounts || {}).sort();
    for (const acc of sortedAccs) {
      if (!/^\d+$/.test(acc)) continue;
      const map = {};
      for (const f of accounts[acc]?.folders || []) {
        const key = normalizeName(f.name);
        if (key && isValidHexColor(f.color)) {
          map[key] = f.color.toLowerCase();
        }
      }
      if (Object.keys(map).length > 0) {
        colors[acc] = map;
      }
    }
    return colors;
  }

  function encodeBase64Url(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function decodeBase64Url(b64url) {
    const base64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (base64.length % 4)) % 4;
    const padded = base64 + '='.repeat(padLen);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }

  function encodeConfigBookmarkUrl({ settings, folderColors, updatedAt }) {
    const stripped = stripDeviceLocalFields(settings);
    const payload = {
      v: 1,
      t: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.floor(updatedAt) : Date.now(),
      s: stripped,
      c: folderColors && typeof folderColors === 'object' ? folderColors : {}
    };
    const encoded = encodeBase64Url(JSON.stringify(payload));
    const url = `${SETTINGS_URL_PREFIX}${encoded}`;
    if (url.length > MAX_SETTINGS_URL_LENGTH) {
      return null;
    }
    return url;
  }

  function decodeConfigBookmarkUrl(rawUrl) {
    if (
      !rawUrl ||
      typeof rawUrl !== 'string' ||
      !rawUrl.startsWith(SETTINGS_URL_PREFIX) ||
      rawUrl.length > MAX_SETTINGS_URL_LENGTH
    ) {
      return null;
    }
    try {
      const encoded = rawUrl.slice(SETTINGS_URL_PREFIX.length);
      if (!encoded) return null;
      const json = decodeBase64Url(encoded);
      const parsed = JSON.parse(json);
      if (!parsed || typeof parsed !== 'object') return null;

      const updatedAt =
        typeof parsed.t === 'number' && Number.isFinite(parsed.t) && parsed.t > 0 ? parsed.t : 0;
      const settings =
        parsed.s && typeof parsed.s === 'object' ? stripDeviceLocalFields(parsed.s) : null;
      const folderColors = {};
      if (parsed.c && typeof parsed.c === 'object') {
        for (const [acc, map] of Object.entries(parsed.c)) {
          if (!/^\d+$/.test(acc) || !map || typeof map !== 'object') continue;
          const cleanMap = {};
          for (const [k, hex] of Object.entries(map)) {
            if (typeof k === 'string' && isValidHexColor(hex)) {
              cleanMap[normalizeName(k)] = hex.toLowerCase();
            }
          }
          if (Object.keys(cleanMap).length > 0) {
            folderColors[acc] = cleanMap;
          }
        }
      }
      return { updatedAt, settings, folderColors };
    } catch (_) {
      return null;
    }
  }

  async function broadcastSettingsToGeminiTabs(settings) {
    if (!chrome.tabs || !chrome.tabs.query) return;
    try {
      const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
      for (const tab of tabs || []) {
        if (!tab.id) continue;
        chrome.tabs
          .sendMessage(tab.id, {
            action: 'APPLY_CUSTOMIZER_SETTINGS',
            settings
          })
          .catch(() => {});
      }
    } catch (_) {}
  }

  async function savePulledSettingsToLocal(remoteSettings, updatedAt) {
    if (!remoteSettings || typeof remoteSettings !== 'object') return false;
    const settingsLib = getSettingsLib();
    const merged =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(remoteSettings)
        : JSON.parse(JSON.stringify(remoteSettings));

    if (!merged.folders || typeof merged.folders !== 'object') {
      merged.folders = { hideFiledInRecents: false, bookmarksSyncEnabled: true };
    } else {
      merged.folders.bookmarksSyncEnabled = true;
    }
    if (settingsLib && settingsLib.version) {
      merged.schemaVersion = settingsLib.version;
    }

    ignoreLocalSettingsEventsUntil = Date.now() + 2500;
    await storageSet(chrome.storage.local, {
      [STORAGE_KEY]: merged,
      [SETTINGS_UPDATED_AT_KEY]: updatedAt > 0 ? updatedAt : Date.now()
    });
    ignoreLocalSettingsEventsUntil = Date.now() + 1400;
    await broadcastSettingsToGeminiTabs(merged);
    return true;
  }

  // --- Storage Snapshot Helpers ---
  async function readFoldersFromStorage() {
    const all = await storageGet(getFolderStorage(), null);
    const accounts = {}; // acc -> { folders: [{ id, acc, name, color, collapsed, items }] }

    const metaKeys = Object.keys(all).filter((k) => k.startsWith(META_PREFIX));
    for (const mk of metaKeys) {
      const acc = mk.slice(META_PREFIX.length);
      if (!/^\d+$/.test(acc)) continue;
      const order = Array.isArray(all[mk]?.order) ? all[mk].order : [];
      const folders = [];
      for (const fid of order) {
        const raw = all[`${ITEM_PREFIX}${fid}`];
        if (!raw || typeof raw !== 'object' || !raw.name) continue;
        folders.push({
          id: fid,
          acc,
          name: sanitizeTitle(raw.name, 60) || 'Folder',
          color: isValidHexColor(raw.color)
            ? raw.color.toLowerCase()
            : pickDeterministicColor(raw.name, folders.length),
          collapsed: Boolean(raw.collapsed),
          items: Array.isArray(raw.items)
            ? raw.items
                .filter((it) => it && typeof it.id === 'string')
                .map((it) => ({
                  id: it.id,
                  title: sanitizeTitle(it.title, 90) || 'Untitled chat',
                  path:
                    typeof it.path === 'string' && it.path.startsWith('/')
                      ? it.path
                      : `/app/${it.id}`
                }))
            : []
        });
      }
      accounts[acc] = { folders };
    }

    return { accounts, rawAll: all };
  }

  function buildNormalizedSignature(accounts) {
    const sortedAccs = Object.keys(accounts).sort();
    const compact = {};
    for (const acc of sortedAccs) {
      compact[acc] = (accounts[acc]?.folders || []).map((f) => ({
        n: f.name,
        c: isValidHexColor(f.color) ? f.color.toLowerCase() : '',
        i: (f.items || []).map((it) => `${it.id}|${it.title}|${it.path}`)
      }));
    }
    return JSON.stringify(compact);
  }

  async function writeAccountsToStorage(accounts, prevRawAll = null) {
    const area = getFolderStorage();
    const existingAll = prevRawAll || (await storageGet(area, null));

    const payload = {};
    const validItemKeys = new Set();
    const validMetaKeys = new Set();

    for (const [acc, data] of Object.entries(accounts)) {
      if (!/^\d+$/.test(acc)) continue;
      const folders = data?.folders || [];
      const metaKey = `${META_PREFIX}${acc}`;
      validMetaKeys.add(metaKey);
      payload[metaKey] = {
        v: 1,
        order: folders.map((f) => f.id)
      };

      for (const f of folders) {
        const itemKey = `${ITEM_PREFIX}${f.id}`;
        validItemKeys.add(itemKey);
        payload[itemKey] = {
          id: f.id,
          acc,
          name: sanitizeTitle(f.name, 60) || 'Folder',
          color: f.color,
          collapsed: Boolean(f.collapsed),
          items: (f.items || []).map((it) => ({
            id: it.id,
            title: sanitizeTitle(it.title, 90) || 'Untitled chat',
            path: it.path
          }))
        };
      }
    }

    const keysToRemove = Object.keys(existingAll).filter(
      (k) =>
        (k.startsWith(ITEM_PREFIX) && !validItemKeys.has(k)) ||
        (k.startsWith(META_PREFIX) && !validMetaKeys.has(k))
    );

    ignoreStorageEventsUntil = Date.now() + 2200;
    if (Object.keys(payload).length > 0) {
      await storageSet(area, payload);
    }
    if (keysToRemove.length > 0) {
      await storageRemove(area, keysToRemove);
    }
    ignoreStorageEventsUntil = Date.now() + 1200;
  }

  // --- Bookmarks Tree Helpers (Collision-Safe "•" Folder on Bookmarks Bar) ---
  async function getPreferredRootParentId() {
    const tree = await chrome.bookmarks.getTree();
    const rootChildren = tree?.[0]?.children || [];
    // Prefer the main Bookmarks Bar ('1' / folderType 'bookmarks-bar' / index 0)
    const bookmarksBar =
      rootChildren.find((c) => c.id === '1') ||
      rootChildren.find((c) => c.folderType === 'bookmarks-bar') ||
      rootChildren[0];
    return bookmarksBar ? bookmarksBar.id : '1';
  }

  async function isVerifiedExtensionRoot(folderNode, savedRootId) {
    if (!folderNode || folderNode.url) return false;
    if (LEGACY_ROOT_TITLES.includes(folderNode.title)) return true;
    if (folderNode.title !== ROOT_FOLDER_TITLE) return false;

    let subtree;
    try {
      const res = await chrome.bookmarks.getSubTree(folderNode.id);
      subtree = res?.[0];
    } catch (_) {
      return false;
    }
    const children = subtree?.children || [];
    if (children.length === 0) {
      // Only trust an empty "•" folder if it matches the ID we created
      return Boolean(savedRootId && folderNode.id === savedRootId);
    }

    // Check for our Settings marker bookmark
    const hasConfigBookmark = children.some(
      (c) => typeof c.url === 'string' && c.url.startsWith(SETTINGS_URL_PREFIX)
    );
    if (hasConfigBookmark) return true;

    // Check for our account subfolders (u0, u1, ...) with no non-Gemini bookmarks inside
    const accSubfolders = children.filter((c) => !c.url && /^u\d+$/i.test((c.title || '').trim()));
    if (accSubfolders.length > 0) {
      const nonExtensionDirectLinks = children.some(
        (c) => c.url && !c.url.startsWith(SETTINGS_URL_PREFIX) && !parseGeminiConversationUrl(c.url)
      );
      if (!nonExtensionDirectLinks) return true;
    }

    return false;
  }

  async function findSyncRootFolders() {
    if (!chrome.bookmarks) return [];
    const localMeta = await storageGet(chrome.storage.local, [ROOT_ID_KEY]);
    const savedRootId = typeof localMeta[ROOT_ID_KEY] === 'string' ? localMeta[ROOT_ID_KEY] : null;

    const candidatesById = new Map();
    const titlesToSearch = [ROOT_FOLDER_TITLE, ...LEGACY_ROOT_TITLES];
    for (const title of titlesToSearch) {
      try {
        const results = await chrome.bookmarks.search({ title });
        for (const n of results || []) {
          if (!n.url && n.title === title) {
            candidatesById.set(n.id, n);
          }
        }
      } catch (_) {}
    }

    // Also inspect savedRootId directly in case the user renamed or moved it
    if (savedRootId && !candidatesById.has(savedRootId)) {
      try {
        const nodes = await chrome.bookmarks.get(savedRootId);
        if (nodes?.[0] && !nodes[0].url && nodes[0].title === ROOT_FOLDER_TITLE) {
          candidatesById.set(nodes[0].id, nodes[0]);
        }
      } catch (_) {}
    }

    const verified = [];
    for (const candidate of candidatesById.values()) {
      if (await isVerifiedExtensionRoot(candidate, savedRootId)) {
        verified.push(candidate);
      }
    }

    // Prefer already-migrated "•" folders first, then savedRootId
    verified.sort((a, b) => {
      const aScore = (a.title === ROOT_FOLDER_TITLE ? 2 : 0) + (a.id === savedRootId ? 1 : 0);
      const bScore = (b.title === ROOT_FOLDER_TITLE ? 2 : 0) + (b.id === savedRootId ? 1 : 0);
      return bScore - aScore;
    });

    return verified;
  }

  async function findOrCreatePrimaryRoot(createIfMissing = false) {
    const roots = await findSyncRootFolders();
    if (roots.length > 0) {
      let primary = roots[0];
      const duplicates = roots.slice(1);

      // Seamlessly migrate legacy "Customizer for Gemini" folder -> "•" on the Bookmarks Bar
      if (LEGACY_ROOT_TITLES.includes(primary.title)) {
        ignoreBookmarkEventsUntil = Date.now() + 2500;
        try {
          const barId = await getPreferredRootParentId();
          if (primary.parentId !== barId) {
            primary = await chrome.bookmarks.move(primary.id, { parentId: barId });
          }
          primary = await chrome.bookmarks.update(primary.id, { title: ROOT_FOLDER_TITLE });
        } catch (_) {}
      }

      await storageSet(chrome.storage.local, { [ROOT_ID_KEY]: primary.id });
      return { primary, duplicates };
    }

    if (!createIfMissing) {
      return { primary: null, duplicates: [] };
    }

    const parentId = await getPreferredRootParentId();
    ignoreBookmarkEventsUntil = Date.now() + 2500;
    const created = await chrome.bookmarks.create({
      parentId,
      title: ROOT_FOLDER_TITLE
    });
    await storageSet(chrome.storage.local, { [ROOT_ID_KEY]: created.id });
    return { primary: created, duplicates: [] };
  }

  async function readFromBookmarks(existingStorageAccounts = {}) {
    const { primary, duplicates } = await findOrCreatePrimaryRoot(false);
    if (!primary) {
      return { found: false, accounts: {}, remoteConfig: null };
    }

    const allRoots = [primary, ...duplicates];
    const accounts = {}; // acc -> { folders: [] }
    let newestConfig = null;

    // Pass 1: extract newest remote Settings + folderColors payload across roots
    const subtrees = [];
    for (const rootNode of allRoots) {
      let subtree;
      try {
        const res = await chrome.bookmarks.getSubTree(rootNode.id);
        subtree = res?.[0];
      } catch (_) {
        continue;
      }
      if (!subtree || !Array.isArray(subtree.children)) continue;
      subtrees.push(subtree);

      for (const child of subtree.children) {
        if (child.url && child.url.startsWith(SETTINGS_URL_PREFIX)) {
          const decoded = decodeConfigBookmarkUrl(child.url);
          if (decoded && (!newestConfig || decoded.updatedAt >= newestConfig.updatedAt)) {
            newestConfig = decoded;
          }
        }
      }
    }

    const remoteColors = newestConfig?.folderColors || {};

    // Pass 2: extract folders & chats per account, applying remote colors when available
    for (const subtree of subtrees) {
      for (const accNode of subtree.children) {
        if (accNode.url) continue;
        const accMatch = String(accNode.title || '').trim().match(/^u(\d+)$/i);
        if (!accMatch) continue;
        const acc = accMatch[1];

        if (!accounts[acc]) {
          accounts[acc] = { folders: [] };
        }

        const existingFolders = existingStorageAccounts[acc]?.folders || [];
        const existingByName = new Map();
        for (const ef of existingFolders) {
          existingByName.set(normalizeName(ef.name), ef);
        }

        const folderNodes = (accNode.children || []).filter((n) => !n.url);
        for (const fNode of folderNodes) {
          const folderName = sanitizeTitle(fNode.title, 60) || 'Folder';
          const normKey = normalizeName(folderName);

          let targetFolder = accounts[acc].folders.find((f) => normalizeName(f.name) === normKey);
          if (!targetFolder) {
            const matchedExisting = existingByName.get(normKey);
            const remoteColor = remoteColors[acc]?.[normKey];
            const color = isValidHexColor(remoteColor)
              ? remoteColor
              : matchedExisting && isValidHexColor(matchedExisting.color)
                ? matchedExisting.color
                : pickDeterministicColor(folderName, accounts[acc].folders.length);

            targetFolder = {
              id: matchedExisting ? matchedExisting.id : generateFolderId(),
              acc,
              name: folderName,
              color,
              collapsed: matchedExisting ? matchedExisting.collapsed : false,
              items: []
            };
            accounts[acc].folders.push(targetFolder);
          }

          const seenIds = new Set(targetFolder.items.map((it) => it.id));
          for (const chatNode of fNode.children || []) {
            if (!chatNode.url) continue;
            const parsed = parseGeminiConversationUrl(chatNode.url);
            if (!parsed || seenIds.has(parsed.id)) continue;
            seenIds.add(parsed.id);
            targetFolder.items.push({
              id: parsed.id,
              title: sanitizeTitle(chatNode.title, 90) || 'Untitled chat',
              path: parsed.path
            });
          }
        }
      }
    }

    return { found: true, accounts, remoteConfig: newestConfig };
  }

  function mergeAccountsData(storageAccounts, bookmarkAccounts) {
    const merged = {};
    const allAccs = new Set([
      ...Object.keys(storageAccounts || {}),
      ...Object.keys(bookmarkAccounts || {})
    ]);

    for (const acc of allAccs) {
      const sFolders = storageAccounts?.[acc]?.folders || [];
      const bFolders = bookmarkAccounts?.[acc]?.folders || [];

      const mergedFolders = [];
      const byNormName = new Map();

      for (const sf of sFolders) {
        const clone = {
          ...sf,
          items: sf.items.map((it) => ({ ...it }))
        };
        mergedFolders.push(clone);
        byNormName.set(normalizeName(clone.name), clone);
      }

      for (const bf of bFolders) {
        const key = normalizeName(bf.name);
        const existing = byNormName.get(key);
        if (!existing) {
          const clone = {
            ...bf,
            items: bf.items.map((it) => ({ ...it }))
          };
          mergedFolders.push(clone);
          byNormName.set(key, clone);
        } else {
          const seenIds = new Set(existing.items.map((it) => it.id));
          for (const bit of bf.items) {
            if (!seenIds.has(bit.id)) {
              seenIds.add(bit.id);
              existing.items.push({ ...bit });
            }
          }
        }
      }

      merged[acc] = { folders: mergedFolders };
    }

    return merged;
  }

  async function reconcileBookmarks(accounts, settingsToSave, updatedAt) {
    const { primary, duplicates } = await findOrCreatePrimaryRoot(true);
    if (!primary) return false;

    ignoreBookmarkEventsUntil = Date.now() + 3000;
    try {
      // Remove duplicate sync root folders if Brave Sync created any
      for (const dup of duplicates) {
        try {
          await chrome.bookmarks.removeTree(dup.id);
        } catch (_) {}
      }

      const rootSubtree = (await chrome.bookmarks.getSubTree(primary.id))?.[0];
      const rootChildren = rootSubtree?.children || [];
      const existingAccNodes = rootChildren.filter((n) => !n.url);
      const existingConfigNodes = rootChildren.filter(
        (n) => typeof n.url === 'string' && n.url.startsWith(SETTINGS_URL_PREFIX)
      );

      // Index existing account folders by account index
      const accNodeByIndex = new Map();
      for (const node of existingAccNodes) {
        const m = String(node.title || '').trim().match(/^u(\d+)$/i);
        if (m && !accNodeByIndex.has(m[1])) {
          accNodeByIndex.set(m[1], node);
        } else {
          try {
            await chrome.bookmarks.removeTree(node.id);
          } catch (_) {}
        }
      }

      const targetAccs = Object.keys(accounts).filter((a) => /^\d+$/.test(a));
      const targetAccSet = new Set(targetAccs);

      // Remove obsolete account folders no longer in storage
      for (const [acc, node] of accNodeByIndex.entries()) {
        if (!targetAccSet.has(acc) || (accounts[acc]?.folders || []).length === 0) {
          try {
            await chrome.bookmarks.removeTree(node.id);
            accNodeByIndex.delete(acc);
          } catch (_) {}
        }
      }

      for (const acc of targetAccs) {
        const targetFolders = accounts[acc]?.folders || [];
        if (targetFolders.length === 0) continue;

        let accNode = accNodeByIndex.get(acc);
        if (!accNode) {
          accNode = await chrome.bookmarks.create({
            parentId: primary.id,
            title: `u${acc}`
          });
          accNode.children = [];
        }

        const existingFolderNodes = (accNode.children || []).filter((n) => !n.url);
        const liveFolderOrderIds = existingFolderNodes.map((n) => n.id);
        const usedFolderNodeIds = new Set();

        for (let fIdx = 0; fIdx < targetFolders.length; fIdx++) {
          const folder = targetFolders[fIdx];
          const targetNorm = normalizeName(folder.name);

          let fNode = existingFolderNodes.find(
            (n) => !usedFolderNodeIds.has(n.id) && normalizeName(n.title) === targetNorm
          );

          if (!fNode) {
            fNode = await chrome.bookmarks.create({
              parentId: accNode.id,
              index: fIdx,
              title: folder.name
            });
            fNode.children = [];
            liveFolderOrderIds.splice(fIdx, 0, fNode.id);
          } else {
            if (fNode.title !== folder.name) {
              await chrome.bookmarks.update(fNode.id, { title: folder.name });
            }
            const curLiveIdx = liveFolderOrderIds.indexOf(fNode.id);
            if (curLiveIdx !== fIdx) {
              try {
                await chrome.bookmarks.move(fNode.id, { parentId: accNode.id, index: fIdx });
                if (curLiveIdx !== -1) liveFolderOrderIds.splice(curLiveIdx, 1);
                liveFolderOrderIds.splice(fIdx, 0, fNode.id);
              } catch (_) {}
            }
          }
          usedFolderNodeIds.add(fNode.id);

          // Reconcile chat bookmarks inside this folder
          const existingChatNodes = (fNode.children || []).filter((n) => Boolean(n.url));
          const existingByConvId = new Map();
          const strayChatNodes = [];

          for (const cn of existingChatNodes) {
            const parsed = parseGeminiConversationUrl(cn.url);
            if (parsed && !existingByConvId.has(parsed.id)) {
              existingByConvId.set(parsed.id, cn);
            } else {
              strayChatNodes.push(cn);
            }
          }

          const targetConvIds = new Set(folder.items.map((it) => it.id));

          for (const cn of strayChatNodes) {
            try {
              await chrome.bookmarks.remove(cn.id);
            } catch (_) {}
          }
          for (const [cid, cn] of existingByConvId.entries()) {
            if (!targetConvIds.has(cid)) {
              try {
                await chrome.bookmarks.remove(cn.id);
                existingByConvId.delete(cid);
              } catch (_) {}
            }
          }

          for (let cIdx = 0; cIdx < folder.items.length; cIdx++) {
            const item = folder.items[cIdx];
            const desiredUrl = buildGeminiBookmarkUrl(acc, item.path);
            const desiredTitle = item.title || 'Untitled chat';
            const existingNode = existingByConvId.get(item.id);

            if (!existingNode) {
              await chrome.bookmarks.create({
                parentId: fNode.id,
                index: cIdx,
                title: desiredTitle,
                url: desiredUrl
              });
            } else {
              if (existingNode.title !== desiredTitle || existingNode.url !== desiredUrl) {
                await chrome.bookmarks.update(existingNode.id, {
                  title: desiredTitle,
                  url: desiredUrl
                });
              }
              if (existingNode.index !== cIdx) {
                try {
                  await chrome.bookmarks.move(existingNode.id, { parentId: fNode.id, index: cIdx });
                } catch (_) {}
              }
            }
          }
        }

        for (const oldNode of existingFolderNodes) {
          if (!usedFolderNodeIds.has(oldNode.id)) {
            try {
              await chrome.bookmarks.removeTree(oldNode.id);
            } catch (_) {}
          }
        }
      }

      // Reconcile the single "Settings" bookmark (stores global settings + folder colors)
      if (settingsToSave) {
        const folderColors = extractFolderColors(accounts);
        const primaryConfigNode = existingConfigNodes[0] || null;

        // Clean up any duplicate Settings bookmarks from sync conflicts
        for (const dupCfg of existingConfigNodes.slice(1)) {
          try {
            await chrome.bookmarks.remove(dupCfg.id);
          } catch (_) {}
        }

        const existingDecoded = primaryConfigNode
          ? decodeConfigBookmarkUrl(primaryConfigNode.url)
          : null;
        const desiredSettingsSig = buildSettingsSignature(settingsToSave);
        const existingSettingsSig = existingDecoded?.settings
          ? buildSettingsSignature(existingDecoded.settings)
          : '';
        const desiredColorsSig = stableStringify(folderColors);
        const existingColorsSig = stableStringify(existingDecoded?.folderColors || {});

        const contentChanged =
          !primaryConfigNode ||
          desiredSettingsSig !== existingSettingsSig ||
          desiredColorsSig !== existingColorsSig;

        let activeConfigNode = primaryConfigNode;
        if (contentChanged) {
          const desiredUrl = encodeConfigBookmarkUrl({
            settings: settingsToSave,
            folderColors,
            updatedAt: updatedAt || Date.now()
          });
          if (desiredUrl) {
            if (!activeConfigNode) {
              activeConfigNode = await chrome.bookmarks.create({
                parentId: primary.id,
                index: 0,
                title: SETTINGS_BOOKMARK_TITLE,
                url: desiredUrl
              });
            } else {
              activeConfigNode = await chrome.bookmarks.update(activeConfigNode.id, {
                title: SETTINGS_BOOKMARK_TITLE,
                url: desiredUrl
              });
            }
          }
        } else if (activeConfigNode && activeConfigNode.title !== SETTINGS_BOOKMARK_TITLE) {
          activeConfigNode = await chrome.bookmarks.update(activeConfigNode.id, {
            title: SETTINGS_BOOKMARK_TITLE
          });
        }

        if (activeConfigNode && activeConfigNode.index !== 0) {
          try {
            await chrome.bookmarks.move(activeConfigNode.id, {
              parentId: primary.id,
              index: 0
            });
          } catch (_) {}
        }
      }

      return true;
    } finally {
      ignoreBookmarkEventsUntil = Date.now() + 1800;
    }
  }

  // --- Serialized Sync Operations ---
  function enqueueSync(task) {
    const next = syncQueue.then(task, task);
    syncQueue = next.catch(() => {});
    return next;
  }

  function runSync(mode = 'merge') {
    return enqueueSync(async () => {
      const active = await isBookmarksSyncEnabledAndGranted();
      if (!active) {
        return { ok: false, reason: 'disabled_or_no_permission' };
      }

      try {
        const localData = await storageGet(chrome.storage.local, [
          STORAGE_KEY,
          SETTINGS_UPDATED_AT_KEY
        ]);
        const localSettings = localData[STORAGE_KEY] || null;
        const localUpdatedAt =
          typeof localData[SETTINGS_UPDATED_AT_KEY] === 'number'
            ? localData[SETTINGS_UPDATED_AT_KEY]
            : 0;

        if (mode === 'push') {
          const { accounts } = await readFoldersFromStorage();
          await reconcileBookmarks(accounts, localSettings, localUpdatedAt || Date.now());
          return { ok: true, mode: 'push' };
        }

        if (mode === 'pull') {
          const { accounts: storageAccounts, rawAll } = await readFoldersFromStorage();
          const {
            found,
            accounts: bookmarkAccounts,
            remoteConfig
          } = await readFromBookmarks(storageAccounts);
          if (!found) {
            return { ok: true, mode: 'pull', changed: false, settingsUpdated: false };
          }

          let foldersChanged = false;
          const prevSig = buildNormalizedSignature(storageAccounts);
          const nextSig = buildNormalizedSignature(bookmarkAccounts);
          if (prevSig !== nextSig) {
            await writeAccountsToStorage(bookmarkAccounts, rawAll);
            foldersChanged = true;
          }

          let settingsUpdated = false;
          if (remoteConfig?.settings) {
            const localSig = buildSettingsSignature(localSettings);
            const remoteSig = buildSettingsSignature(remoteConfig.settings);
            if (remoteSig && remoteSig !== localSig) {
              await savePulledSettingsToLocal(remoteConfig.settings, remoteConfig.updatedAt);
              settingsUpdated = true;
            }
          }

          return {
            ok: true,
            mode: 'pull',
            changed: foldersChanged || settingsUpdated,
            settingsUpdated
          };
        }

        // Default 'merge' mode (safe on first enable & manual Sync button)
        const { accounts: storageAccounts, rawAll } = await readFoldersFromStorage();
        const {
          found,
          accounts: bookmarkAccounts,
          remoteConfig
        } = await readFromBookmarks(storageAccounts);

        const mergedAccounts = found
          ? mergeAccountsData(storageAccounts, bookmarkAccounts)
          : storageAccounts;

        const storageSig = buildNormalizedSignature(storageAccounts);
        const mergedSig = buildNormalizedSignature(mergedAccounts);
        if (storageSig !== mergedSig) {
          await writeAccountsToStorage(mergedAccounts, rawAll);
        }

        // Resolve settings: adopt remote if this device has no local edits yet or remote is newer
        let winningSettings = localSettings;
        let winningUpdatedAt = localUpdatedAt || Date.now();
        let settingsUpdated = false;

        if (remoteConfig?.settings) {
          const localSig = buildSettingsSignature(localSettings);
          const remoteSig = buildSettingsSignature(remoteConfig.settings);
          const shouldAdoptRemote =
            !localUpdatedAt || (remoteConfig.updatedAt > 0 && remoteConfig.updatedAt > localUpdatedAt);

          if (shouldAdoptRemote && remoteSig) {
            winningSettings = remoteConfig.settings;
            winningUpdatedAt = remoteConfig.updatedAt || Date.now();
            if (remoteSig !== localSig) {
              await savePulledSettingsToLocal(remoteConfig.settings, winningUpdatedAt);
              settingsUpdated = true;
            }
          }
        }

        await reconcileBookmarks(mergedAccounts, winningSettings, winningUpdatedAt);

        let folderCount = 0;
        let chatCount = 0;
        for (const accData of Object.values(mergedAccounts)) {
          folderCount += (accData.folders || []).length;
          for (const f of accData.folders || []) {
            chatCount += (f.items || []).length;
          }
        }

        return { ok: true, mode: 'merge', folderCount, chatCount, settingsUpdated };
      } catch (err) {
        return { ok: false, error: err?.message || 'sync_failed' };
      }
    });
  }

  function schedulePush(delayMs = 450) {
    if (pushDebounceTimer) clearTimeout(pushDebounceTimer);
    pushDebounceTimer = setTimeout(() => {
      pushDebounceTimer = null;
      runSync('push');
    }, delayMs);
  }

  async function isBookmarkIdInsideSyncRoot(bookmarkId) {
    if (!chrome.bookmarks || !bookmarkId) return false;
    try {
      const roots = await findSyncRootFolders();
      if (roots.length === 0) return false;
      const rootIds = new Set(roots.map((r) => r.id));

      let currentId = bookmarkId;
      let depth = 0;
      while (currentId && depth < 6) {
        if (rootIds.has(currentId)) return true;
        const nodes = await chrome.bookmarks.get(currentId);
        currentId = nodes?.[0]?.parentId || null;
        depth++;
      }
    } catch (_) {}
    return false;
  }

  function schedulePullFromBookmarkEvent(nodeId, parentId = null) {
    if (Date.now() < ignoreBookmarkEventsUntil) return;
    (async () => {
      const relevant =
        (await isBookmarkIdInsideSyncRoot(nodeId)) ||
        (parentId ? await isBookmarkIdInsideSyncRoot(parentId) : false);
      if (!relevant) return;
      if (pullDebounceTimer) clearTimeout(pullDebounceTimer);
      pullDebounceTimer = setTimeout(() => {
        pullDebounceTimer = null;
        runSync('pull');
      }, 700);
    })();
  }

  function attachBookmarkListeners() {
    if (bookmarkListenersAttached || !chrome.bookmarks) return;
    bookmarkListenersAttached = true;

    chrome.bookmarks.onCreated.addListener((id, node) => {
      if (Date.now() < ignoreBookmarkEventsUntil) return;
      if (
        node?.title === ROOT_FOLDER_TITLE ||
        LEGACY_ROOT_TITLES.includes(node?.title) ||
        (typeof node?.url === 'string' && node.url.startsWith(SETTINGS_URL_PREFIX))
      ) {
        if (pullDebounceTimer) clearTimeout(pullDebounceTimer);
        pullDebounceTimer = setTimeout(() => {
          pullDebounceTimer = null;
          runSync('pull');
        }, 700);
        return;
      }
      schedulePullFromBookmarkEvent(id, node?.parentId);
    });

    chrome.bookmarks.onChanged.addListener((id, changeInfo) => {
      if (Date.now() < ignoreBookmarkEventsUntil) return;
      if (typeof changeInfo?.url === 'string' && changeInfo.url.startsWith(SETTINGS_URL_PREFIX)) {
        if (pullDebounceTimer) clearTimeout(pullDebounceTimer);
        pullDebounceTimer = setTimeout(() => {
          pullDebounceTimer = null;
          runSync('pull');
        }, 700);
        return;
      }
      schedulePullFromBookmarkEvent(id);
    });

    chrome.bookmarks.onMoved.addListener((id, moveInfo) => {
      schedulePullFromBookmarkEvent(id, moveInfo?.parentId || moveInfo?.oldParentId);
    });

    chrome.bookmarks.onRemoved.addListener((id, removeInfo) => {
      schedulePullFromBookmarkEvent(removeInfo?.parentId);
    });
  }

  // Register listeners synchronously at SW startup if permission is already granted
  attachBookmarkListeners();

  if (chrome.permissions && chrome.permissions.onAdded) {
    chrome.permissions.onAdded.addListener((permissions) => {
      if (permissions?.permissions?.includes('bookmarks')) {
        attachBookmarkListeners();
      }
    });
  }

  // Push local folder & settings edits out to Bookmarks automatically
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' || areaName === 'local') {
      const hasFolderChange = Object.keys(changes).some(
        (k) => k.startsWith(META_PREFIX) || k.startsWith(ITEM_PREFIX)
      );
      if (hasFolderChange && Date.now() >= ignoreStorageEventsUntil) {
        schedulePush(450);
      }
    }

    if (areaName === 'local' && changes[STORAGE_KEY]) {
      if (Date.now() < ignoreLocalSettingsEventsUntil) return;
      const prevSig = buildSettingsSignature(changes[STORAGE_KEY].oldValue);
      const nextSig = buildSettingsSignature(changes[STORAGE_KEY].newValue);
      // Only treat real settings edits (not toggling bookmarksSyncEnabled alone) as a local settings update
      if (nextSig && nextSig !== prevSig) {
        storageSet(chrome.storage.local, { [SETTINGS_UPDATED_AT_KEY]: Date.now() });
        if (changes[STORAGE_KEY].newValue?.folders?.bookmarksSyncEnabled) {
          schedulePush(900);
        }
      }
    }
  });

  globalThis.GeminiBookmarksSync = {
    ROOT_FOLDER_TITLE,
    SETTINGS_BOOKMARK_TITLE,
    attachBookmarkListeners,
    runSync
  };
})();
