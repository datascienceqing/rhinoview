/**
 * INDICATOR SEAM — the interface between the computation module and the pane UI.
 *
 * ORCHESTRATOR-OWNED. Frozen. Two workers are building against this file in parallel:
 * one implements the math in `src/indicators/`, the other consumes it from
 * `src/panes/`. An unilateral edit here breaks the other silently. If something is
 * wrong or missing, stop and report it.
 *
 * The data types themselves — `IndicatorSeries`, `IndicatorLine`, `IndicatorPoint`,
 * `IndicatorConfig`, `INDICATOR_PLACEMENT` — already live in `shared/types.ts` and are
 * frozen too. This file adds only the calling convention and the parameter rules.
 */
import type {
  Bar,
  ConfluenceMode,
  ConfluenceParams,
  ConfluenceSources,
  CvwapParams,
  FvgParams,
  IndicatorKind,
  IndicatorParams,
  IndicatorSeries,
  LiquidityParams,
  LiquiditySweepMode,
  LiquidityZoneMode,
  MacdParams,
  MovingAverageParams,
  PutSkewMeasure,
  PutSkewParams,
  RsiParams,
  VolumeParams,
  VpvrParams,
} from '@shared/types';
import { PUT_SKEW_DELTA_MAX, PUT_SKEW_DELTA_MIN, PUT_SKEW_TENOR_MAX, PUT_SKEW_TENOR_MIN } from '@shared/types';

/**
 * The single entry point the pane UI calls. Pure: same bars and params in, same
 * series out, no clock, no randomness, no DOM, no network.
 *
 * `bars` must be ascending by time, strictly increasing — the proxy guarantees it.
 * The returned series has exactly one point per input bar, at the same `time`, in the
 * same order, so a renderer can zip it against the price series without searching.
 */
export type ComputeIndicator = (
  bars: readonly Bar[],
  kind: IndicatorKind,
  params: IndicatorParams,
) => IndicatorSeries;

/** Defaults the UI offers when a user adds an indicator without choosing parameters. */
export const DEFAULT_PARAMS: {
  sma: MovingAverageParams;
  ema: MovingAverageParams;
  rsi: RsiParams;
  macd: MacdParams;
  volume: VolumeParams;
  vpvr: VpvrParams;
  liquidity: LiquidityParams;
  confluence: ConfluenceParams;
  fvg: FvgParams;
  cvwap: CvwapParams;
  putskew: PutSkewParams;
} = {
  sma: { period: 20, source: 'close' },
  ema: { period: 20, source: 'close' },
  rsi: { period: 14 },
  macd: { fastPeriod: 12, slowPeriod: 26, signalPeriod: 9 },
  volume: { period: 20 },
  vpvr: { rows: 24, widthPct: 30, valueAreaPct: 70 },
  liquidity: { lookback: 10, zoneMode: 'wick', sweepMode: 'wicks', minTouches: 0, maxAge: 300, sweepExtend: 20 },
  // The defaults of the two Pine scripts, so the result matches TradingView (docs/CONFLUENCE_PLAN.md §5).
  confluence: {
    mode: 'turn',
    swingLookback: 250,
    tolerancePct: 0.75,
    bandWidthMult: 0,
    pivotLeft: 5,
    pivotRight: 5,
    pivotMaxAge: 250,
    turnMinConfluence: 1,
    turnMinDistancePct: 0,
    breakdownMinConfluence: 3,
    breakdownMinDistancePct: 0.5,
    volumeLength: 10,
    volumeMult: 1.5,
    closeQuality: 0.5,
    sources: 'both',
    latch: 'off',
    latchTime: 0,
  },
  // The defaults of the user's Pine script.
  fvg: {
    minGapAtrPct: 0,
    displacementAtrPct: 0,
    maxZones: 30,
    extend: 'right',
    boxLength: 20,
    labels: 'off',
    mitigation: 'wick',
    mitigatedStyle: 'dim',
  },
  // The defaults of the user's Pine script "Chart VWAP".
  cvwap: { bandMult: 0, average: 'on', ohlc: 'off', ohlcLabels: 'on' },
  // The 30-day 25-delta risk reversal: the common market measure of put skew.
  putskew: { tenor: 30, delta: 25, measure: 'rr' },
};

