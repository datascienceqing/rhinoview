/**
 * The outcome check (docs/AI_LEARNING_PLAN.md, part 3): did the featured plan of an analysis
 * reach T1 or the stop first? The server checks it on the daily bars after the analysis, so the
 * review gets a score without work from the user.
 *
 * The rules are conservative and simple:
 * - A market plan is in at once. A limit entry is in when a bar touches the entry from the
 *   trade side; a stop entry when a bar trades through it.
 * - From the entry bar on, the stop is checked before T1: a bar that touches both is a stop.
 * - After OUTCOME_SESSIONS daily bars, an open plan is `timeout`, and a plan that never got in
 *   is `not-entered`.
 */
import type { AiOutcome, AiOutcomeStatus, AiOutcomeSummary, Bar } from '@shared/types';
import type { Facts } from './facts/build';
import { featuredPlan } from './facts/build';
import type { JsonFile } from './jsonFile';

export const OUTCOME_SESSIONS = 20;
export const MAX_OUTCOMES = 1000;
/** The outcome check fetches bars for at most this many symbols in one call. */
export const MAX_SYMBOLS_PER_CHECK = 15;

const nyDay = (t: number) => new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

export interface PlanLevels {
  side: 'long' | 'short';
  kind: string;
  entryType: 'market' | 'limit' | 'stop';
  entry: number;
  stop: number;
  t1: number;
}

/** The status of one plan on the daily bars after the analysis day. */
export function evaluatePlan(plan: PlanLevels, createdAt: number, bars: readonly Bar[]): { status: AiOutcomeStatus; resolvedOn: string | null } {
  const long = plan.side === 'long';
  const start = nyDay(createdAt);
  const after = bars.filter((b) => nyDay(b.time) > start).slice(0, OUTCOME_SESSIONS);
  let entered = plan.entryType === 'market';
  for (const b of after) {
    if (!entered) {
      const touch = plan.entryType === 'limit' ? (long ? b.low <= plan.entry : b.high >= plan.entry) : long ? b.high >= plan.entry : b.low <= plan.entry;
      if (!touch) continue;
      entered = true;
    }
    if (long ? b.low <= plan.stop : b.high >= plan.stop) return { status: 'stop', resolvedOn: nyDay(b.time) };
    if (long ? b.high >= plan.t1 : b.low <= plan.t1) return { status: 't1', resolvedOn: nyDay(b.time) };
  }
  if (after.length < OUTCOME_SESSIONS) return { status: 'open', resolvedOn: null };
  return { status: entered ? 'timeout' : 'not-entered', resolvedOn: null };
}

/** The featured plan of each side, as the outcomes to check. Plans without a target are skipped. */
export function outcomesOf(facts: Pick<Facts, 'plans' | 'symbol'>, analysisId: string, createdAt: number): AiOutcome[] {
  const out: AiOutcome[] = [];
  for (const side of ['long', 'short'] as const) {
    const p = featuredPlan(facts.plans.filter((x) => x.side === side));
    const t1 = p?.targets[0];
    if (!p || !t1) continue;
    out.push({
      analysisId, symbol: facts.symbol, createdAt, side, plan: p.kind, entryType: p.entryType,
      entry: p.rrEntry, stop: p.stop, t1: t1.price, rrT1: t1.rr, status: 'open', resolvedOn: null,
    });
  }
  return out;
}

export function summarize(list: readonly AiOutcome[]): AiOutcomeSummary {
  const count = (s: AiOutcomeStatus) => list.filter((o) => o.status === s).length;
  const t1 = count('t1');
  const stop = count('stop');
  const resolved = list.filter((o) => o.status === 't1' || o.status === 'stop');
  const r = resolved.reduce((sum, o) => sum + (o.status === 't1' ? o.rrT1 : -1), 0);
  return {
    total: list.length, t1, stop, notEntered: count('not-entered'), timeout: count('timeout'), open: count('open'),
    hitRate: t1 + stop > 0 ? Math.round((t1 / (t1 + stop)) * 100) / 100 : null,
    avgR: resolved.length > 0 ? Math.round((r / resolved.length) * 100) / 100 : null,
  };
}

export interface OutcomeStore {
  add(outcomes: readonly AiOutcome[]): Promise<void>;
  list(): readonly AiOutcome[];
  /**
   * Checks the open outcomes on new daily bars. `bars(symbol, from)` gives the daily bars from
   * `from` (Unix seconds). A symbol whose bars fail stays open. Checks at most
   * MAX_SYMBOLS_PER_CHECK symbols, the oldest open outcomes first.
   */
  refresh(bars: (symbol: string, from: number) => Promise<readonly Bar[]>, now: number): Promise<void>;
}

export function outcomeStore(file: JsonFile<AiOutcome[]>): OutcomeStore {
  return {
    async add(outcomes) {
      if (outcomes.length === 0) return;
      await file.set([...outcomes, ...file.get()].slice(0, MAX_OUTCOMES));
    },
    list: () => file.get(),
    async refresh(bars, now) {
      // An analysis from today has no closed bar after it yet.
      const open = file.get().filter((o) => o.status === 'open' && nyDay(o.createdAt) < nyDay(now));
      if (open.length === 0) return;
      const symbols = [...new Set([...open].sort((a, b) => a.createdAt - b.createdAt).map((o) => o.symbol))].slice(0, MAX_SYMBOLS_PER_CHECK);
      const results = new Map<string, readonly Bar[]>();
      await Promise.all(
        symbols.map(async (s) => {
          const from = Math.min(...open.filter((o) => o.symbol === s).map((o) => o.createdAt)) - 86_400;
          try {
            results.set(s, await bars(s, from));
          } catch {
            // Stays open; the next check tries again.
          }
        }),
      );
      let changed = false;
      const next = file.get().map((o) => {
        const b = o.status === 'open' ? results.get(o.symbol) : undefined;
        if (!b) return o;
        const r = evaluatePlan({ side: o.side, kind: o.plan, entryType: o.entryType, entry: o.entry, stop: o.stop, t1: o.t1 }, o.createdAt, b);
        if (r.status === o.status) return o;
        changed = true;
        return { ...o, ...r };
      });
      if (changed) await file.set(next);
    },
  };
}
