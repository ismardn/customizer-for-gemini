import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createExtensionSandbox } from './helpers/sandbox.mjs';

function loadForkerUtils(t) {
  const env = createExtensionSandbox({
    scripts: ['src/shared/utils.js', 'src/content/forker-utils.js']
  });
  t.after(() => env.cleanup());
  return env.context.GeminiForkerUtils;
}

describe('forker-utils.js', () => {
  it('extracts conversation IDs from /app, /u/X/app, and /gem URLs', (t) => {
    const forkerUtils = loadForkerUtils(t);

    assert.equal(forkerUtils.getCurrentConversationId('/app/abc123_XYZ-9'), 'abc123_XYZ-9');
    assert.equal(forkerUtils.getCurrentConversationId('/u/2/app/conv42'), 'conv42');
    assert.equal(forkerUtils.getCurrentConversationId('/u/1/gem/my-gem-id/chat_99'), 'chat_99');
    assert.equal(forkerUtils.getCurrentConversationId('/app'), null);
    assert.equal(forkerUtils.getCurrentConversationId('/u/0/app/'), null);
    assert.equal(forkerUtils.getCurrentConversationId(null), null);
  });

  it('strips repeated French and English branch prefixes from conversation titles', (t) => {
    const forkerUtils = loadForkerUtils(t);

    assert.equal(forkerUtils.stripBranchPrefixes('Branche • My Chat'), 'My Chat');
    assert.equal(forkerUtils.stripBranchPrefixes('Branch • Branch - Branche: Deep Dive'), 'Deep Dive');
    assert.equal(forkerUtils.stripBranchPrefixes('branche — Analysis'), 'Analysis');
    assert.equal(forkerUtils.stripBranchPrefixes('Regular Title'), 'Regular Title');
    assert.equal(forkerUtils.stripBranchPrefixes(''), '');
    assert.equal(forkerUtils.stripBranchPrefixes(null), '');
  });
});
