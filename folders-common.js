(() => {
  'use strict';

  const VERSION = 1;
  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  if (globalRoot.GeminiFoldersCommon && globalRoot.GeminiFoldersCommon.version >= VERSION) {
    return;
  }

  const META_PREFIX = 'gem_f_meta_u';
  const ITEM_PREFIX = 'gem_f_item_';
  const LOCAL_COLLAPSED_PREFIX = 'gem_f_collapsed_u';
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

  function sanitizeAccountIndex(acc) {
    const s = String(acc ?? '').trim();
    return /^\d+$/.test(s) ? s : '0';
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
    const safeAcc = sanitizeAccountIndex(acc);
    const safePath = normalizeGeminiPath(path, fallbackId);
    if (!safePath) return null;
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
    ITEM_PREFIX,
    LOCAL_COLLAPSED_PREFIX,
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
    sanitizeAccountIndex,
    sanitizeConvId,
    isValidGeminiPath,
    normalizeGeminiPath,
    parseGeminiConversationUrl,
    buildGeminiBookmarkUrl,
    pickDeterministicColor,
    generateFolderId
  };
})();
