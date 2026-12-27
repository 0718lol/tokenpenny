import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';

/**
 * List prices in USD per 1M tokens.
 *
 * Layered lookup, first match wins:
 *   1. user overrides from ./.tokenpenny.json or ~/.tokenpenny.json
 *   2. exact match in the vendored LiteLLM pricing snapshot
 *      (data/model-prices.json, refreshed monthly by CI)
 *   3. the hand-curated family defaults below (verified Claude tiers)
 *   4. longest-prefix suffix match in the LiteLLM snapshot (strips provider
 *      prefixes like "azure_ai/grok-4" with a boundary check so "grok-4"
 *      never prices "grok-40")
 *
 * Anything unmatched returns null — callers must surface that as "unpriced",
 * never guess.
 */

export interface TierPrice {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface ModelPrice {
  input: number;
  output: number;
  cacheRead?: number;
  /** 5-minute (default) cache write */
  cacheWrite?: number;
  /** 1-hour cache write; falls back to cacheWrite when absent */
  cacheWrite1h?: number;
  /**
   * Long-context tier: when a request's prompt (input + cache read + cache
   * write) exceeds 200k tokens, the whole request is billed at these rates;
   * missing fields fall back to the base price.
   */
  above200k?: TierPrice;
}

/** Prompt size above which `above200k` rates apply (provider convention). */
export const LONG_CONTEXT_THRESHOLD = 200_000;

const PRICES: Array<{ match: RegExp; price: ModelPrice }> = [
  // Opus 4.5+ dropped from $15/$75 to $5/$25; check newer minor versions before legacy Opus 4/4.1.
  // Anthropic: 5m cache write = 1.25x input, 1h cache write = 2x input, read = 0.1x.
  { match: /^claude-opus-4[.-](?:[5-9]|\d{2,})(?:$|[.-])/, price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 } },
  { match: /^claude-opus-4(?:$|-(?:0|1|2025)(?:$|-))/, price: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75, cacheWrite1h: 30 } },
  { match: /^claude-sonnet-4/, price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 } },
  { match: /^claude-haiku-4/, price: { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, cacheWrite1h: 2 } },
  { match: /^claude-3-5-haiku/, price: { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1, cacheWrite1h: 1.6 } },
];

interface SnapshotEntry {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
  above200k?: TierPrice;
}

const SNAPSHOT_PATH = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'data',
  'model-prices.json',
);

let exact: Map<string, SnapshotEntry> | null = null;
let suffixes: Map<string, SnapshotEntry> | null = null;
let memo = new Map<string, ModelPrice | null>();

/** Replace the snapshot in-memory; used by tests to stay deterministic. */
export function setPriceSnapshot(models: Record<string, SnapshotEntry> | null): void {
  exact = models ? new Map(Object.entries(models)) : null;
  suffixes = null;
  memo = new Map();
}

function loadSnapshot(): void {
  if (exact !== null) return;
  try {
    const parsed = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as {
      models?: Record<string, SnapshotEntry>;
    };
    setPriceSnapshot(parsed.models ?? {});
  } catch {
    setPriceSnapshot({}); // snapshot missing/unreadable: legacy table still applies
  }
}

function buildSuffixIndex(): Map<string, SnapshotEntry> {
  if (suffixes !== null) return suffixes;
  suffixes = new Map();
  for (const [key, entry] of exact ?? []) {
    const candidates = [key];
    const lastSlash = key.lastIndexOf('/');
    if (lastSlash !== -1) candidates.push(key.slice(lastSlash + 1));
    const base = candidates[candidates.length - 1];
    const firstDot = base.indexOf('.');
    if (firstDot !== -1) {
      const namespace = base.slice(0, firstDot);
      // Strip vendor namespaces ("moonshotai.kimi-k2.5" -> "kimi-k2.5") but
      // never version fragments ("gpt-5.6-sol" must not index "5.6-sol")
      if (!/\d/.test(namespace)) candidates.push(base.slice(firstDot + 1));
    }
    for (const c of candidates) {
      if (!suffixes.has(c)) suffixes.set(c, entry);
    }
  }
  return suffixes;
}

function exactFromSnapshot(model: string): ModelPrice | null {
  loadSnapshot();
  const hit = (exact ?? new Map()).get(model);
  return hit ? toModelPrice(hit) : null;
}

function suffixFromSnapshot(model: string): ModelPrice | null {
  loadSnapshot();
  const cached = memo.get(model);
  if (cached !== undefined) return cached;

  let result: ModelPrice | null = null;
  let best: string | null = null;
  for (const candidate of buildSuffixIndex().keys()) {
    if (candidate.length < 3) continue;
    if (!model.startsWith(candidate)) continue;
    // Boundary check: "grok-4" may match "grok-4.6" but never "grok-40"
    const next = model.charAt(candidate.length);
    if (model.length > candidate.length && next !== '-' && next !== '.') continue;
    if (best === null || candidate.length > best.length) best = candidate;
  }
  if (best !== null) result = toModelPrice(buildSuffixIndex().get(best)!);
  memo.set(model, result);
  return result;
}

