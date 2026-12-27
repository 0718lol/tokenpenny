import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetStatus, formatBudgetCompact, formatBudgetLines } from '../src/core/budget.js';
import { setConfig } from '../src/core/config.js';
import { renderReportCSV, toCSV } from '../src/core/format.js';
import { aggregate } from '../src/core/aggregate.js';
import { setPriceSnapshot } from '../src/core/pricing.js';
import { setTimeZone } from '../src/core/time.js';
import { renderStatusline, sessionCost } from '../src/commands/statusline.js';
import type { UsageEvent } from '../src/types.js';

// Deterministic prices and calendar for every test in this file.
setPriceSnapshot({ 'm-1': { input: 1, output: 1 } }); // $1 per 1M tokens either way
setTimeZone('UTC');

function ev(timestamp: string, tokens: number, extra: Partial<UsageEvent> = {}): UsageEvent {
  return { source: 'claude-code', sessionId: 's1', messageId: null, projectPath: '/tmp/p', gitBranch: 'main', model: 'm-1', timestamp, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...extra };
}

const NOW = new Date('2026-08-20T12:00:00Z'); // Thursday

test('CSV quotes separators, escapes quotes and neutralises formula injection', () => {
  const csv = toCSV(['a', 'b'], [['x,y', 'say "hi"'], ['=HYPERLINK("evil")', 3], ['line\nbreak', -1]]);
  assert.equal(csv, 'a,b\r\n"x,y","say ""hi"""\r\n"\'=HYPERLINK(""evil"")",3\r\n"line\nbreak",-1\r\n');
});

test('report CSV has raw numbers and a TOTAL row', () => {
  const agg = aggregate([ev('2026-08-20T10:00:00Z', 1_000_000), ev('2026-08-20T11:00:00Z', 500_000, { projectPath: '/tmp/q' })], 'project', null);
  const lines = renderReportCSV(agg).trim().split('\r\n');
  assert.equal(lines[0], 'project,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,unpriced_requests');
  assert.equal(lines[1], 'p,1,1000000,0,0,0,1,0');
  assert.equal(lines[2], 'q,1,500000,0,0,0,0.5,0');
  assert.equal(lines[3], 'TOTAL,2,1500000,0,0,0,1.5,0');
});

test('budgets compare spend in the current day / week / month', () => {
  setConfig({ budget: { daily: 2, weekly: 10, monthly: 3, bogus: 5 } });
  try {
    const events = [
      ev('2026-08-20T01:00:00Z', 1_900_000), // today      $1.90
      ev('2026-08-17T09:00:00Z', 1_000_000), // Monday     $1.00 (same week)
      ev('2026-08-02T09:00:00Z', 500_000), //   same month $0.50
      ev('2026-07-31T09:00:00Z', 9_000_000), // last month: ignored
    ];
    const s = budgetStatus(events, NOW);
    assert.deepEqual(s.map((b) => [b.period, Number(b.spentUSD.toFixed(2)), b.level]), [
      ['daily', 1.9, 'warn'], //  95%
      ['weekly', 2.9, 'ok'], //   29%
      ['monthly', 3.4, 'over'], // 113%
    ]);
    assert.deepEqual(formatBudgetLines(s), [
      '⚠ today: $1.90 / $2.00 (95%)',
      'this week: $2.90 / $10.00 (29%)',
      '🚨 this month: $3.40 / $3.00 (113%) — over budget',
    ]);
    assert.equal(formatBudgetCompact(s), '⚠ day 95% 🚨 mo 113%');
  } finally {
    setConfig(null);
  }
});

test('no budget configured means no budget output', () => {
  setConfig({});
  try {
    assert.deepEqual(budgetStatus([ev('2026-08-20T01:00:00Z', 1)], NOW), []);
  } finally {
    setConfig(null);
  }
});

test('statusline adds the piped Claude Code session cost', () => {
  setConfig({});
  try {
    const events = [
      ev('2026-08-20T11:00:00Z', 1_000_000, { sessionId: 'abc' }),
      ev('2026-08-20T11:30:00Z', 250_000, { sessionId: 'abc' }),
      ev('2026-08-20T11:45:00Z', 4_000_000, { sessionId: 'other' }),
      ev('2026-08-20T11:50:00Z', 7_000_000, { source: 'codex', sessionId: 'abc' }), // not Claude Code
    ];
    assert.equal(sessionCost(events, 'abc'), 1.25);
    assert.equal(sessionCost(events, 'missing'), null);
    const line = renderStatusline(events, [], { session_id: 'abc' }, NOW);
    // block is anchored at 11:00, so at 12:00 one hour has elapsed
    assert.match(line, /^🪙 \$12\.25 today · session \$1\.25 · ⏱ \$12\.25 \(~\$12\.25\/h\) · Σ \$12\.25$/);
    // without stdin input there is no session part
    assert.doesNotMatch(renderStatusline(events, [], null, NOW), /session/);
  } finally {
    setConfig(null);
  }
});

test('statusline surfaces budget warnings and unreadable sources', () => {
  setConfig({ budget: { daily: 1 } });
  try {
    const line = renderStatusline([ev('2026-08-20T11:00:00Z', 2_000_000)], ['dsh: broken'], null, NOW);
    assert.match(line, /🚨 day 200% · ⚠ 1 source\(s\) unreadable$/);
  } finally {
    setConfig(null);
  }
});
