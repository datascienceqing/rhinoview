/**
 * Fills the put-skew indicators with values from the server. `computeIndicator` gives
 * them a line of nulls (it has only the bars); this hook asks the server for the days of
 * the bars and puts each day's value on its bar (`alignPutSkew`). Other indicators pass
 * through unchanged.
 *
 * While the request runs, and when it fails, the indicator carries a message in `error`,
 * which the legend shows.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Bar, PutSkewParams, PutSkewResponse } from '@shared/types';
import { PUT_SKEW_MAX_DAYS } from '@shared/types';
import { alignPutSkew, nyDateOfSeconds } from '../indicators/putskew';
import type { ComputedIndicator } from '../panes';
import { t } from '../i18n';
import { fetchPutSkew, putSkewKey } from './api';
import type { PutSkewRequest } from './api';

type Result = { status: 'loading' } | { status: 'ready'; data: PutSkewResponse } | { status: 'error'; message: string };

/** The request for one indicator, or null when there are no bars. */
export function putSkewRequest(symbol: string, bars: readonly Bar[], params: PutSkewParams, nowSeconds: number): PutSkewRequest | null {
  const first = bars[0];
  if (!first) return null;
  // The server serves PUT_SKEW_MAX_DAYS at most; asking for no more keeps the key stable while older bars load.
  const earliest = nyDateOfSeconds(nowSeconds - PUT_SKEW_MAX_DAYS * 86_400);
  const from = nyDateOfSeconds(first.time);
  // Up to today, not to the date of the last bar: a weekly bar is dated on its Monday, and
  // the days after that Monday belong to it too.
  return { symbol, tenor: params.tenor, delta: params.delta, from: from < earliest ? earliest : from, to: nyDateOfSeconds(nowSeconds) };
}

export function usePutSkew(symbol: string, intraday: boolean, bars: readonly Bar[], items: ComputedIndicator[]): ComputedIndicator[] {
  const [results, setResults] = useState<ReadonlyMap<string, Result>>(new Map());

  // The requests the current indicators need, by key.
  const requests = useMemo(() => {
    const out = new Map<string, PutSkewRequest>();
    const now = Math.floor(Date.now() / 1000);
    for (const item of items) {
      if (item.config.kind !== 'putskew' || !item.series) continue;
      const r = putSkewRequest(symbol, bars, item.config.params as PutSkewParams, now);
      if (r) out.set(putSkewKey(r), r);
    }
    return out;
  }, [symbol, bars, items]);

  // Answers that come after an unmount are dropped. A change of the requests does not drop
  // them: results are kept by request key, so a late answer for an old key is harmless, and
  // the user can come back to that key (a timeframe switch and back).
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    for (const [key, r] of requests) {
      if (results.has(key)) continue;
      const settle = (result: Result) => {
        if (mounted.current) setResults((prev) => new Map(prev).set(key, result));
      };
      settle({ status: 'loading' });
      fetchPutSkew(r).then(
        (data) => settle({ status: 'ready', data }),
        (err: unknown) => settle({ status: 'error', message: err instanceof Error ? err.message : String(err) }),
      );
    }
    // `results` is read only to skip keys already asked for; a change of it must not start requests again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests]);

  return useMemo(() => {
    const now = Math.floor(Date.now() / 1000);
    return items.map((item) => {
      if (item.config.kind !== 'putskew' || !item.series) return item;
      const r = putSkewRequest(symbol, bars, item.config.params as PutSkewParams, now);
      const result = r ? results.get(putSkewKey(r)) : undefined;
      if (!result || result.status === 'loading') return { ...item, error: t('putskew.loading') };
      if (result.status === 'error') return { ...item, error: t('putskew.failed', { reason: result.message }) };
      return { ...item, series: alignPutSkew(bars, item.series, result.data.points, intraday) };
    });
  }, [items, results, symbol, bars, intraday]);
}
