import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

/** Shared filesystem helpers for agent parsers. */

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export interface ListOptions {
  /** Return true to descend into a directory (by its name). Default: all. */
  enterDir?: (name: string) => boolean;
}

/**
 * Recursively list files under `dir` whose name matches `match`, in a stable
 * (sorted) order. Unreadable or missing directories yield nothing.
 */
export async function listFiles(dir: string, match: (name: string) => boolean, options: ListOptions = {}): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (options.enterDir && !options.enterDir(entry.name)) continue;
      out.push(...(await listFiles(full, match, options)));
    } else if (entry.isFile() && match(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Stream a text file line by line without loading it into memory, so
 * multi-GB session logs stay cheap. Blank lines are skipped.
 */
export async function* readLines(file: string): AsyncGenerator<string> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (line.trim()) yield line;
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}
