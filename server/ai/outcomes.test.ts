import { describe, expect, it } from 'vitest';
import type { AiOutcome, Bar } from '@shared/types';
import { memoryJsonFile } from './jsonFile';
import { OUTCOME_SESSIONS, evaluatePlan, outcomeStore, summarize } from './outcomes';
import type { PlanLevels } from './outcomes';

const DAY = 86_400;
// 2026-12-01 05:00 UTC = 00:00 New York.
const T0 = Date.UTC(2026, 11, 1, 5) / 1000;
const bar = (i: number, low: number, high: number): Bar => ({ time: T0 + i * DAY, open: (low + high) / 2, high, low, close: (low + high) / 2, volume: 1, vwap: null, transactions: null });

const long: PlanLevels = { side: 'long', kind: 'retest', entryType: 'limit', entry: 100, stop: 95, t1: 110 };

describe('evaluatePlan', () => {
  it('waits for a limit entry, then finds T1', () => {
    const r = evaluatePlan(long, T0 + 3600, [bar(1, 101, 104), bar(2, 99, 103), bar(3, 102, 111)]);
    expect(r).toEqual({ status: 't1', resolvedOn: '2026-12-04' });
  });

  it('counts a bar that touches the stop and T1 as a stop', () => {
    expect(evaluatePlan({ ...long, entryType: 'market', kind: 'market' }, T0, [bar(1, 94, 111)]).status).toBe('stop');
  });

  it('ignores the bar of the analysis day', () => {
    expect(evaluatePlan({ ...long, entryType: 'market', kind: 'market' }, T0 + 3600, [bar(0, 90, 120)]).status).toBe('open');
  });

  it('handles a short stop entry', () => {
    const short: PlanLevels = { side: 'short', kind: 'continuation', entryType: 'stop', entry: 100, stop: 105, t1: 90 };
    expect(evaluatePlan(short, T0, [bar(1, 101, 104), bar(2, 99, 102), bar(3, 89, 98)]).status).toBe('t1');
  });

  it('gives not-entered or timeout after the session limit', () => {
    const quiet = Array.from({ length: OUTCOME_SESSIONS }, (_, i) => bar(i + 1, 101, 104));
    expect(evaluatePlan(long, T0, quiet).status).toBe('not-entered');
    expect(evaluatePlan({ ...long, entryType: 'market', kind: 'market' }, T0, quiet).status).toBe('timeout');
  });
});

const outcome = (over: Partial<AiOutcome>): AiOutcome => ({
  analysisId: 'a', symbol: 'AAA', createdAt: T0, side: 'long', plan: 'retest', entryType: 'limit', entry: 100, stop: 95, t1: 110, rrT1: 2, status: 'open', resolvedOn: null, ...over,
});

describe('summarize', () => {
  it('gives the hit rate and the mean R of the resolved plans', () => {
    const s = summarize([outcome({ status: 't1', rrT1: 2 }), outcome({ status: 'stop' }), outcome({ status: 'open' }), outcome({ status: 'not-entered' })]);
    expect(s).toEqual({ total: 4, t1: 1, stop: 1, notEntered: 1, timeout: 0, open: 1, hitRate: 0.5, avgR: 0.5 });
  });

  it('gives null rates with no resolved plan', () => {
    expect(summarize([]).hitRate).toBeNull();
  });
});

describe('outcome store', () => {
  it('checks the open outcomes on new bars, and keeps a symbol open when its bars fail', async () => {
    const store = outcomeStore(memoryJsonFile<AiOutcome[]>([]));
    await store.add([outcome({ symbol: 'AAA' }), outcome({ symbol: 'BBB', analysisId: 'b' })]);
    await store.refresh(async (symbol) => {
      if (symbol === 'BBB') throw new Error('down');
      return [bar(1, 99, 111)];
    }, T0 + 5 * DAY);
    expect(store.list().map((o) => [o.symbol, o.status])).toEqual([['AAA', 't1'], ['BBB', 'open']]);
  });

  it('does not check an analysis from today', async () => {
    const store = outcomeStore(memoryJsonFile<AiOutcome[]>([]));
    await store.add([outcome({ createdAt: T0 + 3600 })]);
    let calls = 0;
    await store.refresh(async () => {
      calls++;
      return [];
    }, T0 + 7200);
    expect(calls).toBe(0);
  });
});
