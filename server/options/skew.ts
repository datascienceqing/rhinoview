/**
 * Pure put-skew math: no network, no clock. `service.ts` gets the prices; this file
 * turns them into implied volatilities at a wing delta and a constant tenor.
 *
 * Method, for one trading day:
 *   1. For each of the two expirations around the tenor, take the out-of-the-money
 *      contracts that traded that day (puts below the forward, calls at or above it), and
 *      find the implied volatility of each from its daily close.
 *   2. Put every contract on one axis, the CALL delta (a put's call delta is 1 + its
 *      delta), and interpolate linearly: the put wing IV is at call delta 1 - d, the ATM IV
 *      at 0.5 and the call wing IV at d. No extrapolation past the traded contracts.
 *   3. Interpolate the two expirations to the tenor linearly in total variance (IV² × T).
 */
import { bsDelta, impliedVol } from './blackScholes';
import type { OptionType } from './blackScholes';

/** A flat risk-free rate. The skew is a difference of IVs, so the error mostly cancels. */
export const RISK_FREE_RATE = 0.04;
/** An expiration nearer than this gives unstable IVs: then the far one is used alone. */
export const MIN_NEAR_DAYS = 7;

export interface Quote {
  type: OptionType;
  strike: number;
  /** The daily close of the contract. */
  price: number;
}

export interface SmilePoint {
  callDelta: number;
  iv: number;
}

export interface WingVols {
  put: number | null;
  call: number | null;
  atm: number | null;
}

/** The smile of one expiration on one day: OTM contracts only, sorted by call delta (ascending). */
export function smile(quotes: readonly Quote[], spot: number, t: number, rate = RISK_FREE_RATE): SmilePoint[] {
  const forward = spot * Math.exp(rate * t);
  const out: SmilePoint[] = [];
  for (const q of quotes) {
    const otm = q.type === 'put' ? q.strike < forward : q.strike >= forward;
    if (!otm) continue;
    const iv = impliedVol(q.type, q.price, spot, q.strike, t, rate);
    if (iv === null) continue;
    const delta = bsDelta(q.type, spot, q.strike, t, rate, iv);
    out.push({ callDelta: q.type === 'call' ? delta : 1 + delta, iv });
  }
  return out.sort((a, b) => a.callDelta - b.callDelta);
}

/** IV at `callDelta` by linear interpolation between the two nearest points; null outside the points. */
export function ivAtCallDelta(points: readonly SmilePoint[], callDelta: number): number | null {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as SmilePoint;
    const b = points[i] as SmilePoint;
    if (callDelta < a.callDelta || callDelta > b.callDelta) continue;
    if (b.callDelta === a.callDelta) return 0.5 * (a.iv + b.iv);
    return a.iv + ((b.iv - a.iv) * (callDelta - a.callDelta)) / (b.callDelta - a.callDelta);
  }
  // A single point exactly on the target still counts.
  const only = points.find((p) => p.callDelta === callDelta);
  return only ? only.iv : null;
}

/** Put wing, call wing and ATM IVs of one smile. `deltaPct` is the wing delta in percent. */
export function wingVols(points: readonly SmilePoint[], deltaPct: number): WingVols {
  const d = deltaPct / 100;
  return { put: ivAtCallDelta(points, 1 - d), call: ivAtCallDelta(points, d), atm: ivAtCallDelta(points, 0.5) };
}

/**
 * The IV at `tenor` years from the IVs at `t1` < `tenor` <= `t2`, linear in total variance.
 * Null when either is missing or the variance comes out non-positive.
 */
export function interpolateTenor(t1: number, v1: number | null, t2: number, v2: number | null, tenor: number): number | null {
  if (v1 === null || v2 === null) return null;
  const w1 = v1 * v1 * t1;
  const w2 = v2 * v2 * t2;
  const w = w1 + ((w2 - w1) * (tenor - t1)) / (t2 - t1);
  return w > 0 ? Math.sqrt(w / tenor) : null;
}

/**
 * The expirations to use on a day: the last one at or before the tenor (the near one) and
 * the first one after it (the far one). `days` are calendar days to each expiration,
 * ascending. The near one is dropped when it is closer than MIN_NEAR_DAYS.
 */
export function pickExpiries(days: readonly number[], tenorDays: number): { near: number | null; far: number | null } {
  let near: number | null = null;
  let far: number | null = null;
  for (const d of days) {
    if (d <= 0) continue;
    if (d <= tenorDays) near = d;
    else if (far === null) far = d;
  }
  if (near !== null && near < MIN_NEAR_DAYS) near = null;
  return { near, far };
}

