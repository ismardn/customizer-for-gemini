import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox, toHost } from './helpers/sandbox.mjs';

function loadFoldersCommon(t, chromeOptions = {}) {
  const env = createExtensionSandbox({
    scripts: ['folders-common.js'],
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

  it('normalizes and distinguishes email vs numeric account keys', (t) => {
    const { common } = loadFoldersCommon(t);

    assert.equal(common.normalizeAccountEmail('  User.Name+tag@Example.COM '), 'user.name+tag@example.com');
    assert.equal(common.normalizeAccountEmail('not-an-email'), null);
    assert.equal(common.isEmailAccountKey('alice@gmail.com'), true);
    assert.equal(common.isEmailAccountKey('0'), false);

    assert.equal(common.sanitizeAccountIndex('2'), '2');
    assert.equal(common.sanitizeAccountIndex('abc'), '0');

    assert.equal(common.isValidAccountKey('alice@gmail.com'), true);
    assert.equal(common.isValidAccountKey('1'), true);
    assert.equal(common.isValidAccountKey('bad-key'), false);

    assert.equal(common.sanitizeAccountKey('Alice@Gmail.com'), 'alice@gmail.com');
    assert.equal(common.sanitizeAccountKey('3'), '3');
    assert.equal(common.sanitizeAccountKey('bad'), '0');
  });

  it('builds and parses storage meta keys, collapsed keys, and bookmark folder titles', (t) => {
    const { common } = loadFoldersCommon(t);

    assert.equal(common.getMetaKeyForAccount('0'), 'gem_f_meta_u0');
    assert.equal(common.getMetaKeyForAccount('alice@gmail.com'), 'gem_f_meta_e_alice@gmail.com');

    assert.equal(common.parseAccountKeyFromMetaKey('gem_f_meta_u2'), '2');
    assert.equal(common.parseAccountKeyFromMetaKey('gem_f_meta_e_Alice@Gmail.com'), 'alice@gmail.com');
    assert.equal(common.parseAccountKeyFromMetaKey('gem_f_meta_uBad'), null);
    assert.equal(common.isMetaKey('gem_f_meta_u0'), true);
    assert.equal(common.isMetaKey('gem_f_item_abc'), false);

    assert.equal(common.getLocalCollapsedKeyForAccount('1'), 'gem_f_collapsed_u1');
    assert.equal(
      common.getLocalCollapsedKeyForAccount('bob@example.com'),
      'gem_f_collapsed_e_bob@example.com'
    );

    assert.equal(common.getBookmarkAccountFolderTitle('0'), 'u0');
    assert.equal(common.getBookmarkAccountFolderTitle('alice@gmail.com'), 'alice@gmail.com');
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle('u2'), '2');
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle('U0'), '0');
    assert.equal(common.parseAccountKeyFromBookmarkFolderTitle('Alice@Gmail.com'), 'alice@gmail.com');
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
      'https://gemini.google.com/app/conv123?authuser=alice@gmail.com'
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
});
