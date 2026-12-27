import type { UsageEvent } from '../types.js';
import { loadConfig } from './config.js';
import { fmtUSD } from './format.js';
import { eventCost } from './pricing.js';
import { dayKey, monthKey, weekKey } from './time.js';

/**
 * Spending limits from the user config ("budget": { "daily", "weekly",
 * "monthly" } in USD), checked against the current local day / week / month.
 * Budgets are informational: tokenpenny never blocks an agent.
 */
export type BudgetPeriod = 'daily' | 'weekly' | 'monthly';

export interface BudgetStatus {
  period: BudgetPeriod;
  limitUSD: number;
  spentUSD: number;
  /** spent / limit */
  ratio: number;
  level: 'ok' | 'warn' | 'over';
}

/** Share of a budget at which we start warning. */
export const WARN_RATIO = 0.8;

const PERIODS: BudgetPeriod[] = ['daily', 'weekly', 'monthly'];
const KEY: Record<BudgetPeriod, (iso: string) => string | null> = { daily: dayKey, weekly: weekKey, monthly: monthKey };
const LABEL: Record<BudgetPeriod, string> = { daily: 'today', weekly: 'this week', monthly: 'this month' };

export function configuredBudgets(): Partial<Record<BudgetPeriod, number>> {
  const raw = loadConfig().budget;
  const out: Partial<Record<BudgetPeriod, number>> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const p of PERIODS) {
    const v = (raw as Record<string, unknown>)[p];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[p] = v;
  }
  return out;
}

export function budgetStatus(events: UsageEvent[], now: Date = new Date()): BudgetStatus[] {
  const budgets = configuredBudgets();
  const result: BudgetStatus[] = [];
  for (const period of PERIODS) {
    const limit = budgets[period];
    if (limit === undefined) continue;
    const current = KEY[period](now.toISOString());
    let spent = 0;
    for (const e of events) {
      if (KEY[period](e.timestamp) === current) spent += eventCost(e) ?? 0;
    }
    const ratio = spent / limit;
    result.push({ period, limitUSD: limit, spentUSD: spent, ratio, level: ratio >= 1 ? 'over' : ratio >= WARN_RATIO ? 'warn' : 'ok' });
  }
  return result;
}

const ICON = { ok: '', warn: '⚠ ', over: '🚨 ' } as const;

/** One line per budget, e.g. "⚠ today: $8.40 / $10.00 (84%)". */
export function formatBudgetLines(statuses: BudgetStatus[]): string[] {
  return statuses.map((s) =>
    `${ICON[s.level]}${LABEL[s.period]}: ${fmtUSD(s.spentUSD)} / ${fmtUSD(s.limitUSD)} (${Math.round(s.ratio * 100)}%)${s.level === 'over' ? ' — over budget' : ''}`,
  );
}

/** Compact form for the status line: only budgets at warn/over, e.g. "🚨 day 112%". */
export function formatBudgetCompact(statuses: BudgetStatus[]): string {
  const short: Record<BudgetPeriod, string> = { daily: 'day', weekly: 'wk', monthly: 'mo' };
  return statuses
    .filter((s) => s.level !== 'ok')
    .map((s) => `${ICON[s.level]}${short[s.period]} ${Math.round(s.ratio * 100)}%`)
    .join(' ');
}