/** Combine the wing vols of the near and far expirations to the tenor (all times in years). */
export function combineTenor(
  near: { t: number; vols: WingVols } | null,
  far: { t: number; vols: WingVols } | null,
  tenor: number,
): WingVols {
  if (!far) return { put: null, call: null, atm: null };
  // With no usable near expiration, the far one alone stands in for the tenor.
  if (!near) return far.vols;
  // The tenor sits exactly on the near expiration.
  if (near.t === tenor) return near.vols;
  const mix = (k: keyof WingVols) => interpolateTenor(near.t, near.vols[k], far.t, far.vols[k], tenor);
  return { put: mix('put'), call: mix('call'), atm: mix('atm') };
}

/** The standard-normal quantile, for strike selection only (Acklam's rational approximation). */
export function normInv(p: number): number {
  const a = [-39.6968302866538, 220.946098424521, -275.928510446969, 138.357751867269, -30.6647980661472, 2.50662827745924];
  const b = [-54.4760987982241, 161.585836858041, -155.698979859887, 66.8013118877197, -13.2806815528857];
  const c = [-0.00778489400243029, -0.322396458041136, -2.40075827716184, -2.54973253934373, 4.37466414146497, 2.93816398269878];
  const d = [0.00778469570904146, 0.32246712907004, 2.445134137143, 3.75440866190742];
  const [a0, a1, a2, a3, a4, a5] = a as [number, number, number, number, number, number];
  const [b0, b1, b2, b3, b4] = b as [number, number, number, number, number];
  const [c0, c1, c2, c3, c4, c5] = c as [number, number, number, number, number, number];
  const [d0, d1, d2, d3] = d as [number, number, number, number];
  const lowTail = 0.02425;
  if (p < lowTail) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c0 * q + c1) * q + c2) * q + c3) * q + c4) * q + c5) / ((((d0 * q + d1) * q + d2) * q + d3) * q + 1);
  }
  if (p > 1 - lowTail) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a0 * r + a1) * r + a2) * r + a3) * r + a4) * r + a5) * q) / (((((b0 * r + b1) * r + b2) * r + b3) * r + b4) * r + 1);
}

/**
 * The strikes to price on one day: a grid in moneyness from the ATM strike out past the
 * wing delta on both sides, snapped to listed strikes. `volGuess` only places the grid;
 * the IVs come from the prices. Strikes that are multiples of `unit` win over the others,
 * so that consecutive days ask for the same contracts.
 */
export function gridStrikes(
  listed: readonly number[],
  spot: number,
  t: number,
  volGuess: number,
  deltaPct: number,
  unit: number,
): number[] {
  if (listed.length === 0) return [];
  const preferred = listed.filter((k) => Math.abs(k / unit - Math.round(k / unit)) < 1e-9);
  const pool = preferred.length >= 5 ? preferred : listed;
  // Past the wing delta by half a standard deviation, so the target sits between two strikes.
  const zMax = normInv(1 - deltaPct / 100) + 0.5;
  const steps = 5;
  const sd = volGuess * Math.sqrt(t);
  const out = new Set<number>();
  for (let i = -steps; i <= steps; i++) {
    const target = spot * Math.exp((i / steps) * zMax * sd);
    let best = pool[0] as number;
    for (const k of pool) if (Math.abs(k - target) < Math.abs(best - target)) best = k;
    out.add(best);
  }
  return [...out].sort((x, y) => x - y);
}

/** A round strike unit near 1% of the spot: 0.5, 1, 2.5, 5, 10, 25, 50 or 100. */
export function strikeUnit(spot: number): number {
  const units = [0.5, 1, 2.5, 5, 10, 25, 50, 100];
  let unit = units[0] as number;
  for (const u of units) if (u <= spot * 0.01) unit = u;
  return unit;
}

/** Annualised close-to-close volatility of `closes`, or `fallback` with fewer than 5 returns. */
export function realizedVol(closes: readonly number[], fallback = 0.3): number {
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const a = closes[i - 1] as number;
    const b = closes[i] as number;
    if (a > 0 && b > 0) rets.push(Math.log(b / a));
  }
  if (rets.length < 5) return fallback;
  const mean = rets.reduce((s, r) => s + r, 0) / rets.length;
  const variance = rets.reduce((s, r) => s + (r - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance * 252);
}
