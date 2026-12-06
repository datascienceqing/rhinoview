import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bar, IndicatorConfig, PutSkewResponse } from '@shared/types';
import { computeIndicator } from '../indicators';
import type { ComputedIndicator } from '../panes';
import { usePutSkew } from './usePutSkew';
import type { PutSkewRequest } from './api';

const pending = new Map<string, { resolve: (r: PutSkewResponse) => void; reject: (e: Error) => void }>();
vi.mock('./api', async (original) => {
  const real = await original<typeof import('./api')>();
  return {
    ...real,
    fetchPutSkew: (r: PutSkewRequest) =>
      new Promise<PutSkewResponse>((resolve, reject) => pending.set(real.putSkewKey(r), { resolve, reject })),
  };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-04T20:00:00Z'));
});
afterEach(() => {
  pending.clear();
  vi.useRealTimers();
});

const day = (date: string): Bar => ({ time: Date.parse(`${date}T09:30:00-05:00`) / 1000, open: 1, high: 1, low: 1, close: 1, volume: 1, vwap: null, transactions: null }) as Bar;
const config: IndicatorConfig = { id: 'ps', kind: 'putskew', params: { tenor: 30, delta: 25, measure: 'rr' }, color: '#2962ff', visible: true };
const item = (bars: Bar[]): ComputedIndicator[] => [{ config, series: computeIndicator(bars, 'putskew', config.params), error: null, bars }];
const response = (from: string, to: string): PutSkewResponse => ({
  symbol: 'SPY', tenor: 30, delta: 25, from, to, points: [{ date: '2026-12-02', put: 0.25, call: 0.2, atm: 0.22 }],
});

describe('usePutSkew', () => {
  it('shows a loading message, then the values', async () => {
    const bars = [day('2026-12-01'), day('2026-12-02')];
    const { result } = renderHook(() => usePutSkew('SPY', false, bars, item(bars)));
    expect(result.current[0]!.error).toMatch(/Loading/);
    await act(async () => pending.get('SPY|30|25|2026-12-01|2026-12-04')!.resolve(response('2026-12-01', '2026-12-02')));
    expect(result.current[0]!.error).toBeNull();
    expect(result.current[0]!.series!.lines[0]!.points.map((p) => p.value)).toEqual([null, expect.closeTo(5, 10)]);
  });

  it('asks for the days up to today, so a weekly bar gets the days after its Monday', async () => {
    const weekly = [day('2026-11-23'), day('2026-11-30')];
    const { result } = renderHook(() => usePutSkew('SPY', false, weekly, item(weekly)));
    await act(async () => pending.get('SPY|30|25|2026-11-23|2026-12-04')!.resolve(response('2026-11-23', '2026-12-04')));
    expect(result.current[0]!.series!.lines[0]!.points.map((p) => p.value)).toEqual([null, expect.closeTo(5, 10)]);
  });

  it('keeps an answer that comes after the bars changed, for when the user comes back', async () => {
    const daily = [day('2026-12-01'), day('2026-12-02')];
    const other = [day('2026-11-30'), day('2026-12-02')];
    const { result, rerender } = renderHook(({ bars }) => usePutSkew('SPY', false, bars, item(bars)), { initialProps: { bars: daily } });
    rerender({ bars: other });
    // The first request answers while the second one runs.
    await act(async () => pending.get('SPY|30|25|2026-12-01|2026-12-04')!.resolve(response('2026-12-01', '2026-12-02')));
    rerender({ bars: daily });
    expect(result.current[0]!.error).toBeNull();
  });

  it('shows the server message when the request fails', async () => {
    const bars = [day('2026-12-01')];
    const { result } = renderHook(() => usePutSkew('ZZZQ', false, bars, item(bars)));
    await act(async () => pending.get('ZZZQ|30|25|2026-12-01|2026-12-04')!.reject(new Error('massive.com has no daily prices for ZZZQ.')));
    expect(result.current[0]!.error).toContain('no daily prices');
  });
});
