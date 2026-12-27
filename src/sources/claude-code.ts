import os from 'node:os';
import path from 'node:path';
import type { UsageEvent } from '../types.js';
import { cachedParse, listFiles, readLines } from './files.js';

/**
 * Parser for Claude Code session transcripts under ~/.claude/projects/.
 * Every .jsonl file is scanned, including subagent transcripts inside
 * <session>/subagents/, which carry their own usage.
 *
 * Each line is a JSON event. Billable usage lives on `type: "assistant"`
 * lines under message.usage. Streamed continuations repeat the same
 * message.id, so duplicates are dropped by messageId.
 */

export function defaultDataDir(): string {
  return path.join(os.homedir(), '.claude', 'projects');
}

interface RawAssistantLine {
  type?: string;
  timestamp?: string;
  cwd?: string;
  gitBranch?: string;
  sessionId?: string;
  message?: {
    id?: string;
    model?: string;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
      cache_creation?: {
        ephemeral_5m_input_tokens?: number;
        ephemeral_1h_input_tokens?: number;
      };
    };
  };
}

export function parseLine(line: string, source = 'claude-code'): UsageEvent | null {
  let d: RawAssistantLine;
  try {
    d = JSON.parse(line) as RawAssistantLine;
  } catch {
    return null;
  }
  if (d.type !== 'assistant' || !d.message || !d.message.usage) return null;
  const u = d.message.usage;
  const e: UsageEvent = {
    source,
    sessionId: d.sessionId ?? null,
    messageId: d.message.id ?? null,
    projectPath: d.cwd ?? null,
    gitBranch: d.gitBranch ?? null,
    model: d.message.model ?? null,
    timestamp: d.timestamp ?? '',
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  };
  // 1h cache writes cost 2x input vs 1.25x for 5m; keep them apart for pricing.
  const oneHour = u.cache_creation?.ephemeral_1h_input_tokens;
  if (typeof oneHour === 'number' && oneHour > 0) {
    e.cacheWrite1hTokens = Math.min(oneHour, e.cacheWriteTokens || oneHour);
    if (!e.cacheWriteTokens) e.cacheWriteTokens = oneHour + (u.cache_creation?.ephemeral_5m_input_tokens ?? 0);
  }
  // Skip lines with no billable tokens (API errors, empty pings).
  const sum = e.inputTokens + e.outputTokens + e.cacheReadTokens + e.cacheWriteTokens;
  return sum > 0 && e.timestamp ? e : null;
}

export async function collectEvents(dataDir: string = defaultDataDir()): Promise<UsageEvent[]> {
  const files = await listFiles(dataDir, (name) => name.endsWith('.jsonl'));
  const events: UsageEvent[] = [];
  for (const file of files) {
    try {
      events.push(...(await cachedParse('claude-code', file, parseFile)));
    } catch {
      continue; // file vanished or became unreadable mid-scan: skip it whole
    }
  }
  return events;
}

async function parseFile(file: string): Promise<UsageEvent[]> {
  const out: UsageEvent[] = [];
  for await (const line of readLines(file)) {
    const e = parseLine(line);
    if (e) out.push(e);
  }
  return out;
}
