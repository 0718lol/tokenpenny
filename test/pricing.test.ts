import test from 'node:test';
import assert from 'node:assert/strict';
import { priceFor, eventCost, setPriceSnapshot, setPriceOverrides } from '../src/core/pricing.js';
import { parseLine as parseClaudeLine } from '../src/sources/claude-code.js';

test('vendored snapshot prices models the hand-curated table lacks', () => {
  const price = priceFor('gpt-5.6-sol'); // real entry in data/model-prices.json
  assert.ok(price, 'gpt-5.6-sol should be priced from the LiteLLM snapshot');
  assert.ok(price!.input > 0 && price!.output > 0);
});

test('hand-curated table still takes priority', () => {
  const price = priceFor('claude-sonnet-4-5');
  assert.deepEqual(price, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 });
});

test('suffix matching strips provider prefixes with boundary checks', () => {
  const models = {
    'azure_ai/foo-1': { input: 3, output: 15, cacheRead: 0.3 },
    'bedrock/moonshotai.kimi-k2.5': { input: 1, output: 2 },
  };
  setPriceSnapshot(models);
  try {
    // exact key
    assert.deepEqual(priceFor('azure_ai/foo-1'), { input: 3, output: 15, cacheRead: 0.3 });
    // provider prefix stripped by '/'
    assert.deepEqual(priceFor('foo-1'), { input: 3, output: 15, cacheRead: 0.3 });
    // longest prefix wins, boundary '.' allowed: foo-1 prices foo-1.6
    assert.deepEqual(priceFor('foo-1.6'), { input: 3, output: 15, cacheRead: 0.3 });
    // boundary digit must NOT match: foo-1 never prices foo-12
    assert.equal(priceFor('foo-12'), null);
    // "vendor." namespace stripped after '/'
    assert.deepEqual(priceFor('kimi-k2.5'), { input: 1, output: 2 });
  } finally {
    setPriceSnapshot(null); // reload the committed snapshot for other tests
  }
});

test('version fragments are never indexed as suffixes', () => {
  // Regression: "openai/gpt-4.1" used to index "4.1" via the dot-strip rule,
  // so a model named "4.1-anything" would wrongly price as gpt-4.1.
  setPriceSnapshot({ 'openai/gpt-4.1': { input: 2, output: 8 } });
  try {
    assert.deepEqual(priceFor('gpt-4.1'), { input: 2, output: 8 });
    assert.deepEqual(priceFor('gpt-4.1-mini'), { input: 2, output: 8 }); // '-' boundary ok
    assert.equal(priceFor('4.1-mini'), null); // no version-fragment suffix
    assert.equal(priceFor('4.1'), null);
  } finally {
    setPriceSnapshot(null);
  }
});

test('user overrides from .tokenpenny.json win over every other layer', () => {
  setPriceOverrides({ 'my-proxy-model': { input: 99, output: 1 } });
  try {
    assert.deepEqual(priceFor('my-proxy-model'), { input: 99, output: 1 });
    // unpriced elsewhere, priced by override
    assert.ok(Math.abs(eventCost({
      model: 'my-proxy-model',
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    })! - 100) < 1e-9);
  } finally {
    setPriceOverrides(null);
  }
});

test('unmatched models stay unpriced — never guessed', () => {
  assert.equal(priceFor('totally-made-up-model-xyz'), null);
  assert.equal(priceFor(null), null);
});

test('Opus 4.5+ uses $5/$25 pricing while legacy Opus 4/4.1 keeps $15/$75', () => {
  const newOpus = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 };
  const oldOpus = { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75, cacheWrite1h: 30 };
  assert.deepEqual(priceFor('claude-opus-4-5'), newOpus);
  assert.deepEqual(priceFor('claude-opus-4-6'), newOpus);
  assert.deepEqual(priceFor('claude-opus-4-6-20260205'), newOpus);
  assert.deepEqual(priceFor('claude-opus-4-7'), newOpus);
  assert.deepEqual(priceFor('claude-opus-4'), oldOpus);
  assert.deepEqual(priceFor('claude-opus-4-1-20250805'), oldOpus);
});

