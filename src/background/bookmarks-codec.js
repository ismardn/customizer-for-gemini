(() => {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : self;
  const common = globalRoot.GeminiFoldersCommon;
  if (!common) return;

  const { normalizeName, isValidHexColor, isValidAccountKey, sanitizeAccountKey } = common;

  // Clean zero-network about:blank URL using lowercase RFC 4648 Base32 (a-z2-7) so Chromium/Brave
  // Sync URL case-folding can never corrupt the serialized payload.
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

  function getSettingsLib() {
    return globalRoot.GeminiCustomizerSettings || null;
  }

  function isSettingsBookmarkUrl(url) {
    if (typeof url !== 'string') return false;
    const lower = url.toLowerCase();
    return ALL_SETTINGS_PREFIXES.some((prefix) => lower.startsWith(prefix));
  }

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
      delete normalized.ui.activeAppearanceSubtab;
      delete normalized.ui.previewTheme;
    }
    return normalized;
  }

  function normalizeQuotaPrefs(rawInterval, rawThreshold) {
    const parsedInterval = parseInt(rawInterval, 10);
    const parsedThreshold = parseInt(rawThreshold, 10);
    const refreshInterval =
      !isNaN(parsedInterval) && parsedInterval >= 0 && parsedInterval <= 1440 ? parsedInterval : 0;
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
    const cleaned = String(b32 || '')
      .toLowerCase()
      .replace(/=+$/, '');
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
    if (!rawUrl || typeof rawUrl !== 'string' || rawUrl.length > MAX_SETTINGS_URL_LENGTH) {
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

  /**
   * Shared tie-breaking rule for duplicate Settings bookmarks:
   * Prefer higher updatedAt; on equal updatedAt, prefer non-legacy prefix & Base32 encoding.
   */
  function isPreferredConfig(candidate, currentBest) {
    if (!candidate) return false;
    if (!currentBest) return true;
    if (candidate.updatedAt !== currentBest.updatedAt) {
      return candidate.updatedAt > currentBest.updatedAt;
    }
    if (!candidate.isLegacyPrefix && currentBest.isLegacyPrefix) return true;
    if (candidate.isLegacyPrefix && !currentBest.isLegacyPrefix) return false;
    if (!candidate.isLegacyEncoding && currentBest.isLegacyEncoding) return true;
    return false;
  }

  globalRoot.GeminiBookmarksCodec = {
    SETTINGS_URL_PREFIX,
    ALL_SETTINGS_PREFIXES,
    isSettingsBookmarkUrl,
    stableStringify,
    stripDeviceLocalFields,
    normalizeQuotaPrefs,
    buildQuotaPrefsSignature,
    buildSettingsSignature,
    getDefaultSignatures,
    extractFolderColors,
    encodeConfigBookmarkUrl,
    decodeConfigBookmarkUrl,
    isPreferredConfig
  };
})();
