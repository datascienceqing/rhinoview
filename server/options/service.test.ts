import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MassiveClient } from '../massive/client';
import type { FetchLike } from '../massive/client';
import { bsPrice } from './blackScholes';
import { PutSkewService, addDays, daysBetween, monthlyExpiries, nyDateOf, thirdFriday, tradingDateOf } from './service';

const NOW = Date.parse('2026-06-15T20:00:00Z');
const SPOT = 100;
/** Low strikes have the higher IV: 20% at the money. */
const ivOf = (strike: number) => 0.2 - 0.5 * Math.log(strike / SPOT);

function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const day = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (day !== 0 && day !== 6) out.push(d);
  }
  return out;
}

/**
 * A fake massive.com with one underlying, XYZ, at a constant price, and monthly options on it.
 * With `lateStamp`, the last XYZ bar is stamped at 21:00 ET the evening before, as massive.com
 * stamps the provisional bar of the current day.
 */
function fakeMassive(lateStamp = false): { fetch: FetchLike; calls: string[] } {
  const calls: string[] = [];
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetch: FetchLike = async (url, init) => {
    expect(init.headers['authorization']).toBe('Bearer test-key');
    expect(url).not.toContain('test-key');
    const u = new URL(url);
    calls.push(u.pathname);
    const aggs = /^\/v2\/aggs\/ticker\/([^/]+)\/range\/1\/day\/([\d-]+)\/([\d-]+)$/.exec(decodeURIComponent(u.pathname));
    if (aggs) {
      const [, ticker, from, to] = aggs as unknown as [string, string, string, string];
      if (ticker === 'XYZ') {
        const days = weekdays(from, to);
        return json({
          results: days.map((d, i) => ({ t: Date.parse(lateStamp && i === days.length - 1 ? `${d}T01:00:00Z` : `${d}T04:00:00Z`), c: SPOT })),
        });
      }
      const m = /^O:XYZ(\d{4}-\d{2}-\d{2})([CP])(\d+)$/.exec(ticker as string);
      if (!m) return json({ results: [] });
      const [, expiry, cp, k] = m as unknown as [string, string, string, string];
      const strike = Number(k);
      const type = cp === 'C' ? 'call' : 'put';
      const days = weekdays(from, to < expiry ? to : expiry);
      return json({
        results: days.map((d) => ({ t: Date.parse(`${d}T04:00:00Z`), c: bsPrice(type, SPOT, strike, daysBetween(d, expiry) / 365, 0.04, ivOf(strike)) })),
      });
    }
    if (u.pathname === '/v3/reference/options/contracts') {
      const expiry = u.searchParams.get('expiration_date') as string;
      const results = [];
      for (let strike = 60; strike <= 140; strike++) {
        for (const [cp, type] of [['C', 'call'], ['P', 'put']] as const) {
          results.push({ ticker: `O:XYZ${expiry}${cp}${strike}`, contract_type: type, strike_price: strike, shares_per_contract: 100 });
        }
      }
      return json({ results });
    }
    return new Response('{}', { status: 404 });
  };
  return { fetch, calls };
}

function service(fetch: FetchLike, cacheFile: string | null = null): PutSkewService {
  return new PutSkewService({ client: new MassiveClient({ apiKey: 'test-key', fetch }), cacheFile, now: () => NOW });
}

let dir: string | null = null;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

describe('dates', () => {
  it('finds the third Friday of a month', () => {
    expect(thirdFriday(2026, 6)).toBe('2026-06-19');
    expect(thirdFriday(2026, 5)).toBe('2026-05-15');
    expect(thirdFriday(2026, 1)).toBe('2026-01-16');
  });

  it('lists the monthly expirations across a year end', () => {
    expect(monthlyExpiries('2026-11-20', '2027-01-02')).toEqual(['2026-11-20', '2026-12-18', '2027-01-15']);
  });

  it('gives the New York date of an evening UTC time', () => {
    expect(nyDateOf(Date.parse('2026-06-16T02:00:00Z'))).toBe('2026-06-15');
  });

  it('gives a daily bar stamped the evening before its trading day that trading day', () => {
    // Winter (EST): midnight is 05:00Z; the provisional bar of Dec 7 came as 02:00Z (21:00 ET Dec 6).
    expect(tradingDateOf(Date.parse('2026-12-07T05:00:00Z'))).toBe('2026-12-07');
    expect(tradingDateOf(Date.parse('2026-12-07T02:00:00Z'))).toBe('2026-12-07');
    // Summer (EDT): midnight is 04:00Z.
    expect(tradingDateOf(Date.parse('2026-06-15T04:00:00Z'))).toBe('2026-06-15');
    // A stamp at the close stays on its own day.
    expect(tradingDateOf(Date.parse('2026-06-15T20:00:00Z'))).toBe('2026-06-15');
  });
});

describe('PutSkewService', () => {
  it('recovers the smile of the option prices: ATM IV and a positive risk reversal', async () => {
    const { fetch } = fakeMassive();
    const res = await service(fetch).get('XYZ', 30, 25, '2026-05-01', '2026-06-12');
    expect(res.points.length).toBe(weekdays('2026-05-01', '2026-06-12').length);
    for (const p of res.points) {
      expect(p.atm).toBeCloseTo(0.2, 2);
      expect((p.put as number) - (p.call as number)).toBeGreaterThan(0.03);
    }
  });

  it('serves a second request from the cache with one upstream call', async () => {
    const { fetch, calls } = fakeMassive();
    const svc = service(fetch);
    await svc.get('XYZ', 30, 25, '2026-05-01', '2026-06-12');
    calls.length = 0;
    const again = await svc.get('XYZ', 30, 25, '2026-05-01', '2026-06-12');
    expect(calls).toEqual(['/v2/aggs/ticker/XYZ/range/1/day/2026-03-17/2026-06-12']);
    expect(again.points.length).toBeGreaterThan(0);
  });

  it('saves the computed days to the file, and a new service reads them back', async () => {
    dir = await mkdtemp(join(tmpdir(), 'putskew-'));
    const file = join(dir, 'cache.json');
    const first = fakeMassive();
    const a = await service(first.fetch, file).get('XYZ', 30, 25, '2026-05-01', '2026-05-29');
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ version: 1 });

    const second = fakeMassive();
    const b = await service(second.fetch, file).get('XYZ', 30, 25, '2026-05-01', '2026-05-29');
    expect(second.calls.length).toBe(1);
    expect(b.points).toEqual(a.points);
  });

  it('gives today a point when the stock bar of today is stamped the evening before', async () => {
    const { fetch } = fakeMassive(true);
    const res = await service(fetch).get('XYZ', 30, 25, '2026-06-01');
    expect(res.points.at(-1)?.date).toBe('2026-06-15');
    expect(res.points.map((p) => p.date)).not.toContain('2026-06-14');
    expect(res.points.length).toBe(weekdays('2026-06-01', '2026-06-15').length);
  });

  it('cuts the range to the maximum number of days', async () => {
    const { fetch } = fakeMassive();
    const res = await service(fetch).get('XYZ', 30, 25, '2020-01-01', '2026-01-10');
    expect(res.from).toBe('2024-06-15');
  });

  it('answers NO_DATA for a symbol with no daily prices', async () => {
    const { fetch } = fakeMassive();
    await expect(service(fetch).get('NONE', 30, 25, '2026-05-01', '2026-06-12')).rejects.toMatchObject({ code: 'NO_DATA' });
  });
});
