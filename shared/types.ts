/**
 * SHARED CONTRACT TYPES — single source of truth for the client/proxy boundary.
 *
 * ORCHESTRATOR-OWNED. Workers must NOT edit this file. If you believe a type is
 * wrong or missing, stop and report it rather than changing it: both sides of the
 * boundary are built against this file in parallel, and an unilateral edit here
 * silently breaks the other worker.
 *
 * ──────────────────────────────────────────────────────────────────────────────
 * TIME IS UNIX **SECONDS**, UTC, EVERYWHERE IN THIS CONTRACT.
 *
 * Upstream (massive.com) returns `t` in Unix MILLISECONDS. The proxy divides by
 * 1000 exactly once, at the upstream boundary in `server/massive/`. Nothing
 * downstream of that — no route, no client module, no indicator — ever sees
 * milliseconds. lightweight-charts' `UTCTimestamp` is also seconds, so a Bar's
 * `time` is directly assignable to a series data point.
 *
 * If you find yourself writing `/ 1000` or `* 1000` anywhere outside
 * `server/massive/`, something has gone wrong upstream of you.
 * ──────────────────────────────────────────────────────────────────────────────
 */

/** Unix timestamp in SECONDS (UTC). Directly compatible with lightweight-charts' UTCTimestamp. */
export type UnixSeconds = number;

/** Timeframes the UI exposes. The proxy owns the mapping to upstream multiplier/timespan. */
export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1D' | '1W';

export const TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '1h', '4h', '1D', '1W'] as const;

/** True for timeframes finer than one day — drives session gaps and axis formatting. */
export function isIntraday(tf: Timeframe): boolean {
  return tf === '1m' || tf === '5m' || tf === '15m' || tf === '1h' || tf === '4h';
}

/**
 * One OHLCV bar. Field names are deliberately spelled out rather than mirroring
 * upstream's single-letter keys: the proxy translates, so client code reads clearly.
 */
export interface Bar {
  /** Bar open time, Unix SECONDS, UTC. */
  time: UnixSeconds;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Volume-weighted average price. Upstream may omit it; null when absent. */
  vwap: number | null;
  /** Number of trades in the bar. Upstream may omit it; null when absent. */
  transactions: number | null;
}

/** A tradable symbol as returned by search. */
export interface SearchResult {
  /** Ticker symbol, e.g. "AAPL". Case-sensitive upstream — pass through unchanged. */
  symbol: string;
  name: string;
  /** Primary exchange code, e.g. "XNAS". Null when upstream does not report one. */
  exchange: string | null;
  /** e.g. "CS" (common stock), "ETF". Null when unknown. */
  type: string | null;
  currency: string;
  active: boolean;
}

/** Current/last-session state for a single symbol, for the header readout. */
export interface Snapshot {
  symbol: string;
  /** Last trade price. Null outside of any session with no recorded trade. */
  price: number | null;
  /** Absolute change vs previous close. */
  change: number | null;
  /** Fractional change vs previous close — 0.0123 means +1.23%. NOT pre-multiplied. */
  changePercent: number | null;
  previousClose: number | null;
  dayOpen: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  dayVolume: number | null;
  /** When upstream computed this, Unix SECONDS. */
  updated: UnixSeconds | null;
  /**
   * True when the key's plan tier serves delayed data. It must be truthful. The UI does
   * not badge it (user decision, 2026-10-11): it badges SYNTHETIC data instead, from
   * `Capabilities.provider`.
   */
  delayed: boolean;
}

// ───────────────────────────── Indicators ─────────────────────────────

export type IndicatorKind = 'sma' | 'ema' | 'rsi' | 'macd' | 'volume' | 'vpvr' | 'liquidity' | 'confluence' | 'fvg' | 'cvwap' | 'putskew';

/** Where an indicator draws: on the price pane, or in its own pane below. */
export type IndicatorPlacement = 'overlay' | 'separate';

export const INDICATOR_PLACEMENT: Record<IndicatorKind, IndicatorPlacement> = {
  sma: 'overlay',
  ema: 'overlay',
  rsi: 'separate',
  macd: 'separate',
  // On the price pane like TradingView, but on its own scale in the bottom part of the pane.
  volume: 'overlay',
  // Drawn over the right side of the price pane; never on the price scale.
  vpvr: 'overlay',
  // Zones and sweeps drawn on the price pane, at price levels.
  liquidity: 'overlay',
  // Trigger clusters and their breaks drawn on the price pane, at price levels.
  confluence: 'overlay',
  // Fair value gap boxes drawn on the price pane, at price levels.
  fvg: 'overlay',
  // VWAP of the visible bars drawn on the price pane, at price levels.
  cvwap: 'overlay',
  // Option implied volatility, not price: its own pane.
  putskew: 'separate',
};

export interface MovingAverageParams {
  period: number;
  /** Which bar field to average. Defaults to 'close'. */
  source?: 'open' | 'high' | 'low' | 'close';
}

export interface RsiParams {
  period: number;
}

/** Volume bars plus a simple moving average of the volume over `period` bars. */
export interface VolumeParams {
  period: number;
}

/**
 * Visible-range volume profile: the volume of the visible bars, bucketed by price into
 * `rows` horizontal rows. `widthPct` is the share of the pane width the largest row
 * takes; `valueAreaPct` is the share of the volume the highlighted value area covers.
 */
export interface VpvrParams {
  rows: number;
  widthPct: number;
  valueAreaPct: number;
}

/** How a liquidity zone takes its height from the pivot bar. */
export type LiquidityZoneMode = 'wick' | 'range';
/** Which sweep events the liquidity indicator marks. */
export type LiquiditySweepMode = 'wicks' | 'retests' | 'both';

/**
 * Liquidity zones at swing pivots, and sweeps of those zones (docs/LIQUIDITY_PLAN.md §4).
 * `lookback` is the pivot lookback L; `maxAge` and `sweepExtend` are counts of bars.
 */
