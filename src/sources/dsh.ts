import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import type { UsageEvent } from '../types.js';
import { cachedParse, listFiles, pathExists, readLines } from './files.js';

const execFileAsync = promisify(execFile);

/** DSH durable sessions are JSONL, optionally zstd-compressed. */
export function defaultDataDir(): string {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}
export async function isDetected(dataDir: string = defaultDataDir()): Promise<boolean> {
  return pathExists(dataDir);
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function object(value: unknown): Record<string, any> | null {
  return value && typeof value === 'object' ? value as Record<string, any> : null;
}

export function parseLine(line: string, fileName = 'dsh-session'): UsageEvent | null {
  let event: any;
  try { event = JSON.parse(line); } catch { return null; }
  if (event?.type !== 'assistant/message') return null;
  const data = object(event.data);
  const message = object(data?.message);
  const usage = object(data?.usage) ?? object(message?.usage);
  if (!usage) return null;
  const input = count(usage.inputTokens);
  const output = count(usage.outputTokens);
  const cached = count(usage.cacheReadTokens) ?? 0;
  const cacheWrite = count(usage.cacheWriteTokens) ?? 0;
  if (input === null || output === null || input + output + cached + cacheWrite === 0) return null;
  const timestamp = typeof event.time === 'number' ? new Date(event.time).toISOString() :
    typeof event.timestamp === 'string' ? event.timestamp : '';
  if (!timestamp) return null;
  const source = object(message?.source);
  const requestContext = object(message?.path);
  return { source: 'dsh', sessionId: typeof data?.sessionId === 'string' ? data.sessionId : fileName,
    messageId: typeof message?.id === 'string' ? message.id : null,
    projectPath: typeof requestContext?.cwd === 'string' ? requestContext.cwd : null,
    gitBranch: null, model: typeof source?.model === 'string' ? source.model : null, timestamp,
    inputTokens: input, outputTokens: output, cacheReadTokens: cached, cacheWriteTokens: cacheWrite };
}

const SESSION_FILE = /\.jsonl(?:\.zst|\.zstd)?$/;
/** Copies and scratch space that would double-count live sessions. */
const SKIP_DIR = /^(?:backups?(?:[-_.].*)?|cache|tmp|temp|attachments|trash)$/i;

/**
 * Live sessions live under <DSH_HOME>/sessions. Scanning only that tree keeps
 * backups (e.g. ~/.dsh/backups-20261112) from being counted twice; older
 * layouts without a sessions/ dir fall back to the root minus known copies.
 */
export async function sessionFiles(dataDir: string = defaultDataDir()): Promise<string[]> {
  const sessionsDir = path.join(dataDir, 'sessions');
  const root = (await pathExists(sessionsDir)) ? sessionsDir : dataDir;
  return listFiles(root, (name) => SESSION_FILE.test(name), { enterDir: (name) => !SKIP_DIR.test(name) });
}

const MAX_DECOMPRESSED_BYTES = 256 * 1024 * 1024;

type ZstdDecompress = (buf: Buffer, opts?: { maxOutputLength?: number }) => Promise<Buffer>;

/**
 * Node >= 22.15 / 23.8 ships zstd in node:zlib. Resolve it at runtime so older
 * Node versions (and older @types/node) still work and fall back to the CLI.
 * Exported for tests, which pass `null` to force the CLI fallback.
 */
export function builtinZstd(): ZstdDecompress | null {
  const fn = (zlib as unknown as Record<string, unknown>).zstdDecompress;
  return typeof fn === 'function' ? (promisify(fn) as unknown as ZstdDecompress) : null;
}

export async function decompressZstd(file: string, decompress: ZstdDecompress | null = builtinZstd()): Promise<string> {
  let builtinError: unknown = null;
  if (decompress) {
    try {
      const raw = await fs.readFile(file);
      return (await decompress(raw, { maxOutputLength: MAX_DECOMPRESSED_BYTES })).toString('utf8');
    } catch (error) {
      builtinError = error; // corrupt frame or unsupported option: try the CLI before giving up
    }
  }
  try {
    const result = await execFileAsync('zstd', ['-q', '-d', '--stdout', '--', file], { maxBuffer: MAX_DECOMPRESSED_BYTES });
    return result.stdout;
  } catch (cliError) {
    const name = path.basename(file);
    if (builtinError) {
      throw new Error(`cannot decompress ${name}: ${(builtinError as Error).message ?? builtinError}`);
    }
    const missing = (cliError as NodeJS.ErrnoException).code === 'ENOENT';
    throw new Error(missing
      ? `cannot decompress ${name}: needs Node.js >= 22.15 (built-in zstd) or the zstd CLI`
      : `cannot decompress ${name}: ${(cliError as Error).message}`);
  }
}

/** Plain JSONL is streamed; zstd frames are decompressed in memory (capped). */
async function* lines(file: string): AsyncGenerator<string> {
  if (!file.endsWith('.zst') && !file.endsWith('.zstd')) {
    yield* readLines(file);
    return;
  }
  for (const line of (await decompressZstd(file)).split('\n')) {
    if (line.trim()) yield line;
  }
}

export async function collectEvents(dataDir: string = defaultDataDir()): Promise<UsageEvent[]> {
  const events: UsageEvent[] = [];
  for (const file of await sessionFiles(dataDir)) {
    events.push(...(await cachedParse('dsh', file, parseFile)));
  }
  return events;
}

async function parseFile(file: string): Promise<UsageEvent[]> {
  const session = path.basename(file).replace(SESSION_FILE, '');
  const out: UsageEvent[] = [];
  for await (const line of lines(file)) {
    const event = parseLine(line, session);
    if (event) out.push(event);
  }
  return out;
}
