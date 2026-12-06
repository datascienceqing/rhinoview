import { describe, expect, it } from 'vitest';
import { bsDelta, bsPrice, impliedVol, normCdf } from './blackScholes';
import { combineTenor, gridStrikes, interpolateTenor, ivAtCallDelta, normInv, pickExpiries, realizedVol, smile, strikeUnit, wingVols } from './skew';
import type { Quote } from './skew';

describe('black-scholes', () => {
  it('gives the standard normal CDF to 1e-6', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.959964)).toBeCloseTo(0.975, 6);
    expect(normCdf(-1)).toBeCloseTo(0.158655, 6);
  });

  it('obeys put-call parity', () => {
    const [s, k, t, r, v] = [100, 95, 0.25, 0.04, 0.3];
    const parity = bsPrice('call', s, k, t, r, v) - bsPrice('put', s, k, t, r, v);
    expect(parity).toBeCloseTo(s - k * Math.exp(-r * t), 10);
  });

  it('recovers the volatility from the price', () => {
    for (const type of ['call', 'put'] as const) {
      for (const vol of [0.08, 0.2, 0.65, 1.5]) {
        const price = bsPrice(type, 100, 90, 30 / 365, 0.04, vol);
        expect(impliedVol(type, price, 100, 90, 30 / 365, 0.04)).toBeCloseTo(vol, 6);
      }
    }
  });

  it('returns null for a price below the intrinsic value', () => {
    expect(impliedVol('put', 4, 100, 110, 0.1, 0.04)).toBeNull();
    expect(impliedVol('call', 0, 100, 110, 0.1, 0.04)).toBeNull();
  });

  it('gives put delta = call delta - 1', () => {
    expect(bsDelta('put', 100, 95, 0.2, 0.04, 0.25)).toBeCloseTo(bsDelta('call', 100, 95, 0.2, 0.04, 0.25) - 1, 12);
  });
});

/** OTM quotes priced from a smile that is linear in log-moneyness: higher IV for lower strikes. */
function chain(spot: number, t: number, ivOf: (k: number) => number): Quote[] {
  const out: Quote[] = [];
  for (let k = spot * 0.7; k <= spot * 1.3; k += spot * 0.02) {
    const strike = Math.round(k * 100) / 100;
    const type = strike < spot ? 'put' : 'call';
    out.push({ type, strike, price: bsPrice(type, spot, strike, t, 0.04, ivOf(strike)) });
  }
  return out;
}

describe('smile and wings', () => {
  it('gives equal wings and the flat IV for a flat smile', () => {
    const t = 30 / 365;
    const v = wingVols(smile(chain(100, t, () => 0.25), 100, t), 25);
    expect(v.put).toBeCloseTo(0.25, 4);
    expect(v.call).toBeCloseTo(0.25, 4);
    expect(v.atm).toBeCloseTo(0.25, 4);
  });

  it('gives a positive risk reversal when low strikes have the higher IV', () => {
    const t = 30 / 365;
    const v = wingVols(smile(chain(100, t, (k) => 0.2 - 0.5 * Math.log(k / 100)), 100, t), 25);
    expect(v.put).not.toBeNull();
    expect(v.call).not.toBeNull();
    expect((v.put as number) - (v.call as number)).toBeGreaterThan(0.02);
    expect(v.atm).toBeGreaterThan(v.call as number);
    expect(v.atm).toBeLessThan(v.put as number);
  });

  it('sorts the smile by call delta and keeps only OTM contracts', () => {
    const t = 60 / 365;
    const quotes: Quote[] = [
      { type: 'call', strike: 90, price: bsPrice('call', 100, 90, t, 0.04, 0.2) }, // ITM: dropped
      ...chain(100, t, () => 0.2),
    ];
    const points = smile(quotes, 100, t);
    // The forward is above the spot: a call struck at the spot is in the money too.
    const forward = 100 * Math.exp(0.04 * t);
    const otm = chain(100, t, () => 0.2).filter((q) => (q.type === 'put' ? q.strike < forward : q.strike >= forward));
    expect(points.length).toBe(otm.length);
    for (let i = 1; i < points.length; i++) expect(points[i]!.callDelta).toBeGreaterThanOrEqual(points[i - 1]!.callDelta);
  });

  it('does not extrapolate past the outermost contract', () => {
    const points = [
      { callDelta: 0.3, iv: 0.2 },
      { callDelta: 0.6, iv: 0.22 },
    ];
    expect(ivAtCallDelta(points, 0.25)).toBeNull();
    expect(ivAtCallDelta(points, 0.45)).toBeCloseTo(0.21, 10);
    expect(ivAtCallDelta(points, 0.75)).toBeNull();
  });
});

describe('tenor', () => {
  it('interpolates linearly in total variance', () => {
    // Flat term structure stays flat.
    expect(interpolateTenor(20 / 365, 0.2, 50 / 365, 0.2, 30 / 365)).toBeCloseTo(0.2, 12);
    const v = interpolateTenor(0.1, 0.3, 0.2, 0.2, 0.15) as number;
    expect(v * v * 0.15).toBeCloseTo((0.3 * 0.3 * 0.1 + 0.2 * 0.2 * 0.2) / 2, 12);
    expect(interpolateTenor(0.1, null, 0.2, 0.2, 0.15)).toBeNull();
  });

  it('picks the expirations around the tenor and drops a near one under 7 days', () => {
    expect(pickExpiries([-3, 12, 40, 75], 30)).toEqual({ near: 12, far: 40 });
    expect(pickExpiries([5, 33, 68], 30)).toEqual({ near: null, far: 33 });
    expect(pickExpiries([30, 61], 30)).toEqual({ near: 30, far: 61 });
    expect(pickExpiries([10, 20], 30)).toEqual({ near: 20, far: null });
  });

  it('uses the far expiration alone when there is no near one, and gives nothing with no far one', () => {
    const far = { t: 0.1, vols: { put: 0.3, call: 0.2, atm: 0.25 } };
    expect(combineTenor(null, far, 30 / 365)).toEqual(far.vols);
    expect(combineTenor(far, null, 30 / 365)).toEqual({ put: null, call: null, atm: null });
  });
});

describe('strike grid', () => {
  it('reaches past the wing delta on both sides and snaps to listed strikes', () => {
    const listed = Array.from({ length: 200 }, (_, i) => 400 + i * 2.5);
    const strikes = gridStrikes(listed, 600, 30 / 365, 0.2, 25, 5);
    expect(strikes.every((k) => listed.includes(k) && k % 5 === 0)).toBe(true);
    expect(strikes).toContain(600);
    // The 25-delta put sits near 600·exp(-0.674·0.2·√(30/365)) ≈ 577.
    expect(Math.min(...strikes)).toBeLessThan(577);
    expect(Math.max(...strikes)).toBeGreaterThan(624);
  });

  it('chooses a strike unit near 1% of the spot', () => {
    expect(strikeUnit(750)).toBe(5);
    expect(strikeUnit(180)).toBe(1);
    expect(strikeUnit(30)).toBe(0.5);
  });

  it('inverts the normal CDF', () => {
    for (const p of [0.01, 0.25, 0.5, 0.75, 0.99]) expect(normCdf(normInv(p))).toBeCloseTo(p, 6);
  });

  it('annualises close-to-close volatility, with a fallback for short input', () => {
    expect(realizedVol([1, 2])).toBe(0.3);
    const closes = [100, 101, 100, 101, 100, 101, 100];
    expect(realizedVol(closes)).toBeGreaterThan(0.1);
  });
});
