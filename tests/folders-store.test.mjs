import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function createMemorySessionStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
    dump() {
      return Object.fromEntries(map.entries());
    }
  };
}

function createStoreEnv(
  t,
  {
    syncStorage = {},
    localStorage = {},
    sessionStorage = null,
    accountIndex = '0',
    accountEmail = null,
    currentConvId = undefined,
    fixedNow = 1700000000000
  } = {}
) {
  let currentAccountIndex = String(accountIndex);
  let currentEmail = accountEmail;
  let activeConvId = currentConvId;
  const toasts = [];
  const hookCalls = {
    fullRender: 0,
    syncRecents: 0,
    collapseToggled: [],
    titleUpdated: []
  };

  const env = createExtensionSandbox({
    scripts: ['src/shared/folders-common.js', 'src/content/folders-store.js'],
    chromeOptions: { syncStorage, localStorage },
    fixedNow
  });
  t.after(() => env.cleanup());
  if (sessionStorage) {
    env.context.sessionStorage = sessionStorage;
  }

  const T = {
    folderFull: 'Folder is full',
    syncQuotaError: 'Sync quota error',
    folderCreated: (name) => `Created ${name}`,
    folderDeleted: (name) => `Deleted ${name}`,
    alreadyIn: (name) => `Already in ${name}`,
    addedTo: (name) => `Added to ${name}`,
    removedFrom: (name) => `Removed from ${name}`
  };

  const utils = {
    getActiveAccountIndex: () => currentAccountIndex,
    getActiveAccountEmail: () => currentEmail,
    waitForCondition: null,
    showToast: (msg, opts) => toasts.push({ msg, opts })
  };

  const hooks = {
    onFullRender: () => {
      hookCalls.fullRender++;
    },
    onSyncRecents: () => {
      hookCalls.syncRecents++;
    },
    onFolderCollapseToggled: (id) => {
      hookCalls.collapseToggled.push(id);
    },
    onConversationTitleUpdated: (id, title) => {
      hookCalls.titleUpdated.push({ id, title });
    }
  };

  const store = env.context.GeminiFoldersStore.createFoldersStore({
    common: env.context.GeminiFoldersCommon,
    utils,
    T,
    hooks,
    getCurrentConversationId: activeConvId === undefined ? null : () => activeConvId
  });

  t.after(() => store.teardown());

  return {
    env,
    chrome: env.chrome,
    common: env.context.GeminiFoldersCommon,
    store,
    toasts,
    hookCalls,
    setAccount(idx, email = null) {
      currentAccountIndex = String(idx);
      currentEmail = email;
    },
    setCurrentConvId(convId) {
      activeConvId = convId;
    }
  };
}