function toModelPrice(e: SnapshotEntry): ModelPrice | null {
  if (e.input == null && e.output == null) return null;
  const price: ModelPrice = {
    input: e.input ?? 0,
    output: e.output ?? 0,
  };
  if (e.cacheRead != null) price.cacheRead = e.cacheRead;
  if (e.cacheWrite != null) price.cacheWrite = e.cacheWrite;
  if (e.cacheWrite1h != null) price.cacheWrite1h = e.cacheWrite1h;
  if (e.above200k && Object.keys(e.above200k).length > 0) price.above200k = { ...e.above200k };
  return price;
}

function lookupWithoutOverrides(model: string): ModelPrice | null {
  const exactHit = exactFromSnapshot(model);
  if (exactHit) return exactHit;
  const entry = PRICES.find((p) => p.match.test(model));
  if (entry) return entry.price;
  return suffixFromSnapshot(model);
}

export function priceFor(model: string | null): ModelPrice | null {
  if (!model) return null;
  const override = loadOverrides().get(model);
  if (override) return override;
  const direct = lookupWithoutOverrides(model);
  if (direct) return direct;
  // Support proxy/OpenRouter vendor-prefixed names (e.g. "anthropic/claude-sonnet-4-5")
  const slash = model.lastIndexOf('/');
  if (slash !== -1 && slash + 1 < model.length) {
    const bare = model.slice(slash + 1);
    const bareOverride = loadOverrides().get(bare);
    if (bareOverride) return bareOverride;
    return lookupWithoutOverrides(bare);
  }
  return null;
}

function finiteNonNegative(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/**
 * User-supplied price overrides, highest priority of all layers. Loaded from
 * ./.tokenpenny.json or ~/.tokenpenny.json (first one found wins):
 *   { "prices": { "my-proxy-model": { "input": 3, "output": 15 } } }
 * USD per 1M tokens. Lets users price proxies/internal aliases correctly.
 */
let overrides: Map<string, ModelPrice> | undefined;

function loadOverrides(): Map<string, ModelPrice> {
  if (overrides !== undefined) return overrides;
  overrides = new Map();
  const prices = loadConfig().prices;
  if (!prices || typeof prices !== 'object') return overrides;
  for (const [model, raw] of Object.entries(prices)) {
    if (!raw || typeof raw !== 'object') continue;
    const price = raw as Record<string, unknown>;
    const input = finiteNonNegative(price.input);
    const output = finiteNonNegative(price.output);
    if (input === undefined && output === undefined) continue;
    const cacheRead = finiteNonNegative(price.cacheRead);
    const cacheWrite = finiteNonNegative(price.cacheWrite);
    const cacheWrite1h = finiteNonNegative(price.cacheWrite1h);
    overrides.set(model, {
      input: input ?? 0,
      output: output ?? 0,
      ...(cacheRead !== undefined && { cacheRead }),
      ...(cacheWrite !== undefined && { cacheWrite }),
      ...(cacheWrite1h !== undefined && { cacheWrite1h }),
    });
  }
  return overrides;
}

/** Test hook: replace overrides without touching the filesystem. */
export function setPriceOverrides(map: Record<string, ModelPrice> | null): void {
  overrides = map ? new Map(Object.entries(map)) : new Map();
}

/** Cost of one event in USD, or null when the model has no price entry. */
export function eventCost(e: {
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheWrite1hTokens?: number;
}): number | null {
  const base = priceFor(e.model);
  if (!base) return null;

  // Long-context requests are billed entirely at the higher tier.
  const prompt = e.inputTokens + e.cacheReadTokens + e.cacheWriteTokens;
  const tier = prompt > LONG_CONTEXT_THRESHOLD ? base.above200k : undefined;
  const input = tier?.input ?? base.input;
  const output = tier?.output ?? base.output;
  const cacheRead = tier?.cacheRead ?? base.cacheRead ?? 0;
  const cacheWrite5m = tier?.cacheWrite ?? base.cacheWrite ?? 0;
  const cacheWrite1h = base.cacheWrite1h ?? cacheWrite5m;

  const oneHour = Math.min(Math.max(e.cacheWrite1hTokens ?? 0, 0), e.cacheWriteTokens);
  const fiveMin = e.cacheWriteTokens - oneHour;
  return (
    (e.inputTokens * input +
      e.outputTokens * output +
      e.cacheReadTokens * cacheRead +
      fiveMin * cacheWrite5m +
      oneHour * cacheWrite1h) /
    1e6
  );
}