export interface LiquidityParams {
  lookback: number;
  zoneMode: LiquidityZoneMode;
  sweepMode: LiquiditySweepMode;
  minTouches: number;
  maxAge: number;
  sweepExtend: number;
}

/** Which side the confluence indicator watches: resistance above ('turn') or support below ('breakdown'). */
export type ConfluenceMode = 'turn' | 'breakdown';
/** Which level sources the confluence indicator draws as lines. */
export type ConfluenceSources = 'both' | 'fibs' | 'mas' | 'none';

/**
 * Confluence trigger levels, after the user's Turn Confirmation Levels and Breakdown
 * Confluence Levels scripts (docs/CONFLUENCE_PLAN.md §4–5). Counts of bars and levels are
 * integers; `*Pct`, `*Mult` and `closeQuality` are decimals. `latchTime` is Unix seconds,
 * 0 for "no date"; only the latch handle on the chart sets it.
 */
export interface ConfluenceParams {
  mode: ConfluenceMode;
  swingLookback: number;
  tolerancePct: number;
  bandWidthMult: number;
  pivotLeft: number;
  pivotRight: number;
  pivotMaxAge: number;
  turnMinConfluence: number;
  turnMinDistancePct: number;
  breakdownMinConfluence: number;
  breakdownMinDistancePct: number;
  volumeLength: number;
  volumeMult: number;
  closeQuality: number;
  sources: ConfluenceSources;
  latch: 'off' | 'on';
  latchTime: number;
}

/** Which price test mitigates a fair value gap: a wick into the gap, or a close through its far edge. */
export type FvgMitigation = 'wick' | 'fill';

/**
 * Fair value gaps: three-bar imbalances where the wicks of bars 1 and 3 do not overlap.
 * `minGapAtrPct` and `displacementAtrPct` are decimals, in percent of ATR(14); 0 turns the
 * filter off. `maxZones` and `boxLength` are counts. `boxLength` applies only when `extend`
 * is 'fixed'.
 */
export interface FvgParams {
  minGapAtrPct: number;
  displacementAtrPct: number;
  maxZones: number;
  extend: 'right' | 'fixed';
  boxLength: number;
  labels: 'off' | 'on';
  mitigation: FvgMitigation;
  mitigatedStyle: 'dim' | 'remove';
}

/**
 * Chart VWAP: the VWAP of hlc3 anchored on the leftmost visible bar. `bandMult` is a decimal,
 * the multiplier of the standard deviation bands; 0 hides the bands. `average` draws the
 * mean close of the visible bars. `ohlc` draws the open, high, low and close of the visible
 * range; `ohlcLabels` adds the high and low values and their distance to the close in percent.
 */
export interface CvwapParams {
  bandMult: number;
  average: 'off' | 'on';
  ohlc: 'off' | 'on';
  ohlcLabels: 'off' | 'on';
}

/** What the put-skew line shows, from the implied volatilities at the target tenor. */
export type PutSkewMeasure = 'rr' | 'ratio' | 'premium';

/**
 * Put skew from the option chain (massive.com), at a constant tenor. `tenor` is calendar
 * days; `delta` is the wing delta in percent (25 = the 25-delta put and call). `measure`:
 * 'rr' is put IV minus call IV, 'premium' is put IV minus ATM IV (both in volatility
 * points), and 'ratio' is put IV divided by ATM IV.
 */
export interface PutSkewParams {
  tenor: number;
  delta: number;
  measure: PutSkewMeasure;
}

export interface MacdParams {
  fastPeriod: number;
  slowPeriod: number;
  signalPeriod: number;
}

export type IndicatorParams =
  | MovingAverageParams
  | RsiParams
  | MacdParams
  | VolumeParams
  | VpvrParams
  | LiquidityParams
  | ConfluenceParams
  | FvgParams
  | CvwapParams
  | PutSkewParams;

/**
 * One point of a computed indicator line.
 *
 * `value` is `null` during the warmup window — the leading bars for which the
 * indicator is mathematically undefined. It is NEVER 0 for "no value": a zero
 * draws a real line at zero and misleads the reader. Renderers must either skip
 * null points or use lightweight-charts' whitespace-data behaviour.
 */
export interface IndicatorPoint {
  time: UnixSeconds;
  value: number | null;
}

/** A single named line. MACD yields three of these; Volume two ('volume', 'ma'); SMA/EMA/RSI one; VPVR, Liquidity, Confluence, FVG and Chart VWAP none. */
export interface IndicatorLine {
  /** Stable key within the indicator, e.g. 'macd' | 'signal' | 'histogram' | 'value'. */
  key: string;
  /** Human label for the legend, e.g. "MACD (12,26,9)". */
  label: string;
  points: IndicatorPoint[];
}

export interface IndicatorSeries {
  kind: IndicatorKind;
  placement: IndicatorPlacement;
  params: IndicatorParams;
  lines: IndicatorLine[];
  /**
   * Count of leading bars with no defined value. Callers can assert that
   * `lines[*].points[i].value === null` for all `i < warmup`.
   */
  warmup: number;
}

// ───────────────────────── Transport envelopes ─────────────────────────

/** Machine-readable error codes. The UI switches on these, never on message text. */
export type ApiErrorCode =
  | 'BAD_REQUEST' // caller sent invalid params; do not retry unchanged
  | 'UNKNOWN_SYMBOL' // symbol not found upstream
  | 'NO_DATA' // valid request, genuinely empty result (e.g. pre-IPO range)
  | 'RATE_LIMITED' // upstream 429; `retryAfterSeconds` may be set
  | 'UPSTREAM_ERROR' // upstream 5xx or malformed response
  | 'UPSTREAM_TIMEOUT'
  | 'UNAUTHORIZED' // API key missing, invalid, or lacks the plan tier for this data
  | 'NOT_FOUND' // a workspace entity (layout, watchlist) id that does not exist — never a symbol
  | 'CONFLICT' // a write carried a stale `revision`; refetch and reapply, do not blindly retry
  | 'INTERNAL';

