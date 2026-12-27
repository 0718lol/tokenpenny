import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { dedupeEvents, detectSources, incompleteWarning, loadEvents, loadEventsPartial, SOURCES, SourceLoadError, type AgentSource } from '../src/sources/index.js';
import { inspectSources } from '../src/commands/doctor.js';
import { collectEvents as collectDshEvents, decompressZstd, parseLine as parseDshLine, sessionFiles as dshSessionFiles } from '../src/sources/dsh.js';
import { readLines } from '../src/sources/files.js';
import { collectEvents as collectGeminiEvents } from '../src/sources/gemini-cli.js';

/**
 * Detection reads os.homedir(), which follows $HOME on POSIX — point it at a
 * throwaway dir so the test never depends on the real machine's setup.
 */

test('registers five supported agents', () => {
  assert.deepEqual(
    SOURCES.map((s) => s.id),
    ['claude-code', 'codex', 'dsh', 'opencode', 'gemini-cli'],
  );
});

test('labels all sources with a verified parser', () => {
  assert.deepEqual(
    SOURCES.map((source) => [source.id, source.status]),
    [
      ['claude-code', 'supported'],
      ['codex', 'supported'],
      ['dsh', 'supported'],
      ['opencode', 'supported'],
      ['gemini-cli', 'supported'],
    ],
  );
});

test('raises a structured error when a detected source cannot be read', async () => {
  const empty = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-home-'));
  const prev = process.env.HOME;
  process.env.HOME = empty;
  const source = SOURCES[0];
  const originalDetected = source.isDetected;
  const originalCollect = source.collectEvents;
  source.isDetected = async () => true;
  source.collectEvents = async () => { throw new Error('fixture read failed'); };
  try {
    await assert.rejects(loadEvents(), (error) => {
      assert.ok(error instanceof SourceLoadError);
      assert.deepEqual(error.failures, ['claude-code: fixture read failed']);
      return true;
    });
  } finally {
    source.isDetected = originalDetected;
    source.collectEvents = originalCollect;
    process.env.HOME = prev;
    rmSync(empty, { recursive: true, force: true });
  }
});

test('dedupeEvents keeps the final streamed chunk with highest output tokens', () => {
  const deduped = dedupeEvents([
    {
      source: 'claude-code',
      sessionId: 's1',
      messageId: 'msg_stream',
      projectPath: '/tmp/p',
      gitBranch: 'main',
      model: 'claude-opus-4-6',
      timestamp: '2026-08-30T00:00:01Z',
      inputTokens: 1000,
      outputTokens: 3,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
    {
      source: 'claude-code',
      sessionId: 's1',
      messageId: 'msg_stream',
      projectPath: '/tmp/p',
      gitBranch: 'main',
      model: 'claude-opus-4-6',
      timestamp: '2026-08-30T00:00:05Z',
      inputTokens: 1000,
      outputTokens: 1800,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    },
  ]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].outputTokens, 1800);
});

test('detects nothing when HOME is empty', async () => {
  const empty = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-home-'));
  const prev = process.env.HOME;
  process.env.HOME = empty;
  try {
    const infos = await detectSources();
    assert.deepEqual(infos.map((i) => i.detected), [false, false, false, false, false]);
  } finally {
    process.env.HOME = prev;
    rmSync(empty, { recursive: true, force: true });
  }
});

