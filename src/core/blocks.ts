import type { UsageEvent } from '../types.js';
import { eventCost } from './pricing.js';

/**
 * 5-hour billing windows, the cadence Claude subscription quota runs on:
 * a block opens with the first event that does not fit into the previous
 * block's window, and — like Claude's own session limit and ccusage — the
 * window is anchored to the top of that event's hour (10:47 -> 10:00-15:00).
 * Block "end" is the nominal window end (start + 5h); the last block may
 * still be open, which callers surface as "active".
 */
export interface UsageBlock {
  /** Window start, floored to the hour (UTC instant). */
  start: string;
  end: string;
  /** Timestamp of the first event that opened the block. */
  firstEventAt: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUSD: number;
  unknownModelRequests: number;
  models: string[];
}

export function buildBlocks(events: UsageEvent[], windowHours = 5): UsageBlock[] {
  const windowMs = windowHours * 3_600_000;
  const sorted = events
    .filter((e) => e.timestamp && !isNaN(Date.parse(e.timestamp)))
    .sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

  const blocks: UsageBlock[] = [];
  let cur: UsageBlock | null = null;

  for (const e of sorted) {
    const ts = Date.parse(e.timestamp);
    if (!cur || ts >= Date.parse(cur.start) + windowMs) {
      const start = Math.floor(ts / 3_600_000) * 3_600_000;
      cur = {
        start: new Date(start).toISOString(),
        end: new Date(start + windowMs).toISOString(),
        firstEventAt: e.timestamp,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUSD: 0,
        unknownModelRequests: 0,
        models: [],
      };
      blocks.push(cur);
    }
    const cost = eventCost(e);
    cur.requests++;
    cur.inputTokens += e.inputTokens;
    cur.outputTokens += e.outputTokens;
    cur.cacheReadTokens += e.cacheReadTokens;
    cur.cacheWriteTokens += e.cacheWriteTokens;
    cur.costUSD += cost ?? 0;
    if (cost === null) cur.unknownModelRequests++;
    if (e.model && !cur.models.includes(e.model)) cur.models.push(e.model);
  }
  return blocks;
}
