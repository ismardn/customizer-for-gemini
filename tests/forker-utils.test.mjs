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

  it('builds default fork titles as "<name> | FORK DD/MM HH:mm" and chains nested forks with "→"', (t) => {
    const forkerUtils = loadForkerUtils(t);
    const now = new Date(2026, 11, 15, 14, 5);

    assert.equal(
      forkerUtils.buildDefaultForkTitle('Branche • API Design', 'API Design', { now }),
      'API Design | FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('', 'Branch • Roadmap', { now }),
      'Roadmap | FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'Branche • API Design | FORK 14/12 09:30',
        'API Design | FORK 14/12 09:30',
        { now }
      ),
      'API Design | FORK 14/12 09:30 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'Branche • API Design | FORK 15/12 10:00',
        'API Design | FORK 15/12 10:00',
        { now }
      ),
      'API Design | FORK 15/12 10:00 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'Branche • API Design | FORK 14/12 09:30 → 15/12 10:00',
        'API Design | FORK 14/12 09:30 → 15/12 10:00',
        { now }
      ),
      'API Design | FORK 14/12 09:30 → 15/12 10:00 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'API Design | FORK 14/12 09:30 > 15/12 10:00',
        '',
        { now }
      ),
      'API Design | FORK 14/12 09:30 → 15/12 10:00 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('API Design | FORK 2026-12-14 11:20 | FORK', '', { now }),
      'API Design | FORK 2026-12-14 11:20 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('API Design | FORK', '', { now }),
      'API Design | FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('API Design | FORK experiment', '', { now }),
      'API Design | FORK experiment | FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'API Design | FORK experiment | FORK 14/12 09:30',
        '',
        { now }
      ),
      'API Design | FORK experiment | FORK 14/12 09:30 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('', 'Branch • Roadmap | FORK 14/12 09:30', { now }),
      'Roadmap | FORK 14/12 09:30 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('', '', { now }),
      'FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('Branche • FORK 14/12 09:30', '', { now }),
      'FORK 14/12 09:30 → 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('Branche • FORK 14/12 09:30 → 15/12 10:00', '', { now }),
      'FORK 14/12 09:30 → 15/12 10:00 → 15/12 14:05'
    );
  });

  it('truncates very long fork base titles so the "| FORK DD/MM HH:mm" suffix fits within maxLength', (t) => {
    const forkerUtils = loadForkerUtils(t);
    const now = new Date(2026, 11, 15, 14, 30);
    const longTitle = 'A'.repeat(210);
    const result = forkerUtils.buildDefaultForkTitle(longTitle, '', { now, maxLength: 200 });

    assert.equal(result.length, 200);
    assert.ok(result.endsWith(' | FORK 15/12 14:30'));
    assert.equal(result.slice(0, 181), 'A'.repeat(181));
  });

  it('compresses middle hops with "…" when deep fork chains approach maxLength', (t) => {
    const forkerUtils = loadForkerUtils(t);
    const now = new Date(2026, 11, 16, 18, 0);
    const deepSource =
      'API Design for Billing | FORK 10/12 08:00 → 11/12 09:00 → 12/12 10:00 → 13/12 11:00 → 14/12 12:00 → 15/12 13:00';

    const result = forkerUtils.buildDefaultForkTitle(deepSource, '', { now, maxLength: 85 });

    assert.ok(result.length <= 85, `Expected length <= 85, got ${result.length}: ${result}`);
    assert.ok(result.startsWith('API Design for Billing | FORK 10/12 08:00 → … → '));
    assert.ok(result.endsWith('16/12 18:00'));

    const next = forkerUtils.buildDefaultForkTitle(result, '', {
      now: new Date(2026, 11, 16, 19, 15),
      maxLength: 85
    });
    assert.ok(next.length <= 85, `Expected length <= 85, got ${next.length}: ${next}`);
    assert.ok(!next.includes('… → …'));
    assert.ok(next.startsWith('API Design for Billing | FORK 10/12 08:00 → … → '));
    assert.ok(next.endsWith('16/12 19:15'));
  });

  it('replaces prior fork timestamp chains when nestedMode is "replace"', (t) => {
    const forkerUtils = loadForkerUtils(t);
    const now = new Date(2026, 11, 15, 14, 5);

    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'Branche • API Design | FORK 14/12 09:30',
        'API Design | FORK 14/12 09:30',
        { now, nestedMode: 'replace' }
      ),
      'API Design | FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'Branche • API Design | FORK 14/12 09:30 → 15/12 10:00',
        '',
        { now, nestedMode: 'replace' }
      ),
      'API Design | FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle(
        'API Design | FORK experiment | FORK 14/12 09:30',
        '',
        { now, nestedMode: 'replace' }
      ),
      'API Design | FORK experiment | FORK 15/12 14:05'
    );
    assert.equal(
      forkerUtils.buildDefaultForkTitle('Branche • FORK 14/12 09:30 → 15/12 10:00', '', {
        now,
        nestedMode: 'replace'
      }),
      'FORK 15/12 14:05'
    );
  });
});