test('detects each agent by its data dir', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-home-'));
  const prev = process.env.HOME;
  process.env.HOME = home;
  try {
    for (const rel of [
      '.claude/projects',
      '.codex/sessions',
      '.dsh',
      path.join('.local', 'share', 'opencode'),
      path.join('.gemini', 'tmp'),
    ]) {
      mkdirSync(path.join(home, rel), { recursive: true });
    }
    const infos = await detectSources();
    assert.deepEqual(infos.map((i) => i.detected), [true, true, true, true, true]);
    assert.equal(infos.find((i) => i.id === 'opencode')!.dataDir, path.join(home, '.local', 'share', 'opencode'));
  } finally {
    process.env.HOME = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test('parses DSH assistant usage from the durable event envelope', () => {
  const event = parseDshLine(JSON.stringify({
    type: 'assistant/message',
    time: 1_756_000_000_000,
    data: {
      message: { id: 'dsh-msg', source: { model: 'deepseek-chat' }, path: { cwd: '/tmp/project' } },
      usage: { inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 5 },
    },
  }), 'session-1');
  assert.deepEqual(event && {
    source: event.source, sessionId: event.sessionId, messageId: event.messageId,
    projectPath: event.projectPath, model: event.model, inputTokens: event.inputTokens,
    outputTokens: event.outputTokens, cacheReadTokens: event.cacheReadTokens, cacheWriteTokens: event.cacheWriteTokens,
  }, { source: 'dsh', sessionId: 'session-1', messageId: 'dsh-msg', projectPath: '/tmp/project', model: 'deepseek-chat', inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 5 });
});

test('parses Gemini CLI token summaries from recorded sessions', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-gemini-'));
  try {
    mkdirSync(path.join(root, 'project'), { recursive: true });
    writeFileSync(path.join(root, 'project', 'session-test.jsonl'), JSON.stringify({
      sessionId: 'gemini-session', directories: ['/tmp/gemini-project'], messages: [
        { id: 'user-1', type: 'user', timestamp: '2026-08-30T10:00:00.000Z', content: [{ text: 'hi' }] },
        { id: 'gemini-1', type: 'gemini', timestamp: '2026-08-30T10:00:01.000Z', model: 'gemini-2.5-pro', tokens: { input: 120, output: 30, cached: 50, total: 200 } },
      ],
    }) + '\n');
    const events = await collectGeminiEvents(root);
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], { source: 'gemini-cli', sessionId: 'gemini-session', messageId: 'gemini-1', projectPath: '/tmp/gemini-project', gitBranch: null, model: 'gemini-2.5-pro', timestamp: '2026-08-30T10:00:01.000Z', inputTokens: 120, outputTokens: 30, cacheReadTokens: 50, cacheWriteTokens: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('doctor reports parsed event counts and source failures', async () => {
  const event = { source: 'fixture', sessionId: 's', messageId: 'm', projectPath: '/tmp/p', gitBranch: null, model: 'model', timestamp: '2026-08-30T00:00:00Z', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const sources: AgentSource[] = [
    { id: 'ok', name: 'OK', dataDir: () => '/ok', status: 'supported', isDetected: async () => true, collectEvents: async () => [event] },
    { id: 'broken', name: 'Broken', dataDir: () => '/broken', status: 'supported', isDetected: async () => true, collectEvents: async () => { throw new Error('corrupt log'); } },
  ];
  const result = await inspectSources(sources);
  assert.equal(result[0].events, 1);
  assert.equal(result[0].error, undefined);
  assert.equal(result[1].error, 'corrupt log');
});

/** Temporarily replace every registered source so loader tests stay hermetic. */
async function withStubbedSources(stubs: Partial<Pick<AgentSource, 'isDetected' | 'collectEvents'>>[], fn: () => Promise<void>): Promise<void> {
  const originals = SOURCES.map((s) => ({ isDetected: s.isDetected, collectEvents: s.collectEvents }));
  SOURCES.forEach((s, i) => {
    s.isDetected = stubs[i]?.isDetected ?? (async () => false);
    s.collectEvents = stubs[i]?.collectEvents ?? (async () => []);
  });
  try {
    await fn();
  } finally {
    SOURCES.forEach((s, i) => Object.assign(s, originals[i]));
  }
}

test('partial load keeps readable sources and reports the broken one', async () => {
  const event = { source: 'codex', sessionId: 's', messageId: null, projectPath: '/tmp/p', gitBranch: null, model: 'gpt-5', timestamp: '2026-08-30T00:00:00Z', inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
  await withStubbedSources([
    { isDetected: async () => true, collectEvents: async () => { throw new Error('fixture read failed'); } },
    { isDetected: async () => true, collectEvents: async () => [event] },
  ], async () => {
    const result = await loadEventsPartial();
    assert.deepEqual(result.events, [event]);
    assert.deepEqual(result.failures, ['claude-code: fixture read failed']);
    // strict loader still refuses to return partial data
    await assert.rejects(loadEvents(), SourceLoadError);
  });
});

test('partial load also survives a detection failure', async () => {
  await withStubbedSources([
    { isDetected: async () => { throw new Error('EACCES'); } },
  ], async () => {
    const result = await loadEventsPartial();
    assert.deepEqual(result.events, []);
    assert.deepEqual(result.failures, ['claude-code: EACCES']);
  });
});

test('incomplete warning names failed sources and is silent when complete', () => {
  assert.equal(incompleteWarning([]), null);
  const warning = incompleteWarning(['dsh: cannot decompress x.zst']);
  assert.ok(warning?.includes('dsh: cannot decompress x.zst'));
  assert.ok(warning?.includes('--strict'));
});

const zstdCompressSync = (zlib as unknown as Record<string, unknown>).zstdCompressSync as ((b: Buffer) => Buffer) | undefined;

test('reads zstd DSH sessions with built-in zlib, no zstd CLI needed', { skip: !zstdCompressSync && 'Node without built-in zstd' }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-dsh-'));
  const prevPath = process.env.PATH;
  process.env.PATH = ''; // make sure the CLI fallback cannot be what succeeds
  try {
    const line = JSON.stringify({
      type: 'assistant/message', time: 1_756_000_000_000,
      data: { message: { id: 'zst-msg', source: { model: 'deepseek-chat' } }, usage: { inputTokens: 7, outputTokens: 3 } },
    });
    mkdirSync(path.join(root, 'sessions'), { recursive: true });
    writeFileSync(path.join(root, 'sessions', 'session.v4.jsonl.zstd'), zstdCompressSync!(Buffer.from(line + '\n')));
    const events = await collectDshEvents(root);
    assert.equal(events.length, 1);
    assert.equal(events[0].messageId, 'zst-msg');
    assert.equal(events[0].sessionId, 'session.v4');
  } finally {
    process.env.PATH = prevPath;
    rmSync(root, { recursive: true, force: true });
  }
});

test('DSH scans live sessions only, never backups or cache copies', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-dsh-'));
  try {
    const line = (id: string) => JSON.stringify({
      type: 'assistant/message', time: 1_756_000_000_000,
      data: { message: { id, source: { model: 'deepseek-chat' } }, usage: { inputTokens: 7, outputTokens: 3 } },
    }) + '\n';
    for (const dir of ['sessions/2026', 'backups-20261112/sessions', 'cache']) mkdirSync(path.join(root, dir), { recursive: true });
    writeFileSync(path.join(root, 'sessions', '2026', 'a.jsonl'), line('live'));
    writeFileSync(path.join(root, 'backups-20261112', 'sessions', 'a.jsonl'), line('copy-1'));
    writeFileSync(path.join(root, 'cache', 'a.jsonl'), line('copy-2'));
    assert.deepEqual((await dshSessionFiles(root)).map((f) => path.relative(root, f)), [path.join('sessions', '2026', 'a.jsonl')]);
    assert.deepEqual((await collectDshEvents(root)).map((e) => e.messageId), ['live']);

    // Legacy layout without sessions/: scan the root but still skip known copies.
    rmSync(path.join(root, 'sessions'), { recursive: true });
    writeFileSync(path.join(root, 'legacy.jsonl'), line('legacy'));
    assert.deepEqual((await collectDshEvents(root)).map((e) => e.messageId), ['legacy']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('readLines streams CRLF files, skips blanks, and keeps a final unterminated line', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-lines-'));
  try {
    const file = path.join(root, 'x.jsonl');
    writeFileSync(file, '{"a":1}\r\n\r\n  \n{"a":2}\n{"a":3}');
    const out: string[] = [];
    for await (const l of readLines(file)) out.push(l);
    assert.deepEqual(out, ['{"a":1}', '{"a":2}', '{"a":3}']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('explains how to fix zstd when neither built-in nor CLI is available', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-dsh-'));
  const prevPath = process.env.PATH;
  process.env.PATH = '';
  try {
    const file = path.join(root, 'broken.jsonl.zst');
    writeFileSync(file, 'not really zstd');
    await assert.rejects(decompressZstd(file, null), /needs Node\.js >= 22\.15 \(built-in zstd\) or the zstd CLI/);
  } finally {
    process.env.PATH = prevPath;
    rmSync(root, { recursive: true, force: true });
  }
});
