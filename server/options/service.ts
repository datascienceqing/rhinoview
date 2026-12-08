/**
 * Put skew from massive.com option prices (math in `skew.ts`).
 *
 * massive.com keeps no history of implied volatility, so this service computes it from
 * the daily closes of the contracts around the tenor. That costs one upstream call per
 * contract (a call covers every day the contract is used) plus one per expiration for its
 * strike list: a few hundred calls for a year of history. The computed days are kept in
 * memory and in a JSON file, so a symbol pays that cost once; after that, a request costs
 * one call (the underlying closes) plus the days that are new.
 *
 * Only standard monthly expirations (the third Friday) are used. Every optionable US
 * stock has them, and fewer expirations mean fewer calls.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { PutSkewPoint, PutSkewResponse } from '@shared/types';
import { PUT_SKEW_MAX_DAYS } from '@shared/types';
import { ApiFailure } from '../provider/errors';
import type { MassiveClient } from '../massive/client';
import type { OptionType } from './blackScholes';
import { combineTenor, gridStrikes, pickExpiries, realizedVol, smile, strikeUnit, wingVols } from './skew';
import type { Quote, WingVols } from './skew';

export interface PutSkewServiceOptions {
  client: MassiveClient;
  /** Where computed days are saved. Null keeps them in memory only (tests). */
  cacheFile: string | null;
  now?: () => number;
  log?: { warn(obj: Record<string, unknown>, msg: string): void };
  /** Parallel upstream calls. */
  concurrency?: number;
}

interface CachedDay {
  /** Null: computed, but the chain gave no value that day. */
  p: PutSkewPoint | null;
  /** When it was computed, Unix ms. */
  at: number;
}

interface CacheFile {
  version: 1;
  series: Record<string, Record<string, CachedDay>>;
}

interface Expiry {
  date: string;
  /** Contract ticker by `${type}:${strike}`. */
  tickers: Map<string, string>;
  strikes: number[];
}

/** The contracts priced for one expiration on one day; `t` is the time to it in years. */
interface Leg {
  t: number;
  quotes: { ticker: string; type: OptionType; strike: number }[];
}

/** Days this close to today are computed again after RECENT_TTL_MS: their closes can still change. */
const RECENT_DAYS = 3;
const RECENT_TTL_MS = 30 * 60_000;
/** Extra history before `from` for the realized volatility that places the strike grid. */
const VOL_LOOKBACK_DAYS = 45;
const DAY_MS = 86_400_000;

const nyDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** YYYY-MM-DD in New York of Unix ms. */
export function nyDateOf(ms: number): string {
  return nyDate.format(new Date(ms));
}

/** Daily bars stamped from 18:00 ET the evening before up to 17:59 ET belong to that trading day. */
const DAY_STAMP_SLACK_MS = 6 * 3_600_000;

/**
 * The trading day of a massive.com daily bar, Unix ms. A final bar is stamped at midnight New
 * York time, but the provisional bar of the current day can be stamped the evening before (seen:
 * `2026-12-07T02:00Z`, 21:00 ET on Dec 6, for the bar of Dec 7). `nyDateOf` gives such a stock
 * bar the day before, and then it matches no option bar.
 */
export function tradingDateOf(ms: number): string {
  return nyDateOf(ms + DAY_STAMP_SLACK_MS);
}

function toUtcMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function addDays(date: string, days: number): string {
  return new Date(toUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((toUtcMs(b) - toUtcMs(a)) / DAY_MS);
}

/** The third Friday of the month of `date` (YYYY-MM-DD). */
export function thirdFriday(year: number, month: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (5 - first.getUTCDay() + 7) % 7;
  return new Date(Date.UTC(year, month - 1, 1 + offset + 14)).toISOString().slice(0, 10);
}

/** Standard monthly expirations from the month of `from` to the month of `to`. */
export function monthlyExpiries(from: string, to: string): string[] {
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endY = Number(to.slice(0, 4));
  const endM = Number(to.slice(5, 7));
  while (y < endY || (y === endY && m <= endM)) {
    out.push(thirdFriday(y, m));
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

function rec(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

export class PutSkewService {
  private readonly client: MassiveClient;
  private readonly cacheFile: string | null;
  private readonly now: () => number;
  private readonly log: NonNullable<PutSkewServiceOptions['log']>;
  private readonly concurrency: number;
  private cache: CacheFile = { version: 1, series: {} };
  private loaded: Promise<void> | null = null;
  private saving: Promise<void> = Promise.resolve();
  /** Strike lists by `${symbol}:${expiry}`; a listed expiration does not change. */
  private readonly expiries = new Map<string, Promise<Expiry | null>>();
  /** One computation at a time per series: a second request waits and then reads the cache. */
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(opts: PutSkewServiceOptions) {
    this.client = opts.client;
    this.cacheFile = opts.cacheFile;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? { warn: () => undefined };
    this.concurrency = opts.concurrency ?? 8;
  }

  async get(symbol: string, tenor: number, delta: number, from?: string, to?: string): Promise<PutSkewResponse> {
    await this.load();
    const today = nyDateOf(this.now());
    const end = to && to < today ? to : today;
    const earliest = addDays(today, -PUT_SKEW_MAX_DAYS);
    const start = from && from > earliest ? from : from ? earliest : addDays(today, -365);
    if (start > end) throw new ApiFailure('BAD_REQUEST', 'from must not be after to.');

    const key = `${symbol}|${tenor}|${delta}`;
    // Wait for a computation of the same series; it may already have filled these days.
    for (let running = this.inflight.get(key); running; running = this.inflight.get(key)) {
      await running.catch(() => undefined);
    }
    const work = this.fill(key, symbol, tenor, delta, start, end, today);
    this.inflight.set(key, work);
    try {
      await work;
    } finally {
      if (this.inflight.get(key) === work) this.inflight.delete(key);
    }

    const days = this.cache.series[key] ?? {};
    const points = Object.keys(days)
      .filter((d) => d >= start && d <= end)
      .sort()
      .flatMap((d) => (days[d]?.p ? [days[d].p] : []));
    return { symbol, tenor, delta, from: start, to: end, points };
  }

  private async fill(key: string, symbol: string, tenor: number, delta: number, start: string, end: string, today: string): Promise<void> {
    const closes = await this.underlying(symbol, addDays(start, -VOL_LOOKBACK_DAYS), end);
    const tradingDays = [...closes.keys()].filter((d) => d >= start && d <= end);
    const series = (this.cache.series[key] ??= {});
    const recent = addDays(today, -RECENT_DAYS);
    const stale = tradingDays.filter((d) => {
      const hit = series[d];
      return !hit || (d >= recent && this.now() - hit.at > RECENT_TTL_MS);
    });
    if (stale.length === 0) return;

    const first = stale[0] as string;
    const last = stale[stale.length - 1] as string;
    // Expirations from the first day out past the tenor of the last day, plus a month for the far one.
    const candidates = monthlyExpiries(first, addDays(last, tenor + 40));
    const listed = (await Promise.all(candidates.map((e) => this.expiry(symbol, e, today)))).filter((e): e is Expiry => e !== null);
    if (listed.length === 0) throw new ApiFailure('NO_DATA', `massive.com lists no monthly options for ${symbol}.`);

    // Which contracts to price on which day.
    const allDays = [...closes.keys()];
    const plan = new Map<string, { near: Leg | null; far: Leg | null }>();
    const need = new Map<string, Set<string>>();
    for (const day of stale) {
      const spot = closes.get(day) as number;
      const idx = allDays.indexOf(day);
      const window = allDays.slice(Math.max(0, idx - 20), idx + 1).map((d) => closes.get(d) as number);
      const volGuess = Math.max(0.15, 1.25 * realizedVol(window));
      const dte = listed.map((e) => daysBetween(day, e.date));
      const { near, far } = pickExpiries(dte, tenor);
      const legs: { near: Leg | null; far: Leg | null } = { near: null, far: null };
      for (const role of ['near', 'far'] as const) {
        const d = role === 'near' ? near : far;
        if (d === null) continue;
        const expiry = listed[dte.indexOf(d)] as Expiry;
        const t = d / 365;
        const strikes = gridStrikes(expiry.strikes, spot, t, volGuess, delta, strikeUnit(spot));
        const quotes: { ticker: string; type: OptionType; strike: number }[] = [];
        for (const strike of strikes) {
          for (const type of ['put', 'call'] as const) {
            // Out of the money, with both types near the money (the forward is a little above the spot).
            if (type === 'put' ? strike > spot * 1.02 : strike < spot * 0.98) continue;
            const ticker = expiry.tickers.get(`${type}:${strike}`);
            if (!ticker) continue;
            quotes.push({ ticker, type, strike });
            let days = need.get(ticker);
            if (!days) need.set(ticker, (days = new Set()));
            days.add(day);
          }
        }
        legs[role] = { t, quotes };
      }
      plan.set(day, legs);
    }

    const prices = new Map<string, Map<string, number>>();
    await mapLimit([...need.entries()], this.concurrency, async ([ticker, days]) => {
      const sorted = [...days].sort();
      prices.set(ticker, await this.dailyCloses(ticker, sorted[0] as string, sorted[sorted.length - 1] as string));
    });

    const at = this.now();
    for (const day of stale) {
      const spot = closes.get(day) as number;
      const legs = plan.get(day);
      const price = (leg: Leg | null) => {
        if (!leg) return null;
        const quotes: Quote[] = leg.quotes.flatMap((q) => {
          const close = prices.get(q.ticker)?.get(day);
          return close === undefined ? [] : [{ type: q.type, strike: q.strike, price: close }];
        });
        return { t: leg.t, vols: wingVols(smile(quotes, spot, leg.t), delta) };
      };
      const vols: WingVols = combineTenor(price(legs?.near ?? null), price(legs?.far ?? null), tenor / 365);
      const p = vols.put === null && vols.call === null && vols.atm === null ? null : { date: day, ...vols };
      series[day] = { p, at };
    }
    await this.save();
  }

  /** Unadjusted daily closes by NY date: listed strikes are not split-adjusted, so the spot must not be either. */
  private async underlying(symbol: string, from: string, to: string): Promise<Map<string, number>> {
    const out = await this.dailyCloses(symbol, from, to);
    if (out.size === 0) throw new ApiFailure('NO_DATA', `massive.com has no daily prices for ${symbol}.`);
    return out;
  }

  private async dailyCloses(ticker: string, from: string, to: string): Promise<Map<string, number>> {
    const path = `/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/1/day/${from}/${to}`;
    const body = rec(await this.client.getJson(path, { adjusted: 'false', sort: 'asc', limit: 50000 }));
    const out = new Map<string, number>();
    for (const bar of Array.isArray(body['results']) ? (body['results'] as unknown[]) : []) {
      const { t, c } = rec(bar);
      if (typeof t === 'number' && typeof c === 'number' && c > 0) out.set(tradingDateOf(t), c);
    }
    return out;
  }

  /** The contracts of the monthly expiration `date`, or of the day before it (a Friday holiday). */
  private expiry(symbol: string, date: string, today: string): Promise<Expiry | null> {
    const memo = `${symbol}:${date}`;
    let hit = this.expiries.get(memo);
    if (!hit) {
      hit = (async () => (await this.contracts(symbol, date, today)) ?? (await this.contracts(symbol, addDays(date, -1), today)))();
      this.expiries.set(memo, hit);
      hit.catch(() => this.expiries.delete(memo));
    }
    return hit;
  }

  private async contracts(symbol: string, date: string, today: string): Promise<Expiry | null> {
    const results = await this.client.getAll('/v3/reference/options/contracts', {
      underlying_ticker: symbol,
      expiration_date: date,
      expired: date < today ? 'true' : 'false',
      limit: 1000,
    });
    const tickers = new Map<string, string>();
    const strikes = new Set<number>();
    for (const r of results) {
      const { ticker, contract_type: type, strike_price: strike, shares_per_contract: shares } = rec(r);
      // Standard contracts only: adjusted ones (after a split) have other deliverables.
      if (typeof ticker !== 'string' || typeof strike !== 'number' || (shares !== undefined && shares !== 100)) continue;
      if (type !== 'put' && type !== 'call') continue;
      tickers.set(`${type}:${strike}`, ticker);
      strikes.add(strike);
    }
    if (tickers.size === 0) return null;
    return { date, tickers, strikes: [...strikes].sort((a, b) => a - b) };
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      if (!this.cacheFile) return;
      try {
        const parsed = rec(JSON.parse(await readFile(this.cacheFile, 'utf8')));
        if (parsed['version'] === 1 && typeof parsed['series'] === 'object' && parsed['series'] !== null) {
          this.cache = parsed as unknown as CacheFile;
        }
      } catch (err) {
        // A missing file is the first run; a damaged one is only a cache, so start again.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.log.warn({ file: this.cacheFile }, 'put skew cache unreadable; starting empty');
      }
    })();
    return this.loaded;
  }

  private save(): Promise<void> {
    const file = this.cacheFile;
    if (!file) return Promise.resolve();
    // One write at a time, each with the latest state; write then rename, so a crash never leaves half a file.
    this.saving = this.saving.then(async () => {
      try {
        await mkdir(dirname(file), { recursive: true });
        const tmp = `${file}.tmp`;
        await writeFile(tmp, JSON.stringify(this.cache), 'utf8');
        await rename(tmp, file);
      } catch {
        this.log.warn({ file }, 'put skew cache not saved');
      }
    });
    return this.saving;
  }
}