/** Numeric liquidity fields and their bounds (docs/LIQUIDITY_PLAN.md §5). */
export type LiquidityNumericKey = 'lookback' | 'minTouches' | 'maxAge' | 'sweepExtend';
export const LIQUIDITY_BOUNDS: Record<LiquidityNumericKey, { min: number; max: number }> = {
  lookback: { min: 2, max: 100 },
  minTouches: { min: 0, max: 100 },
  maxAge: { min: 10, max: 5000 },
  sweepExtend: { min: 1, max: 500 },
};
export const LIQUIDITY_ZONE_MODES: readonly LiquidityZoneMode[] = ['wick', 'range'];
export const LIQUIDITY_SWEEP_MODES: readonly LiquiditySweepMode[] = ['wicks', 'retests', 'both'];

/** Numeric confluence fields the editor shows (docs/CONFLUENCE_PLAN.md §5). `latchTime` is not one. */
export type ConfluenceNumericKey =
  | 'swingLookback'
  | 'tolerancePct'
  | 'bandWidthMult'
  | 'pivotLeft'
  | 'pivotRight'
  | 'pivotMaxAge'
  | 'turnMinConfluence'
  | 'turnMinDistancePct'
  | 'breakdownMinConfluence'
  | 'breakdownMinDistancePct'
  | 'volumeLength'
  | 'volumeMult'
  | 'closeQuality';
/** `integer: false` marks a decimal field: any finite number inside the bounds. */
export const CONFLUENCE_BOUNDS: Record<ConfluenceNumericKey, { min: number; max: number; integer: boolean }> = {
  swingLookback: { min: 20, max: 1000, integer: true },
  tolerancePct: { min: 0.05, max: 5, integer: false },
  bandWidthMult: { min: 0, max: 20, integer: false },
  pivotLeft: { min: 1, max: 25, integer: true },
  pivotRight: { min: 1, max: 25, integer: true },
  pivotMaxAge: { min: 10, max: 5000, integer: true },
  turnMinConfluence: { min: 1, max: 20, integer: true },
  turnMinDistancePct: { min: 0, max: 20, integer: false },
  breakdownMinConfluence: { min: 1, max: 20, integer: true },
  breakdownMinDistancePct: { min: 0, max: 20, integer: false },
  volumeLength: { min: 1, max: 500, integer: true },
  volumeMult: { min: 1, max: 10, integer: false },
  closeQuality: { min: 0.1, max: 1, integer: false },
};
export const CONFLUENCE_MODES: readonly ConfluenceMode[] = ['turn', 'breakdown'];
export const CONFLUENCE_SOURCES: readonly ConfluenceSources[] = ['both', 'fibs', 'mas', 'none'];
export const CONFLUENCE_LATCH: readonly ConfluenceParams['latch'][] = ['off', 'on'];
/** Pivots kept per side, newest first: a safety cap, not a setting (plan §4.2). */
export const CONFLUENCE_MAX_PIVOTS = 50;

/** Numeric FVG fields. `integer: false` marks a decimal field. */
export type FvgNumericKey = 'minGapAtrPct' | 'displacementAtrPct' | 'maxZones' | 'boxLength';
export const FVG_BOUNDS: Record<FvgNumericKey, { min: number; max: number; integer: boolean }> = {
  minGapAtrPct: { min: 0, max: 1000, integer: false },
  displacementAtrPct: { min: 0, max: 1000, integer: false },
  maxZones: { min: 1, max: 500, integer: true },
  boxLength: { min: 1, max: 500, integer: true },
};
export const FVG_EXTEND: readonly FvgParams['extend'][] = ['right', 'fixed'];
export const FVG_LABELS: readonly FvgParams['labels'][] = ['off', 'on'];
export const FVG_MITIGATION: readonly FvgParams['mitigation'][] = ['wick', 'fill'];
export const FVG_MITIGATED_STYLE: readonly FvgParams['mitigatedStyle'][] = ['dim', 'remove'];
/** The ATR length of the two FVG filters. Fixed, like the Pine script. */
export const FVG_ATR_PERIOD = 14;

/** The Chart VWAP band multiplier: a decimal. */
export const CVWAP_BOUNDS = { bandMult: { min: 0, max: 10 } } as const;
export const CVWAP_SWITCH: readonly CvwapParams['average'][] = ['off', 'on'];

/** Bounds of the VPVR fields. VPVR params are not periods, so PERIOD_MIN/MAX do not apply. */
export const PUT_SKEW_BOUNDS = {
  tenor: { min: PUT_SKEW_TENOR_MIN, max: PUT_SKEW_TENOR_MAX },
  delta: { min: PUT_SKEW_DELTA_MIN, max: PUT_SKEW_DELTA_MAX },
} as const;
export const PUT_SKEW_MEASURES: readonly PutSkewMeasure[] = ['rr', 'ratio', 'premium'];

export const VPVR_BOUNDS: Record<keyof VpvrParams, { min: number; max: number }> = {
  rows: { min: 2, max: 400 },
  widthPct: { min: 5, max: 90 },
  valueAreaPct: { min: 0, max: 100 },
};

