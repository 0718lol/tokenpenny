import { aggregate } from '../core/aggregate.js';
import { buildBlocks } from '../core/blocks.js';
import { budgetStatus, formatBudgetCompact } from '../core/budget.js';
import { fmtUSD } from '../core/format.js';
import { eventCost } from '../core/pricing.js';
import { dayKey } from '../core/time.js';
import { loadEventsPartial } from '../sources/index.js';
import type { UsageEvent } from '../types.js';

/**
 * One-line summary for Claude Code's status line. Wire it up in
 * ~/.claude/settings.json:
 *   "statusLine": { "type": "command", "command": "npx tokenpenny statusline" }
 *
 * Claude Code pipes the current session as JSON on stdin ({ session_id,
 * transcript_path, cwd, model, ... }). When present we add the cost of that
 * session; without it (manual runs) the line shows today / block / all-time.
 */
export interface StatuslineInput {
  session_id?: string;
}

/** Read piped JSON from stdin without ever hanging an interactive terminal. */
export async function readStdinJson(timeoutMs = 250): Promise<StatuslineInput | null> {
  if (process.stdin.isTTY) return null;
  return new Promise((resolve) => {
    let data = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.pause();
      process.stdin.removeAllListeners('data');
      try {
        const parsed = data.trim() ? JSON.parse(data) : null;
        resolve(parsed && typeof parsed === 'object' ? (parsed as StatuslineInput) : null);
      } catch {
        resolve(null);
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
  });
}

/** Cost of one Claude Code session across everything we parsed. */
export function sessionCost(events: UsageEvent[], sessionId: string): number | null {
  let found = false;
  let cost = 0;
  for (const e of events) {
    if (e.source !== 'claude-code' || e.sessionId !== sessionId) continue;
    found = true;
    cost += eventCost(e) ?? 0;
  }
  return found ? cost : null;
}

export function renderStatusline(events: UsageEvent[], failures: string[], input: StatuslineInput | null, now = new Date()): string {
  const partial = failures.length > 0 ? ` · ⚠ ${failures.length} source(s) unreadable` : '';
  if (events.length === 0) return `🪙 tokenpenny: no usage data found${partial}`;

  const todayKey = dayKey(now.toISOString());
  const today = aggregate(events.filter((e) => dayKey(e.timestamp) === todayKey), 'model', null);
  const allTime = aggregate(events, 'project', null).totals;

  const parts = [`🪙 ${fmtUSD(today.totals.costUSD)} today`];
  if (input?.session_id) {
    const cost = sessionCost(events, input.session_id);
    if (cost !== null) parts.push(`session ${fmtUSD(cost)}`);
  }
  const blocks = buildBlocks(events);
  const last = blocks[blocks.length - 1];
  if (last && last.end > now.toISOString()) {
    const elapsedH = Math.max((now.getTime() - Date.parse(last.start)) / 3_600_000, 0.05);
    parts.push(`⏱ ${fmtUSD(last.costUSD)} (~${fmtUSD(last.costUSD / elapsedH)}/h)`);
  }
  parts.push(`Σ ${fmtUSD(allTime.costUSD)}`);
  const budget = formatBudgetCompact(budgetStatus(events, now));
  if (budget) parts.push(budget);
  return parts.join(' · ') + partial;
}

export async function statusline(): Promise<void> {
  // Never crash the status line: show what we could read and flag the rest.
  const [input, { events, failures }] = await Promise.all([readStdinJson(), loadEventsPartial()]);
  console.log(renderStatusline(events, failures, input));
}
