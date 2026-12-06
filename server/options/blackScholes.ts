/**
 * Black-Scholes price, delta and implied volatility of a European option, with no
 * dividend yield. Listed US equity options are American; for the out-of-the-money
 * contracts the skew uses, the early-exercise premium is small, so the European model
 * is the usual approximation.
 */

export type OptionType = 'call' | 'put';

/** Standard normal CDF (Abramowitz and Stegun 7.1.26 on erf; absolute error below 1.5e-7). */
export function normCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

function d1(spot: number, strike: number, t: number, rate: number, vol: number): number {
  return (Math.log(spot / strike) + (rate + 0.5 * vol * vol) * t) / (vol * Math.sqrt(t));
}

export function bsPrice(type: OptionType, spot: number, strike: number, t: number, rate: number, vol: number): number {
  const a = d1(spot, strike, t, rate, vol);
  const b = a - vol * Math.sqrt(t);
  const df = Math.exp(-rate * t);
  return type === 'call' ? spot * normCdf(a) - strike * df * normCdf(b) : strike * df * normCdf(-b) - spot * normCdf(-a);
}

/** Delta: in (0, 1) for a call, in (-1, 0) for a put. */
export function bsDelta(type: OptionType, spot: number, strike: number, t: number, rate: number, vol: number): number {
  const n = normCdf(d1(spot, strike, t, rate, vol));
  return type === 'call' ? n : n - 1;
}

const VOL_LO = 0.005;
const VOL_HI = 5;

/**
 * The volatility that gives `price`, by bisection; null when no volatility in
 * [0.5%, 500%] gives it (a stale price below the intrinsic value, for example).
 */
export function impliedVol(type: OptionType, price: number, spot: number, strike: number, t: number, rate: number): number | null {
  if (!(price > 0) || !(spot > 0) || !(strike > 0) || !(t > 0)) return null;
  let lo = VOL_LO;
  let hi = VOL_HI;
  const fLo = bsPrice(type, spot, strike, t, rate, lo) - price;
  const fHi = bsPrice(type, spot, strike, t, rate, hi) - price;
  if (fLo > 0 || fHi < 0) return null;
  // Price is monotonic in volatility; 60 halvings are far below a basis point.
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (bsPrice(type, spot, strike, t, rate, mid) > price) hi = mid;
    else lo = mid;
  }
  return 0.5 * (lo + hi);
}
