import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function loadFoldersCommon(t, chromeOptions = {}) {
  const env = createExtensionSandbox({
    scripts: ['src/shared/folders-common.js'],
    chromeOptions
  });
  t.after(() => env.cleanup());
  return { common: env.context.GeminiFoldersCommon, chrome: env.chrome };
}

describe('folders-common.js', () => {
  it('normalizes names, sanitizes titles, and validates hex colors', (t) => {
    const { common } = loadFoldersCommon(t);

    assert.equal(common.normalizeName('  Work   Projects \t '), 'work projects');
    assert.equal(common.sanitizeTitle('  Hello   World  '), 'Hello World');
    assert.equal(common.sanitizeTitle('x'.repeat(120), 20).length, 20);

    assert.equal(common.isValidHexColor('#3b82f6'), true);
    assert.equal(common.isValidHexColor('#ABCDEF'), true);
    assert.equal(common.isValidHexColor('#fff'), false);
    assert.equal(common.isValidHexColor('3b82f6'), false);
    assert.equal(common.isValidHexColor(null), false);
  });

  it('computes standard SHA-256 and hashes account emails into opaque non-PII keys', (t) => {
    const { common } = loadFoldersCommon(t);

    for (const sample of ['', 'alice@gmail.com', 'héllo@example.com', 'a'.repeat(130)]) {
      const expected = crypto.createHash('sha256').update(sample, 'utf8').digest('hex');
      assert.equal(common.sha256Hex(sample), expected);
    }

    const aliceHash = common.hashAccountEmail('  Alice@Gmail.com  ');
    const expectedAliceHash = `a_${crypto.createHash('sha256').update('alice@gmail.com').digest('hex').slice(0, 16)}`;
    assert.equal(aliceHash, expectedAliceHash);
    assert.equal(common.normalizeAccountEmail('  User.Name+tag@Example.COM '), 'user.name+tag@example.com');
    assert.equal(common.normalizeAccountEmail('not-an-email'), null);
    assert.equal(common.isHashedAccountKey(aliceHash), true);
    assert.equal(common.isHashedAccountKey('alice@gmail.com'), false);
    assert.equal(common.isHashedAccountKey('0'), false);

    assert.equal(common.sanitizeAccountIndex('2'), '2');
    assert.equal(common.sanitizeAccountIndex('abc'), '0');

    assert.equal(common.isValidAccountKey(aliceHash), true);
    assert.equal(common.isValidAccountKey('alice@gmail.com'), true);
    assert.equal(common.isValidAccountKey('1'), true);
    assert.equal(common.isValidAccountKey('bad-key'), false);

    // sanitizeAccountKey ALWAYS hashes raw emails so plaintext emails are never persisted
    assert.equal(common.sanitizeAccountKey('Alice@Gmail.com'), aliceHash);
    assert.equal(common.sanitizeAccountKey(aliceHash), aliceHash);
    assert.equal(common.sanitizeAccountKey('3'), '3');
    assert.equal(common.sanitizeAccountKey('bad'), '0');
  });

  it('builds and parses opaque hashed meta keys, collapsed keys, and bookmark folder titles (with legacy email migration)', (t) => {
    const { common } = loadFoldersCommon(t);
    const aliceHash = common.hashAccountEmail('alice@gmail.com');
    const bobHash = common.hashAccountEmail('bob@example.com');

    assert.equal(common.getMetaKeyForAccount('0'), 'gem_f_meta_u0');
    assert.equal(common.getMetaKeyForAccount('alice@gmail.com'), `gem_f_meta_${aliceHash}`);
    assert.equal(common.getMetaKeyForAccount(aliceHash), `gem_f_meta_${aliceHash}`);
    assert.ok(!common.getMetaKeyForAccount('alice@gmail.com').includes('alice'));

    assert.equal(common.parseAccountKeyFromMetaKey('gem_f_meta_u2'), '2');
    assert.equal(common.parseAccountKeyFromMetaKey(`gem_f_meta_${aliceHash}`), aliceHash);
    // Legacy plaintext email storage keys parse directly into the hashed key
    assert.equal(common.parseAccountKeyFromMetaKey('gem_f_meta_e_Alice@Gmail.com'), aliceHash);
    assert.equal(common.parseAccountKeyFromMetaKey('gem_f_meta_uBad'), null);
    assert.equal(common.isMetaKey('gem_f_meta_u0'), true);
    assert.equal(common.isMetaKey(`gem_f_meta_${aliceHash}`), true);
    assert.equal(common.isMetaKey('gem_f_item_abc'), false);

    assert.equal(common.getLocalCollapsedKeyForAccount('1'), 'gem_f_collapsed_u1');
    assert.equal(
      common.getLocalCollapsedKeyForAccount('bob@example.com'),
      `gem_f_collapsed_${bobHash}`
    );

    assert.equal(common.getBookmarkAccountFolderTitle('0'), 'u0');
    assert.equal(common.getBookmarkAccountFolderTitle('alice@gmail.com'), aliceHash);
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle('u2'), '2');
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle('U0'), '0');
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle(aliceHash), aliceHash);
    // Legacy plaintext email bookmark folders parse into the hashed key
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle('Alice@Gmail.com'), aliceHash);
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle('Random Folder'), null);
  });

  it('validates conversation IDs and normalizes Gemini paths', (t) => {
    const { common } = loadFoldersCommon(t);

    assert.equal(common.sanitizeConvId('abc_123-XYZ'), 'abc_123-XYZ');
    assert.equal(common.sanitizeConvId('ab'), null); // too short (< 3)
    assert.equal(common.sanitizeConvId('bad/id'), null);

    assert.equal(common.isValidGeminiPath('/app/abc123'), true);
    assert.equal(common.isValidGeminiPath('/gem/myGem/conv123'), true);
    assert.equal(common.isValidGeminiPath('//evil.com/app/abc'), false);
    assert.equal(common.isValidGeminiPath('/other/abc123'), false);

    assert.equal(common.normalizeGeminiPath('/u/2/app/abc123'), '/app/abc123');
    assert.equal(common.normalizeGeminiPath('/u/0/gem/gem1/chat2'), '/gem/gem1/chat2');
    assert.equal(common.normalizeGeminiPath('invalid', 'fallback123'), '/app/fallback123');
    assert.equal(common.normalizeGeminiPath('invalid', 'x'), null);
  });

  it('parses and builds Gemini conversation bookmark URLs', (t) => {
    const { common } = loadFoldersCommon(t);

    assert.deepStrictEqual(
      toHost(common.parseGeminiConversationUrl('https://gemini.google.com/app/conv123')),
      { id: 'conv123', path: '/app/conv123' }
    );
    assert.deepStrictEqual(
      toHost(
        common.parseGeminiConversationUrl('https://gemini.google.com/u/1/app/conv456?authuser=a@b.com')
      ),
      { id: 'conv456', path: '/app/conv456' }
    );
    assert.deepStrictEqual(
      toHost(common.parseGeminiConversationUrl('https://gemini.google.com/u/0/gem/myGem/chat789')),
      { id: 'chat789', path: '/gem/myGem/chat789' }
    );

    assert.equal(common.parseGeminiConversationUrl('https://example.com/app/conv123'), null);
    assert.equal(
      common.parseGeminiConversationUrl('https://gemini.google.com/#gem-cfg=abc', [
        'https://gemini.google.com/#gem-cfg='
      ]),
      null
    );

    assert.equal(
      common.buildGeminiBookmarkUrl('alice@gmail.com', '/app/conv123'),
      'https://gemini.google.com/app/conv123'
    );
    assert.equal(
      common.buildGeminiBookmarkUrl(common.hashAccountEmail('alice@gmail.com'), '/app/conv123'),
      'https://gemini.google.com/app/conv123'
    );
    assert.equal(
      common.buildGeminiBookmarkUrl('2', '/u/0/gem/myGem/chat789'),
      'https://gemini.google.com/u/2/gem/myGem/chat789'
    );
    assert.equal(common.buildGeminiBookmarkUrl('0', '/invalid'), null);
  });

  it('picks deterministic folder colors and estimates UTF-8 sync byte sizes', (t) => {
    const { common } = loadFoldersCommon(t);
    const colors = toHost(common.FOLDER_COLORS);

    const c1 = common.pickDeterministicColor('Work');
    const c2 = common.pickDeterministicColor('  work  ');
    assert.equal(c1, c2);
    assert.ok(colors.includes(c1));

    assert.equal(common.utf8ByteLength('hello'), 5);
    assert.equal(common.utf8ByteLength('é'), 2);
    assert.equal(common.utf8ByteLength('🚀'), 4);
    assert.equal(
      common.estimateSyncItemBytes('k', { a: 'é' }),
      1 + common.utf8ByteLength(JSON.stringify({ a: 'é' }))
    );
  });

  it('wraps chrome.storage get/set/remove safely including lastError handling', async (t) => {
    const { common, chrome } = loadFoldersCommon(t);

    assert.equal(await common.storageSet(chrome.storage.local, { foo: 'bar' }), true);
    assert.deepStrictEqual(toHost(await common.storageGet(chrome.storage.local, ['foo'])), {
      foo: 'bar'
    });
    assert.equal(await common.storageRemove(chrome.storage.local, ['foo']), true);
    assert.deepStrictEqual(toHost(await common.storageGet(chrome.storage.local, ['foo'])), {});

    chrome.runtime.lastError = { message: 'QUOTA_BYTES exceeded' };
    assert.equal(await common.storageSet(chrome.storage.local, { big: 1 }), false);
    assert.deepStrictEqual(toHost(await common.storageGet(chrome.storage.local, ['big'])), {});
    chrome.runtime.lastError = null;
  });

  it('merges imported JSON folders non-destructively while enforcing the 8 KB sync limit', (t) => {
    const { common } = loadFoldersCommon(t);
    const aliceHash = common.hashAccountEmail('alice@gmail.com');

    const existingAll = {
      [`gem_f_meta_${aliceHash}`]: { v: 1, order: ['f_existing', 'f_keep'] },
      gem_f_item_f_existing: {
        id: 'f_existing',
        acc: aliceHash,
        name: 'Work',
        color: '#3b82f6',
        items: [{ id: 'chat_1', title: 'Existing Chat', path: '/app/chat_1' }]
      },
      gem_f_item_f_keep: {
        id: 'f_keep',
        acc: aliceHash,
        name: 'Keep Local',
        color: '#10b981',
        items: [{ id: 'chat_keep', title: 'Untouched', path: '/app/chat_keep' }]
      }
    };

    // Build an oversized folder exceeding 7600 bytes UTF-8
    const hugeItems = [];
    for (let i = 0; i < 120; i++) {
      hugeItems.push({
        id: `conv_huge_${String(i).padStart(3, '0')}`,
        title: 'Long conversation title '.padEnd(85, 'x'),
        path: `/app/conv_huge_${String(i).padStart(3, '0')}`
      });
    }

    // Backup uses a legacy plaintext email key and includes both matching & new folders
    const backup = {
      version: 1,
      data: {
        'gem_f_meta_e_alice@gmail.com': { v: 1, order: ['f_imp_work', 'f_imp_huge'] },
        gem_f_item_f_imp_work: {
          id: 'f_imp_work',
          acc: 'alice@gmail.com',
          name: 'work',
          color: '#ef4444',
          items: [
            { id: 'chat_1', title: 'Duplicate Chat', path: '/app/chat_1' },
            { id: 'chat_2', title: 'Imported Chat', path: '/app/chat_2' }
          ]
        },
        gem_f_item_f_imp_huge: {
          id: 'f_imp_huge',
          acc: 'alice@gmail.com',
          name: 'Archive',
          color: '#8b5cf6',
          items: hugeItems
        }
      }
    };

    const result = toHost(common.mergeImportedFoldersPayload(existingAll, backup));
    assert.equal(result.importedFolders, 2);
    assert.ok(result.skippedOversizedChats > 0, 'Oversized chats must be skipped safely');

    const meta = result.payload[`gem_f_meta_${aliceHash}`];
    assert.ok(meta, 'Legacy email key in backup must be merged into hashed account key');
    assert.ok(meta.order.includes('f_keep'), 'Existing local-only folders must be preserved');
    assert.ok(meta.order.includes('f_existing'));
    assert.ok(meta.order.includes('f_imp_huge'));

    const mergedWork = result.payload.gem_f_item_f_existing;
    assert.deepStrictEqual(
      mergedWork.items.map((it) => it.id),
      ['chat_1', 'chat_2']
    );

    for (const [k, v] of Object.entries(result.payload)) {
      assert.ok(!k.includes('alice@gmail.com'), `Key ${k} must not expose plaintext email`);
      assert.ok(
        common.estimateSyncItemBytes(k, v) <= common.MAX_SYNC_ITEM_BYTES,
        `Merged sync item ${k} must respect 8 KB UTF-8 limit`
      );
    }
  });
});
