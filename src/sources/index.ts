import { promises as fs } from 'node:fs';
import type { SourceInfo, UsageEvent } from '../types.js';
import * as claudeCode from './claude-code.js';
import * as codex from './codex.js';
import * as dsh from './dsh.js';
import * as opencode from './opencode.js';
import * as geminiCli from './gemini-cli.js';

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Every agent tokenpenny can read is registered here. Adding a new agent =
 * implementing this interface and pushing one entry — see README "Add an agent".
 */
export interface AgentSource {
  id: string;
  name: string;
  dataDir(): string;
  isDetected(): Promise<boolean>;
  status: SourceInfo['status'];
  collectEvents(): Promise<UsageEvent[]>;
}

export class SourceLoadError extends Error {
  readonly failures: string[];

  constructor(failures: string[]) {
    super(`Unable to produce a complete usage report. ${failures.join('; ')}`);
    this.name = 'SourceLoadError';
    this.failures = failures;
  }
}

export const SOURCES: AgentSource[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    dataDir: claudeCode.defaultDataDir,
    status: 'supported',
    isDetected: () => pathExists(claudeCode.defaultDataDir()),
    collectEvents: () => claudeCode.collectEvents(),
  },
  {
    id: 'codex',
    name: 'Codex (OpenAI)',
    dataDir: codex.defaultDataDir,
    status: 'supported',
    isDetected: () => codex.isDetected(),
    collectEvents: () => codex.collectEvents(),
  },
  {
    id: 'dsh',
    name: 'DeepSeek Harness',
    dataDir: dsh.defaultDataDir,
    status: 'supported',
    isDetected: () => dsh.isDetected(),
    collectEvents: () => dsh.collectEvents(),
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    dataDir: opencode.defaultDataDir,
    status: 'supported',
    isDetected: () => opencode.isDetected(),
    collectEvents: () => opencode.collectEvents(),
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    dataDir: geminiCli.defaultDataDir,
    status: 'supported',
    isDetected: () => geminiCli.isDetected(),
    collectEvents: () => geminiCli.collectEvents(),
  },
];

export async function detectSources(): Promise<SourceInfo[]> {
  return Promise.all(
    SOURCES.map(async (s) => ({
      id: s.id,
      name: s.name,
      dataDir: s.dataDir(),
      detected: await s.isDetected(),
      status: s.status,
    })),
  );
}

function totalTokens(e: UsageEvent): number {
  return e.inputTokens + e.outputTokens + e.cacheReadTokens + e.cacheWriteTokens;
}

/**
 * Deduplicate streamed continuations sharing the same provider message id.
 *
 * Streaming logs (e.g. Claude Code JSONL) emit multiple assistant lines with
 * the same message.id where earlier chunks only hold partial output_tokens and
 * the final chunk carries the complete billable total. Keep the highest-usage
 * (or latest on ties) record per (source, messageId) while preserving order.
 */
export function dedupeEvents(events: UsageEvent[]): UsageEvent[] {
  const bestIndex = new Map<string, number>();
  const out: UsageEvent[] = [];

  for (const e of events) {
    if (!e.messageId) {
      out.push(e);
      continue;
    }
    const key = `${e.source}:${e.messageId}`;
    const existingIdx = bestIndex.get(key);
    if (existingIdx === undefined) {
      bestIndex.set(key, out.length);
      out.push(e);
      continue;
    }
    const prev = out[existingIdx];
    const shouldReplace =
      e.outputTokens > prev.outputTokens ||
      (e.outputTokens === prev.outputTokens && totalTokens(e) >= totalTokens(prev));
    if (shouldReplace) {
      out[existingIdx] = e;
    }
  }

  return out;
}

export interface LoadResult {
  /** Events from every source that could be read, deduped by provider message id. */
  events: UsageEvent[];
  /** One "<source id>: <reason>" entry per detected source that failed to load. */
  failures: string[];
}

/**
 * Collect events from all detected sources without letting one broken source
 * hide the others. Callers must surface `failures` so a partial report is
 * never mistaken for a complete one.
 */
export async function loadEventsPartial(): Promise<LoadResult> {
  const all: UsageEvent[] = [];
  const failures: string[] = [];
  for (const source of SOURCES) {
    try {
      if (!(await source.isDetected())) continue;
      all.push(...(await source.collectEvents()));
    } catch (err) {
      failures.push(`${source.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { events: dedupeEvents(all), failures };
}

/**
 * Strict variant: collect events from all detected sources, deduped by
 * provider message id, and throw SourceLoadError if any source failed.
 */
export async function loadEvents(): Promise<UsageEvent[]> {
  const { events, failures } = await loadEventsPartial();
  if (failures.length > 0) {
    throw new SourceLoadError(failures);
  }
  return events;
}

/**
 * Shared loader for commands: strict mode keeps the all-or-nothing contract,
 * default mode returns partial data and lets the caller print a warning.
 */
export async function loadForCommand(strict = false): Promise<LoadResult> {
  if (strict) return { events: await loadEvents(), failures: [] };
  return loadEventsPartial();
}

/** Human-readable warning for a partial load, or null when complete. */
export function incompleteWarning(failures: string[]): string | null {
  if (failures.length === 0) return null;
  return `Warning: incomplete usage data — skipped ${failures.length} source(s): ${failures.join('; ')}. ` +
    `Totals below exclude them. Run 'tokenpenny doctor' for details, or pass --strict to fail instead.`;
}
