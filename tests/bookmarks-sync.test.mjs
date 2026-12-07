import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

const NEW_CONFIG_PREFIX = 'about:blank#customizer-for-gemini-configuration=';
const LEGACY_CONFIG_PREFIX = 'about:blank#gem-cfg=';
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

function encodeBase64Url(str) {
  return Buffer.from(str, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function encodeBase32(str) {
  const bytes = Buffer.from(str, 'utf8');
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
  return Buffer.from(bytes).toString('utf8');
}

function decodeConfigPayloadFromUrl(url) {
  const lower = url.toLowerCase();
  const prefix = lower.startsWith(NEW_CONFIG_PREFIX)
    ? NEW_CONFIG_PREFIX
    : lower.startsWith(LEGACY_CONFIG_PREFIX)
      ? LEGACY_CONFIG_PREFIX
      : null;
  assert.ok(prefix, `Unexpected config bookmark URL prefix: ${url}`);
  const encoded = url.slice(prefix.length);
  if (encoded.toLowerCase().startsWith('b32.')) {
    return JSON.parse(decodeBase32(encoded.slice(4)));
  }
  let b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
}

function buildConfigUrl(payload, prefix = NEW_CONFIG_PREFIX, { legacyBase64 = false } = {}) {
  const body = legacyBase64
    ? encodeBase64Url(JSON.stringify(payload))
    : `b32.${encodeBase32(JSON.stringify(payload))}`;
  return `${prefix}${body}`;
}

function createSyncEnv(t, { localStorage = {}, syncStorage = {}, bookmarksPermissionGranted = true, fixedNow = 1700000000000 } = {}) {
  const env = createExtensionSandbox({
    scripts: [
      'src/shared/utils.js',
      'src/shared/settings.js',
      'src/shared/folders-common.js',
      'src/background/bookmarks-codec.js',
      'src/background/bookmarks-tree.js',
      'src/background/bookmarks-sync.js'
    ],
    chromeOptions: {
      localStorage,
      syncStorage,
      bookmarksPermissionGranted
    },
    fixedNow
  });
  t.after(() => env.cleanup());
  return {
    env,
    chrome: env.chrome,
    settingsLib: env.context.GeminiCustomizerSettings,
    sync: env.context.GeminiBookmarksSync
  };
}

function makeDefaultSettings(envSettingsLib, overrides = {}) {
  const base = toHost(envSettingsLib.cloneDefaults());
  return {
    ...base,
    ...overrides,
    folders: { ...base.folders, ...(overrides.folders || {}) },
    chatWidth: { ...base.chatWidth, ...(overrides.chatWidth || {}) },
    chatBg: { ...base.chatBg, ...(overrides.chatBg || {}) },
    modelSwitcher: { ...base.modelSwitcher, ...(overrides.modelSwitcher || {}) },
    ui: { ...base.ui, ...(overrides.ui || {}) }
  };
}

async function getSyncRootSubtree(chrome) {
  const tree = await chrome.bookmarks.getTree();
  const other = tree[0].children.find((c) => c.id === '2');
  return other.children.find((c) => c.title === 'Customizer for Gemini Sync') || null;
}

describe('bookmarks-sync.js', () => {
  it('refuses to sync when disabled or when bookmarks permission is missing', async (t) => {
    const { sync: disabledSync } = createSyncEnv(t, {
      localStorage: {
        customizerSettings: { folders: { bookmarksSyncEnabled: false } }
      },
      bookmarksPermissionGranted: true
    });
    assert.deepStrictEqual(toHost(await disabledSync.runSync('merge')), {
      ok: false,
      reason: 'disabled_or_no_permission'
    });

    const { sync: noPermSync } = createSyncEnv(t, {
      localStorage: {
        customizerSettings: { folders: { bookmarksSyncEnabled: true } }
      },
      bookmarksPermissionGranted: false
    });
    assert.deepStrictEqual(toHost(await noPermSync.runSync('merge')), {
      ok: false,
      reason: 'disabled_or_no_permission'
    });
  });

  it('pushes folders and customized settings using the explicit configuration URL prefix (hashing email keys)', async (t) => {
    const { env, chrome, settingsLib, sync } = createSyncEnv(t, {
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true },
          chatWidth: { enabled: true, percent: 45, widenInput: true }
        },
        gem_settings_updated_at: 1700000005000,
        gem_settings_user_edited: true,
        refreshInterval: 15,
        promptRefreshThreshold: 5
      },
      syncStorage: {
        'gem_f_meta_e_alice@gmail.com': { v: 1, order: ['f_work'] },
        gem_f_item_f_work: {
          name: 'Work',
          color: '#10b981',
          items: [{ id: 'conv_123', title: 'Sprint Plan', path: '/app/conv_123' }]
        }
      }
    });
    const aliceHash = env.context.GeminiFoldersCommon.hashAccountEmail('alice@gmail.com');

    const res = toHost(await sync.runSync('push'));
    assert.deepStrictEqual(res, { ok: true, mode: 'push', settingsUpdated: false });

    const root = await getSyncRootSubtree(chrome);
    assert.ok(root, 'Root "Customizer for Gemini Sync" folder should exist in Other Bookmarks');
    assert.equal(sync.ROOT_FOLDER_TITLE, 'Customizer for Gemini Sync');
    assert.equal(sync.SETTINGS_BOOKMARK_TITLE, 'Settings');

    const configBookmark = root.children.find((c) => c.title === sync.SETTINGS_BOOKMARK_TITLE);
    assert.ok(configBookmark, 'Settings bookmark should exist');
    assert.ok(
      configBookmark.url.startsWith(`${NEW_CONFIG_PREFIX}b32.`),
      `Expected URL to start with ${NEW_CONFIG_PREFIX}b32.`
    );
    // Must be strictly lowercase so Chromium/Brave about:blank case-folding never corrupts it
    assert.equal(configBookmark.url, configBookmark.url.toLowerCase());

    const payload = decodeConfigPayloadFromUrl(configBookmark.url);
    assert.equal(payload.t, 1700000005000);
    assert.equal(payload.s.chatWidth.enabled, true);
    assert.equal(payload.s.chatWidth.percent, 45);
    assert.equal(payload.s.folders.bookmarksSyncEnabled, undefined); // device-local field stripped
    assert.equal(payload.s.ui.activePopupTab, undefined); // device-local field stripped
    assert.deepStrictEqual(payload.q, { ri: 15, pt: 5 });
    assert.equal(payload.c[aliceHash].work, '#10b981');
    assert.equal(payload.c['alice@gmail.com'], undefined);

    const accNode = root.children.find((c) => c.title === aliceHash);
    assert.ok(accNode, 'Account folder should use opaque hashed title without plaintext email');
    assert.equal(accNode.children.length, 1);
    assert.equal(accNode.children[0].title, 'Work');
    assert.equal(
      accNode.children[0].children[0].url,
      'https://gemini.google.com/app/conv_123'
    );
    assert.ok(settingsLib);
  });

  it('pushes updatedAt=0 for an untouched default install so it never clobbers remote configs', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t);
    const untouchedDefaults = makeDefaultSettings(settingsLib, {
      folders: { bookmarksSyncEnabled: true }
    });
    await chrome.storage.local.set({
      customizerSettings: untouchedDefaults
    });

    const res = toHost(await sync.runSync('push'));
    assert.equal(res.ok, true);

    const root = await getSyncRootSubtree(chrome);
    const configBookmark = root.children.find((c) => c.title === sync.SETTINGS_BOOKMARK_TITLE);
    assert.ok(configBookmark);
    const payload = decodeConfigPayloadFromUrl(configBookmark.url);
    assert.equal(payload.t, 0);
  });

  it('migrates legacy about:blank#gem-cfg= bookmarks and lets untouched defaults adopt remote settings', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700000100000
    });

    // Seed local with untouched default settings (sync just turned on)
    const untouchedDefaults = makeDefaultSettings(settingsLib, {
      folders: { bookmarksSyncEnabled: true },
      ui: { activePopupTab: 'modules', previewTheme: 'dark' }
    });
    await chrome.storage.local.set({
      customizerSettings: untouchedDefaults
    });

    // Seed remote bookmark with legacy #gem-cfg= prefix and customized settings
    const remoteSettings = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 40, widenInput: true },
      chatBg: { enabled: true, color: '#131314' }
    });
    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: buildConfigUrl(
        {
          v: 1,
          t: 1690000000000, // older timestamp than fixedNow
          s: remoteSettings,
          c: {},
          q: { ri: 30, pt: 10 }
        },
        LEGACY_CONFIG_PREFIX,
        { legacyBase64: true }
      )
    });

    const res = toHost(await sync.runSync('merge'));
    assert.equal(res.ok, true);
    assert.equal(res.settingsUpdated, true);

    // Local storage adopted remote settings + quota prefs while preserving activePopupTab & bookmarksSyncEnabled
    const localAfter = chrome.storage.local.dump();
    assert.equal(localAfter.customizerSettings.chatWidth.enabled, true);
    assert.equal(localAfter.customizerSettings.chatWidth.percent, 40);
    assert.equal(localAfter.customizerSettings.chatBg.enabled, true);
    assert.equal(localAfter.customizerSettings.folders.bookmarksSyncEnabled, true);
    assert.equal(localAfter.customizerSettings.ui.activePopupTab, 'modules');
    assert.equal(localAfter.refreshInterval, 30);
    assert.equal(localAfter.promptRefreshThreshold, 10);

    // Bookmark URL was automatically migrated away from legacy #gem-cfg= Base64URL to b32.
    const rootAfter = await getSyncRootSubtree(chrome);
    const migratedBookmark = rootAfter.children.find(
      (c) => c.title === sync.SETTINGS_BOOKMARK_TITLE
    );
    assert.ok(migratedBookmark.url.startsWith(`${NEW_CONFIG_PREFIX}b32.`));
  });

  it('survives Chromium/Brave URL case-folding (full lowercase or uppercase) and heals corrupted Base64URL', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700000950000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true }
        }
      }
    });

    const remoteSettings = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 35, widenInput: true },
      modelSwitcher: { defaultModel: 'Pro (Élevé)', defaultThinkingLevel: 'high', showToast: true }
    });
    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    const foldedUrl = buildConfigUrl({
      v: 1,
      t: 1700000900000,
      s: remoteSettings,
      c: {},
      q: { ri: 15, pt: 4 }
    }).toLowerCase();

    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: foldedUrl
    });

    const res = toHost(await sync.runSync('merge'));
    assert.equal(res.ok, true);
    assert.equal(res.settingsUpdated, true);
    const localDump = chrome.storage.local.dump();
    assert.equal(localDump.customizerSettings.chatWidth.percent, 35);
    assert.equal(localDump.customizerSettings.modelSwitcher.defaultModel, 'Pro (Élevé)');
    assert.equal(localDump.refreshInterval, 15);
    assert.equal(localDump.promptRefreshThreshold, 4);

    // Also verify a corrupted lowercased legacy Base64URL bookmark gets healed on push/merge
    const cfgNode = (await getSyncRootSubtree(chrome)).children.find(
      (c) => c.title === sync.SETTINGS_BOOKMARK_TITLE
    );
    await chrome.bookmarks.update(cfgNode.id, {
      url: `${NEW_CONFIG_PREFIX}eyj2ijoxlcjzijoieyjiif99` // corrupted lowercase base64
    });

    const healRes = toHost(await sync.runSync('merge'));
    assert.equal(healRes.ok, true);
    const healedNode = (await getSyncRootSubtree(chrome)).children.find(
      (c) => c.title === sync.SETTINGS_BOOKMARK_TITLE
    );
    assert.ok(healedNode.url.startsWith(`${NEW_CONFIG_PREFIX}b32.`));
    assert.equal(decodeConfigPayloadFromUrl(healedNode.url).s.chatWidth.percent, 35);
  });

  it('prevents stale remote configs from overwriting newer local edits during merge and pull', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700000200000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true },
          chatWidth: { enabled: true, percent: 60, widenInput: true }
        },
        gem_settings_updated_at: 1700000150000,
        gem_settings_user_edited: true
      }
    });

    const staleRemote = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 95, widenInput: true }
    });
    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: buildConfigUrl({
        v: 1,
        t: 1700000050000, // older than localUpdatedAt
        s: staleRemote,
        c: {},
        q: { ri: 5, pt: 1 }
      })
    });

    const pullRes = toHost(await sync.runSync('pull'));
    assert.equal(pullRes.ok, true);
    assert.equal(pullRes.settingsUpdated, false);
    assert.equal(chrome.storage.local.dump().customizerSettings.chatWidth.percent, 60);

    const mergeRes = toHost(await sync.runSync('merge'));
    assert.equal(mergeRes.ok, true);
    assert.equal(mergeRes.settingsUpdated, false);

    // Remote bookmark should now reflect the winning newer local width (60%)
    const rootAfter = await getSyncRootSubtree(chrome);
    const configBookmark = rootAfter.children.find((c) => c.title === sync.SETTINGS_BOOKMARK_TITLE);
    const payload = decodeConfigPayloadFromUrl(configBookmark.url);
    assert.equal(payload.s.chatWidth.percent, 60);
  });

  it('merges local and remote folders/chats bidirectionally without losing items and migrates legacy email bookmarks', async (t) => {
    const { env, chrome, settingsLib, sync } = createSyncEnv(t, {
      syncStorage: {
        'gem_f_meta_e_alice@gmail.com': { v: 1, order: ['f_local'] },
        gem_f_item_f_local: {
          name: 'Work',
          color: '#3b82f6',
          items: [{ id: 'chat_local_1', title: 'Local Chat', path: '/app/chat_local_1' }]
        }
      }
    });
    const aliceHash = env.context.GeminiFoldersCommon.hashAccountEmail('alice@gmail.com');

    await chrome.storage.local.set({
      customizerSettings: makeDefaultSettings(settingsLib, {
        folders: { bookmarksSyncEnabled: true }
      })
    });

    // Legacy remote bookmarks have plaintext email folder + ?authuser= URLs
    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    const accNode = await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: 'alice@gmail.com'
    });
    const workNode = await chrome.bookmarks.create({ parentId: accNode.id, title: 'Work' });
    await chrome.bookmarks.create({
      parentId: workNode.id,
      title: 'Remote Chat',
      url: 'https://gemini.google.com/app/chat_remote_2?authuser=alice@gmail.com'
    });
    const personalNode = await chrome.bookmarks.create({ parentId: accNode.id, title: 'Personal' });
    await chrome.bookmarks.create({
      parentId: personalNode.id,
      title: 'Recipe Ideas',
      url: 'https://gemini.google.com/app/chat_remote_3?authuser=alice@gmail.com'
    });

    const res = toHost(await sync.runSync('merge'));
    assert.equal(res.ok, true);
    assert.equal(res.folderCount, 2);
    assert.equal(res.chatCount, 3);

    const syncDump = chrome.storage.sync.dump();
    assert.equal(syncDump['gem_f_meta_e_alice@gmail.com'], undefined, 'Legacy plaintext email meta key should be migrated away');
    const meta = syncDump[`gem_f_meta_${aliceHash}`];
    assert.ok(meta);
    assert.equal(meta.order.length, 2);

    const folders = meta.order.map((fid) => syncDump[`gem_f_item_${fid}`]);
    const workFolder = folders.find((f) => f.name === 'Work');
    const personalFolder = folders.find((f) => f.name === 'Personal');
    assert.ok(workFolder);
    assert.ok(personalFolder);
    assert.deepStrictEqual(
      workFolder.items.map((it) => it.id).sort(),
      ['chat_local_1', 'chat_remote_2']
    );
    assert.deepStrictEqual(
      personalFolder.items.map((it) => it.id),
      ['chat_remote_3']
    );

    // Bookmark folder title & chat URLs were migrated to opaque hashed key without plaintext email
    const rootAfter = await getSyncRootSubtree(chrome);
    assert.equal(rootAfter.children.find((c) => c.title === 'alice@gmail.com'), undefined);
    const migratedAcc = rootAfter.children.find((c) => c.title === aliceHash);
    assert.ok(migratedAcc);
    const allUrls = migratedAcc.children.flatMap((f) => (f.children || []).map((ch) => ch.url));
    assert.ok(allUrls.every((u) => !u.includes('alice@gmail.com') && !u.includes('authuser=')));
  });

  it('never wipes local folders on pull if the "•" root bookmark folder is missing', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      syncStorage: {
        gem_f_meta_u0: { v: 1, order: ['f_safe'] },
        gem_f_item_f_safe: {
          name: 'Important',
          color: '#ef4444',
          items: [{ id: 'chat_keep', title: 'Keep Me', path: '/app/chat_keep' }]
        }
      }
    });

    await chrome.storage.local.set({
      customizerSettings: makeDefaultSettings(settingsLib, {
        folders: { bookmarksSyncEnabled: true }
      })
    });

    const res = toHost(await sync.runSync('pull'));
    assert.deepStrictEqual(res, {
      ok: true,
      mode: 'pull',
      changed: false,
      settingsUpdated: false,
      rootMissing: true
    });

    const syncDump = chrome.storage.sync.dump();
    assert.ok(syncDump.gem_f_item_f_safe, 'Local folder must remain intact');
    assert.equal(syncDump.gem_f_item_f_safe.items[0].id, 'chat_keep');
  });

  it('preserves user-created personal bookmarks placed inside the "•" subtree', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t);
    await chrome.storage.local.set({
      customizerSettings: makeDefaultSettings(settingsLib, {
        folders: { bookmarksSyncEnabled: true }
      })
    });

    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    const accNode = await chrome.bookmarks.create({ parentId: rootNode.id, title: 'u0' });
    const folderNode = await chrome.bookmarks.create({ parentId: accNode.id, title: 'Mixed' });
    await chrome.bookmarks.create({
      parentId: folderNode.id,
      title: 'Gemini Chat',
      url: 'https://gemini.google.com/u/0/app/chat_abc'
    });
    await chrome.bookmarks.create({
      parentId: folderNode.id,
      title: 'Personal Non-Gemini Link',
      url: 'https://example.com/my-personal-bookmark'
    });

    // Even when pushing empty local folders, the personal non-Gemini bookmark must never be deleted
    const res = toHost(await sync.runSync('push'));
    assert.equal(res.ok, true);

    const searchRes = await chrome.bookmarks.search({
      url: 'https://example.com/my-personal-bookmark'
    });
    assert.equal(searchRes.length, 1, 'Personal bookmark must be preserved');
  });

  it('marks gem_settings_user_edited on real local changes and handles simultaneous quota updates', async (t) => {
    const { env, chrome, settingsLib } = createSyncEnv(t, {
      fixedNow: 1700000500000
    });

    const defaults = makeDefaultSettings(settingsLib);
    await chrome.storage.local.set({ customizerSettings: defaults });

    // Writing normalized default quota values (0, 3) from undefined should NOT flag user_edited
    await chrome.storage.local.set({ refreshInterval: 0, promptRefreshThreshold: 3 });
    assert.equal(chrome.storage.local.dump().gem_settings_user_edited, undefined);

    // Changing a device-local field (same settings signature) AND a quota pref in the same
    // storage.local.set call must still process the quota pref change and flag user_edited.
    env.setNow(1700000600000);
    const sameSigSettings = makeDefaultSettings(settingsLib, {
      folders: { bookmarksSyncEnabled: true }
    });
    await chrome.storage.local.set({
      customizerSettings: sameSigSettings,
      refreshInterval: 10
    });

    const dump = chrome.storage.local.dump();
    assert.equal(dump.gem_settings_user_edited, true);
    assert.equal(dump.gem_settings_updated_at, 1700000600000);
  });

  it('does not overwrite newer remote defaultModel when a folder push runs on another device', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700000900000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true },
          modelSwitcher: { defaultModel: '', defaultThinkingLevel: '', showToast: true }
        },
        gem_settings_updated_at: 1700000100000,
        gem_settings_user_edited: true
      },
      syncStorage: {
        gem_f_meta_u0: { v: 1, order: ['f_new'] },
        gem_f_item_f_new: {
          name: 'New Folder',
          color: '#3b82f6',
          items: [{ id: 'chat_999', title: 'Fresh Chat', path: '/app/chat_999' }]
        }
      }
    });

    // Remote bookmark has newer settings (e.g. defaultModel = 'pro' from main machine)
    const newerRemote = makeDefaultSettings(settingsLib, {
      modelSwitcher: { defaultModel: 'pro', defaultThinkingLevel: 'high', showToast: true }
    });
    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: buildConfigUrl({
        v: 1,
        t: 1700000500000, // newer than localUpdatedAt (1700000100000)
        s: newerRemote,
        c: {},
        q: { ri: 0, pt: 3 }
      })
    });

    const res = toHost(await sync.runSync('push'));
    assert.deepStrictEqual(res, { ok: true, mode: 'push', settingsUpdated: true });

    // Local storage adopted the newer remote defaultModel instead of clobbering it
    const localDump = chrome.storage.local.dump();
    assert.equal(localDump.customizerSettings.modelSwitcher.defaultModel, 'pro');
    assert.equal(localDump.customizerSettings.modelSwitcher.defaultThinkingLevel, 'high');

    // Remote bookmark STILL preserves defaultModel = 'pro' alongside the newly pushed folder
    const rootAfter = await getSyncRootSubtree(chrome);
    const configBookmark = rootAfter.children.find((c) => c.title === sync.SETTINGS_BOOKMARK_TITLE);
    const payload = decodeConfigPayloadFromUrl(configBookmark.url);
    assert.equal(payload.s.modelSwitcher.defaultModel, 'pro');
    assert.equal(payload.s.modelSwitcher.defaultThinkingLevel, 'high');
    assert.equal(payload.t, 1700000500000);
  });

  it('does not revert local edits on pull when remote timestamp equals local timestamp', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700000500000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true },
          modelSwitcher: { defaultModel: 'pro', defaultThinkingLevel: 'high', showToast: true }
        },
        gem_settings_updated_at: 1700000400000,
        gem_settings_user_edited: true
      }
    });

    const sameTsRemote = makeDefaultSettings(settingsLib, {
      modelSwitcher: { defaultModel: '', defaultThinkingLevel: '', showToast: true }
    });
    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: buildConfigUrl({
        v: 1,
        t: 1700000400000, // equal to localUpdatedAt
        s: sameTsRemote,
        c: {},
        q: { ri: 0, pt: 3 }
      })
    });

    const res = toHost(await sync.runSync('pull'));
    assert.equal(res.ok, true);
    assert.equal(res.settingsUpdated, false);
    assert.equal(chrome.storage.local.dump().customizerSettings.modelSwitcher.defaultModel, 'pro');
  });

  it('does not ignore a genuine user edit made right after a pull', async (t) => {
    const { env, chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700000500000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true }
        }
      }
    });

    const remoteSettings = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 70, widenInput: true }
    });
    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: buildConfigUrl({
        v: 1,
        t: 1700000450000,
        s: remoteSettings,
        c: {},
        q: { ri: 0, pt: 3 }
      })
    });

    const pullRes = toHost(await sync.runSync('pull'));
    assert.equal(pullRes.settingsUpdated, true);

    // 100ms later (well inside the 800ms echo window), user sets defaultModel = 'flash'
    env.setNow(1700000500100);
    const userEdited = makeDefaultSettings(settingsLib, {
      folders: { bookmarksSyncEnabled: true },
      chatWidth: { enabled: true, percent: 70, widenInput: true },
      modelSwitcher: { defaultModel: 'flash', defaultThinkingLevel: '', showToast: true }
    });
    await chrome.storage.local.set({ customizerSettings: userEdited });

    const dump = chrome.storage.local.dump();
    assert.equal(dump.gem_settings_user_edited, true);
    assert.equal(dump.gem_settings_updated_at, 1700000500100);
  });

  it('keeps the newest config bookmark when duplicate settings bookmarks exist in "•"', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700000800000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true }
        }
      }
    });

    const oldRemote = makeDefaultSettings(settingsLib, {
      modelSwitcher: { defaultModel: 'flash', defaultThinkingLevel: '', showToast: true }
    });
    const newRemote = makeDefaultSettings(settingsLib, {
      modelSwitcher: { defaultModel: 'pro', defaultThinkingLevel: 'high', showToast: true }
    });

    const rootNode = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    // Put the OLDER bookmark at index 0 and the NEWER one at index 1
    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: buildConfigUrl({ v: 1, t: 1700000100000, s: oldRemote, c: {}, q: { ri: 0, pt: 3 } })
    });
    await chrome.bookmarks.create({
      parentId: rootNode.id,
      title: sync.SETTINGS_BOOKMARK_TITLE,
      url: buildConfigUrl({ v: 1, t: 1700000700000, s: newRemote, c: {}, q: { ri: 0, pt: 3 } })
    });

    const res = toHost(await sync.runSync('merge'));
    assert.equal(res.ok, true);
    assert.equal(res.settingsUpdated, true);
    assert.equal(chrome.storage.local.dump().customizerSettings.modelSwitcher.defaultModel, 'pro');

    const rootAfter = await getSyncRootSubtree(chrome);
    const cfgNodes = rootAfter.children.filter((c) => c.title === sync.SETTINGS_BOOKMARK_TITLE);
    assert.equal(cfgNodes.length, 1);
    const payload = decodeConfigPayloadFromUrl(cfgNodes[0].url);
    assert.equal(payload.s.modelSwitcher.defaultModel, 'pro');
  });

  it('auto-pulls updated settings when chrome.bookmarks.onChanged fires from browser sync', async (t) => {
    const { env, chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700001000000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true }
        }
      }
    });

    // Initial push creates the "•" root and config bookmark
    await sync.runSync('push');
    const root = await getSyncRootSubtree(chrome);
    const cfgNode = root.children.find((c) => c.title === sync.SETTINGS_BOOKMARK_TITLE);
    assert.ok(cfgNode);

    // Advance mock clock past ignoreBookmarkEventsUntil (450ms) so simulated browser sync is processed
    env.setNow(1700001001000);

    // Simulate Brave/Chrome Sync updating the config bookmark URL from another device
    const syncedRemote = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 42, widenInput: true },
      modelSwitcher: { defaultModel: 'pro', defaultThinkingLevel: 'high', showToast: true }
    });
    await chrome.bookmarks.update(cfgNode.id, {
      url: buildConfigUrl({
        v: 1,
        t: 1700001005000,
        s: syncedRemote,
        c: {},
        q: { ri: 20, pt: 6 }
      }).toLowerCase()
    });

    // triggerDebouncedPull() runs after 700ms
    await new Promise((r) => setTimeout(r, 850));

    const localDump = chrome.storage.local.dump();
    assert.equal(localDump.customizerSettings.chatWidth.percent, 42);
    assert.equal(localDump.customizerSettings.modelSwitcher.defaultModel, 'pro');
    assert.equal(localDump.customizerSettings.modelSwitcher.defaultThinkingLevel, 'high');
    assert.equal(localDump.refreshInterval, 20);
    assert.equal(localDump.promptRefreshThreshold, 6);
  });

  it('consolidates duplicate "•" root folders during push without losing conversations', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true }
        }
      },
      syncStorage: {
        gem_f_meta_u0: { v: 1, order: ['f_main'] },
        gem_f_item_f_main: {
          name: 'Dev',
          color: '#3b82f6',
          items: [{ id: 'chat_main_1', title: 'Main Chat', path: '/app/chat_main_1' }]
        }
      }
    });

    // Primary root + duplicate root created by Sync race
    const root1 = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    const acc1 = await chrome.bookmarks.create({ parentId: root1.id, title: 'u0' });
    const f1 = await chrome.bookmarks.create({ parentId: acc1.id, title: 'Dev' });
    await chrome.bookmarks.create({
      parentId: f1.id,
      title: 'Main Chat',
      url: 'https://gemini.google.com/u/0/app/chat_main_1'
    });

    const root2 = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    const acc2 = await chrome.bookmarks.create({ parentId: root2.id, title: 'u0' });
    const f2 = await chrome.bookmarks.create({ parentId: acc2.id, title: 'Dev' });
    await chrome.bookmarks.create({
      parentId: f2.id,
      title: 'Dup Root Chat',
      url: 'https://gemini.google.com/u/0/app/chat_dup_2'
    });

    const res = toHost(await sync.runSync('push'));
    assert.equal(res.ok, true);
    assert.ok(settingsLib);

    // Only one "Customizer for Gemini Sync" root should remain in Other Bookmarks, containing BOTH chats
    const tree = await chrome.bookmarks.getTree();
    const bar = tree[0].children.find((c) => c.id === '1');
    const other = tree[0].children.find((c) => c.id === '2');
    assert.equal(bar.children.filter((c) => c.title === '•').length, 0);
    const roots = other.children.filter((c) => c.title === 'Customizer for Gemini Sync');
    assert.equal(roots.length, 1);

    const syncDump = chrome.storage.sync.dump();
    const devFolder = syncDump.gem_f_item_f_main;
    assert.deepStrictEqual(
      devFolder.items.map((it) => it.id).sort(),
      ['chat_dup_2', 'chat_main_1']
    );
  });

  it('migrates legacy "•" folder from Bookmarks Bar to "Customizer for Gemini Sync" in Other Bookmarks and renames Settings bookmark', async (t) => {
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: 1700002000000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 12,
          folders: { bookmarksSyncEnabled: true }
        }
      }
    });

    const remoteSettings = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 75, widenInput: true }
    });
    const legacyRoot = await chrome.bookmarks.create({ parentId: '1', title: '•' });
    await chrome.bookmarks.create({
      parentId: legacyRoot.id,
      title: 'Customizer for Gemini — Settings',
      url: buildConfigUrl({
        v: 1,
        t: 1700001900000,
        s: remoteSettings,
        c: {},
        q: { ri: 0, pt: 3 }
      })
    });

    const res = toHost(await sync.runSync('merge'));
    assert.equal(res.ok, true);
    assert.equal(res.settingsUpdated, true);

    const tree = await chrome.bookmarks.getTree();
    const bar = tree[0].children.find((c) => c.id === '1');
    const other = tree[0].children.find((c) => c.id === '2');
    assert.equal(bar.children.length, 0, 'Bookmarks Bar should no longer contain legacy "•" folder');

    const migratedRoot = other.children.find((c) => c.title === 'Customizer for Gemini Sync');
    assert.ok(migratedRoot, 'Migrated folder should live in Other Bookmarks');
    const settingsNode = migratedRoot.children.find((c) => c.title === 'Settings');
    assert.ok(settingsNode, 'Config bookmark should be renamed to "Settings"');
    assert.equal(chrome.storage.local.dump().customizerSettings.chatWidth.percent, 75);
  });

  it('round-trips quickPills and per-model quota prompt overrides through Settings bookmark sync', async (t) => {
    const envA = createSyncEnv(t, { fixedNow: 1700003000000 });
    const customSettings = makeDefaultSettings(envA.settingsLib, {
      folders: { hideFiledInRecents: true, bookmarksSyncEnabled: true },
      modelSwitcher: {
        defaultModel: 'neon',
        defaultThinkingLevel: 'high',
        showToast: true,
        quickPillsEnabled: true,
        quickPills: [
          { id: 'pill_hy', label: 'Hydrogen', model: 'hydrogen', thinkingLevel: '', color: '#10b981' },
          { id: 'pill_ne', label: 'Neon High', model: 'neon', thinkingLevel: 'high', color: '#8b5cf6' }
        ]
      },
      quota: {
        modelPromptThresholds: {
          hydrogen: 5,
          neon: 3
        }
      }
    });

    await envA.chrome.storage.local.set({
      customizerSettings: customSettings,
      gem_settings_updated_at: 1700003000000,
      gem_settings_user_edited: true
    });

    const pushRes = toHost(await envA.sync.runSync('push'));
    assert.equal(pushRes.ok, true);

    const root = await getSyncRootSubtree(envA.chrome);
    const configBookmark = root.children.find((c) => c.title === 'Settings');
    assert.ok(configBookmark, 'Settings bookmark should exist');

    const decoded = decodeConfigPayloadFromUrl(configBookmark.url);
    assert.equal(decoded.s.modelSwitcher.quickPillsEnabled, true);
    assert.deepStrictEqual(decoded.s.modelSwitcher.quickPills, [
      { id: 'pill_hy', label: 'Hydrogen', model: 'hydrogen', thinkingLevel: '', color: '#10b981' },
      { id: 'pill_ne', label: 'Neon High', model: 'neon', thinkingLevel: 'high', color: '#8b5cf6' }
    ]);
    assert.deepStrictEqual(decoded.s.quota.modelPromptThresholds, {
      hydrogen: 5,
      neon: 3
    });

    // Pull on a fresh device B and confirm settings hydrate cleanly
    const envB = createSyncEnv(t, {
      fixedNow: 1700003100000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          folders: { bookmarksSyncEnabled: true }
        }
      }
    });
    const remoteRoot = await envB.chrome.bookmarks.create({
      parentId: '2',
      title: 'Customizer for Gemini Sync'
    });
    await envB.chrome.bookmarks.create({
      parentId: remoteRoot.id,
      title: 'Settings',
      url: configBookmark.url
    });
    const pullRes = toHost(await envB.sync.runSync('pull'));
    assert.equal(pullRes.ok, true);
    assert.equal(pullRes.settingsUpdated, true);

    const pulled = envB.chrome.storage.local.dump().customizerSettings;
    assert.equal(pulled.modelSwitcher.quickPillsEnabled, true);
    assert.deepStrictEqual(pulled.modelSwitcher.quickPills, [
      { id: 'pill_hy', label: 'Hydrogen', model: 'hydrogen', thinkingLevel: '', color: '#10b981' },
      { id: 'pill_ne', label: 'Neon High', model: 'neon', thinkingLevel: 'high', color: '#8b5cf6' }
    ]);
    assert.deepStrictEqual(pulled.quota.modelPromptThresholds, {
      hydrogen: 5,
      neon: 3
    });
  });

  it('prefers non-legacy Settings bookmark prefix on equal updatedAt during pull (P0 #6)', async (t) => {
    const fixedTs = 1700005000000;
    const { chrome, settingsLib, sync } = createSyncEnv(t, {
      fixedNow: fixedTs + 5000,
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          folders: { bookmarksSyncEnabled: true }
        }
      }
    });

    const root = await chrome.bookmarks.create({
      parentId: '2',
      title: 'Customizer for Gemini Sync'
    });

    const newSettings = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 72, applyToInput: true }
    });
    const legacySettings = makeDefaultSettings(settingsLib, {
      chatWidth: { enabled: true, percent: 45, applyToInput: false }
    });

    // Insert the new prefix FIRST and legacy prefix SECOND with identical updatedAt (t)
    await chrome.bookmarks.create({
      parentId: root.id,
      title: 'Settings',
      url: buildConfigUrl({
        v: 1,
        t: fixedTs,
        s: newSettings,
        q: { ri: 15, pt: 3 },
        c: {}
      }, NEW_CONFIG_PREFIX)
    });
    await chrome.bookmarks.create({
      parentId: root.id,
      title: 'Settings',
      url: buildConfigUrl({
        v: 1,
        t: fixedTs,
        s: legacySettings,
        q: { ri: 60, pt: 10 },
        c: {}
      }, LEGACY_CONFIG_PREFIX, { legacyBase64: true })
    });

    const pullRes = toHost(await sync.runSync('pull'));
    assert.equal(pullRes.ok, true);
    assert.equal(pullRes.settingsUpdated, true);

    const pulled = chrome.storage.local.dump().customizerSettings;
    assert.equal(
      pulled.chatWidth.percent,
      72,
      'Non-legacy Base32 Settings bookmark must win tie-break over legacy Base64URL bookmark'
    );
  });

  it('PC1 -> PC2 -> PC1 regression: un-timestamped PC2 settings and previewTheme toggle never forge Date.now() to clobber PC1', async (t) => {
    const t1Pc1 = 1700000100000;
    const t2Pc2Boot = 1700000500000;

    // Simulate PC2 booting up at T2 with older customized settings that lack gem_settings_updated_at
    // and BEFORE browser sync has delivered PC1's T1 bookmark
    const { chrome: pc2Chrome, settingsLib: pc2SettingsLib, sync: pc2Sync } = createSyncEnv(t, {
      fixedNow: t2Pc2Boot,
      localStorage: {
        customizerSettings: {
          schemaVersion: 13,
          folders: { hideFiledInRecents: true, bookmarksSyncEnabled: true },
          chatWidth: { enabled: true, percent: 50, widenInput: true },
          ui: { activePopupTab: 'appearance', activeAppearanceSubtab: 'bubbles', previewTheme: 'dark' }
        }
      }
    });

    // 1. Pull on cold boot / reload does NOT create or mutate any bookmark
    const coldPull = toHost(await pc2Sync.runSync('pull'));
    assert.equal(coldPull.ok, true);
    assert.equal(coldPull.rootMissing, true);
    assert.equal(await getSyncRootSubtree(pc2Chrome), null);

    // 2. Toggling Dark/Light preview theme on PC2 is device-local: must NOT bump updatedAt or push
    const pc2Settings = pc2Chrome.storage.local.dump().customizerSettings;
    await pc2Chrome.storage.local.set({
      customizerSettings: {
        ...pc2Settings,
        ui: { ...pc2Settings.ui, previewTheme: 'light' }
      }
    });
    await new Promise((r) => setTimeout(r, 520));
    assert.equal(
      pc2Chrome.storage.local.dump().gem_settings_updated_at,
      undefined,
      'previewTheme toggle must NOT stamp gem_settings_updated_at'
    );
    assert.equal(await getSyncRootSubtree(pc2Chrome), null);

    // 3. Even if an explicit merge runs on PC2 before PC1 arrives, legacy PC2 gets updatedAt=1 (NOT T2!)
    await pc2Sync.runSync('merge');
    const pc2Root = await getSyncRootSubtree(pc2Chrome);
    const pc2ConfigNode = pc2Root.children.find((c) => c.title === pc2Sync.SETTINGS_BOOKMARK_TITLE);
    const pc2Payload = decodeConfigPayloadFromUrl(pc2ConfigNode.url);
    assert.equal(pc2Payload.t, 1, 'un-timestamped legacy local settings must use fallback t=1, never Date.now()');
    assert.equal(pc2Payload.s.ui.previewTheme, undefined, 'previewTheme must be stripped from synced payload');

    // 4. Now PC1's genuine edit (t = T1 > 1) arrives via browser bookmark sync on PC2
    const pc1Settings = makeDefaultSettings(pc2SettingsLib, {
      chatWidth: { enabled: true, percent: 85, widenInput: true },
      modules: { hideChatScrollbarEnabled: true }
    });
    await pc2Chrome.bookmarks.update(pc2ConfigNode.id, {
      url: buildConfigUrl(
        { v: 1, t: t1Pc1, s: pc1Settings, q: { ri: 0, pt: 3 }, c: {} },
        NEW_CONFIG_PREFIX
      )
    });

    const pullAfterSync = toHost(await pc2Sync.runSync('pull'));
    assert.equal(pullAfterSync.settingsUpdated, true);
    const finalPc2 = pc2Chrome.storage.local.dump();
    assert.equal(finalPc2.customizerSettings.chatWidth.percent, 85, 'PC2 must adopt PC1 settings');
    assert.equal(finalPc2.customizerSettings.modules.hideChatScrollbarEnabled, true);
    assert.equal(
      finalPc2.customizerSettings.ui.previewTheme,
      'light',
      'PC2 device-local previewTheme must be preserved when pulling PC1 settings'
    );
    assert.equal(finalPc2.gem_settings_updated_at, t1Pc1);
  });
});