/**
 * Bounds the parameter editor enforces and the math module validates.
 * These match the server's `/api/indicator` bounds, so the two implementations
 * accept exactly the same inputs and a differential test cannot drift on validation.
 */
export const PERIOD_MIN = 1;
export const PERIOD_MAX = 500;

/** Line keys, fixed so the pane can style and label them without guessing. */
export const LINE_KEYS: Record<IndicatorKind, readonly string[]> = {
  sma: ['value'],
  ema: ['value'],
  rsi: ['value'],
  macd: ['macd', 'signal', 'histogram'],
  volume: ['volume', 'ma'],
  vpvr: [],
  liquidity: [],
  confluence: [],
  fvg: [],
  cvwap: [],
  putskew: ['value'],
};

/** Thrown for parameters outside the bounds above, or a MACD with `fast >= slow`. */
export class InvalidIndicatorParamsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidIndicatorParamsError';
  }
}

// ───────────────────────────────────────────────────────────────────────────────
// CONVENTIONS THE MATH MUST FOLLOW
//
// These are not stylistic. Each is a place where two defensible choices give
// visibly different lines, and where the server's implementation has already
// committed to one of them. Diverging means the differential test fails and, worse,
// that the chart and the oracle endpoint disagree about the same symbol.
//
// 1. WARMUP IS `null`, NEVER `0`. A zero draws a real line at zero and misleads the
//    reader. `IndicatorSeries.warmup` is the count of LEADING bars for which NO line
//    has a value. Note the asymmetry this creates for MACD: warmup is `slowPeriod-1`,
//    but the signal and histogram lines stay null for longer than that, so only the
//    one-directional assertion in `shared/types.ts` holds — `value === null` for every
//    index below `warmup`, not the converse.
//
// 2. EMA IS SEEDED WITH THE SMA of the first `period` values. The alternatives
//    (seed with the first close, or start from zero) produce a visibly different curve
//    for dozens of bars. Multiplier is `2 / (period + 1)`.
//
// 3. RSI USES WILDER SMOOTHING, not a simple moving average of gains and losses.
//    This is the single most commonly got-wrong indicator in existence; a simple-mean
//    RSI is a different and more jagged line that happens to look plausible. The first
//    value sits at index `period`, seeded with the simple mean of the first `period`
//    gains and losses, and every subsequent value uses
//    `avg = (prevAvg * (period - 1) + current) / period`.
//    Edge cases that must be right: a flat series gives 50, a monotonically rising
//    series gives 100, and an all-losses window must not divide by zero.
//
// 4. MACD IS EMA(fast) - EMA(slow), with the signal line an EMA of the MACD line and
//    the histogram `macd - signal`. The signal's EMA seeds from the SMA of the first
//    `signalPeriod` DEFINED MACD values — it must skip the nulls rather than treat
//    them as zeros, which is the usual off-by-`slowPeriod` bug.
//
// 5. OUTPUT LENGTH EQUALS INPUT LENGTH. One point per bar, same times, same order,
//    including the warmup nulls. Do not return a shorter array starting at the first
//    defined value; the renderer zips against the price series by index.
//
// 6. `source` ON SMA/EMA defaults to 'close' when absent.
//
// 7. VOLUME: the 'volume' line is each bar's volume, defined from the first bar, so
//    warmup is 0. The 'ma' line is the SMA(period) of the volume, null for the first
//    `period - 1` bars. Volume takes no `source`.
//
// 8. VPVR HAS NO LINES. Its profile depends on the VISIBLE range, which changes on every
//    pan and zoom, so it is computed at draw time from the bars (see `vpvr.ts`), not
//    here. `computeIndicator` validates the params and returns `lines: []`, warmup 0.
//
// 9. LIQUIDITY HAS NO LINES. Its output is drawings (zones and sweeps), computed from all
//    loaded bars by `computeLiquidity` in `liquidity.ts`. `computeIndicator` validates the
//    params and returns `lines: []`, warmup 0, like VPVR.
//
// 10. FVG HAS NO LINES. Its output is boxes, computed from all loaded bars by `computeFvg`
//    in `fvg.ts`. `computeIndicator` validates the params and returns `lines: []`, warmup 0.
//
// 11. CHART VWAP HAS NO LINES. Its anchor is the leftmost visible bar, so it changes with
//    the view, like VPVR: `computeCvwap` in `cvwap.ts` runs on the visible bars at draw time.
//    `computeIndicator` validates the params and returns `lines: []`, warmup 0.
// ───────────────────────────────────────────────────────────────────────────────