export interface ApiError {
  code: ApiErrorCode;
  /** Safe to show a user. Must never contain the API key or a raw upstream URL. */
  message: string;
  /** Present on RATE_LIMITED when upstream supplied a Retry-After. */
  retryAfterSeconds?: number;
}

/** Every proxy endpoint returns this envelope, including on error. HTTP status still reflects the outcome. */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

// ───────────────────── Request / response shapes ─────────────────────

export interface BarsQuery {
  symbol: string;
  timeframe: Timeframe;
  /** Inclusive range start, Unix SECONDS. */
  from: UnixSeconds;
  /** Inclusive range end, Unix SECONDS. */
  to: UnixSeconds;
  /** Split/dividend adjusted. Defaults to true. */
  adjusted?: boolean;
}

export interface BarsResponse {
  symbol: string;
  timeframe: Timeframe;
  adjusted: boolean;
  /** Ascending by `time`, strictly increasing, no duplicates. Guaranteed by the proxy. */
  bars: Bar[];
  /**
   * True when the proxy stopped before exhausting the requested range because it
   * hit its page cap. The client should treat the oldest bar as a partial edge
   * and request further history from there rather than assuming the range is complete.
   */
  truncated: boolean;
  /** Whether this response was served from the proxy's cache. Diagnostics only. */
  cached: boolean;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

/** Indicator endpoint: ORACLE / DEBUG ONLY. See docs/CONTRACT.md. */
export interface IndicatorQuery {
  symbol: string;
  timeframe: Timeframe;
  kind: IndicatorKind;
  params: IndicatorParams;
  from: UnixSeconds;
  to: UnixSeconds;
}

// ───────────────────────── Client-side config ─────────────────────────

/** A user-configured indicator instance on the chart. Persisted to localStorage. */
export interface IndicatorConfig {
  /** Stable client-generated id; distinguishes two SMAs with different periods. */
  id: string;
  kind: IndicatorKind;
  params: IndicatorParams;
  /** CSS color for the primary line. */
  color: string;
  visible: boolean;
}

export type ChartType = 'candlestick' | 'line' | 'bar';

// ═══════════════════════════════════════════════════════════════════════════════
// PHASE 5 — capabilities, batch quotes, workspace (layouts + watchlists), fundamentals
// Frozen for Phase 5. Orchestrator-owned: report problems, never edit.
// ═══════════════════════════════════════════════════════════════════════════════

/** `GET /api/capabilities` — what the active providers can actually serve. */
export interface Capabilities {
  /** Subset of TIMEFRAMES the market-data provider serves. The UI disables the rest. */
  timeframes: Timeframe[];
  /** Market data is delayed. Truthful, but not badged in the UI (see `Snapshot.delayed`). */
  delayed: boolean;
  /** Active market-data provider name, for diagnostics. Never contains any part of a key. */
  provider: string;
  /** Whether the fundamentals endpoints are served at all. When false, the UI hides the panel. */
  fundamentals: boolean;
  /** Whether the AI endpoints are served (a DeepSeek key is configured). When false, the UI hides every AI item. */
  ai: boolean;
  /** Whether the social scan is served (DeepSeek, and an X or Reddit key). When false, the UI hides it. */
  social: boolean;
}

// ───────────────────────────── Batch quotes ─────────────────────────────

/** Hard cap on symbols per `/api/quotes` request, and per watchlist. */
export const MAX_QUOTE_SYMBOLS = 50;

/**
 * `GET /api/quotes?symbols=AAPL,MSFT,...` — the watchlist's data source.
 *
 * PARTIAL SUCCESS IS NORMAL. One delisted or mistyped ticker must not blank the whole
 * watchlist, so an unknown symbol lands in `missing` and the request still succeeds.
 * Only a failure of the request as a whole (bad params, provider down, rate limited
 * on every symbol) is an `ok: false` envelope.
 */
export interface QuotesResponse {
  /** One per resolvable requested symbol, in request order, canonical symbol casing. */
  quotes: Snapshot[];
  /** Requested symbols that could not be resolved, exactly as the caller spelled them. */
  missing: string[];
  /** Symbols that resolved but whose quote fetch failed transiently; retry later. */
  failed: string[];
}

// ─────────────────────── Workspace: layouts and watchlists ───────────────────────

/** Opaque server-generated id. Clients never mint ids. */
export type EntityId = string;

/**
 * A named chart, as TradingView calls a saved "layout". The chart's ENTIRE visible
 * configuration lives here, including its indicators.
 *
 * Indicators belong to the layout, not to the symbol. Switching the symbol inside a
 * layout keeps its indicators; switching layouts swaps them. That is the TradingView
 * model, and it replaces the Phase 3 per-symbol localStorage persistence, which must
 * be migrated into the default layout on first load and then retired.
 */
export interface ChartLayout {
  id: EntityId;
  /** 1–64 chars after trimming. Unique among layouts, compared case-insensitively. */
  name: string;
  symbol: string;
  timeframe: Timeframe;
  chartType: ChartType;
  indicators: IndicatorConfig[];
  /**
   * Monotonic per entity, starting at 1. Every successful write increments it. A write
   * must carry the revision it was based on; a stale one gets CONFLICT (409). This is
   * what stops two open tabs from silently overwriting each other's edits.
   */
  revision: number;
  createdAt: UnixSeconds;
  updatedAt: UnixSeconds;
}

export interface Watchlist {
  id: EntityId;
  /** 1–64 chars after trimming. Unique among watchlists, compared case-insensitively. */
  name: string;
  /** Canonical symbols, no duplicates, user-chosen order, at most MAX_QUOTE_SYMBOLS. */
  symbols: string[];
  revision: number;
  createdAt: UnixSeconds;
  updatedAt: UnixSeconds;
}

export const MAX_LAYOUTS = 50;
export const MAX_WATCHLISTS = 50;
export const MAX_NAME_LENGTH = 64;

/** `GET /api/workspace` — everything the client needs on load, in one request. */
export interface Workspace {
  /** Never empty: the server guarantees at least one layout exists. */
  layouts: ChartLayout[];
  /** May be empty. */
  watchlists: Watchlist[];
  /** Always the id of an existing layout. */
  activeLayoutId: EntityId;
  /** The id of an existing watchlist, or null when there are none. */
  activeWatchlistId: EntityId | null;
}

/** Body of `POST /api/layouts`. Omitted fields take the server's defaults. */
export interface CreateLayoutBody {
  name: string;
  symbol?: string;
  timeframe?: Timeframe;
  chartType?: ChartType;
  indicators?: IndicatorConfig[];
}

/** Body of `PUT /api/layouts/:id`. Partial update; `revision` is required. */
export interface UpdateLayoutBody {
  revision: number;
  name?: string;
  symbol?: string;
  timeframe?: Timeframe;
  chartType?: ChartType;
  indicators?: IndicatorConfig[];
}

export interface CreateWatchlistBody {
  name: string;
  symbols?: string[];
}

export interface UpdateWatchlistBody {
  revision: number;
  name?: string;
  symbols?: string[];
}

/** Body of `PUT /api/workspace/active`. */
export interface SetActiveBody {
  activeLayoutId?: EntityId;
  activeWatchlistId?: EntityId | null;
}

// ───────────────────────────── Fundamentals ─────────────────────────────

export type StatementKind = 'income' | 'balance' | 'cashflow';
export type StatementPeriod = 'annual' | 'quarter';

/**
 * Company identity and description. Every field the provider may omit is nullable;
 * an omitted field is `null`, never `""`, never `0`, never a guess.
 */
export interface CompanyProfile {
  symbol: string;
  name: string;
  exchange: string | null;
  sector: string | null;
  industry: string | null;
  country: string | null;
  website: string | null;
  description: string | null;
  ceo: string | null;
  employees: number | null;
  ipoDate: string | null; // 'YYYY-MM-DD'
  /** Currency the listing TRADES in — not necessarily the currency it REPORTS in. */
  currency: string;
  marketCap: number | null;
}

/**
 * A curated set of trailing-twelve-month metrics. Curated deliberately: FMP returns
 * 100+ TTM fields and dumping them all is unreadable. Ratios are FRACTIONS, never
 * pre-multiplied — 0.4512 means 45.12%. Every field is nullable: a bank has no gross
 * margin, a company with losses has no meaningful P/E, and a missing value must render
 * as "—", never as 0.
 */
export interface KeyMetricsTTM {
  // Valuation
  peRatio: number | null;
  priceToSales: number | null;
  priceToBook: number | null;
  evToEbitda: number | null;
  pegRatio: number | null;
  // Profitability (fractions)
  grossMargin: number | null;
  operatingMargin: number | null;
  netMargin: number | null;
  returnOnEquity: number | null;
  returnOnAssets: number | null;
  returnOnInvestedCapital: number | null;
  // Financial health
  debtToEquity: number | null;
  currentRatio: number | null;
  interestCoverage: number | null;
  // Per share, in the REPORTING currency
  epsDiluted: number | null;
  revenuePerShare: number | null;
  freeCashFlowPerShare: number | null;
  bookValuePerShare: number | null;
  // Dividend (fractions)
  dividendYield: number | null;
  payoutRatio: number | null;
}

export interface FinancialScores {
  /** 0–9. */
  piotroskiScore: number | null;
  altmanZScore: number | null;
}

export interface AnalystConsensus {
  targetHigh: number | null;
  targetLow: number | null;
  targetConsensus: number | null;
  targetMedian: number | null;
  strongBuy: number | null;
  buy: number | null;
  hold: number | null;
  sell: number | null;
  strongSell: number | null;
  /** Provider's summary label, e.g. "Buy". Null when absent. */
  consensus: string | null;
}

/** `GET /api/fundamentals/overview?symbol=` — the panel's headline, in one request. */
export interface FundamentalsOverview {
  profile: CompanyProfile;
  metrics: KeyMetricsTTM;
  scores: FinancialScores;
  analyst: AnalystConsensus;
  /** The currency the financial statements and per-share metrics are REPORTED in. */
  reportedCurrency: string;
  /** When the provider's data was fetched, for a "data as of" label. */
  asOf: UnixSeconds;
  /**
   * Sections the provider could not serve for this symbol (plan tier, no coverage).
   * Their fields are all null. The UI shows "not available" for these sections,
   * instead of a block of dashes that looks like a loading failure.
   * The overview succeeds when at least the profile is available.
   */
  unavailable: ('metrics' | 'scores' | 'analyst')[];
  /**
   * True when the issuer's "cost of revenue" is mostly interest expense: banks,
   * broker-dealers and card lenders. Its gross margin is then a lending spread, not a
   * gross margin, and the UI shows "NM" for it. Operating and net margin stay meaningful.
   * The provider decides from the income statement, not from the sector: FMP puts Visa
   * (interest 7% of cost of revenue) in the same industry as Capital One (43%).
   */
  grossMarginNotMeaningful: boolean;
}

/**
 * One reporting period of one statement. `lines` is a curated, ordered map of
 * line-item key → value in `reportedCurrency`, null when the line is absent for this
 * company (a bank has no "cost of revenue").
 */
export interface StatementRow {
  /** The issuer's fiscal year, e.g. 2026. NOT the calendar year — MSFT's FY2026 ends June 2026. */
  fiscalYear: number;
  /** 'FY' for annual rows; 'Q1'..'Q4' for quarterly rows. */
  fiscalPeriod: 'FY' | 'Q1' | 'Q2' | 'Q3' | 'Q4';
  /** Period end date, 'YYYY-MM-DD'. */
  periodEnd: string;
  /** Filing date, 'YYYY-MM-DD', or null when unknown. */
  filingDate: string | null;
  reportedCurrency: string;
  lines: Record<string, number | null>;
}

/** `GET /api/fundamentals/statements?symbol=&statement=&period=` */
export interface StatementsResponse {
  symbol: string;
  statement: StatementKind;
  period: StatementPeriod;
  /** Ordered list of line-item keys with display labels, in presentation order. */
  lineItems: { key: string; label: string }[];
  /** NEWEST period first. */
  rows: StatementRow[];
}

/** One earnings report. Estimates are null when the provider had none. */
export interface EarningsEvent {
  date: string; // 'YYYY-MM-DD'
  epsActual: number | null;
  epsEstimate: number | null;
  revenueActual: number | null;
  revenueEstimate: number | null;
}

/** Events per earnings response when the request has no `limit`. */
export const DEFAULT_EARNINGS_LIMIT = 40;
/** Largest `limit` the earnings endpoint accepts. */
export const MAX_EARNINGS_LIMIT = 400;

/**
 * `GET /api/fundamentals/earnings?symbol=&limit=` — NEWEST first; upcoming reports have null
 * actuals. At most `limit` events (default DEFAULT_EARNINGS_LIMIT). Fewer events than `limit`
 * means the provider has no more; exactly `limit` means there can be more ("Show more").
 */
export interface EarningsResponse {
  symbol: string;
  events: EarningsEvent[];
}

/**
 * One cash dividend. `exDate` is the ex-dividend date: a buyer on or after it does not get
 * this dividend. Every field the provider may omit is nullable.
 */
export interface DividendEvent {
  exDate: string; // 'YYYY-MM-DD'
  /** Cash per share as declared, in the listing currency. Not adjusted for later splits. */
  amount: number | null;
  /** `amount` adjusted for the splits after `exDate`, so it compares with today's share. */
  adjustedAmount: number | null;
  paymentDate: string | null; // 'YYYY-MM-DD'
  /** The provider's label, for example "Quarterly", "Annual" or "Special". */
  frequency: string | null;
}

/**
 * `GET /api/fundamentals/dividends?symbol=` — every dividend the provider knows, NEWEST
 * first, announced future ex-dates included. An empty list is valid: many companies pay none.
 */
export interface DividendsResponse {
  symbol: string;
  events: DividendEvent[];
}

/** Calendar months of news the news endpoint covers, ending today (New York date). */
export const NEWS_WINDOW_MONTHS = 2;
/** Most articles in one news response. A busier window drops its OLDEST articles. */
export const MAX_NEWS_ARTICLES = 2000;

/** One news article about a symbol. Every field the provider may omit is nullable. */
export interface NewsArticle {
  publishedAt: UnixSeconds;
  title: string;
  /** A short excerpt from the provider, not the full article. */
  summary: string | null;
  /** For example "Reuters". */
  publisher: string | null;
  /** The host name of the source, for example "reuters.com". */
  site: string | null;
  /** The article link. Only an http or https URL; null when the provider has none. */
  url: string | null;
}

/**
 * `GET /api/fundamentals/news?symbol=` — the articles published from `from` to `to`
 * (New York dates, 'YYYY-MM-DD', both included), NEWEST first, no duplicates.
 * An empty list means the provider has no news for the symbol in the window.
 */
export interface NewsResponse {
  symbol: string;
  from: string;
  to: string;
  articles: NewsArticle[];
  /** True when the window can hold more than MAX_NEWS_ARTICLES articles; the oldest are left out. */
  truncated: boolean;
}

// ═══════════════════════════════════════════════════════════════════════════════
// ALERTS — price and indicator alerts (docs/ALERTS_PLAN.md)
// ═══════════════════════════════════════════════════════════════════════════════

/** Most events the log keeps; the oldest go first (D12). */
export const MAX_ALERT_EVENTS = 1000;
export const MAX_ALERT_MESSAGE_LENGTH = 200;
/** No symbol is checked more often than this (D2). */
export const ALERT_MIN_CHECK_SECONDS = 30;
/** The checker tells the user this many times at most that its call budget ran out. */
export const ALERT_BUDGET_WARNINGS = 3;

/** `cross` is either direction. */
export type AlertDirection = 'cross' | 'up' | 'down';
/** `once` fires one time; `every` fires on each new crossing until it expires (D5). */
export type AlertFrequency = 'once' | 'every';

/** Expiry choices: 1–3 weeks (w), months (M) or years (y) (D9). */
export const ALERT_EXPIRY_CHOICES = ['1w', '2w', '3w', '1M', '2M', '3M', '1y', '2y', '3y'] as const;
export type AlertExpiry = (typeof ALERT_EXPIRY_CHOICES)[number];
export const DEFAULT_ALERT_EXPIRY: AlertExpiry = '1M';

/** Indicators that can have alerts (D4). */
export const ALERT_INDICATOR_KINDS = ['sma', 'ema', 'rsi', 'macd'] as const;
export type AlertIndicatorKind = (typeof ALERT_INDICATOR_KINDS)[number];

/** What an indicator line is compared with. */
export type AlertTarget =
  | { type: 'value'; value: number }
  /** The close of the same bar. */
  | { type: 'close' }
  /** Another line of the same indicator, e.g. MACD against its signal line. */
  | { type: 'line'; line: string };

export type AlertCondition =
  | {
      type: 'price';
      direction: AlertDirection;
      level: number;
    }
  | {
      type: 'indicator';
      /** The bars the indicator is computed on. Checked at each bar close, on closed bars only. */
      timeframe: Timeframe;
      /** A COPY of the indicator: later edits of the layout do not change the alert. */
      indicator: { kind: AlertIndicatorKind; params: IndicatorParams };
      /** A line key of the indicator (LINE_KEYS), e.g. 'value', 'macd', 'signal'. */
      line: string;
      direction: AlertDirection;
      target: AlertTarget;
    }
  | {
      /**
       * A Confluence indicator with its latch on (docs/ALERTS_PLAN.md, section 11). It fires on
       * the latched event of the chart: a closed bar past `lock.top`, up in mode 'turn' and down
       * in mode 'breakdown', with the volume check (and the close-quality check in 'breakdown').
       * After an event, a close back on the near side of `lock.top` arms it again.
       */
      type: 'confluence';
      timeframe: Timeframe;
      /** A COPY of the params with `latch` 'on' and the latch date: later edits do not change the alert. */
      params: ConfluenceParams;
      /**
       * The primary cluster the latch locked, as the chart showed it when the alert was made.
       * Frozen: more history or a moved latch handle does not change it. `time` is the open
       * time of the bar where the lock formed (the first latched bar with a primary cluster).
       */
      lock: { bottom: number; top: number; count: number; time: UnixSeconds };
    };

/**
 * `active`: checked. `paused`: kept, not checked. `triggered`: a `once` alert that fired.
 * `expired`: its expiry time passed. Only `active` and `paused` can be set by the user;
 * setting `active` on a triggered or expired alert enables it again.
 */
export type AlertStatus = 'active' | 'paused' | 'triggered' | 'expired';

/** Owned by the server's checker. It never changes the alert's `revision`. */
export interface AlertCheckState {
  /**
   * The side of the last observation against the target; null before the first check.
   * Confluence alerts: the side of `lock.top` the alert counts the price on. It moves to the far
   * side only with an event, and back to the near side with a close there (the re-arm).
   */
  lastSide: 'above' | 'below' | null;
  lastCheckedAt: UnixSeconds | null;
  /**
   * Price alerts: the day high and low of the quote at the last check. A higher day high
   * (or a lower day low) shows a move between two checks (plan section 4.2).
   */
  lastDayHigh: number | null;
  lastDayLow: number | null;
  /** Indicator and confluence alerts: the last CLOSED bar that was checked. */
  lastBarTime: UnixSeconds | null;
  firedCount: number;
  lastFiredAt: UnixSeconds | null;
}

export interface Alert {
  id: EntityId;
  /** Canonical symbol. */
  symbol: string;
  condition: AlertCondition;
  frequency: AlertFrequency;
  /** The choice the user made; `expiresAt` was computed from it when it was set. */
  expiry: AlertExpiry;
  expiresAt: UnixSeconds;
  /** 0–MAX_ALERT_MESSAGE_LENGTH characters. Empty means the app writes the default text. */
  message: string;
  status: AlertStatus;
  /** User edits only. A stale revision gets CONFLICT. */
  revision: number;
  createdAt: UnixSeconds;
  updatedAt: UnixSeconds;
  state: AlertCheckState;
  /** Set only by `POST /api/ai/alerts`: the analysis and the plan level behind the alert. */
  origin?: AlertOrigin;
}

/** Where an AI alert came from (docs/AI_HELPER_PLAN.md, step D). The explanation (step E) reads it. */
export interface AlertOrigin {
  kind: 'ai';
  analysisId: EntityId;
  /** For example "short retest". */
  plan: string;
  role: 'entry' | 'invalidation' | 'target';
}

/** `POST /api/alerts`. Omitted fields take the defaults: `once`, `1M`, ''. The client cannot set `origin`. */
export interface CreateAlertBody {
  symbol: string;
  condition: AlertCondition;
  frequency?: AlertFrequency;
  expiry?: AlertExpiry;
  message?: string;
}

/** `PUT /api/alerts/:id`. A new `expiry` counts from now. */
export interface UpdateAlertBody {
  revision: number;
  condition?: AlertCondition;
  frequency?: AlertFrequency;
  expiry?: AlertExpiry;
  message?: string;
  status?: 'active' | 'paused';
}

/** `GET /api/alerts`. */
export interface AlertsResponse {
  alerts: Alert[];
  /** The expected time between two checks of one symbol, for "Checked every 7 min". */
  checkIntervalSeconds: number;
}

/** One time an alert fired. It keeps a copy of the condition, so it reads well after the alert is deleted. */
export interface AlertEvent {
  id: EntityId;
  alertId: EntityId;
  symbol: string;
  condition: AlertCondition;
  message: string;
  firedAt: UnixSeconds;
  /** The direction of the crossing that fired. */
  crossed: 'up' | 'down';
  /** The price (price alert), the indicator value (indicator alert) or the close (confluence alert) that crossed. */
  value: number;
  /** The level or the target value at that moment. */
  target: number;
  /** The quote behind it was delayed. */
  delayed: boolean;
  /**
   * Indicator and confluence alerts only: the open time of the closed bar that crossed. After a long gap
   * one check can fire on older bars; `firedAt` is still the time of the check.
   */
  barTime?: UnixSeconds;
  /** The user saw it: dismissed the popup, clicked it, or marked all as checked. */
  checked: boolean;
  /** A copy of the alert's origin, for an AI alert. */
  origin?: AlertOrigin;
}

/** `GET /api/alerts/events?since=`. Newest first. */
export interface AlertEventsResponse {
  events: AlertEvent[];
  /** The number of unchecked events in the whole log, for the bell. */
  unchecked: number;
}

/** `PUT /api/alerts/events/checked`. */
export type SetCheckedBody = { ids: EntityId[] } | { all: true };

/** `GET /api/alerts/stream` (text/event-stream). The SSE event name is the `type`. */
export type AlertStreamMessage =
  | { type: 'fired'; event: AlertEvent; alert: Alert }
  /**
   * The checked state or the log changed. `checkedIds` names the events marked as checked
   * ('all' for all); `deletedId` names a deleted event. Without either, load the events again.
   */
  | { type: 'checked'; unchecked: number; checkedIds?: EntityId[] | 'all'; deletedId?: EntityId }
  /** Alerts were created, edited, deleted, or changed status: load the list again. */
  | { type: 'alerts' }
  /**
   * The checker used all of its upstream calls for this minute while checks were due, so
   * some alerts are checked late. Sent at most ALERT_BUDGET_WARNINGS times per server run.
   */
  | { type: 'budget'; budgetPerMinute: number; waitingSymbols: number };

// ───────────────────────────── AI helper ─────────────────────────────
// docs/AI_HELPER_PLAN.md. The server calculates every number (the facts); the model writes text.

export const MAX_AI_QUESTION_LENGTH = 500;

/** Earlier turns that a follow-up question sends: the newest `MAX_AI_HISTORY_TURNS` of them. */
export const MAX_AI_HISTORY_TURNS = 6;
/** The longest earlier answer that a follow-up question can send. The client cuts a longer one. */
export const MAX_AI_ANSWER_LENGTH = 20_000;

/** `brief`: the verdict, the best plan, and the invalidation. `full`: the whole report. */
export type AiDetail = 'brief' | 'full';

/** One earlier turn of the conversation: the question and the answer text. */
export interface AiTurn {
  question: string;
  answer: string;
}

/** `POST /api/ai/analyze` body. */
export interface AiAnalyzeRequest {
  symbol: string;
  question: string;
  /** Default `full`. */
  detail?: AiDetail;
  /**
   * The earlier turns about the same symbol, oldest first. The server builds new facts for
   * each request. When the question has no direction, the server uses the direction of the
   * earlier questions.
   */
  history?: AiTurn[];
}

/** A level that the chart draws for an analysis. Made from the facts, never from the model text. */
export interface AiMarkLine {
  price: number;
  label: string;
  role: 'supply' | 'demand' | 'trigger' | 'target' | 'stop';
}

export interface AiMarkZone {
  top: number;
  bottom: number;
  label: string;
  role: 'supply' | 'demand';
}

export interface AiMarks {
  lines: AiMarkLine[];
  zones: AiMarkZone[];
}

/** Numbers in the answer that are not in the facts. The UI marks them. */
export interface AiNumberCheck {
  /** How many numbers the check looked at. */
  checked: number;
  /** The numbers as the answer wrote them, in order, without duplicates. */
  unknown: string[];
}

/**
 * One event of the `POST /api/ai/analyze` stream (`text/event-stream`, one JSON object in
 * each `data:` line). The order is `facts`, then zero or more `delta`, then `done` or `error`.
 * A failure before the stream starts is a normal JSON envelope with its HTTP status.
 */
export type AiAnalyzeEvent =
  | { type: 'facts'; symbol: string; facts: Record<string, unknown>; marks: AiMarks; analysisId?: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string; check: AiNumberCheck }
  | { type: 'error'; error: ApiError };

/**
 * `POST /api/ai/explain` body: the event of a fired AI alert. The reply is the same stream as
 * `POST /api/ai/analyze` (`AiAnalyzeEvent`), with the `alert-explain` skill.
 */
export interface AiExplainRequest {
  eventId: EntityId;
}

/** `POST /api/ai/alerts` body. */
export interface AiAlertsRequest {
  symbol: string;
}

/** A plan level that did not become an alert, and why. */
export interface AiRejectedAlert {
  plan: string;
  role: AlertOrigin['role'];
  level: number;
  /** A constant message, safe to show. */
  reason: string;
}

/** `POST /api/ai/alerts` — the alerts that the server added, and the plan levels it rejected. */
export interface AiAlertsResponse {
  analysisId: EntityId;
  symbol: string;
  added: Alert[];
  rejected: AiRejectedAlert[];
  /** The facts said the prices are generated. */
  synthetic: boolean;
}

// ───────────────────────────── Options: put skew ─────────────────────────────

/** Bounds of `PutSkewParams`, shared by the client editor and the server route. */
export const PUT_SKEW_TENOR_MIN = 7;
export const PUT_SKEW_TENOR_MAX = 180;
export const PUT_SKEW_DELTA_MIN = 5;
export const PUT_SKEW_DELTA_MAX = 45;
/** The server computes at most this many calendar days back from today. */
export const PUT_SKEW_MAX_DAYS = 730;

/**
 * Implied volatilities of one trading day at the constant tenor, as decimals (0.2 = 20%).
 * A field is null when the chain had too few traded contracts that day to give it.
 */
export interface PutSkewPoint {
  /** The trading day, YYYY-MM-DD in America/New_York. The values are from its daily closes. */
  date: string;
  /** IV at the put wing delta (for example the 25-delta put). */
  put: number | null;
  /** IV at the call wing delta. */
  call: number | null;
  /** IV at the 50-delta (at the money). */
  atm: number | null;
}

/** `GET /api/options/put-skew` */
export interface PutSkewResponse {
  symbol: string;
  tenor: number;
  delta: number;
  /** The first and last day the server looked at (the range can be cut to PUT_SKEW_MAX_DAYS). */
  from: string;
  to: string;
  /** Ascending by date; only days with a value. */
  points: PutSkewPoint[];
}

// ───────────────────────────── Social scan ─────────────────────────────
// docs/SOCIAL_SCAN_PLAN.md. The server finds and filters the posts; the model sorts them into
// catalysts and risks. Every link comes from the server's own list, never from the model.

/** A scan is fresh for this long. A fresh scan is served from the cache and costs nothing. */
export const SOCIAL_SCAN_TTL_SECONDS = 6 * 3600;

/**
 * `x` and `reddit` are social posts. `news` (FMP news articles) and `analyst` (FMP upgrades,
 * downgrades and initiations) are reported items, not crowd opinion. The panel labels them apart.
 */
export type SocialSource = 'x' | 'reddit' | 'news' | 'analyst';

/** One item that supports a note. */
export interface SocialLink {
  source: SocialSource;
  /** An https link. Null for an analyst rating: the provider gives no link for it. */
  url: string | null;
  /** `@user` on X, `r/sub` on Reddit, `News: <publisher>` and `Rating: <firm>`. */
  label: string;
  /** YYYY-MM-DD, the date of the item. */
  date: string;
}

export interface SocialNote {
  kind: 'catalyst' | 'risk';
  /** YYYY-MM-DD, the date of the event or of the newest supporting post. */
  date: string;
  /** One short line, at most 20 words. A claim from posts, not a checked fact. */
  claim: string;
  /** 1–3 posts, from the server's list. */
  links: SocialLink[];
}

/**
 * What one source gave. `off`: no key. `failed`: the request failed (the scan goes on). The
 * server counts these; the model does not.
 */
export interface SocialSourceInfo {
  status: 'ok' | 'off' | 'failed';
  /** Posts that the API returned. */
  fetched: number;
  /** Real posts after the filters, sent to the model. */
  kept: number;
  /** Posts that do not name the ticker or the company. */
  offTopic: number;
  /** Bot and promo posts that the filters removed: crypto spam, cashtag baskets, template copies. */
  spam: number;
  /** Posts that looked like instructions to a model, removed before the model (the injection buffer). */
  injection: number;
  /** The search window in days. */
  days: number;
  /** X: distinct authors of the kept posts. */
  accounts?: number;
  /** Reddit: the subreddits of the kept posts, most posts first, at most 5. */
  subreddits?: { name: string; posts: number }[];
}

export interface SocialScan {
  symbol: string;
  /** The company name that the queries used, or null (ticker only). */
  company: string | null;
  scannedAt: UnixSeconds;
  sources: Record<SocialSource, SocialSourceInfo>;
  /** One short comment on the sources: what the real posts are about, and the noise. */
  signalQuality: string;
  /** The one point that matters most, or null. */
  strongest: string | null;
  /** One line each. Null when the posts give no case. */
  bottomLine: { bull: string | null; bear: string | null };
  /** Newest first. */
  notes: SocialNote[];
  /** Notes that the server dropped: no known post, or a claim that is not plain text. */
  dropped: number;
  /** New search lessons that this scan saved (docs/SOCIAL_SCAN_PLAN.md, section 11). */
  lessonsAdded?: number;
}

/** `POST /api/social/scan` body. */
export interface SocialScanRequest {
  symbol: string;
  /** Scan again even when the cached scan is fresh. Default false. */
  refresh?: boolean;
}

/** `POST /api/social/scan`. */
export interface SocialScanResponse {
  scan: SocialScan;
  /** True when the scan came from the cache. */
  cached: boolean;
}

/**
 * A search lesson for one ticker (docs/SOCIAL_SCAN_PLAN.md, section 11). `hermes` lessons come
 * from the user's Hermes skills and are in git. `learned` lessons come from the model after a
 * search, are checked by the server, expire after 90 days, and can be deleted.
 */
export interface SocialLesson {
  id: string;
  text: string;
  /** Extra search queries (at most 2). Each names the ticker or the company. */
  queries: string[];
  source: 'hermes' | 'learned';
  /** Unix seconds. 0 for a `hermes` lesson. */
  createdAt: UnixSeconds;
}

/** `GET /api/social/lessons?symbol=` */
export interface SocialLessonsResponse {
  symbol: string;
  lessons: SocialLesson[];
}

// ───────────────────────────── AI learning ─────────────────────────────
// docs/AI_LEARNING_PLAN.md: feedback, the outcome check of the plans, and learned skill rules
// that the user approves. Everything is local data in the gitignored data folder.

/** The skills that the review can change. */
export type ReviewableSkill = 'trade-check' | 'social-scan';
export const REVIEWABLE_SKILLS: readonly ReviewableSkill[] = ['trade-check', 'social-scan'];

export const MAX_FEEDBACK_COMMENT = 500;

/**
 * `POST /api/ai/feedback`. `targetId` is the `analysisId` of an analysis, or
 * `<SYMBOL>@<scannedAt>` for a social search. A second rating of one target replaces the first.
 */
export interface AiFeedbackRequest {
  kind: 'analysis' | 'social';
  targetId: string;
  symbol: string;
  rating: 'up' | 'down';
  comment?: string;
  /** The question of an analysis: the user's own words, for the review. */
  question?: string;
}

/** The result of one featured plan, checked on the daily bars after the analysis. */
export type AiOutcomeStatus = 'open' | 'not-entered' | 't1' | 'stop' | 'timeout';

export interface AiOutcome {
  analysisId: string;
  symbol: string;
  createdAt: UnixSeconds;
  side: 'long' | 'short';
  /** `market`, `retest`, or `continuation`. */
  plan: string;
  entryType: 'market' | 'limit' | 'stop';
  entry: number;
  stop: number;
  t1: number;
  /** R:R to T1. */
  rrT1: number;
  status: AiOutcomeStatus;
  /** YYYY-MM-DD of the bar that decided the status, or null. */
  resolvedOn: string | null;
}

export interface AiOutcomeSummary {
  total: number;
  t1: number;
  stop: number;
  notEntered: number;
  timeout: number;
  open: number;
  /** t1 / (t1 + stop), or null with no resolved plan. */
  hitRate: number | null;
  /** Mean R of the resolved plans (T1 = +rrT1, stop = −1), or null. */
  avgR: number | null;
}

/** `GET /api/ai/outcomes` */
export interface AiOutcomesResponse {
  summary: AiOutcomeSummary;
  /** Newest first, at most 20. */
  recent: AiOutcome[];
}

export interface LearnedVersionInfo {
  version: number;
  createdAt: UnixSeconds;
  /** The version of the base skill (in git) that the review saw. */
  baseVersion: string;
  summary: string;
  rules: string[];
}

export interface SkillProposal {
  createdAt: UnixSeconds;
  baseVersion: string;
  /** What the review found, in a few sentences. */
  summary: string;
  /** The complete new list of learned rules. */
  rules: string[];
  /** `manual` from the Review button, `auto` from the weekly check. */
  trigger: 'manual' | 'auto';
}

export interface SkillLearningState {
  name: ReviewableSkill;
  /** The version of the base skill in git now. */
  baseVersion: string;
  /** The active learned version, or 0 for the base skill only. */
  active: number;
  /** The rules of the active version (empty for 0). */
  rules: string[];
  proposal: SkillProposal | null;
  /** Oldest first. */
  versions: LearnedVersionInfo[];
  /** Feedback items for this skill since the last review. */
  newFeedback: number;
  lastReviewAt: UnixSeconds | null;
}

/** `GET /api/ai/skills` */
export interface AiSkillsResponse {
  skills: SkillLearningState[];
  /** The weekly review interval in days, 0 when off. */
  reviewDays: number;
}
