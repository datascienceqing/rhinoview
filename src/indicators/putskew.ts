/**
 * Put skew: the values come from the server (`GET /api/options/put-skew`), one per
 * trading day. This file turns those days into one value per bar.
 *
 * NO LOOKAHEAD. A day's skew is from that day's closing option prices. A daily or weekly
 * bar takes the last day inside its own period, which is known at the bar's close. An
 * intraday bar takes the day BEFORE its own day: the close of its own day is in the future.
 */
import type { Bar, IndicatorSeries, PutSkewMeasure, PutSkewParams, PutSkewPoint } from '@shared/types';

const NY_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** YYYY-MM-DD in New York of Unix seconds. */
export function nyDateOfSeconds(seconds: number): string {
  return NY_DATE.format(new Date(seconds * 1000));
}

const MEASURE_TAG: Record<PutSkewMeasure, string> = { rr: 'RR', ratio: 'Put/ATM', premium: 'Put−ATM' };

/** "Put skew (30d, 25Δ, RR)". */
export function putSkewLabel(p: PutSkewParams): string {
  return `Put skew (${p.tenor}d, ${p.delta}Δ, ${MEASURE_TAG[p.measure]})`;
}

/**
 * The value of one day: 'rr' and 'premium' in volatility points (IV × 100), 'ratio' as a
 * plain ratio. Null when an IV it needs is missing.
 */
export function measureValue(point: PutSkewPoint, measure: PutSkewMeasure): number | null {
  const { put, call, atm } = point;
  if (put === null) return null;
  if (measure === 'rr') return call === null ? null : (put - call) * 100;
  if (atm === null) return null;
  return measure === 'premium' ? (put - atm) * 100 : atm > 0 ? put / atm : null;
}

/**
 * `series` (from `computeIndicator`, all null) with the value of each bar filled in from
 * `points` (ascending by date). The result has the same bar times; bars with no day get null.
 */
export function alignPutSkew(
  bars: readonly Bar[],
  series: IndicatorSeries,
  points: readonly PutSkewPoint[],
  intraday: boolean,
): IndicatorSeries {
  const measure = (series.params as PutSkewParams).measure;
  const dates = bars.map((b) => nyDateOfSeconds(b.time));
  const values: (number | null)[] = new Array<number | null>(bars.length).fill(null);
  let j = 0;
  let last: PutSkewPoint | null = null;
  for (let i = 0; i < bars.length; i++) {
    const date = dates[i] as string;
    if (intraday) {
      // Every day before this bar's own day.
      while (j < points.length && (points[j] as PutSkewPoint).date < date) last = points[j++] as PutSkewPoint;
      values[i] = last ? measureValue(last, measure) : null;
    } else {
      // Every day before the next bar's day; the last bar takes everything up to now.
      const next = dates[i + 1];
      let inside: PutSkewPoint | null = null;
      while (j < points.length && (next === undefined || (points[j] as PutSkewPoint).date < next)) {
        const p = points[j++] as PutSkewPoint;
        if (p.date >= date) inside = p;
      }
      values[i] = inside ? measureValue(inside, measure) : null;
    }
  }
  const line = series.lines[0];
  const points0 = bars.map((b, i) => ({ time: b.time, value: values[i] ?? null }));
  let warmup = 0;
  while (warmup < values.length && values[warmup] === null) warmup++;
  return { ...series, lines: [{ key: 'value', label: line?.label ?? putSkewLabel(series.params as PutSkewParams), points: points0 }], warmup };
}
