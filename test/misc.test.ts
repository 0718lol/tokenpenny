import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterProject, groupKey, projectBasename } from '../src/core/aggregate.js';
import { cachedParse } from '../src/sources/files.js';
import type { UsageEvent } from '../src/types.js';

function ev(projectPath: string): UsageEvent {
  return { source: 'fixture', sessionId: 's', messageId: null, projectPath, gitBranch: null, model: null, timestamp: '2026-08-01T00:00:00Z', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

test('project names work for Windows and POSIX paths', () => {
  assert.equal(projectBasename('/Users/dev/api-server'), 'api-server');
  assert.equal(projectBasename('/Users/dev/api-server/'), 'api-server');
  assert.equal(projectBasename('C:\\Users\\dev\\api-server'), 'api-server');
  assert.equal(projectBasename('C:\\Users\\dev\\api-server\\'), 'api-server');
  assert.equal(projectBasename('\\\\server\\share\\repo'), 'repo');
  assert.equal(groupKey(ev('D:\\work\\tokenpenny'), 'project'), 'tokenpenny');
});

test('-p matches full Windows paths regardless of slash style and drive case', () => {
  const events = [ev('C:\\Users\\dev\\api-server'), ev('/home/dev/other')];
  assert.equal(filterProject(events, 'api-server').length, 1);
  assert.equal(filterProject(events, 'c:/Users/dev/api-server/').length, 1);
  assert.equal(filterProject(events, 'C:\\Users\\dev\\api-server').length, 1);
  assert.equal(filterProject(events, '/home/dev/other/').length, 1);
});

test('cachedParse reuses results until the file changes', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-cache-'));
  try {
    const file = path.join(root, 'a.jsonl');
    writeFileSync(file, 'one');
    let calls = 0;
    const parse = async (f: string) => { calls++; return f; };
    await cachedParse('t', file, parse);
    await cachedParse('t', file, parse);
    assert.equal(calls, 1);
    await cachedParse('other', file, parse); // separate namespace
    assert.equal(calls, 2);
    writeFileSync(file, 'one two'); // size changes
    await cachedParse('t', file, parse);
    assert.equal(calls, 3);
    const later = new Date(Date.now() + 60_000);
    utimesSync(file, later, later); // same size, newer mtime
    await cachedParse('t', file, parse);
    assert.equal(calls, 4);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI reads OpenCode without printing the node:sqlite ExperimentalWarning', () => {
  const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const home = mkdtempSync(path.join(os.tmpdir(), 'tokenpenny-home-'));
  try {
    // An OpenCode data dir with a (schema-only) DB forces node:sqlite to load.
    const dataDir = path.join(home, '.local', 'share', 'opencode');
    mkdirSync(dataDir, { recursive: true });
    execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
      import { DatabaseSync } from 'node:sqlite';
      const db = new DatabaseSync(${JSON.stringify(path.join(dataDir, 'opencode.db'))});
      db.exec('CREATE TABLE session (id TEXT, directory TEXT); CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT);');
      db.close();`]);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, NODE_OPTIONS: '' };
    delete env.XDG_DATA_HOME;
    const res = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts', 'doctor', '--json'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const opencode = JSON.parse(res.stdout).sources.find((s: { id: string }) => s.id === 'opencode');
    assert.equal(opencode.detected, true);
    assert.equal(opencode.error, undefined);
    assert.doesNotMatch(res.stderr, /SQLite is an experimental feature/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
