/**
 * Calendar math in one place. Every "day / week / month / today" boundary
 * is computed in a single reporting time zone: the machine's local zone by
 * default, or whatever `--tz` / `setTimeZone()` selects ("UTC" restores the
 * pre-0.9 behaviour). Timestamps themselves stay ISO-8601 instants.
 */

let zone: string = defaultTimeZone();
let partsFormatter: Intl.DateTimeFormat | null = null;

function defaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Throws on unknown zone names so a typo in --tz fails fast. */
export function setTimeZone(tz: string | undefined | null): void {
  const next = tz && tz.trim() ? tz.trim() : defaultTimeZone();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: next });
  } catch {
    throw new Error(`Invalid --tz value: "${tz}" (use an IANA name like Asia/Shanghai, America/New_York, or UTC)`);
  }
  zone = next;
  partsFormatter = null;
}

export function getTimeZone(): string {
  return zone;
}

interface Parts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function parts(ms: number): Parts {
  partsFormatter ??= new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const out: Record<string, number> = {};
  for (const p of partsFormatter.formatToParts(new Date(ms))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return out as unknown as Parts;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function toMs(iso: string): number | null {
  const ms = Date.parse(iso);
  return isNaN(ms) ? null : ms;
}

/** YYYY-MM-DD of the instant in the reporting zone, or null if unparseable. */
export function dayKey(iso: string): string | null {
  const ms = toMs(iso);
  if (ms === null) return null;
  const p = parts(ms);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** YYYY-MM of the instant in the reporting zone. */
export function monthKey(iso: string): string | null {
  return dayKey(iso)?.slice(0, 7) ?? null;
}

/** YYYY-MM-DD of the Monday that starts the instant's local week. */
export function weekKey(iso: string): string | null {
  const day = dayKey(iso);
  if (!day) return null;
  // Pure calendar arithmetic on the local date; UTC here is just a neutral grid.
  const d = new Date(`${day}T00:00:00Z`);
  const offset = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(d.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
}

/** Offset of the reporting zone from UTC at the given instant, in ms. */
function zoneOffsetMs(ms: number): number {
  const p = parts(ms);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUTC - Math.floor(ms / 1000) * 1000;
}

/** ISO instant of local midnight on YYYY-MM-DD in the reporting zone. */
export function startOfLocalDay(date: string): string {
  const guess = Date.parse(`${date}T00:00:00Z`);
  // Two passes settle DST transitions where the offset differs across the guess.
  let ms = guess - zoneOffsetMs(guess);
  ms = guess - zoneOffsetMs(ms);
  return new Date(ms).toISOString();
}

/** HH:MM wall-clock time of the instant in the reporting zone. */
export function clock(iso: string): string {
  const ms = toMs(iso);
  if (ms === null) return '--:--';
  const p = parts(ms);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** "YYYY-MM-DD HH:MM" in the reporting zone. */
export function dateTime(iso: string): string {
  const day = dayKey(iso);
  return day ? `${day} ${clock(iso)}` : iso;
}

/** Short label for output, e.g. "Asia/Shanghai". */
export function zoneLabel(): string {
  return zone;
}
