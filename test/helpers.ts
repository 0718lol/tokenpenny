/**
 * Point every agent's default data dir at `home` for the duration of `fn`.
 * os.homedir() reads HOME on POSIX but USERPROFILE on Windows, and several
 * sources honour their own overrides, so all of them are pinned here to keep
 * tests independent of the machine (and CI runner) they run on.
 */
const VARS = ['HOME', 'USERPROFILE', 'DSH_HOME', 'XDG_DATA_HOME', 'GEMINI_CLI_HOME'] as const;

export function homeEnv(home: string): Record<string, string | undefined> {
  return { HOME: home, USERPROFILE: home, DSH_HOME: undefined, XDG_DATA_HOME: undefined, GEMINI_CLI_HOME: undefined };
}

export async function withHome<T>(home: string, fn: () => T | Promise<T>): Promise<T> {
  const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(homeEnv(home))) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const k of VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

/** Child-process env with the same pinning (undefined keys removed). */
export function childEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const [k, v] of Object.entries(homeEnv(home))) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}
