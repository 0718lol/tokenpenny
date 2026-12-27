import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * User config, read from ./.tokenpenny.json or ~/.tokenpenny.json (the first
 * file that exists and parses wins):
 *
 *   {
 *     "prices": { "my-proxy-model": { "input": 3, "output": 15 } },
 *     "budget": { "daily": 10, "weekly": 50, "monthly": 200 }
 *   }
 *
 * Prices are USD per 1M tokens; budgets are USD per local day / week / month.
 */
export interface UserConfig {
  prices?: Record<string, unknown>;
  budget?: Record<string, unknown>;
  /** Which file was used, for diagnostics. */
  file?: string;
}

let cached: UserConfig | undefined;

export function configFiles(): string[] {
  return [path.join(process.cwd(), '.tokenpenny.json'), path.join(os.homedir(), '.tokenpenny.json')];
}

export function loadConfig(): UserConfig {
  if (cached !== undefined) return cached;
  cached = {};
  for (const file of configFiles()) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        cached = { ...(parsed as UserConfig), file };
        break;
      }
    } catch {
      // missing or invalid — try the next location
    }
  }
  return cached;
}

/** Test hook: replace the config without touching the filesystem (null = reload). */
export function setConfig(config: UserConfig | null): void {
  cached = config ?? undefined;
}
