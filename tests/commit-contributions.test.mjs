import assert from 'node:assert/strict';
import test from 'node:test';

import { completeCommitRows, reconcileCommitWindow } from '../scripts/commit-contributions.mjs';

const row = (nameWithOwner, totalCount) => ({
  repository: { nameWithOwner },
  contributions: { totalCount },
});
const window = (totalCommitContributions, ...commitContributionsByRepository) => ({
  totalCommitContributions,
  commitContributionsByRepository,
});
const from = '2026-11-27T00:00:00.000Z';
const to = '2026-11-30T09:17:00.123Z';

test('keeps a complete result even when it contains 100 repositories', async () => {
  const rows = Array.from({ length: 100 }, (_, index) => row(`owner/repo-${index}`, 1));
  assert.deepEqual(await completeCommitRows(window(100, ...rows), { from, to }, () => {
    assert.fail('A complete result needs no extra query.');
  }), rows);
});

test('splits incomplete results at UTC day boundaries and keeps counts from both halves', async () => {
  const windows = new Map([
    [from, ['2026-11-28T23:59:59.000Z', window(3, row('owner/a', 3))]],
    ['2026-11-29T00:00:00.000Z', [to, window(5, row('owner/a', 2))]],
  ]);
  const lastDay = '2026-11-30T00:00:00.000Z';
  const rows = await completeCommitRows(window(8, row('owner/a', 5)), { from, to }, async range => {
    if (range.from === lastDay) {
      assert.equal(range.to, to);
      return window(3, row('owner/b', 3));
    }
    if (range.to === '2026-11-29T23:59:59.000Z') {
      assert.equal(range.from, '2026-11-29T00:00:00.000Z');
      return window(2, row('owner/a', 2));
    }
    const [expectedTo, result] = windows.get(range.from);
    assert.equal(range.to, expectedTo);
    return result;
  });

  assert.deepEqual(rows, [row('owner/a', 3), row('owner/a', 2), row('owner/b', 3)]);
});

test('rejects an incomplete single day', async () => {
  await assert.rejects(completeCommitRows(window(2, row('owner/a', 1)), {
    from: '2026-11-30T00:00:00.000Z',
    to,
  }, () => assert.fail('A single day cannot be split.')), /2026-11-30/);
});

test('rejects split results that do not reconcile with the original total', async () => {
  await assert.rejects(completeCommitRows(window(4, row('owner/a', 1)), { from, to }, async range => (
    range.from === from ? window(1, row('owner/a', 1)) : window(2, row('owner/b', 2))
  )), /expected 4 commits, received 3/);
});

test('rereads the full window once if totals change during the split', async () => {
  let refetches = 0;
  const original = { ...window(4, row('owner/a', 1)), contributionCalendar: 'old' };
  const newer = { ...window(5, row('owner/a', 3)), contributionCalendar: 'new' };
  const result = await reconcileCommitWindow(original, { from, to }, {
    fetchCommitWindow: async range => (
      range.from === from ? window(3, row('owner/a', 3)) : window(2, row('owner/b', 2))
    ),
    refetchWindow: async () => {
      refetches += 1;
      return newer;
    },
  });
  assert.equal(refetches, 1);
  assert.deepEqual(result, { ...newer, commitContributionsByRepository: [row('owner/a', 3), row('owner/b', 2)] });
});

test('rejects a mismatch that persists after one reread', async () => {
  let refetches = 0;
  const original = window(4, row('owner/a', 1));
  await assert.rejects(reconcileCommitWindow(original, { from, to }, {
    fetchCommitWindow: async () => window(1, row('owner/a', 1)),
    refetchWindow: async () => {
      refetches += 1;
      return original;
    },
  }), /expected 4 commits, received 2/);
  assert.equal(refetches, 1);
});