test('exact snapshot prices beat broad curated regex defaults', () => {
  setPriceSnapshot({ 'claude-sonnet-4-9': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 } });
  try {
    assert.deepEqual(priceFor('claude-sonnet-4-9'), { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 });
  } finally {
    setPriceSnapshot(null);
  }
});

test('vendor-prefixed proxy model names fall back cleanly to base model price', () => {
  assert.deepEqual(
    priceFor('openrouter/anthropic/claude-sonnet-4-5'),
    { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 },
  );
  assert.deepEqual(
    priceFor('anthropic/claude-opus-4-6-20260205'),
    { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, cacheWrite1h: 10 },
  );
});

test('1-hour cache writes are billed at the 1h rate, 5-minute writes at the base rate', () => {
  setPriceSnapshot({ 'cache-model': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, cacheWrite1h: 6 } });
  try {
    const base = { model: 'cache-model', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000 };
    assert.ok(Math.abs(eventCost(base)! - 3.75) < 1e-9); // all 5m
    assert.ok(Math.abs(eventCost({ ...base, cacheWrite1hTokens: 1_000_000 })! - 6) < 1e-9); // all 1h
    assert.ok(Math.abs(eventCost({ ...base, cacheWrite1hTokens: 400_000 })! - (0.6 * 3.75 + 0.4 * 6)) < 1e-9);
    // never more 1h tokens than total writes
    assert.ok(Math.abs(eventCost({ ...base, cacheWrite1hTokens: 5_000_000 })! - 6) < 1e-9);
  } finally {
    setPriceSnapshot(null);
  }
});

test('models without a 1h price fall back to the 5m cache write price', () => {
  setPriceSnapshot({ 'no-1h': { input: 1, output: 1, cacheWrite: 2 } });
  try {
    const cost = eventCost({ model: 'no-1h', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 1_000_000, cacheWrite1hTokens: 1_000_000 });
    assert.ok(Math.abs(cost! - 2) < 1e-9);
  } finally {
    setPriceSnapshot(null);
  }
});

test('Claude Code usage.cache_creation splits 1h from 5m writes', () => {
  const e = parseClaudeLine(JSON.stringify({
    type: 'assistant', timestamp: '2026-08-01T00:00:00Z', sessionId: 's',
    message: { id: 'm', model: 'claude-sonnet-4-5', usage: {
      input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000,
      cache_creation: { ephemeral_5m_input_tokens: 300, ephemeral_1h_input_tokens: 700 },
    } },
  }));
  assert.equal(e?.cacheWriteTokens, 1000);
  assert.equal(e?.cacheWrite1hTokens, 700);
  // 10*3 + 5*15 + 300*3.75 + 700*6 = 30 + 75 + 1125 + 4200 = 5430 per 1M
  assert.ok(Math.abs(eventCost(e!)! - 5430 / 1e6) < 1e-12);
});

test('long-context requests (>200k prompt) are billed entirely at the tier rate', () => {
  setPriceSnapshot({ 'tiered': { input: 1.25, output: 10, cacheRead: 0.125, above200k: { input: 2.5, output: 15, cacheRead: 0.25 } } });
  try {
    const small = eventCost({ model: 'tiered', inputTokens: 100_000, outputTokens: 1_000, cacheReadTokens: 100_000, cacheWriteTokens: 0 });
    assert.ok(Math.abs(small! - (100_000 * 1.25 + 1_000 * 10 + 100_000 * 0.125) / 1e6) < 1e-12); // exactly 200k: base
    const big = eventCost({ model: 'tiered', inputTokens: 150_000, outputTokens: 1_000, cacheReadTokens: 100_000, cacheWriteTokens: 0 });
    assert.ok(Math.abs(big! - (150_000 * 2.5 + 1_000 * 15 + 100_000 * 0.25) / 1e6) < 1e-12);
    // models without a tier ignore the threshold
    setPriceSnapshot({ flat: { input: 1, output: 1 } });
    assert.ok(Math.abs(eventCost({ model: 'flat', inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })! - 1) < 1e-12);
  } finally {
    setPriceSnapshot(null);
  }
});
