(() => {
  'use strict';

  const VERSION = 3;
  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiFoldersCommon && globalRoot.GeminiFoldersCommon.version >= VERSION) {
    return;
  }

  const META_PREFIX = 'gem_f_meta_u';
  const HASH_META_PREFIX = 'gem_f_meta_a_';
  const EMAIL_META_PREFIX = 'gem_f_meta_e_'; // legacy plaintext email prefix (read/migrated only)
  const ITEM_PREFIX = 'gem_f_item_';
  const LOCAL_COLLAPSED_PREFIX = 'gem_f_collapsed_u';
  const LOCAL_HASH_COLLAPSED_PREFIX = 'gem_f_collapsed_a_';
  const LOCAL_EMAIL_COLLAPSED_PREFIX = 'gem_f_collapsed_e_'; // legacy plaintext email prefix
  const LOCAL_ACCOUNT_MAP_KEY = 'gem_local_account_email_map';
  const MAX_SYNC_ITEM_BYTES = 7600;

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

  const VALID_CONV_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;
  const VALID_FOLDER_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
  const VALID_GEMINI_PATH_RE = /^\/(?!\/)(?:app|gem)\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
  const VALID_ACCOUNT_EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
  const VALID_HASHED_ACCOUNT_RE = /^a_[0-9a-f]{16}$/;

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function utf8Bytes(str) {
    const s = String(str || '');
    if (textEncoder) return textEncoder.encode(s);
    const encoded = unescape(encodeURIComponent(s));
    const bytes = new Uint8Array(encoded.length);
    for (let i = 0; i < encoded.length; i++) bytes[i] = encoded.charCodeAt(i);
    return bytes;
  }

  function sha256Hex(input) {
    const data = utf8Bytes(input);
    const bitLen = data.length * 8;
    const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(data);
    padded[data.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);
    for (let offset = 0; offset < paddedLen; offset += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = view.getUint32(offset + i * 4, false);
      }
      for (let i = 16; i < 64; i++) {
        const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
        const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }

      let a = h0;
      let b = h1;
      let c = h2;
      let d = h3;
      let e = h4;
      let f = h5;
      let g = h6;
      let h = h7;

      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;

        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map((n) => n.toString(16).padStart(8, '0'))
      .join('');
  }

  function getFolderStorage() {
    return chrome.storage && chrome.storage.sync ? chrome.storage.sync : chrome.storage.local;
  }

  function storageGet(area, keys) {
    return new Promise((resolve) => {
      try {
        area.get(keys, (res) => {
          if (chrome.runtime.lastError || !res) {
            resolve({});
            return;
          }
          resolve(res);
        });
      } catch (_) {
        resolve({});
      }
    });
  }

  function storageSet(area, payload) {
    return new Promise((resolve) => {
      try {
        area.set(payload, () => {
          resolve(!chrome.runtime.lastError);
        });
      } catch (_) {
        resolve(false);
      }
    });
  }

  function storageRemove(area, keys) {
    return new Promise((resolve) => {
      if (!keys || (Array.isArray(keys) && keys.length === 0)) {
        resolve(true);
        return;
      }
      try {
        area.remove(keys, () => {
          resolve(!chrome.runtime.lastError);
        });
      } catch (_) {
        resolve(false);
      }
    });
  }

  function utf8ByteLength(str) {
    const s = String(str || '');
    if (textEncoder) {
      return textEncoder.encode(s).length;
    }
    return unescape(encodeURIComponent(s)).length;
  }

  function estimateSyncItemBytes(key, value) {
    try {
      return utf8ByteLength(key) + utf8ByteLength(JSON.stringify(value));
    } catch (_) {
      return Infinity;
    }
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

  function normalizeAccountEmail(val) {
    if (typeof val !== 'string') return null;
    const cleaned = val.trim().toLowerCase();
    if (!cleaned || cleaned.length > 120) return null;
    return VALID_ACCOUNT_EMAIL_RE.test(cleaned) ? cleaned : null;
  }

  function normalizeHashedAccountKey(val) {
    if (typeof val !== 'string') return null;
    const cleaned = val.trim().toLowerCase();
    return VALID_HASHED_ACCOUNT_RE.test(cleaned) ? cleaned : null;
  }

  function hashAccountEmail(rawEmail) {
    const email = normalizeAccountEmail(rawEmail);
    if (!email) return null;
    return `a_${sha256Hex(email).slice(0, 16)}`;
  }

  function isHashedAccountKey(acc) {
    return Boolean(normalizeHashedAccountKey(acc));
  }

  function isEmailAccountKey(acc) {
    return Boolean(normalizeHashedAccountKey(acc) || normalizeAccountEmail(acc));
  }

  function sanitizeAccountIndex(acc) {
    const s = String(acc ?? '').trim();
    return /^\d+$/.test(s) ? s : '0';
  }

  function isValidAccountKey(acc) {
    if (normalizeHashedAccountKey(acc)) return true;
    if (normalizeAccountEmail(acc)) return true;
    const s = String(acc ?? '').trim();
    return /^\d+$/.test(s);
  }

  function sanitizeAccountKey(acc) {
    const hashed = normalizeHashedAccountKey(acc);
    if (hashed) return hashed;
    const emailHash = hashAccountEmail(acc);
    if (emailHash) return emailHash;
    return sanitizeAccountIndex(acc);
  }

  function getMetaKeyForAccount(acc) {
    const key = sanitizeAccountKey(acc);
    return isHashedAccountKey(key) ? `gem_f_meta_${key}` : `${META_PREFIX}${key}`;
  }

  function parseAccountKeyFromMetaKey(metaKey) {
    if (typeof metaKey !== 'string') return null;
    if (metaKey.startsWith(HASH_META_PREFIX)) {
      return normalizeHashedAccountKey(metaKey.slice('gem_f_meta_'.length));
    }
    if (metaKey.startsWith(EMAIL_META_PREFIX)) {
      return hashAccountEmail(metaKey.slice(EMAIL_META_PREFIX.length));
    }
    if (metaKey.startsWith(META_PREFIX)) {
      const idx = metaKey.slice(META_PREFIX.length);
      return /^\d+$/.test(idx) ? idx : null;
    }
    return null;
  }

  function isMetaKey(key) {
    return parseAccountKeyFromMetaKey(key) !== null;
  }

  function getLocalCollapsedKeyForAccount(acc) {
    const key = sanitizeAccountKey(acc);
    return isHashedAccountKey(key)
      ? `gem_f_collapsed_${key}`
      : `${LOCAL_COLLAPSED_PREFIX}${key}`;
  }

  function getBookmarkAccountFolderTitle(acc) {
    const key = sanitizeAccountKey(acc);
    return isHashedAccountKey(key) ? key : `u${key}`;
  }

  function parseAccountKeyFromBookmarkFolderTitle(title) {
    if (typeof title !== 'string') return null;
    const trimmed = title.trim();
    if (!trimmed) return null;
    const hashed = normalizeHashedAccountKey(trimmed);
    if (hashed) return hashed;
    const emailHash = hashAccountEmail(trimmed);
    if (emailHash) return emailHash;
    const uMatch = trimmed.match(/^u(\d+)$/i);
    if (uMatch) return uMatch[1];
    return null;
  }

  function sanitizeConvId(id) {
    if (typeof id !== 'string') return null;
    const trimmed = id.trim();
    return VALID_CONV_ID_RE.test(trimmed) ? trimmed : null;
  }

  function isValidGeminiPath(path) {
    return typeof path === 'string' && VALID_GEMINI_PATH_RE.test(path);
  }

  function normalizeGeminiPath(rawPath, fallbackId = null) {
    if (typeof rawPath === 'string') {
      const clean = rawPath.trim().replace(/^\/u\/\d+(?=\/)/, '');
      if (VALID_GEMINI_PATH_RE.test(clean)) {
        return clean;
      }
    }
    const safeId = sanitizeConvId(fallbackId);
    return safeId ? `/app/${safeId}` : null;
  }

  function parseGeminiConversationUrl(rawUrl, ignorePrefixes = []) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    for (const prefix of ignorePrefixes) {
      if (prefix && rawUrl.startsWith(prefix)) return null;
    }
    try {
      const u = new URL(rawUrl);
      if (u.hostname !== 'gemini.google.com') return null;
      const cleanPath = u.pathname.replace(/^\/u\/\d+/, '');
      const appMatch = cleanPath.match(/^\/app\/([a-zA-Z0-9_-]+)/);
      if (appMatch) {
        const safeId = sanitizeConvId(appMatch[1]);
        if (safeId) return { id: safeId, path: `/app/${safeId}` };
      }
      const gemMatch = cleanPath.match(/^\/gem\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)/);
      if (gemMatch) {
        const safeId = sanitizeConvId(gemMatch[2]);
        if (safeId) return { id: safeId, path: `/gem/${gemMatch[1]}/${safeId}` };
      }
    } catch (_) {}
    return null;
  }

  function buildGeminiBookmarkUrl(acc, path, fallbackId = null) {
    const safePath = normalizeGeminiPath(path, fallbackId);
    if (!safePath) return null;
    const key = sanitizeAccountKey(acc);
    if (isHashedAccountKey(key)) {
      return `https://gemini.google.com${safePath}`;
    }
    const safeAcc = sanitizeAccountIndex(key);
    return `https://gemini.google.com/u/${safeAcc}${safePath}`;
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

  function sanitizeFolderId(rawId) {
    if (typeof rawId !== 'string') return null;
    const trimmed = rawId.trim();
    return VALID_FOLDER_ID_RE.test(trimmed) ? trimmed : null;
  }

  /**
   * Non-destructively merges an imported JSON backup into existing storage data
   * while enforcing Chrome's 8 KB UTF-8 QUOTA_BYTES_PER_ITEM limit per key.
   */
  function mergeImportedFoldersPayload(existingAll, rawBackupPayload) {
    const existing = existingAll && typeof existingAll === 'object' ? existingAll : {};
    const raw =
      rawBackupPayload && typeof rawBackupPayload.data === 'object' && rawBackupPayload.data !== null
        ? rawBackupPayload.data
        : rawBackupPayload;

    if (!raw || typeof raw !== 'object') {
      return { payload: {}, importedFolders: 0, importedChats: 0, skippedOversizedChats: 0 };
    }

    // 1. Snapshot existing accounts & folders from storage
    const accounts = new Map(); // acc -> { order: [], foldersById: Map, folderByNormName: Map }
    const usedFolderIds = new Set();

    const ensureAccount = (acc) => {
      const cleanAcc = sanitizeAccountKey(acc);
      if (!accounts.has(cleanAcc)) {
        accounts.set(cleanAcc, {
          order: [],
          foldersById: new Map(),
          folderByNormName: new Map()
        });
      }
      return accounts.get(cleanAcc);
    };

    const cleanFolderItems = (rawItems, maxCount = 500) => {
      const out = [];
      const seen = new Set();
      if (!Array.isArray(rawItems)) return out;
      for (const it of rawItems.slice(0, maxCount)) {
        if (!it || typeof it.id !== 'string') continue;
        const safeId = sanitizeConvId(it.id);
        const safePath = normalizeGeminiPath(it.path, safeId);
        if (!safeId || !safePath || seen.has(safeId)) continue;
        seen.add(safeId);
        out.push({
          id: safeId,
          title: sanitizeTitle(it.title, 90) || 'Untitled chat',
          path: safePath
        });
      }
      return out;
    };

    for (const [k, v] of Object.entries(existing)) {
      const acc = parseAccountKeyFromMetaKey(k);
      if (!acc || !v || !Array.isArray(v.order)) continue;
      const bucket = ensureAccount(acc);
      for (const fid of v.order) {
        if (typeof fid !== 'string' || bucket.foldersById.has(fid)) continue;
        const rawItem = existing[`${ITEM_PREFIX}${fid}`];
        if (!rawItem || typeof rawItem !== 'object' || typeof rawItem.name !== 'string') continue;
        const folder = {
          id: fid,
          acc,
          name: sanitizeTitle(rawItem.name, 60) || 'Folder',
          color: isValidHexColor(rawItem.color) ? rawItem.color.toLowerCase() : '#3b82f6',
          items: cleanFolderItems(rawItem.items, 1000)
        };
        bucket.order.push(fid);
        bucket.foldersById.set(fid, folder);
        usedFolderIds.add(fid);
        const norm = normalizeName(folder.name);
        if (norm && !bucket.folderByNormName.has(norm)) {
          bucket.folderByNormName.set(norm, folder);
        }
      }
    }

    // 2. Collect imported folders ordered by any imported meta keys first, then standalone items
    const importedMetaEntries = [];
    const importedItemsById = new Map();

    for (const [k, v] of Object.entries(raw)) {
      const acc = parseAccountKeyFromMetaKey(k);
      if (acc && v && Array.isArray(v.order)) {
        importedMetaEntries.push({
          acc,
          order: v.order.filter((id) => typeof id === 'string').slice(0, 100)
        });
      } else if (k.startsWith(ITEM_PREFIX) && v && typeof v === 'object' && typeof v.name === 'string') {
        const fid = sanitizeFolderId(typeof v.id === 'string' ? v.id : k.slice(ITEM_PREFIX.length));
        if (!fid) continue;
        importedItemsById.set(fid, {
          id: fid,
          acc: isValidAccountKey(v.acc) ? sanitizeAccountKey(v.acc) : null,
          name: sanitizeTitle(v.name, 60) || 'Folder',
          color: isValidHexColor(v.color) ? v.color.toLowerCase() : '#3b82f6',
          items: cleanFolderItems(v.items, 500)
        });
      }
    }

    const orderedImports = [];
    const consumedImportIds = new Set();
    for (const meta of importedMetaEntries) {
      for (const fid of meta.order) {
        const rec = importedItemsById.get(fid);
        if (!rec || consumedImportIds.has(fid)) continue;
        consumedImportIds.add(fid);
        orderedImports.push({ ...rec, acc: meta.acc });
      }
    }
    for (const [fid, rec] of importedItemsById.entries()) {
      if (consumedImportIds.has(fid)) continue;
      consumedImportIds.add(fid);
      orderedImports.push({ ...rec, acc: rec.acc || '0' });
    }

    // 3. Merge imported folders & enforce 8 KB UTF-8 limit per folder item & meta key
    const dirtyAccounts = new Set();
    const dirtyFolderIds = new Set();
    let importedFolders = 0;
    let importedChats = 0;
    let skippedOversizedChats = 0;

    for (const imp of orderedImports) {
      const bucket = ensureAccount(imp.acc);
      const norm = normalizeName(imp.name);
      const existingFolder =
        bucket.foldersById.get(imp.id) || (norm ? bucket.folderByNormName.get(norm) : null);

      if (existingFolder) {
        const seenIds = new Set(existingFolder.items.map((it) => it.id));
        const itemKey = `${ITEM_PREFIX}${existingFolder.id}`;
        let addedToExisting = false;
        for (const chat of imp.items) {
          if (seenIds.has(chat.id)) continue;
          existingFolder.items.push(chat);
          if (estimateSyncItemBytes(itemKey, existingFolder) > MAX_SYNC_ITEM_BYTES) {
            existingFolder.items.pop();
            skippedOversizedChats++;
            continue;
          }
          seenIds.add(chat.id);
          importedChats++;
          addedToExisting = true;
        }
        if (addedToExisting) {
          dirtyAccounts.add(imp.acc);
          dirtyFolderIds.add(existingFolder.id);
        }
        importedFolders++;
        continue;
      }

      let targetId = imp.id;
      if (usedFolderIds.has(targetId)) {
        targetId = generateFolderId();
      }
      const itemKey = `${ITEM_PREFIX}${targetId}`;
      const newFolder = {
        id: targetId,
        acc: imp.acc,
        name: imp.name,
        color: imp.color,
        items: []
      };

      for (const chat of imp.items) {
        newFolder.items.push(chat);
        if (estimateSyncItemBytes(itemKey, newFolder) > MAX_SYNC_ITEM_BYTES) {
          newFolder.items.pop();
          skippedOversizedChats++;
          continue;
        }
        importedChats++;
      }

      if (estimateSyncItemBytes(itemKey, newFolder) > MAX_SYNC_ITEM_BYTES) {
        continue;
      }

      const candidateOrder = [...bucket.order, targetId];
      const metaKey = getMetaKeyForAccount(imp.acc);
      if (estimateSyncItemBytes(metaKey, { v: 1, order: candidateOrder }) > MAX_SYNC_ITEM_BYTES) {
        continue;
      }

      bucket.order.push(targetId);
      bucket.foldersById.set(targetId, newFolder);
      if (norm && !bucket.folderByNormName.has(norm)) {
        bucket.folderByNormName.set(norm, newFolder);
      }
      usedFolderIds.add(targetId);
      dirtyAccounts.add(imp.acc);
      dirtyFolderIds.add(targetId);
      importedFolders++;
    }

    const payload = {};
    for (const acc of dirtyAccounts) {
      const bucket = accounts.get(acc);
      if (!bucket) continue;
      payload[getMetaKeyForAccount(acc)] = {
        v: 1,
        order: bucket.order
      };
      for (const fid of bucket.order) {
        if (!dirtyFolderIds.has(fid)) continue;
        const folder = bucket.foldersById.get(fid);
        if (folder) {
          payload[`${ITEM_PREFIX}${fid}`] = folder;
        }
      }
    }

    return { payload, importedFolders, importedChats, skippedOversizedChats };
  }

  globalRoot.GeminiFoldersCommon = {
    version: VERSION,
    META_PREFIX,
    HASH_META_PREFIX,
    EMAIL_META_PREFIX,
    ITEM_PREFIX,
    LOCAL_COLLAPSED_PREFIX,
    LOCAL_HASH_COLLAPSED_PREFIX,
    LOCAL_EMAIL_COLLAPSED_PREFIX,
    LOCAL_ACCOUNT_MAP_KEY,
    MAX_SYNC_ITEM_BYTES,
    FOLDER_COLORS,
    getFolderStorage,
    storageGet,
    storageSet,
    storageRemove,
    utf8ByteLength,
    estimateSyncItemBytes,
    sha256Hex,
    normalizeName,
    sanitizeTitle,
    isValidHexColor,
    normalizeAccountEmail,
    normalizeHashedAccountKey,
    hashAccountEmail,
    isHashedAccountKey,
    isEmailAccountKey,
    sanitizeAccountIndex,
    isValidAccountKey,
    sanitizeAccountKey,
    getMetaKeyForAccount,
    parseAccountKeyFromMetaKey,
    isMetaKey,
    getLocalCollapsedKeyForAccount,
    getBookmarkAccountFolderTitle,
    parseAccountKeyFromBookmarkFolderTitle,
    sanitizeConvId,
    sanitizeFolderId,
    isValidGeminiPath,
    normalizeGeminiPath,
    parseGeminiConversationUrl,
    buildGeminiBookmarkUrl,
    pickDeterministicColor,
    generateFolderId,
    mergeImportedFoldersPayload
  };
})();
