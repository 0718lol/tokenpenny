import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregate, groupKey, parseSince } from '../src/core/aggregate.js';
import { clock, dayKey, setTimeZone, startOfLocalDay, weekKey } from '../src/core/time.js';
import type { UsageEvent } from '../src/types.js';

function ev(timestamp: string): UsageEvent {
  return { source: 'fixture', sessionId: 's', messageId: null, projectPath: '/tmp/p', gitBranch: null, model: null, timestamp, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

async function inZone(tz: string, fn: () => void | Promise<void>): Promise<void> {
  setTimeZone(tz);
  try {
    await fn();
  } finally {
    setTimeZone(null); // back to the system zone for other tests
  }
}

test('day buckets follow the reporting zone, not UTC', async () => {
  // 20:00 UTC on Aug 1 is already 04:00 on Aug 2 in Shanghai.
  await inZone('Asia/Shanghai', () => {
    assert.equal(groupKey(ev('2026-08-01T20:00:00Z'), 'day'), '2026-08-02');
    assert.equal(groupKey(ev('2026-08-01T15:59:59Z'), 'day'), '2026-08-01');
    assert.equal(clock('2026-08-01T20:00:00Z'), '04:00');
  });
  await inZone('UTC', () => {
    assert.equal(groupKey(ev('2026-08-01T20:00:00Z'), 'day'), '2026-08-01');
  });
});

test('timestamps with explicit offsets are bucketed by instant', async () => {
  await inZone('UTC', () => {
    // 01:00+08:00 is 17:00 UTC the previous day.
    assert.equal(dayKey('2026-08-02T01:00:00+08:00'), '2026-08-01');
  });
});

test('week and month buckets use local Monday / local month', async () => {
  await inZone('Asia/Shanghai', () => {
    // Sunday 2026-08-02 17:00 UTC = Monday 2026-08-03 01:00 local -> new week.
    assert.equal(weekKey('2026-08-02T17:00:00Z'), '2026-08-03');
    assert.equal(groupKey(ev('2026-07-31T17:00:00Z'), 'month'), '2026-08');
    const agg = aggregate([ev('2026-07-31T15:00:00Z'), ev('2026-07-31T17:00:00Z')], 'month', null);
    assert.deepEqual(agg.groups.map((g) => g.key).sort(), ['2026-07', '2026-08']);
  });
});

test('--since YYYY-MM-DD means local midnight, including across DST', async () => {
  await inZone('Asia/Shanghai', () => {
    assert.equal(parseSince('2026-08-01'), '2026-07-31T16:00:00.000Z');
  });
  await inZone('America/New_York', () => {
    assert.equal(startOfLocalDay('2026-01-15'), '2026-01-15T05:00:00.000Z'); // EST
    assert.equal(startOfLocalDay('2026-07-15'), '2026-07-15T04:00:00.000Z'); // EDT
    assert.equal(startOfLocalDay('2026-03-08'), '2026-03-08T05:00:00.000Z'); // DST starts at 02:00
    assert.equal(startOfLocalDay('2026-11-01'), '2026-11-01T04:00:00.000Z'); // DST ends at 02:00
  });
});

test('rejects unknown time zones', () => {
  assert.throws(() => setTimeZone('Mars/Olympus'), /Invalid --tz/);
});
