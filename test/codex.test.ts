import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectEvents, parseLine } from '../src/sources/codex.js';
import { aggregate } from '../src/core/aggregate.js';
import { setPriceSnapshot } from '../src/core/pricing.js';

// Isolate from the vendored snapshot so cost expectations stay stable across
// monthly LiteLLM refreshes (each test file runs in its own process).
setPriceSnapshot({ 'gpt-5.6-sol': { input: 1.25, output: 10, cacheRead: 0.125 } });

const FIXTURE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'fixtures',
  'codex',
);

test('parses per-turn token_count events with input/cache split', async () => {
  const events = await collectEvents(FIXTURE_DIR);
  assert.equal(events.length, 3); // one per token_count line

  const first = events[0];
  // fixture last_token_usage: input 10000 (incl. 4000 cached), output 200
  assert.equal(first.inputTokens, 6000); // 10000 - 4000
  assert.equal(first.cacheReadTokens, 4000);
  assert.equal(first.outputTokens, 200);
  assert.equal(first.model, 'gpt-5.6-sol');
  assert.equal(first.projectPath, '/Users/dev/proj-alpha');
  assert.equal(first.sessionId, '019f0000-0000-7000-8000-0000000000aa');
  assert.equal(first.source, 'codex');
});

test('applies mid-session model switches', async () => {
  const events = await collectEvents(FIXTURE_DIR);
  assert.equal(events[1].model, 'gpt-5.6-sol');
  assert.equal(events[2].model, 'codex-auto-review');
});

test('aggregates codex events and flags unpriced models', async () => {
  const events = await collectEvents(FIXTURE_DIR);
  const agg = aggregate(events, 'model', null);

  // gpt-5.6-sol priced via ^gpt-5 prefix:
  //   turn 1: (6000*1.25 + 200*10 + 4000*0.125)/1M = 0.0100
  //   turn 2: (2000*1.25 + 300*10 + 8000*0.125)/1M = 0.0065
  assert.equal(agg.totals.requests, 3);
  assert.ok(Math.abs(agg.totals.costUSD - 0.0165) < 1e-9);
  assert.equal(agg.totals.unknownModelRequests, 1);
  assert.deepEqual(agg.unknownModels, ['codex-auto-review']);
  assert.equal(agg.groups[0].key, 'gpt-5.6-sol');
  assert.ok(Math.abs(agg.groups[0].costUSD - 0.0165) < 1e-9);
  const unpricedGroup = agg.groups.find((g) => g.key === 'codex-auto-review')!;
  assert.equal(unpricedGroup.unknownModelRequests, 1);
});

test('skips repeated token_count pings with identical total_token_usage', () => {
  const state = { sessionId: 's1', cwd: '/tmp/p', model: 'gpt-5.6-sol' };
  const line = JSON.stringify({
    timestamp: '2026-08-12T10:00:14.000Z',
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 50, total_tokens: 1050 },
        last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 50, total_tokens: 1050 },
      },
    },
  });
  assert.ok(parseLine(line, state));
  assert.equal(parseLine(line, state), null);
});

function rollout(sessionId: string, turns: Array<{ ts: string; total: number; last: number }>): string {
  const lines = [
    { timestamp: turns[0].ts, type: 'session_meta', payload: { id: sessionId, cwd: '/tmp/proj' } },
    { timestamp: turns[0].ts, type: 'turn_context', payload: { model: 'gpt-5.6-sol', cwd: '/tmp/proj' } },
    ...turns.map((t) => ({
      timestamp: t.ts,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { input_tokens: t.total, cached_input_tokens: 0, output_tokens: 0, total_tokens: t.total },
          last_token_usage: { input_tokens: t.last, cached_input_tokens: 0, output_tokens: 0, total_tokens: t.last },
        },
      },
    })),
  ];
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

test('drops history replayed into a resumed/forked rollout, even with fresh timestamps', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-codex-'));
  try {
    mkdirSync(path.join(root, '2026', '08', '12'), { recursive: true });
    mkdirSync(path.join(root, '2026', '08', '13'), { recursive: true });
    // Original thread: two turns.
    writeFileSync(path.join(root, '2026', '08', '12', 'rollout-2026-08-12T10-00-00-aaa.jsonl'), rollout('orig', [
      { ts: '2026-08-12T10:00:10Z', total: 1000, last: 1000 },
      { ts: '2026-08-12T10:05:10Z', total: 1600, last: 600 },
    ]));
    // Next day: resumed into a new file (new id, new timestamps) that replays
    // both old turns, then does one genuinely new turn.
    writeFileSync(path.join(root, '2026', '08', '13', 'rollout-2026-08-13T09-00-00-bbb.jsonl'), rollout('resumed', [
      { ts: '2026-08-13T09:00:00Z', total: 1000, last: 1000 },
      { ts: '2026-08-13T09:00:00Z', total: 1600, last: 600 },
      { ts: '2026-08-13T09:03:00Z', total: 2000, last: 400 },
    ]));
    const events = await collectEvents(root);
    assert.deepEqual(events.map((e) => [e.sessionId, e.inputTokens]), [
      ['orig', 1000],
      ['orig', 600],
      ['resumed', 400],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('keeps independent threads whose per-turn usage happens to match', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-codex-'));
  try {
    // Same last_token_usage, different cumulative totals: both are real.
    writeFileSync(path.join(root, 'rollout-a.jsonl'), rollout('a', [
      { ts: '2026-08-12T10:00:00Z', total: 500, last: 500 },
      { ts: '2026-08-12T10:01:00Z', total: 800, last: 300 },
    ]));
    writeFileSync(path.join(root, 'rollout-b.jsonl'), rollout('b', [
      { ts: '2026-08-12T11:00:00Z', total: 300, last: 300 },
    ]));
    const events = await collectEvents(root);
    assert.equal(events.length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
