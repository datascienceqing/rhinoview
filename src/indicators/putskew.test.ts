import { describe, expect, it } from 'vitest';
import type { Bar, PutSkewPoint } from '@shared/types';
import { computeIndicator } from './compute';
import { alignPutSkew, measureValue, nyDateOfSeconds } from './putskew';

/** Unix seconds of a New York wall-clock time in June (EDT, UTC-4). */
const ny = (date: string, hhmm = '09:30') => Date.parse(`${date}T${hhmm}:00-04:00`) / 1000;
const bar = (time: number): Bar => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1, vwap: null, transactions: null }) as Bar;
const point = (date: string, put: number, call = 0.2, atm = 0.22): PutSkewPoint => ({ date, put, call, atm });

const PARAMS = { tenor: 30, delta: 25, measure: 'rr' as const };

function values(bars: Bar[], points: PutSkewPoint[], intraday: boolean, measure: 'rr' | 'ratio' | 'premium' = 'rr') {
  const empty = computeIndicator(bars, 'putskew', { ...PARAMS, measure });
  return alignPutSkew(bars, empty, points, intraday).lines[0]!.points.map((p) => (p.value === null ? null : Math.round(p.value * 1000) / 1000));
}

describe('put skew', () => {
  it('starts as a line of nulls, one per bar', () => {
    const bars = [bar(ny('2026-06-01')), bar(ny('2026-06-02'))];
    const s = computeIndicator(bars, 'putskew', PARAMS);
    expect(s.placement).toBe('separate');
    expect(s.lines[0]!.points.map((p) => p.value)).toEqual([null, null]);
    expect(s.warmup).toBe(2);
  });

  it('computes each measure in volatility points or as a ratio', () => {
    const p = point('2026-06-01', 0.3, 0.2, 0.25);
    expect(measureValue(p, 'rr')).toBeCloseTo(10, 10);
    expect(measureValue(p, 'premium')).toBeCloseTo(5, 10);
    expect(measureValue(p, 'ratio')).toBeCloseTo(1.2, 10);
    expect(measureValue({ ...p, call: null }, 'rr')).toBeNull();
  });

  it('puts each day on its daily bar, and null on a bar with no day', () => {
    const bars = ['2026-06-01', '2026-06-02', '2026-06-03'].map((d) => bar(ny(d)));
    const pts = [point('2026-06-01', 0.25), point('2026-06-03', 0.27)];
    expect(values(bars, pts, false)).toEqual([5, null, 7]);
  });

  it('gives a weekly bar the last day of its own week, never a day of the next week', () => {
    const bars = [bar(ny('2026-06-01')), bar(ny('2026-06-08'))];
    const pts = [point('2026-06-01', 0.21), point('2026-06-05', 0.23), point('2026-06-08', 0.29)];
    expect(values(bars, pts, false)).toEqual([3, 9]);
  });

  it('gives an intraday bar the day before its own day (no lookahead)', () => {
    const bars = [bar(ny('2026-06-02', '09:30')), bar(ny('2026-06-02', '15:00')), bar(ny('2026-06-03', '09:30'))];
    const pts = [point('2026-06-01', 0.25), point('2026-06-02', 0.26), point('2026-06-03', 0.3)];
    expect(values(bars, pts, true)).toEqual([5, 5, 6]);
  });

  it('reads the New York date of an evening bar time', () => {
    expect(nyDateOfSeconds(Date.parse('2026-06-02T02:00:00Z') / 1000)).toBe('2026-06-01');
  });
});