describe('folders-store.js', () => {
  it('supports folder CRUD, collapse toggling, and sync echo suppression', async (t) => {
    const { store, chrome, hookCalls, toasts } = createStoreEnv(t);
    await store.resolveActiveAccountAndLoad();

    const f1 = await store.createFolder('  Work Projects  ', '#10B981');
    assert.ok(f1);
    assert.equal(f1.name, 'Work Projects');
    assert.equal(f1.color, '#10b981');
    assert.equal(f1.collapsed, true);
    assert.equal(store.shouldIgnoreSyncEcho(), true);
    assert.deepEqual(toHost(store.getFolderOrder()), [f1.id]);

    // Rename & recolor
    const updated = await store.updateFolderMeta(f1.id, { name: 'Engineering', color: '#ef4444' });
    assert.equal(updated, true);
    assert.equal(store.getFoldersById().get(f1.id).name, 'Engineering');
    assert.equal(store.getFoldersById().get(f1.id).color, '#ef4444');

    // Incremental collapse toggle
    store.toggleFolderCollapsed(f1.id);
    assert.equal(store.getFoldersById().get(f1.id).collapsed, false);
    assert.deepEqual(hookCalls.collapseToggled, [f1.id]);

    // Persisted in sync storage
    const metaKey = store.getMetaKey();
    const syncSnap = chrome.storage.sync.dump();
    assert.deepEqual(toHost(syncSnap[metaKey].order), [f1.id]);
    assert.equal(syncSnap[`gem_f_item_${f1.id}`].name, 'Engineering');

    // Delete cleans up both storage and in-memory state
    await store.deleteFolder(f1.id);
    assert.deepEqual(toHost(store.getFolderOrder()), []);
    assert.equal(chrome.storage.sync.dump()[`gem_f_item_${f1.id}`], undefined);
    assert.ok(toasts.some((item) => item.msg === 'Deleted Engineering'));
  });

  it('adds, updates, moves across folders, and removes conversations accurately', async (t) => {
    const { store, hookCalls } = createStoreEnv(t);
    await store.resolveActiveAccountAndLoad();

    const fA = await store.createFolder('Alpha', '#3b82f6');
    const fB = await store.createFolder('Beta', '#8b5cf6');

    const added1 = await store.addConversationToFolder(fA.id, {
      id: 'conv_alpha_1',
      title: 'First Chat',
      path: '/app/conv_alpha_1'
    });
    assert.equal(added1, true);
    assert.equal(store.getFiledConvIds().has('conv_alpha_1'), true);
    assert.equal(store.getFoldersById().get(fA.id).collapsed, false);

    // Re-adding same conversation with a new title updates title incrementally
    const updatedTitle = await store.addConversationToFolder(fA.id, {
      id: 'conv_alpha_1',
      title: 'Renamed First Chat',
      path: '/app/conv_alpha_1'
    });
    assert.equal(updatedTitle, true);
    assert.equal(store.getFoldersById().get(fA.id).items[0].title, 'Renamed First Chat');
    assert.deepEqual(hookCalls.titleUpdated, [{ id: 'conv_alpha_1', title: 'Renamed First Chat' }]);

    // Move conversation from Alpha to Beta
    const moved = await store.addConversationToFolder(
      fB.id,
      { id: 'conv_alpha_1', title: 'Renamed First Chat', path: '/app/conv_alpha_1' },
      { moveFromFolderId: fA.id }
    );
    assert.equal(moved, true);
    assert.equal(store.getFoldersById().get(fA.id).items.length, 0);
    assert.equal(store.getFoldersById().get(fB.id).items.length, 1);
    assert.equal(store.getFiledConvIds().has('conv_alpha_1'), true);

    // Remove from Beta clears filed index
    await store.removeConversationFromFolder(fB.id, 'conv_alpha_1');
    assert.equal(store.getFoldersById().get(fB.id).items.length, 0);
    assert.equal(store.getFiledConvIds().has('conv_alpha_1'), false);
  });

  it('reorders folders and conversations inside a folder', async (t) => {
    const { store } = createStoreEnv(t);
    await store.resolveActiveAccountAndLoad();

    const f1 = await store.createFolder('One', '#3b82f6');
    const f2 = await store.createFolder('Two', '#10b981');
    const f3 = await store.createFolder('Three', '#f59e0b');

    assert.deepEqual(toHost(store.getFolderOrder()), [f1.id, f2.id, f3.id]);

    // Move Three before One
    assert.equal(await store.reorderFolder(f3.id, f1.id, 'before'), true);
    assert.deepEqual(toHost(store.getFolderOrder()), [f3.id, f1.id, f2.id]);

    // No-op reorder returns false
    assert.equal(await store.reorderFolder(f3.id, f1.id, 'before'), false);

    // Move Three after Two
    assert.equal(await store.reorderFolder(f3.id, f2.id, 'after'), true);
    assert.deepEqual(toHost(store.getFolderOrder()), [f1.id, f2.id, f3.id]);

    // Conversation reordering inside f1
    await store.addConversationToFolder(f1.id, { id: 'c1_conv', title: 'C1', path: '/app/c1_conv' }, { silent: true });
    await store.addConversationToFolder(f1.id, { id: 'c2_conv', title: 'C2', path: '/app/c2_conv' }, { silent: true });
    await store.addConversationToFolder(f1.id, { id: 'c3_conv', title: 'C3', path: '/app/c3_conv' }, { silent: true });
    // unshift order: c3, c2, c1
    assert.deepEqual(
      toHost(store.getFoldersById().get(f1.id).items.map((i) => i.id)),
      ['c3_conv', 'c2_conv', 'c1_conv']
    );

    assert.equal(await store.reorderConversationInFolder(f1.id, 'c1_conv', 'c3_conv', 'before'), true);
    assert.deepEqual(
      toHost(store.getFoldersById().get(f1.id).items.map((i) => i.id)),
      ['c1_conv', 'c3_conv', 'c2_conv']
    );
  });

  it('rejects adding conversations once a folder exceeds the 8 KB chrome.storage.sync limit', async (t) => {
    const { store, toasts } = createStoreEnv(t);
    await store.resolveActiveAccountAndLoad();

    const folder = await store.createFolder('Huge Folder', '#3b82f6');
    const longTitle = 'A'.repeat(85);
    let rejected = false;
    let addedCount = 0;

    for (let i = 0; i < 120; i++) {
      const ok = await store.addConversationToFolder(
        folder.id,
        { id: `conv_item_${String(i).padStart(4, '0')}`, title: longTitle, path: `/app/conv_item_${String(i).padStart(4, '0')}` },
        { silent: true }
      );
      if (!ok) {
        rejected = true;
        break;
      }
      addedCount++;
    }

    assert.equal(rejected, true, 'should stop before exceeding MAX_SYNC_ITEM_BYTES');
    assert.ok(addedCount > 10, 'should have stored many chats before hitting 8 KB cap');
    assert.equal(store.getFoldersById().get(folder.id).items.length, addedCount);
    assert.ok(toasts.some((entry) => entry.msg === 'Folder is full' && entry.opts?.variant === 'error'));
  });

  it('migrates legacy numeric and plaintext email accounts into a hashed opaque account key without losing chats', async (t) => {
    const email = 'Alice@Example.com';
    const { store, chrome, common } = createStoreEnv(t, {
      accountIndex: '0',
      accountEmail: email,
      syncStorage: {
        gem_f_meta_u0: { v: 1, order: ['f_num'] },
        gem_f_item_f_num: {
          id: 'f_num',
          acc: '0',
          name: 'Research',
          color: '#3b82f6',
          items: [{ id: 'conv_from_num', title: 'Numeric Chat', path: '/app/conv_from_num' }]
        },
        'gem_f_meta_e_alice@example.com': { v: 1, order: ['f_email'] },
        gem_f_item_f_email: {
          id: 'f_email',
          acc: 'alice@example.com',
          name: 'research', // same normalized name -> should merge into one folder
          color: '#10b981',
          items: [{ id: 'conv_from_email', title: 'Email Chat', path: '/app/conv_from_email' }]
        }
      }
    });

    await store.resolveActiveAccountAndLoad();

    const expectedHash = common.hashAccountEmail(email);
    assert.equal(store.getActiveAccountKey(), expectedHash);

    const folders = toHost(Array.from(store.getFoldersById().values()));
    assert.equal(folders.length, 1, 'same-name legacy folders should merge cleanly');
    const itemIds = folders[0].items.map((i) => i.id).sort();
    assert.deepEqual(itemIds, ['conv_from_email', 'conv_from_num']);

    // Legacy keys removed from sync storage
    const syncSnap = chrome.storage.sync.dump();
    assert.equal(syncSnap.gem_f_meta_u0, undefined);
    assert.equal(syncSnap['gem_f_meta_e_alice@example.com'], undefined);
    assert.ok(syncSnap[common.getMetaKeyForAccount(expectedHash)]);
  });

  it('isolates folders between different Google accounts (/u/0 vs /u/1)', async (t) => {
    const { store, setAccount } = createStoreEnv(t, {
      accountIndex: '0',
      accountEmail: 'personal@example.com'
    });
    await store.resolveActiveAccountAndLoad();
    await store.createFolder('Personal Only', '#3b82f6');
    assert.equal(store.getFolderOrder().length, 1);

    setAccount('1', 'work@example.com');
    await store.resolveActiveAccountAndLoad();
    assert.equal(store.getFolderOrder().length, 0);
    await store.createFolder('Work Only', '#10b981');
    assert.equal(store.getFolderOrder().length, 1);

    // Switching back restores Personal Only
    setAccount('0', 'personal@example.com');
    await store.resolveActiveAccountAndLoad();
    const names = Array.from(store.getFoldersById().values()).map((f) => f.name);
    assert.deepEqual(names, ['Personal Only']);
  });

  it('keeps open folders expanded across same-tab page reloads via sessionStorage while fresh tabs start collapsed', async (t) => {
    const tabSession = createMemorySessionStorage();
    const first = createStoreEnv(t, {
      accountIndex: '0',
      accountEmail: 'alice@example.com',
      sessionStorage: tabSession
    });
    await first.store.resolveActiveAccountAndLoad();

    const f1 = await first.store.createFolder('Open Me', '#3b82f6');
    const f2 = await first.store.createFolder('Stay Closed', '#10b981');
    assert.equal(first.store.getFoldersById().get(f1.id).collapsed, true);
    assert.equal(first.store.getFoldersById().get(f2.id).collapsed, true);

    // User opens f1 in this tab
    first.store.toggleFolderCollapsed(f1.id);
    assert.equal(first.store.getFoldersById().get(f1.id).collapsed, false);

    const persistedSync = first.chrome.storage.sync.dump();
    const persistedLocal = first.chrome.storage.local.dump();

    // Simulate a full page reload within the same tab (same sessionStorage)
    const reloaded = createStoreEnv(t, {
      syncStorage: persistedSync,
      localStorage: persistedLocal,
      sessionStorage: tabSession,
      accountIndex: '0',
      accountEmail: 'alice@example.com'
    });
    await reloaded.store.resolveActiveAccountAndLoad();
    assert.equal(reloaded.store.getFoldersById().get(f1.id).collapsed, false);
    assert.equal(reloaded.store.getFoldersById().get(f2.id).collapsed, true);

    // Collapsing f1 clears it from sessionStorage so subsequent reloads keep it collapsed
    reloaded.store.toggleFolderCollapsed(f1.id);
    const reloadedAgain = createStoreEnv(t, {
      syncStorage: persistedSync,
      localStorage: persistedLocal,
      sessionStorage: tabSession,
      accountIndex: '0',
      accountEmail: 'alice@example.com'
    });
    await reloadedAgain.store.resolveActiveAccountAndLoad();
    assert.equal(reloadedAgain.store.getFoldersById().get(f1.id).collapsed, true);

    // Re-open in tab 1, then open a brand-new tab (fresh empty sessionStorage) -> starts collapsed
    reloadedAgain.store.toggleFolderCollapsed(f1.id);
    const freshTab = createStoreEnv(t, {
      syncStorage: persistedSync,
      localStorage: persistedLocal,
      sessionStorage: createMemorySessionStorage(),
      accountIndex: '0',
      accountEmail: 'alice@example.com'
    });
    await freshTab.store.resolveActiveAccountAndLoad();
    assert.equal(freshTab.store.getFoldersById().get(f1.id).collapsed, true);
  });

  it('preserves open folder state when numeric fallback account upgrades to hashed email key on the same account index', async (t) => {
    const tabSession = createMemorySessionStorage();
    const env = createStoreEnv(t, {
      accountIndex: '0',
      accountEmail: null,
      sessionStorage: tabSession,
      syncStorage: {
        gem_f_meta_u0: { v: 1, order: ['f_work'] },
        gem_f_item_f_work: {
          id: 'f_work',
          acc: '0',
          name: 'Work',
          color: '#3b82f6',
          items: [{ id: 'conv_1234', title: 'Chat 1', path: '/app/conv_1234' }]
        }
      }
    });

    await env.store.resolveActiveAccountAndLoad();
    assert.equal(env.store.getActiveAccountKey(), '0');

    // User opens folder before OneBar email finishes loading
    env.store.toggleFolderCollapsed('f_work');
    assert.equal(env.store.getFoldersById().get('f_work').collapsed, false);

    // Late email detection resolves the hashed account key for the same /u/0 index
    env.setAccount('0', 'late@example.com');
    await env.store.resolveActiveAccountAndLoad();
    assert.equal(env.store.getActiveAccountKey(), env.common.hashAccountEmail('late@example.com'));
    assert.equal(
      env.store.getFoldersById().get('f_work').collapsed,
      false,
      'folder opened before email resolution should remain open after hash upgrade'
    );
  });

  it('auto-collapses non-matching folders on SPA navigation and on full-page reload', async (t) => {
    const tabSession = createMemorySessionStorage();
    const env = createStoreEnv(t, {
      accountIndex: '0',
      accountEmail: 'nav@example.com',
      sessionStorage: tabSession,
      currentConvId: 'conv_a1'
    });
    await env.store.resolveActiveAccountAndLoad();

    const fA = await env.store.createFolder('Folder A', '#3b82f6');
    const fB = await env.store.createFolder('Folder B', '#10b981');
    await env.store.addConversationToFolder(
      fA.id,
      { id: 'conv_a1', title: 'A1', path: '/app/conv_a1' },
      { silent: true }
    );
    await env.store.addConversationToFolder(
      fA.id,
      { id: 'conv_a2', title: 'A2', path: '/app/conv_a2' },
      { silent: true }
    );
    await env.store.addConversationToFolder(
      fB.id,
      { id: 'conv_b1', title: 'B1', path: '/app/conv_b1' },
      { silent: true }
    );

    // Both folders are currently open
    assert.equal(env.store.getFoldersById().get(fA.id).collapsed, false);
    assert.equal(env.store.getFoldersById().get(fB.id).collapsed, false);

    // Navigate to another conv in Folder A -> Folder A stays open, Folder B collapses
    const collapsed1 = env.store.collapseFoldersExcludingConversation('conv_a2');
    assert.deepEqual(toHost(collapsed1), [fB.id]);
    assert.equal(env.store.getFoldersById().get(fA.id).collapsed, false);
    assert.equal(env.store.getFoldersById().get(fB.id).collapsed, true);

    // Re-open Folder B, then navigate to conv_b1 -> Folder B stays open, Folder A collapses
    env.store.toggleFolderCollapsed(fB.id);
    const collapsed2 = env.store.collapseFoldersExcludingConversation('conv_b1');
    assert.deepEqual(toHost(collapsed2), [fA.id]);
    assert.equal(env.store.getFoldersById().get(fA.id).collapsed, true);
    assert.equal(env.store.getFoldersById().get(fB.id).collapsed, false);

    // Navigate to an unfiled conversation -> all folders collapse
    const collapsed3 = env.store.collapseFoldersExcludingConversation('conv_unfiled');
    assert.deepEqual(toHost(collapsed3), [fB.id]);
    assert.equal(env.store.getFoldersById().get(fA.id).collapsed, true);
    assert.equal(env.store.getFoldersById().get(fB.id).collapsed, true);

    // Open both folders, then simulate full-page reload onto conv_a2 -> only Folder A stays open
    env.store.toggleFolderCollapsed(fA.id);
    env.store.toggleFolderCollapsed(fB.id);
    const persistedSync = env.chrome.storage.sync.dump();
    const persistedLocal = env.chrome.storage.local.dump();

    const reloadedInA = createStoreEnv(t, {
      syncStorage: persistedSync,
      localStorage: persistedLocal,
      sessionStorage: tabSession,
      accountIndex: '0',
      accountEmail: 'nav@example.com',
      currentConvId: 'conv_a2'
    });
    await reloadedInA.store.resolveActiveAccountAndLoad();
    assert.equal(reloadedInA.store.getFoldersById().get(fA.id).collapsed, false);
    assert.equal(reloadedInA.store.getFoldersById().get(fB.id).collapsed, true);

    // Simulate full-page reload onto New Chat (/app, convId=null) -> all folders collapse
    const reloadedOnHome = createStoreEnv(t, {
      syncStorage: persistedSync,
      localStorage: persistedLocal,
      sessionStorage: tabSession,
      accountIndex: '0',
      accountEmail: 'nav@example.com',
      currentConvId: null
    });
    await reloadedOnHome.store.resolveActiveAccountAndLoad();
    assert.equal(reloadedOnHome.store.getFoldersById().get(fA.id).collapsed, true);
    assert.equal(reloadedOnHome.store.getFoldersById().get(fB.id).collapsed, true);
  });
});
