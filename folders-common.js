(() => {
  'use strict';

  const VERSION = 2;
  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiFoldersCommon && globalRoot.GeminiFoldersCommon.version >= VERSION) {
    return;
  }

  const META_PREFIX = 'gem_f_meta_u';
  const EMAIL_META_PREFIX = 'gem_f_meta_e_';
  const ITEM_PREFIX = 'gem_f_item_';
  const LOCAL_COLLAPSED_PREFIX = 'gem_f_collapsed_u';
  const LOCAL_EMAIL_COLLAPSED_PREFIX = 'gem_f_collapsed_e_';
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
  const VALID_GEMINI_PATH_RE = /^\/(?!\/)(?:app|gem)\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
  const VALID_ACCOUNT_EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;

  const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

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

  function isEmailAccountKey(acc) {
    return Boolean(normalizeAccountEmail(acc));
  }

  function sanitizeAccountIndex(acc) {
    const s = String(acc ?? '').trim();
    return /^\d+$/.test(s) ? s : '0';
  }

  function isValidAccountKey(acc) {
    if (normalizeAccountEmail(acc)) return true;
    const s = String(acc ?? '').trim();
    return /^\d+$/.test(s);
  }

  function sanitizeAccountKey(acc) {
    const email = normalizeAccountEmail(acc);
    if (email) return email;
    return sanitizeAccountIndex(acc);
  }

  function getMetaKeyForAccount(acc) {
    const key = sanitizeAccountKey(acc);
    return isEmailAccountKey(key) ? `${EMAIL_META_PREFIX}${key}` : `${META_PREFIX}${key}`;
  }

  function parseAccountKeyFromMetaKey(metaKey) {
    if (typeof metaKey !== 'string') return null;
    if (metaKey.startsWith(EMAIL_META_PREFIX)) {
      return normalizeAccountEmail(metaKey.slice(EMAIL_META_PREFIX.length));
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
    return isEmailAccountKey(key)
      ? `${LOCAL_EMAIL_COLLAPSED_PREFIX}${key}`
      : `${LOCAL_COLLAPSED_PREFIX}${key}`;
  }

  function getBookmarkAccountFolderTitle(acc) {
    const key = sanitizeAccountKey(acc);
    return isEmailAccountKey(key) ? key : `u${key}`;
  }

  function parseAccountKeyFromBookmarkFolderTitle(title) {
    if (typeof title !== 'string') return null;
    const trimmed = title.trim();
    if (!trimmed) return null;
    const email = normalizeAccountEmail(trimmed);
    if (email) return email;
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
    const email = normalizeAccountEmail(acc);
    if (email) {
      const encodedEmail = encodeURIComponent(email).replace(/%40/g, '@');
      return `https://gemini.google.com${safePath}?authuser=${encodedEmail}`;
    }
    const safeAcc = sanitizeAccountIndex(acc);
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

  globalRoot.GeminiFoldersCommon = {
    version: VERSION,
    META_PREFIX,
    EMAIL_META_PREFIX,
    ITEM_PREFIX,
    LOCAL_COLLAPSED_PREFIX,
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
    normalizeName,
    sanitizeTitle,
    isValidHexColor,
    normalizeAccountEmail,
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
    isValidGeminiPath,
    normalizeGeminiPath,
    parseGeminiConversationUrl,
    buildGeminiBookmarkUrl,
    pickDeterministicColor,
    generateFolderId
  };
})();
