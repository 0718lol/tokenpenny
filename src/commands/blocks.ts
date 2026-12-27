import { isOnOrAfter, parseSince } from '../core/aggregate.js';
import { clock, dateTime, getTimeZone, zoneLabel } from '../core/time.js';
import { buildBlocks, type UsageBlock } from '../core/blocks.js';
import { fmtInt, fmtTokens, fmtUSD, table, toCSV } from '../core/format.js';
import { incompleteWarning, loadForCommand, SourceLoadError } from '../sources/index.js';
import type { Totals, UsageEvent } from '../types.js';

export interface BlocksOptions {
  since?: string;
  top?: string;
  json?: boolean;
  csv?: boolean;
  strict?: boolean;
}

export async function blocks(options: BlocksOptions): Promise<void> {
  const since = parseSince(options.since ?? '30d');
  if (options.json && options.csv) {
    throw new Error('Choose one of --json or --csv');
  }
  let all: UsageEvent[];
  let failures: string[];
  try {
    ({ events: all, failures } = await loadForCommand(options.strict));
  } catch (error) {
    if (error instanceof SourceLoadError) {
      if (options.json) {
        console.log(JSON.stringify({ error: 'incomplete_data', failures: error.failures }, null, 2));
      } else {
        console.error(`Incomplete usage data: ${error.failures.join('; ')}`);
      }
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  const warning = incompleteWarning(failures);
  if (all.length === 0) {
    if (warning) console.error(warning);
    console.log('No usage events found. Detected no readable agent session logs.');
    if (failures.length > 0) process.exitCode = 2;
    return;
  }
  const sinceMs = since ? Date.parse(since) : NaN;
  const events = since ? all.filter((e) => isOnOrAfter(e.timestamp, since, sinceMs)) : all;
  const built = buildBlocks(events);
  if (built.length === 0) {
    if (warning) console.error(warning);
    console.log('No usage events in the requested window.');
    return;
  }

  const now = Date.now();
  const active = built[built.length - 1].end > new Date(now).toISOString();

  let shown = built;
  if (options.top) {
    const n = Math.max(1, Number(options.top));
    shown = built.slice(-n); // most recent n blocks
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          since,
          timeZone: getTimeZone(),
          windowHours: 5,
          activeLastBlock: active,
          blocks: built.map((b, i) => ({ ...b, active: i === built.length - 1 && active })),
          complete: failures.length === 0,
          failures,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (options.csv) {
    process.stdout.write(toCSV(
      ['start', 'end', 'first_event', 'active', 'requests', 'input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens', 'cost_usd', 'unpriced_requests', 'models'],
      shown.map((b) => [
        b.start, b.end, b.firstEventAt, String(b === built[built.length - 1] && active),
        b.requests, b.inputTokens, b.outputTokens, b.cacheReadTokens, b.cacheWriteTokens,
        Number(b.costUSD.toFixed(6)), b.unknownModelRequests, b.models.join(' '),
      ]),
    ));
    if (warning) console.error(warning);
    return;
  }

  const rows = shown.map((b) => [
    dateTime(b.start),
    clock(b.end),
    fmtInt(b.requests),
    fmtTokens(b.inputTokens),
    fmtTokens(b.outputTokens),
    fmtTokens(b.cacheReadTokens),
    fmtTokens(b.cacheWriteTokens),
    fmtUSD(b.costUSD),
    b.models.slice(0, 2).join('+') + (b.models.length > 2 ? ` +${b.models.length - 2}` : ''),
  ]);
  console.log(
    table(
      [`Block start (${zoneLabel()})`, 'Ends', 'Reqs', 'Input', 'Output', 'Cache R', 'Cache W', 'Cost', 'Models'],
      rows,
      [2, 3, 4, 5, 6, 7],
    ),
  );
  console.log('');
  const totals = totalsOf(built);
  console.log(
    `TOTAL ${fmtInt(totals.requests)} reqs, ${fmtTokens(totals.inputTokens)} in, ${fmtTokens(totals.outputTokens)} out, ${fmtUSD(totals.costUSD)}`,
  );
  if (active) {
    const last = built[built.length - 1];
    console.log(`* last block is ACTIVE until ${clock(last.end)} (${zoneLabel()})`);
  }
  if (totals.unknownModelRequests > 0) {
    console.log(
      `? ${fmtInt(totals.unknownModelRequests)} requests on unpriced models — counted, costed at $0`,
    );
  }
  if (warning) console.error(`\n${warning}`);
}

function totalsOf(blocks: UsageBlock[]): Totals {
  const t: Totals = {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUSD: 0,
    unknownModelRequests: 0,
  };
  for (const b of blocks) {
    t.requests += b.requests;
    t.inputTokens += b.inputTokens;
    t.outputTokens += b.outputTokens;
    t.cacheReadTokens += b.cacheReadTokens;
    t.cacheWriteTokens += b.cacheWriteTokens;
    t.costUSD += b.costUSD;
    t.unknownModelRequests += b.unknownModelRequests;
  }
  return t;
}
