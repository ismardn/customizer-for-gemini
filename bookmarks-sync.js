(() => {
  'use strict';

  const common = globalThis.GeminiFoldersCommon;
  if (!common) return;

  const {
    ITEM_PREFIX,
    MAX_SYNC_ITEM_BYTES,
    getFolderStorage,
    storageGet,
    storageSet,
    storageRemove,
    estimateSyncItemBytes,
    normalizeName,
    sanitizeTitle,
    isValidHexColor,
    isValidAccountKey,
    sanitizeAccountKey,
    getMetaKeyForAccount,
    parseAccountKeyFromMetaKey,
    isMetaKey,
    getBookmarkAccountFolderTitle,
    parseAccountKeyFromBookmarkFolderTitle,
    sanitizeConvId,
    normalizeGeminiPath,
    parseGeminiConversationUrl: parseGeminiUrlBase,
    buildGeminiBookmarkUrl,
    pickDeterministicColor,
    generateFolderId
  } = common;

  const ROOT_FOLDER_TITLE = 'Customizer for Gemini Sync';
  const LEGACY_ROOT_TITLES = ['•', 'Customizer for Gemini'];
  const SETTINGS_BOOKMARK_TITLE = 'Settings';
  // Clean zero-network about:blank URL using lowercase RFC 4648 Base32 (a-z2-7) so Chromium/Brave
  // Sync URL case-folding can never corrupt the serialized payload, while opening a harmless blank
  // page if clicked.
  const SETTINGS_URL_PREFIX = 'about:blank#customizer-for-gemini-configuration=';
  const BASE32_MARKER = 'b32.';
  const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
  const LEGACY_SETTINGS_URL_PREFIXES = [
    'about:blank#gem-cfg=',
    'https://gem-customizer.invalid/#gem-cfg=',
    'https://gemini.google.com/#gem-cfg='
  ];
  const ALL_SETTINGS_PREFIXES = [SETTINGS_URL_PREFIX, ...LEGACY_SETTINGS_URL_PREFIXES];
  const MAX_SETTINGS_URL_LENGTH = 48000;

  const STORAGE_KEY = 'customizerSettings';
  const ROOT_ID_KEY = 'gem_bookmarks_root_id';
  const SETTINGS_UPDATED_AT_KEY = 'gem_settings_updated_at';
  const SETTINGS_USER_EDITED_KEY = 'gem_settings_user_edited';
  const QUOTA_REFRESH_INTERVAL_KEY = 'refreshInterval';
  const QUOTA_PROMPT_THRESHOLD_KEY = 'promptRefreshThreshold';

  let syncQueue = Promise.resolve();
  let reconcileDepth = 0;
  let ignoreBookmarkEventsUntil = 0;
  let ignoreStorageEventsUntil = 0;
  let ignoreLocalSettingsEventsUntil = 0;
  let lastPulledSettingsSig = '';
  let lastPulledQuotaSig = '';
  let pushDebounceTimer = null;
  let pullDebounceTimer = null;
  let bookmarkListenersAttached = false;

  // Cached state to short-circuit unrelated bookmark events with 0 API calls
  let syncEnabledCache = null; // boolean | null (unknown until checked)
  let cachedRootIds = new Set();
  let cachedManagedIds = new Set(); // root + account + folder + config node IDs

  function getSettingsLib() {
    return globalThis.GeminiCustomizerSettings || null;
  }

  function isSettingsBookmarkUrl(url) {
    if (typeof url !== 'string') return false;
    const lower = url.toLowerCase();
    return ALL_SETTINGS_PREFIXES.some((prefix) => lower.startsWith(prefix));
  }

  function parseGeminiConversationUrl(rawUrl) {
    return parseGeminiUrlBase(rawUrl, ALL_SETTINGS_PREFIXES);
  }

  async function refreshSyncEnabledCache() {
    if (!chrome.bookmarks) {
      syncEnabledCache = false;
      return false;
    }
    const local = await storageGet(chrome.storage.local, [STORAGE_KEY]);
    const enabled = Boolean(local[STORAGE_KEY]?.folders?.bookmarksSyncEnabled);
    if (!enabled) {
      syncEnabledCache = false;
      return false;
    }

    if (chrome.permissions && chrome.permissions.contains) {
      const granted = await new Promise((resolve) => {
        chrome.permissions.contains({ permissions: ['bookmarks'] }, (ok) => {
          resolve(Boolean(!chrome.runtime.lastError && ok));
        });
      });
      syncEnabledCache = granted;
      return granted;
    }
    syncEnabledCache = true;
    return true;
  }

  async function isBookmarksSyncEnabledAndGranted() {
    return refreshSyncEnabledCache();
  }

  function indexSubtreeIds(subtree) {
    if (!subtree || !subtree.id) return;
    cachedRootIds.add(subtree.id);
    cachedManagedIds.add(subtree.id);
    const stack = [...(subtree.children || [])];
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node || !node.id) continue;
      if (!node.url) {
        // Folder node inside managed root (u0, user folder, etc.)
        cachedManagedIds.add(node.id);
        if (Array.isArray(node.children)) {
          for (const ch of node.children) stack.push(ch);
        }
      } else if (isSettingsBookmarkUrl(node.url) || parseGeminiConversationUrl(node.url)) {
        cachedManagedIds.add(node.id);
      }
    }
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
    if (normalized.ui && typeof normalized.ui === 'object') {
      delete normalized.ui.activePopupTab;
    }
    return normalized;
  }

  function normalizeQuotaPrefs(rawInterval, rawThreshold) {
    const parsedInterval = parseInt(rawInterval, 10);
    const parsedThreshold = parseInt(rawThreshold, 10);
    const refreshInterval =
      !isNaN(parsedInterval) && parsedInterval >= 0 && parsedInterval <= 1440
        ? parsedInterval
        : 0;
    const promptRefreshThreshold =
      !isNaN(parsedThreshold) && parsedThreshold >= 0 && parsedThreshold <= 1000
        ? parsedThreshold
        : 3;
    return { refreshInterval, promptRefreshThreshold };
  }

  function buildQuotaPrefsSignature(quotaPrefs) {
    if (!quotaPrefs || typeof quotaPrefs !== 'object') return '';
    const norm = normalizeQuotaPrefs(quotaPrefs.refreshInterval, quotaPrefs.promptRefreshThreshold);
    return `${norm.refreshInterval}|${norm.promptRefreshThreshold}`;
  }

  function buildSettingsSignature(rawSettings) {
    const stripped = stripDeviceLocalFields(rawSettings);
    return stripped ? stableStringify(stripped) : '';
  }

  function getDefaultSignatures() {
    const settingsLib = getSettingsLib();
    const defaultSettings =
      settingsLib && typeof settingsLib.cloneDefaults === 'function'
        ? settingsLib.cloneDefaults()
        : null;
    return {
      defaultSettingsSig: buildSettingsSignature(defaultSettings),
      defaultQuotaSig: buildQuotaPrefsSignature(normalizeQuotaPrefs(0, 3))
    };
  }

  function extractFolderColors(accounts) {
    const colors = {};
    const sortedAccs = Object.keys(accounts || {}).sort();
    for (const acc of sortedAccs) {
      if (!isValidAccountKey(acc)) continue;
      const cleanAcc = sanitizeAccountKey(acc);
      const map = {};
      for (const f of accounts[acc]?.folders || []) {
        const key = normalizeName(f.name);
        if (key && isValidHexColor(f.color)) {
          map[key] = f.color.toLowerCase();
        }
      }
      if (Object.keys(map).length > 0) {
        colors[cleanAcc] = map;
      }
    }
    return colors;
  }

  function encodeBase32(str) {
    const bytes = new TextEncoder().encode(str);
    let out = '';
    let bits = 0;
    let value = 0;
    for (let i = 0; i < bytes.length; i++) {
      value = (value << 8) | bytes[i];
      bits += 8;
      while (bits >= 5) {
        out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
        bits -= 5;
        value &= (1 << bits) - 1;
      }
    }
    if (bits > 0) {
      out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }
    return out;
  }

  function decodeBase32(b32) {
    const cleaned = String(b32 || '').toLowerCase().replace(/=+$/, '');
    const bytes = [];
    let bits = 0;
    let value = 0;
    for (let i = 0; i < cleaned.length; i++) {
      const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
      if (idx === -1) throw new Error('Invalid Base32 character');
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 255);
        bits -= 8;
        value &= (1 << bits) - 1;
      }
    }
    return new TextDecoder().decode(new Uint8Array(bytes));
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

  function encodeConfigBookmarkUrl({ settings, quotaPrefs, folderColors, updatedAt }) {
    const stripped = stripDeviceLocalFields(settings);
    const normQuota = quotaPrefs
      ? normalizeQuotaPrefs(quotaPrefs.refreshInterval, quotaPrefs.promptRefreshThreshold)
      : null;
    const payload = {
      v: 1,
      t: Number.isFinite(updatedAt) && updatedAt >= 0 ? Math.floor(updatedAt) : Date.now(),
      s: stripped,
      c: folderColors && typeof folderColors === 'object' ? folderColors : {}
    };
    if (normQuota) {
      payload.q = {
        ri: normQuota.refreshInterval,
        pt: normQuota.promptRefreshThreshold
      };
    }
    const encoded = `${BASE32_MARKER}${encodeBase32(JSON.stringify(payload))}`;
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
      rawUrl.length > MAX_SETTINGS_URL_LENGTH
    ) {
      return null;
    }
    const lowerUrl = rawUrl.toLowerCase();
    const matchedPrefix = ALL_SETTINGS_PREFIXES.find((p) => lowerUrl.startsWith(p));
    if (!matchedPrefix) return null;

    try {
      const encoded = rawUrl.slice(matchedPrefix.length);
      if (!encoded) return null;
      const isBase32 = encoded.toLowerCase().startsWith(BASE32_MARKER);
      const json = isBase32
        ? decodeBase32(encoded.slice(BASE32_MARKER.length))
        : decodeBase64Url(encoded);
      const parsed = JSON.parse(json);
      if (!parsed || typeof parsed !== 'object') return null;
      if (parsed.v !== undefined && parsed.v !== 1) return null;

      const updatedAt =
        typeof parsed.t === 'number' && Number.isFinite(parsed.t) && parsed.t > 0 ? parsed.t : 0;
      const settings =
        parsed.s && typeof parsed.s === 'object' ? stripDeviceLocalFields(parsed.s) : null;
      const quotaPrefs =
        parsed.q && typeof parsed.q === 'object'
          ? normalizeQuotaPrefs(parsed.q.ri, parsed.q.pt)
          : null;
      const folderColors = {};
      if (parsed.c && typeof parsed.c === 'object') {
        for (const [acc, map] of Object.entries(parsed.c)) {
          if (!isValidAccountKey(acc) || !map || typeof map !== 'object') continue;
          const cleanAcc = sanitizeAccountKey(acc);
          const cleanMap = {};
          for (const [k, hex] of Object.entries(map)) {
            if (typeof k === 'string' && isValidHexColor(hex)) {
              cleanMap[normalizeName(k)] = hex.toLowerCase();
            }
          }
          if (Object.keys(cleanMap).length > 0) {
            folderColors[cleanAcc] = cleanMap;
          }
        }
      }
      return {
        updatedAt,
        settings,
        quotaPrefs,
        folderColors,
        isLegacyPrefix: matchedPrefix !== SETTINGS_URL_PREFIX,
        isLegacyEncoding: !isBase32
      };
    } catch (_) {
      return null;
    }
  }

  async function savePulledSettingsToLocal(remoteSettings, updatedAt, remoteQuotaPrefs = null) {
    if (!remoteSettings || typeof remoteSettings !== 'object') return false;
    const settingsLib = getSettingsLib();
    const existingLocal = await storageGet(chrome.storage.local, [STORAGE_KEY]);
    const prevTab = existingLocal[STORAGE_KEY]?.ui?.activePopupTab;

    const merged =
      settingsLib && typeof settingsLib.mergeSettings === 'function'
        ? settingsLib.mergeSettings(remoteSettings)
        : JSON.parse(JSON.stringify(remoteSettings));

    if (!merged.folders || typeof merged.folders !== 'object') {
      merged.folders = { hideFiledInRecents: true, bookmarksSyncEnabled: true };
    } else {
      merged.folders.bookmarksSyncEnabled = true;
    }
    if (prevTab && merged.ui && typeof merged.ui === 'object') {
      merged.ui.activePopupTab = prevTab;
    }
    if (settingsLib && settingsLib.version) {
      merged.schemaVersion = settingsLib.version;
    }

    const toStore = {
      [STORAGE_KEY]: merged,
      [SETTINGS_UPDATED_AT_KEY]: updatedAt > 0 ? updatedAt : Date.now()
    };
    if (remoteQuotaPrefs && typeof remoteQuotaPrefs === 'object') {
      const normQuota = normalizeQuotaPrefs(
        remoteQuotaPrefs.refreshInterval,
        remoteQuotaPrefs.promptRefreshThreshold
      );
      toStore[QUOTA_REFRESH_INTERVAL_KEY] = normQuota.refreshInterval;
      toStore[QUOTA_PROMPT_THRESHOLD_KEY] = normQuota.promptRefreshThreshold;
    }

    lastPulledSettingsSig = buildSettingsSignature(merged);
    if (remoteQuotaPrefs && typeof remoteQuotaPrefs === 'object') {
      lastPulledQuotaSig = buildQuotaPrefsSignature(remoteQuotaPrefs);
    }
    ignoreLocalSettingsEventsUntil = Date.now() + 2500;
    await storageSet(chrome.storage.local, toStore);
    ignoreLocalSettingsEventsUntil = Date.now() + 800;
    // chrome.storage.onChanged notifies all open Gemini tabs, background alarms, and popup automatically
    return true;
  }

  // --- Storage Snapshot Helpers ---
  async function readFoldersFromStorage() {
    const all = await storageGet(getFolderStorage(), null);
    const accounts = {};

    for (const mk of Object.keys(all)) {
      const acc = parseAccountKeyFromMetaKey(mk);
      if (!acc) continue;
      if (!accounts[acc]) {
        accounts[acc] = { folders: [] };
      }
      const existingFolders = accounts[acc].folders;
      const seenFolderIds = new Set(existingFolders.map((f) => f.id));
      const order = Array.isArray(all[mk]?.order) ? all[mk].order : [];
      for (const fid of order) {
        if (seenFolderIds.has(fid)) continue;
        const raw = all[`${ITEM_PREFIX}${fid}`];
        if (!raw || typeof raw !== 'object' || !raw.name) continue;
        const cleanItems = [];
        if (Array.isArray(raw.items)) {
          for (const it of raw.items) {
            if (!it) continue;
            const safeId = sanitizeConvId(it.id);
            const safePath = normalizeGeminiPath(it.path, safeId);
            if (!safeId || !safePath) continue;
            cleanItems.push({
              id: safeId,
              title: sanitizeTitle(it.title, 90) || 'Untitled chat',
              path: safePath
            });
          }
        }
        const folderName = sanitizeTitle(raw.name, 60) || 'Folder';
        const sameName = existingFolders.find((f) => normalizeName(f.name) === normalizeName(folderName));
        if (sameName) {
          const seenItemIds = new Set(sameName.items.map((it) => it.id));
          for (const it of cleanItems) {
            if (!seenItemIds.has(it.id)) {
              seenItemIds.add(it.id);
              sameName.items.push(it);
            }
          }
          continue;
        }
        seenFolderIds.add(fid);
        existingFolders.push({
          id: fid,
          acc,
          name: folderName,
          color: isValidHexColor(raw.color)
            ? raw.color.toLowerCase()
            : pickDeterministicColor(raw.name, existingFolders.length),
          items: cleanItems
        });
      }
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

    for (const [rawAcc, data] of Object.entries(accounts)) {
      if (!isValidAccountKey(rawAcc)) continue;
      const acc = sanitizeAccountKey(rawAcc);
      const folders = data?.folders || [];
      const metaKey = getMetaKeyForAccount(acc);
      const keptOrder = [];

      for (const f of folders) {
        const itemKey = `${ITEM_PREFIX}${f.id}`;
        const items = [];
        for (const it of f.items || []) {
          const safeId = sanitizeConvId(it.id);
          const safePath = normalizeGeminiPath(it.path, safeId);
          if (!safeId || !safePath) continue;
          items.push({
            id: safeId,
            title: sanitizeTitle(it.title, 90) || 'Untitled chat',
            path: safePath
          });
        }

        const itemObj = {
          id: f.id,
          acc,
          name: sanitizeTitle(f.name, 60) || 'Folder',
          color: f.color,
          items
        };

        // Ensure UTF-8 byte size respects chrome.storage.sync QUOTA_BYTES_PER_ITEM (8192B)
        while (
          itemObj.items.length > 0 &&
          estimateSyncItemBytes(itemKey, itemObj) > MAX_SYNC_ITEM_BYTES
        ) {
          itemObj.items.pop();
        }

        validItemKeys.add(itemKey);
        keptOrder.push(f.id);
        payload[itemKey] = itemObj;
      }

      validMetaKeys.add(metaKey);
      payload[metaKey] = {
        v: 1,
        order: keptOrder
      };
    }

    const keysToRemove = Object.keys(existingAll).filter(
      (k) =>
        (k.startsWith(ITEM_PREFIX) && !validItemKeys.has(k)) ||
        (isMetaKey(k) && !validMetaKeys.has(k))
    );

    ignoreStorageEventsUntil = Date.now() + 2500;
    let writeOk = true;
    if (Object.keys(payload).length > 0) {
      writeOk = await storageSet(area, payload);
    }
    // CRITICAL: Only remove obsolete keys if storageSet succeeded so we never wipe data on quota errors
    if (writeOk && keysToRemove.length > 0) {
      await storageRemove(area, keysToRemove);
    }
    ignoreStorageEventsUntil = Date.now() + 800;
    return writeOk;
  }

  // --- Bookmarks Tree Helpers (Non-Destructive "Customizer for Gemini Sync" Folder in Other Bookmarks) ---
  async function getPreferredRootParentId() {
    const tree = await chrome.bookmarks.getTree();
    const rootChildren = tree?.[0]?.children || [];
    const otherBookmarks =
      rootChildren.find((c) => c.folderType === 'other') ||
      rootChildren.find((c) => c.id === '2') ||
      rootChildren[1] ||
      rootChildren[0];
    return otherBookmarks ? otherBookmarks.id : '2';
  }

  function isSubtreeVerifiedExtensionRoot(subtree, savedRootId) {
    if (!subtree || subtree.url) return false;
    const isExpectedTitle =
      subtree.title === ROOT_FOLDER_TITLE || LEGACY_ROOT_TITLES.includes(subtree.title);
    if (!isExpectedTitle && !(savedRootId && subtree.id === savedRootId)) {
      return false;
    }

    const children = subtree.children || [];
    if (children.length === 0) {
      // Only trust an empty folder if it matches the exact ID we created
      return Boolean(savedRootId && subtree.id === savedRootId);
    }

    // Check for our Settings marker bookmark (new or legacy prefix)
    if (children.some((c) => isSettingsBookmarkUrl(c.url))) {
      return true;
    }

    // Check for our account subfolders (email or legacy u0/u1) containing Gemini links
    const accSubfolders = children.filter(
      (c) => !c.url && Boolean(parseAccountKeyFromBookmarkFolderTitle(c.title))
    );
    if (accSubfolders.length > 0) {
      const hasAnyGeminiLink = accSubfolders.some((accNode) =>
        (accNode.children || []).some(
          (fNode) =>
            !fNode.url &&
            (fNode.children || []).some((ch) => ch.url && parseGeminiConversationUrl(ch.url))
        )
      );
      if (hasAnyGeminiLink || (savedRootId && subtree.id === savedRootId)) {
        return true;
      }
      // For legacy/new title with empty account folders and strictly no personal bookmarks inside
      const nonExtensionDirectLinks = children.some(
        (c) => c.url && !isSettingsBookmarkUrl(c.url) && !parseGeminiConversationUrl(c.url)
      );
      if (!nonExtensionDirectLinks && isStrictlyExtensionOnlySubtree(subtree)) return true;
    }

    return false;
  }

  // Returns true ONLY if every bookmark/subfolder inside subtree is managed by this extension.
  // Used before removing a duplicate root so user-created personal bookmarks are NEVER destroyed.
  function isStrictlyExtensionOnlySubtree(subtree) {
    if (!subtree || subtree.url) return false;
    for (const child of subtree.children || []) {
      if (child.url) {
        if (!isSettingsBookmarkUrl(child.url) && !parseGeminiConversationUrl(child.url)) {
          return false;
        }
        continue;
      }
      if (!parseAccountKeyFromBookmarkFolderTitle(child.title)) {
        return false;
      }
      for (const fNode of child.children || []) {
        if (fNode.url) {
          if (!parseGeminiConversationUrl(fNode.url)) return false;
          continue;
        }
        for (const leaf of fNode.children || []) {
          if (!leaf.url || !parseGeminiConversationUrl(leaf.url)) {
            return false;
          }
        }
      }
    }
    return true;
  }

  async function findSyncRootSubtrees() {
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

    // Also inspect savedRootId directly (works even if the user renamed or moved it)
    if (savedRootId && !candidatesById.has(savedRootId)) {
      try {
        const nodes = await chrome.bookmarks.get(savedRootId);
        if (nodes?.[0] && !nodes[0].url) {
          candidatesById.set(nodes[0].id, nodes[0]);
        }
      } catch (_) {}
    }

    const verifiedSubtrees = [];
    for (const candidate of candidatesById.values()) {
      try {
        const res = await chrome.bookmarks.getSubTree(candidate.id);
        const subtree = res?.[0];
        if (subtree && isSubtreeVerifiedExtensionRoot(subtree, savedRootId)) {
          verifiedSubtrees.push(subtree);
        }
      } catch (_) {}
    }

    verifiedSubtrees.sort((a, b) => {
      const aScore = (a.title === ROOT_FOLDER_TITLE ? 2 : 0) + (a.id === savedRootId ? 1 : 0);
      const bScore = (b.title === ROOT_FOLDER_TITLE ? 2 : 0) + (b.id === savedRootId ? 1 : 0);
      return bScore - aScore;
    });

    // Refresh in-memory node ID cache
    cachedRootIds = new Set();
    cachedManagedIds = new Set();
    for (const st of verifiedSubtrees) {
      indexSubtreeIds(st);
    }

    return verifiedSubtrees;
  }

  async function findOrCreatePrimaryRoot(createIfMissing = false) {
    const subtrees = await findSyncRootSubtrees();
    if (subtrees.length > 0) {
      let primary = subtrees[0];
      const duplicates = subtrees.slice(1);

      // Seamlessly migrate legacy "•" / "Customizer for Gemini" folder -> "Customizer for Gemini Sync" in Other Bookmarks
      if (LEGACY_ROOT_TITLES.includes(primary.title)) {
        reconcileDepth++;
        try {
          const otherId = await getPreferredRootParentId();
          if (primary.parentId !== otherId) {
            await chrome.bookmarks.move(primary.id, { parentId: otherId });
          }
          await chrome.bookmarks.update(primary.id, { title: ROOT_FOLDER_TITLE });
          const refreshed = await chrome.bookmarks.getSubTree(primary.id);
          if (refreshed?.[0]) primary = refreshed[0];
        } catch (_) {
        } finally {
          reconcileDepth--;
          ignoreBookmarkEventsUntil = Date.now() + 400;
        }
      }

      await storageSet(chrome.storage.local, { [ROOT_ID_KEY]: primary.id });
      cachedRootIds.add(primary.id);
      cachedManagedIds.add(primary.id);
      return { primary, duplicates };
    }

    if (!createIfMissing) {
      return { primary: null, duplicates: [] };
    }

    const parentId = await getPreferredRootParentId();
    reconcileDepth++;
    try {
      const created = await chrome.bookmarks.create({
        parentId,
        title: ROOT_FOLDER_TITLE
      });
      created.children = [];
      await storageSet(chrome.storage.local, { [ROOT_ID_KEY]: created.id });
      cachedRootIds.add(created.id);
      cachedManagedIds.add(created.id);
      return { primary: created, duplicates: [] };
    } finally {
      reconcileDepth--;
      ignoreBookmarkEventsUntil = Date.now() + 400;
    }
  }

  function extractAccountsFromSubtrees(subtrees, existingStorageAccounts = {}) {
    const accounts = {};
    let newestConfig = null;

    for (const subtree of subtrees) {
      for (const child of subtree.children || []) {
        if (child.url && isSettingsBookmarkUrl(child.url)) {
          const decoded = decodeConfigBookmarkUrl(child.url);
          if (decoded && (!newestConfig || decoded.updatedAt >= newestConfig.updatedAt)) {
            newestConfig = decoded;
          }
        }
      }
    }

    const remoteColors = newestConfig?.folderColors || {};

    for (const subtree of subtrees) {
      for (const accNode of subtree.children || []) {
        if (accNode.url) continue;
        const acc = parseAccountKeyFromBookmarkFolderTitle(accNode.title);
        if (!acc) continue;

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

    return { accounts, remoteConfig: newestConfig };
  }

  async function readFromBookmarks(existingStorageAccounts = {}) {
    const { primary, duplicates } = await findOrCreatePrimaryRoot(false);
    if (!primary) {
      return { found: false, accounts: {}, remoteConfig: null, duplicates: [] };
    }
    const allRoots = [primary, ...duplicates];
    const { accounts, remoteConfig } = extractAccountsFromSubtrees(
      allRoots,
      existingStorageAccounts
    );
    return { found: true, accounts, remoteConfig, primary, duplicates };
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

  function folderContainsPersonalBookmarks(folderNode) {
    if (!folderNode || folderNode.url) return false;
    for (const ch of folderNode.children || []) {
      if (!ch.url) return true; // unexpected nested subfolder
      if (!parseGeminiConversationUrl(ch.url) && !isSettingsBookmarkUrl(ch.url)) {
        return true;
      }
    }
    return false;
  }

  async function reconcileBookmarks(accounts, settingsToSave, updatedAt, quotaPrefsToSave = null) {
    const { primary, duplicates } = await findOrCreatePrimaryRoot(true);
    if (!primary) return false;

    reconcileDepth++;
    try {
      // Only remove duplicate roots that contain strictly extension-managed items
      for (const dup of duplicates) {
        if (!isStrictlyExtensionOnlySubtree(dup)) continue;
        try {
          await chrome.bookmarks.removeTree(dup.id);
        } catch (_) {}
      }

      const rootSubtree = (await chrome.bookmarks.getSubTree(primary.id))?.[0];
      const rootChildren = rootSubtree?.children || [];
      const existingAccNodes = rootChildren.filter((n) => !n.url);
      const existingConfigNodes = rootChildren.filter((n) => isSettingsBookmarkUrl(n.url));

      // Index existing account folders (hashed a_<hex>, legacy email, or u\d+); NEVER delete unknown personal subfolders inside "•"
      const accNodeByKey = new Map();
      const duplicateAccNodes = [];
      for (const node of existingAccNodes) {
        const key = parseAccountKeyFromBookmarkFolderTitle(node.title);
        if (!key) continue;
        const desiredTitle = getBookmarkAccountFolderTitle(key);
        const existing = accNodeByKey.get(key);
        if (!existing) {
          accNodeByKey.set(key, node);
        } else if (node.title === desiredTitle && existing.title !== desiredTitle) {
          duplicateAccNodes.push(existing);
          accNodeByKey.set(key, node);
        } else {
          duplicateAccNodes.push(node);
        }
      }

      for (const dupAcc of duplicateAccNodes) {
        const hasPersonal = (dupAcc.children || []).some((ch) =>
          ch.url ? !parseGeminiConversationUrl(ch.url) : folderContainsPersonalBookmarks(ch)
        );
        if (!hasPersonal) {
          try {
            await chrome.bookmarks.removeTree(dupAcc.id);
          } catch (_) {}
        }
      }

      const targetAccs = Object.keys(accounts)
        .filter((a) => isValidAccountKey(a))
        .map((a) => sanitizeAccountKey(a));
      const targetAccSet = new Set(targetAccs);

      // Remove empty/obsolete account folders ONLY if they contain no personal bookmarks
      for (const [acc, node] of accNodeByKey.entries()) {
        if (!targetAccSet.has(acc) || (accounts[acc]?.folders || []).length === 0) {
          const hasPersonal = (node.children || []).some((ch) =>
            ch.url ? !parseGeminiConversationUrl(ch.url) : folderContainsPersonalBookmarks(ch)
          );
          if (!hasPersonal) {
            try {
              await chrome.bookmarks.removeTree(node.id);
              accNodeByKey.delete(acc);
            } catch (_) {}
          }
        }
      }

      for (const acc of targetAccs) {
        const targetFolders = accounts[acc]?.folders || [];
        if (targetFolders.length === 0) continue;

        const desiredAccTitle = getBookmarkAccountFolderTitle(acc);
        let accNode = accNodeByKey.get(acc);
        if (!accNode) {
          accNode = await chrome.bookmarks.create({
            parentId: primary.id,
            title: desiredAccTitle
          });
          accNode.children = [];
        } else if (accNode.title !== desiredAccTitle) {
          await chrome.bookmarks.update(accNode.id, { title: desiredAccTitle });
          accNode.title = desiredAccTitle;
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

          // Reconcile Gemini chat bookmarks ONLY; preserve any non-Gemini personal bookmarks!
          const existingChatNodes = (fNode.children || []).filter((n) => Boolean(n.url));
          const existingByConvId = new Map();
          const duplicateGeminiNodes = [];
          const liveChatOrderIds = existingChatNodes.map((n) => n.id);

          for (const cn of existingChatNodes) {
            const parsed = parseGeminiConversationUrl(cn.url);
            if (!parsed) {
              // Personal non-Gemini bookmark — leave untouched!
              continue;
            }
            if (!existingByConvId.has(parsed.id)) {
              existingByConvId.set(parsed.id, cn);
            } else {
              duplicateGeminiNodes.push(cn);
            }
          }

          const targetConvIds = new Set(folder.items.map((it) => it.id));

          for (const cn of duplicateGeminiNodes) {
            try {
              await chrome.bookmarks.remove(cn.id);
              const idx = liveChatOrderIds.indexOf(cn.id);
              if (idx !== -1) liveChatOrderIds.splice(idx, 1);
            } catch (_) {}
          }
          for (const [cid, cn] of existingByConvId.entries()) {
            if (!targetConvIds.has(cid)) {
              try {
                await chrome.bookmarks.remove(cn.id);
                existingByConvId.delete(cid);
                const idx = liveChatOrderIds.indexOf(cn.id);
                if (idx !== -1) liveChatOrderIds.splice(idx, 1);
              } catch (_) {}
            }
          }

          for (let cIdx = 0; cIdx < folder.items.length; cIdx++) {
            const item = folder.items[cIdx];
            const desiredUrl = buildGeminiBookmarkUrl(acc, item.path, item.id);
            if (!desiredUrl) continue;
            const desiredTitle = item.title || 'Untitled chat';
            const existingNode = existingByConvId.get(item.id);

            if (!existingNode) {
              const createdChat = await chrome.bookmarks.create({
                parentId: fNode.id,
                index: cIdx,
                title: desiredTitle,
                url: desiredUrl
              });
              liveChatOrderIds.splice(cIdx, 0, createdChat.id);
            } else {
              if (existingNode.title !== desiredTitle || existingNode.url !== desiredUrl) {
                await chrome.bookmarks.update(existingNode.id, {
                  title: desiredTitle,
                  url: desiredUrl
                });
              }
              const curLiveIdx = liveChatOrderIds.indexOf(existingNode.id);
              if (curLiveIdx !== cIdx) {
                try {
                  await chrome.bookmarks.move(existingNode.id, { parentId: fNode.id, index: cIdx });
                  if (curLiveIdx !== -1) liveChatOrderIds.splice(curLiveIdx, 1);
                  liveChatOrderIds.splice(cIdx, 0, existingNode.id);
                } catch (_) {}
              }
            }
          }
        }

        // Only remove obsolete folders that contain no personal bookmarks
        for (const oldNode of existingFolderNodes) {
          if (!usedFolderNodeIds.has(oldNode.id) && !folderContainsPersonalBookmarks(oldNode)) {
            try {
              await chrome.bookmarks.removeTree(oldNode.id);
            } catch (_) {}
          }
        }
      }

      // Reconcile the single Settings bookmark (migrating away from legacy prefixes to about:blank#customizer-for-gemini-configuration=)
      if (settingsToSave) {
        const folderColors = extractFolderColors(accounts);
        // Pick the newest/preferred config node when duplicates exist rather than blindly index 0
        let primaryConfigNode = null;
        let existingDecoded = null;
        for (const cfgNode of existingConfigNodes) {
          const decoded = decodeConfigBookmarkUrl(cfgNode.url);
          if (
            !primaryConfigNode ||
            (decoded &&
              (!existingDecoded ||
                decoded.updatedAt > existingDecoded.updatedAt ||
                (decoded.updatedAt === existingDecoded.updatedAt &&
                  !decoded.isLegacyPrefix &&
                  existingDecoded.isLegacyPrefix)))
          ) {
            primaryConfigNode = cfgNode;
            existingDecoded = decoded;
          }
        }

        for (const dupCfg of existingConfigNodes) {
          if (primaryConfigNode && dupCfg.id === primaryConfigNode.id) continue;
          try {
            await chrome.bookmarks.remove(dupCfg.id);
          } catch (_) {}
        }

        const desiredSettingsSig = buildSettingsSignature(settingsToSave);
        const existingSettingsSig = existingDecoded?.settings
          ? buildSettingsSignature(existingDecoded.settings)
          : '';
        const desiredQuotaSig = quotaPrefsToSave ? buildQuotaPrefsSignature(quotaPrefsToSave) : '';
        const existingQuotaSig = existingDecoded?.quotaPrefs
          ? buildQuotaPrefsSignature(existingDecoded.quotaPrefs)
          : '';
        const desiredColorsSig = stableStringify(folderColors);
        const existingColorsSig = stableStringify(existingDecoded?.folderColors || {});
        const normalizedUpdatedAt =
          Number.isFinite(updatedAt) && updatedAt >= 0 ? Math.floor(updatedAt) : Date.now();

        const contentChanged =
          !primaryConfigNode ||
          !existingDecoded ||
          Boolean(existingDecoded.isLegacyPrefix) ||
          Boolean(existingDecoded.isLegacyEncoding) ||
          (existingDecoded.updatedAt === 0 && normalizedUpdatedAt > 0) ||
          desiredSettingsSig !== existingSettingsSig ||
          desiredQuotaSig !== existingQuotaSig ||
          desiredColorsSig !== existingColorsSig;

        let activeConfigNode = primaryConfigNode;
        if (contentChanged) {
          const desiredUrl = encodeConfigBookmarkUrl({
            settings: settingsToSave,
            quotaPrefs: quotaPrefsToSave,
            folderColors,
            updatedAt: normalizedUpdatedAt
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

      // Refresh managed node ID cache after reconciliation
      try {
        const refreshed = await chrome.bookmarks.getSubTree(primary.id);
        cachedRootIds = new Set();
        cachedManagedIds = new Set();
        if (refreshed?.[0]) indexSubtreeIds(refreshed[0]);
      } catch (_) {}

      return true;
    } finally {
      reconcileDepth--;
      ignoreBookmarkEventsUntil = Date.now() + 450;
    }
  }

  // --- Serialized Sync Operations ---
  function enqueueSync(task) {
    const next = syncQueue.then(task, task);
    syncQueue = next.catch(() => {});
    return next;
  }

  function runSync(mode = 'merge') {
    if ((mode === 'push' || mode === 'merge') && pushDebounceTimer) {
      clearTimeout(pushDebounceTimer);
      pushDebounceTimer = null;
    }
    return enqueueSync(async () => {
      const active = await isBookmarksSyncEnabledAndGranted();
      if (!active) {
        return { ok: false, reason: 'disabled_or_no_permission' };
      }

      try {
        const localData = await storageGet(chrome.storage.local, [
          STORAGE_KEY,
          SETTINGS_UPDATED_AT_KEY,
          SETTINGS_USER_EDITED_KEY,
          QUOTA_REFRESH_INTERVAL_KEY,
          QUOTA_PROMPT_THRESHOLD_KEY
        ]);
        const localSettings = localData[STORAGE_KEY] || null;
        const localQuotaPrefs = normalizeQuotaPrefs(
          localData[QUOTA_REFRESH_INTERVAL_KEY],
          localData[QUOTA_PROMPT_THRESHOLD_KEY]
        );
        const localUpdatedAt =
          typeof localData[SETTINGS_UPDATED_AT_KEY] === 'number'
            ? localData[SETTINGS_UPDATED_AT_KEY]
            : 0;
        const localUserEdited = Boolean(localData[SETTINGS_USER_EDITED_KEY]);
        const { defaultSettingsSig, defaultQuotaSig } = getDefaultSignatures();
        const localSig = buildSettingsSignature(localSettings);
        const localQuotaSig = buildQuotaPrefsSignature(localQuotaPrefs);
        const localIsUntouchedDefault =
          !localUserEdited &&
          (!localSig || localSig === defaultSettingsSig) &&
          localQuotaSig === defaultQuotaSig;

        const evaluateRemoteConfig = (remoteConfig) => {
          if (!remoteConfig?.settings) return { shouldAdopt: false };
          const remoteSig = buildSettingsSignature(remoteConfig.settings);
          if (!remoteSig) return { shouldAdopt: false };
          const remoteQuotaSig = remoteConfig.quotaPrefs
            ? buildQuotaPrefsSignature(remoteConfig.quotaPrefs)
            : localQuotaSig;
          const remoteIsDefault =
            remoteSig === defaultSettingsSig && remoteQuotaSig === defaultQuotaSig;
          const shouldAdopt =
            (localIsUntouchedDefault && !remoteIsDefault) ||
            (remoteConfig.updatedAt > 0 &&
              (!localUpdatedAt || remoteConfig.updatedAt > localUpdatedAt));
          return {
            shouldAdopt,
            remoteSig,
            remoteQuotaSig,
            remoteIsDefault,
            differsFromLocal: remoteSig !== localSig || remoteQuotaSig !== localQuotaSig
          };
        };

        if (mode === 'push') {
          const { accounts: storageAccounts, rawAll } = await readFoldersFromStorage();
          // Safety: inspect existing roots so we merge duplicate roots AND never overwrite newer remote settings!
          const existingRoots = await findSyncRootSubtrees();
          let targetAccounts = storageAccounts;
          let existingRemoteConfig = null;
          if (existingRoots.length > 0) {
            const extracted = extractAccountsFromSubtrees(existingRoots, storageAccounts);
            existingRemoteConfig = extracted.remoteConfig;
          }
          if (existingRoots.length > 1) {
            const { accounts: dupAccounts } = extractAccountsFromSubtrees(
              existingRoots.slice(1),
              storageAccounts
            );
            targetAccounts = mergeAccountsData(storageAccounts, dupAccounts);
            if (
              buildNormalizedSignature(storageAccounts) !==
              buildNormalizedSignature(targetAccounts)
            ) {
              await writeAccountsToStorage(targetAccounts, rawAll);
            }
          }

          let pushSettings = localSettings;
          let pushQuotaPrefs = localQuotaPrefs;
          let pushUpdatedAt = localIsUntouchedDefault ? 0 : localUpdatedAt;
          let settingsUpdated = false;

          const remoteCheck = evaluateRemoteConfig(existingRemoteConfig);
          if (remoteCheck.shouldAdopt) {
            pushSettings = existingRemoteConfig.settings;
            if (existingRemoteConfig.quotaPrefs) {
              pushQuotaPrefs = existingRemoteConfig.quotaPrefs;
            }
            pushUpdatedAt =
              existingRemoteConfig.updatedAt || (remoteCheck.remoteIsDefault ? 0 : Date.now());
            if (remoteCheck.differsFromLocal) {
              await savePulledSettingsToLocal(
                existingRemoteConfig.settings,
                pushUpdatedAt,
                existingRemoteConfig.quotaPrefs
              );
              settingsUpdated = true;
            }
          } else if (!localIsUntouchedDefault && !pushUpdatedAt) {
            pushUpdatedAt = Date.now();
            await storageSet(chrome.storage.local, { [SETTINGS_UPDATED_AT_KEY]: pushUpdatedAt });
          }

          await reconcileBookmarks(
            targetAccounts,
            pushSettings,
            pushUpdatedAt,
            pushQuotaPrefs
          );
          return { ok: true, mode: 'push', settingsUpdated };
        }

        if (mode === 'pull') {
          const { accounts: storageAccounts, rawAll } = await readFoldersFromStorage();
          const {
            found,
            accounts: bookmarkAccounts,
            remoteConfig
          } = await readFromBookmarks(storageAccounts);
          // Accidental deletion safeguard: if the root folder "•" was deleted, NEVER wipe local folders!
          if (!found) {
            return {
              ok: true,
              mode: 'pull',
              changed: false,
              settingsUpdated: false,
              rootMissing: true
            };
          }

          let foldersChanged = false;
          const prevSig = buildNormalizedSignature(storageAccounts);
          const nextSig = buildNormalizedSignature(bookmarkAccounts);
          if (prevSig !== nextSig) {
            const wrote = await writeAccountsToStorage(bookmarkAccounts, rawAll);
            foldersChanged = wrote;
          }

          let settingsUpdated = false;
          const remoteCheck = evaluateRemoteConfig(remoteConfig);
          if (remoteCheck.shouldAdopt && remoteCheck.differsFromLocal) {
            await savePulledSettingsToLocal(
              remoteConfig.settings,
              remoteConfig.updatedAt,
              remoteConfig.quotaPrefs
            );
            settingsUpdated = true;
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

        let winningSettings = localSettings;
        let winningQuotaPrefs = localQuotaPrefs;
        let winningUpdatedAt = localIsUntouchedDefault ? 0 : localUpdatedAt || Date.now();
        let adoptedRemote = false;
        let settingsUpdated = false;

        const remoteCheck = evaluateRemoteConfig(remoteConfig);
        if (remoteCheck.shouldAdopt) {
          adoptedRemote = true;
          winningSettings = remoteConfig.settings;
          if (remoteConfig.quotaPrefs) {
            winningQuotaPrefs = remoteConfig.quotaPrefs;
          }
          winningUpdatedAt =
            remoteConfig.updatedAt || (remoteCheck.remoteIsDefault ? 0 : Date.now());
          if (remoteCheck.differsFromLocal) {
            await savePulledSettingsToLocal(
              remoteConfig.settings,
              winningUpdatedAt,
              remoteConfig.quotaPrefs
            );
            settingsUpdated = true;
          }
        }

        if (!adoptedRemote && !localIsUntouchedDefault && !localUpdatedAt && winningUpdatedAt > 0) {
          await storageSet(chrome.storage.local, { [SETTINGS_UPDATED_AT_KEY]: winningUpdatedAt });
        }

        await reconcileBookmarks(
          mergedAccounts,
          winningSettings,
          winningUpdatedAt,
          winningQuotaPrefs
        );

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

  function schedulePush(delayMs = 450, { forceCheck = false } = {}) {
    if (!forceCheck && syncEnabledCache === false) return;
    if (pushDebounceTimer) clearTimeout(pushDebounceTimer);
    pushDebounceTimer = setTimeout(() => {
      pushDebounceTimer = null;
      runSync('push');
    }, delayMs);
  }

  function triggerDebouncedPull() {
    if (pullDebounceTimer) clearTimeout(pullDebounceTimer);
    pullDebounceTimer = setTimeout(() => {
      pullDebounceTimer = null;
      runSync('pull');
    }, 700);
  }

  async function isAnyBookmarkIdInsideSyncRoot(candidateIds) {
    if (!chrome.bookmarks) return false;
    const validIds = candidateIds.filter((id) => typeof id === 'string' && id.length > 0);
    if (validIds.length === 0) return false;

    // Fast path: O(1) hit against cached managed IDs
    for (const id of validIds) {
      if (cachedManagedIds.has(id)) return true;
    }

    // Populate cache once if empty (e.g. fresh SW wakeup)
    if (cachedRootIds.size === 0) {
      await findSyncRootSubtrees();
      for (const id of validIds) {
        if (cachedManagedIds.has(id)) return true;
      }
    }

    if (cachedRootIds.size === 0) return false;

    // Slow path ONLY if we have known roots and need to check a newly created descendant
    for (const startId of validIds) {
      let currentId = startId;
      let depth = 0;
      while (currentId && depth < 5) {
        if (cachedRootIds.has(currentId) || cachedManagedIds.has(currentId)) {
          return true;
        }
        try {
          const nodes = await chrome.bookmarks.get(currentId);
          currentId = nodes?.[0]?.parentId || null;
        } catch (_) {
          currentId = null;
        }
        depth++;
      }
    }
    return false;
  }

  function schedulePullFromBookmarkEvent(candidateIds) {
    if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
    if (syncEnabledCache === false) return;

    (async () => {
      if (syncEnabledCache === null) {
        const enabled = await refreshSyncEnabledCache();
        if (!enabled) return;
      }
      if (!syncEnabledCache) return;
      const relevant = await isAnyBookmarkIdInsideSyncRoot(candidateIds);
      if (!relevant) return;
      triggerDebouncedPull();
    })();
  }

  function attachBookmarkListeners() {
    if (bookmarkListenersAttached || !chrome.bookmarks) return;
    bookmarkListenersAttached = true;

    chrome.bookmarks.onCreated.addListener((id, node) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;

      if (
        node?.title === ROOT_FOLDER_TITLE ||
        LEGACY_ROOT_TITLES.includes(node?.title) ||
        isSettingsBookmarkUrl(node?.url)
      ) {
        cachedRootIds.clear();
        cachedManagedIds.clear();
        if (syncEnabledCache === true) {
          triggerDebouncedPull();
        } else {
          refreshSyncEnabledCache().then((ok) => {
            if (ok) triggerDebouncedPull();
          });
        }
        return;
      }
      schedulePullFromBookmarkEvent([id, node?.parentId]);
    });

    chrome.bookmarks.onChanged.addListener((id, changeInfo) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;

      if (isSettingsBookmarkUrl(changeInfo?.url)) {
        triggerDebouncedPull();
        return;
      }
      schedulePullFromBookmarkEvent([id]);
    });

    chrome.bookmarks.onMoved.addListener((id, moveInfo) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;
      // Check BOTH destination parentId AND source oldParentId so moving a bookmark OUT is detected!
      schedulePullFromBookmarkEvent([id, moveInfo?.parentId, moveInfo?.oldParentId]);
    });

    chrome.bookmarks.onRemoved.addListener((id, removeInfo) => {
      if (reconcileDepth > 0 || Date.now() < ignoreBookmarkEventsUntil) return;
      if (syncEnabledCache === false) return;

      // Accidental deletion safeguard: if the user deleted the entire sync root folder "•",
      // clear cached IDs and DO NOT trigger a pull that could wipe local folders!
      if (cachedRootIds.has(id)) {
        cachedRootIds.delete(id);
        cachedManagedIds.clear();
        return;
      }
      cachedManagedIds.delete(id);
      schedulePullFromBookmarkEvent([removeInfo?.parentId]);
    });
  }

  // Register listeners synchronously at SW startup if permission is already granted
  attachBookmarkListeners();
  refreshSyncEnabledCache().then((enabled) => {
    if (enabled) {
      findSyncRootSubtrees();
    }
  });

  if (chrome.permissions && chrome.permissions.onAdded) {
    chrome.permissions.onAdded.addListener((permissions) => {
      if (permissions?.permissions?.includes('bookmarks')) {
        attachBookmarkListeners();
        refreshSyncEnabledCache();
      }
    });
  }

  if (chrome.permissions && chrome.permissions.onRemoved) {
    chrome.permissions.onRemoved.addListener((permissions) => {
      if (permissions?.permissions?.includes('bookmarks')) {
        bookmarkListenersAttached = false;
        syncEnabledCache = false;
        cachedRootIds.clear();
        cachedManagedIds.clear();
      }
    });
  }

  // Push local folder & settings edits out to Bookmarks automatically
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' || areaName === 'local') {
      const hasFolderChange = Object.keys(changes).some(
        (k) => isMetaKey(k) || k.startsWith(ITEM_PREFIX)
      );
      if (hasFolderChange && Date.now() >= ignoreStorageEventsUntil) {
        schedulePush(450);
      }
    }

    if (areaName === 'local' && changes[STORAGE_KEY]) {
      const nextEnabled = Boolean(changes[STORAGE_KEY].newValue?.folders?.bookmarksSyncEnabled);
      if (!nextEnabled) {
        syncEnabledCache = false;
      } else {
        refreshSyncEnabledCache();
      }

      const prevSig = buildSettingsSignature(changes[STORAGE_KEY].oldValue);
      const nextSig = buildSettingsSignature(changes[STORAGE_KEY].newValue);
      const isPullEcho =
        Date.now() < ignoreLocalSettingsEventsUntil &&
        Boolean(lastPulledSettingsSig) &&
        nextSig === lastPulledSettingsSig;

      if (!isPullEcho && nextSig && nextSig !== prevSig) {
        // Only write timestamp if caller (e.g. popup.js) didn't already stamp it atomically
        if (!changes[SETTINGS_UPDATED_AT_KEY]?.newValue || !changes[SETTINGS_USER_EDITED_KEY]?.newValue) {
          storageSet(chrome.storage.local, {
            [SETTINGS_UPDATED_AT_KEY]: Date.now(),
            [SETTINGS_USER_EDITED_KEY]: true
          });
        }
        if (nextEnabled) {
          schedulePush(450, { forceCheck: true });
        }
      }
    }

    if (
      areaName === 'local' &&
      (changes[QUOTA_REFRESH_INTERVAL_KEY] || changes[QUOTA_PROMPT_THRESHOLD_KEY])
    ) {
      const prevInterval = normalizeQuotaPrefs(
        changes[QUOTA_REFRESH_INTERVAL_KEY]?.oldValue,
        3
      ).refreshInterval;
      const nextInterval = normalizeQuotaPrefs(
        changes[QUOTA_REFRESH_INTERVAL_KEY]?.newValue,
        3
      ).refreshInterval;
      const prevThreshold = normalizeQuotaPrefs(
        0,
        changes[QUOTA_PROMPT_THRESHOLD_KEY]?.oldValue
      ).promptRefreshThreshold;
      const nextThreshold = normalizeQuotaPrefs(
        0,
        changes[QUOTA_PROMPT_THRESHOLD_KEY]?.newValue
      ).promptRefreshThreshold;
      const intervalChanged =
        Boolean(changes[QUOTA_REFRESH_INTERVAL_KEY]) && prevInterval !== nextInterval;
      const thresholdChanged =
        Boolean(changes[QUOTA_PROMPT_THRESHOLD_KEY]) && prevThreshold !== nextThreshold;
      const nextQuotaSig = `${nextInterval}|${nextThreshold}`;
      const isPullQuotaEcho =
        Date.now() < ignoreLocalSettingsEventsUntil &&
        Boolean(lastPulledQuotaSig) &&
        (nextQuotaSig === lastPulledQuotaSig ||
          (changes[QUOTA_REFRESH_INTERVAL_KEY] &&
            !changes[QUOTA_PROMPT_THRESHOLD_KEY] &&
            lastPulledQuotaSig.startsWith(`${nextInterval}|`)) ||
          (!changes[QUOTA_REFRESH_INTERVAL_KEY] &&
            changes[QUOTA_PROMPT_THRESHOLD_KEY] &&
            lastPulledQuotaSig.endsWith(`|${nextThreshold}`)));
      if (!isPullQuotaEcho && (intervalChanged || thresholdChanged)) {
        if (!changes[SETTINGS_UPDATED_AT_KEY]?.newValue || !changes[SETTINGS_USER_EDITED_KEY]?.newValue) {
          storageSet(chrome.storage.local, {
            [SETTINGS_UPDATED_AT_KEY]: Date.now(),
            [SETTINGS_USER_EDITED_KEY]: true
          });
        }
        schedulePush(450, { forceCheck: true });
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
