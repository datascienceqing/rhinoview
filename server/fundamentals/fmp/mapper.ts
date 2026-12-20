/**
 * Pure mapping from parsed FMP rows to the contract's fundamentals types. No I/O, no
 * clock, no cache: the provider fetches, this module maps. It is exported on its own so
 * the recorded fixtures can be pushed through it (see `fixtureSource.ts`).
 *
 * Rules that live here, each tested against the recorded responses:
 *   - A value FMP supplies is copied unchanged, even if it is not meaningful (JPM gross
 *     margin 0.626, RIVN P/E -5.54). A value FMP omits is `null`. Never 0, never a guess.
 *   - Ratios are already fractions in the TTM endpoints, so nothing is divided by 100.
 *   - Fiscal year and period come from the row. The calendar date is never consulted.
 *   - Rows are sorted newest first and cut to the contract's 10 years / 8 quarters.
 *   - Nothing is derived: no quarterly ratios, no P/E from price and EPS (invariant 4, 8).
 */
import type {
  AnalystConsensus,
  CompanyProfile,
  DividendEvent,
  DividendsResponse,
  EarningsEvent,
  EarningsResponse,
  FinancialScores,
  FundamentalsOverview,
  KeyMetricsTTM,
  NewsArticle,
  StatementKind,
  StatementPeriod,
  StatementRow,
  StatementsResponse,
} from '@shared/types';
import { dateTimeToNySeconds } from '../../market/fmp/time';
import { LINE_ITEMS, MAX_STATEMENT_ROWS, lineItemsFor } from '../lineItems';
import { safeHttpUrl } from '../news';
import type {
  FmpDividendRow,
  FmpEarningsRow,
  FmpGrades,
  FmpKeyMetricsTtm,
  FmpNewsRow,
  FmpPriceTarget,
  FmpProfileRow,
  FmpRatiosTtm,
  FmpScores,
  FmpStatementRow,
} from './schemas';

export function mapProfile(row: FmpProfileRow): CompanyProfile {
  return {
    symbol: row.symbol.toUpperCase(),
    name: row.companyName,
    exchange: row.exchange,
    sector: row.sector,
    industry: row.industry,
    country: row.country,
    website: row.website,
    description: row.description,
    ceo: row.ceo,
    employees: row.fullTimeEmployees,
    ipoDate: row.ipoDate,
    currency: row.currency,
    marketCap: row.marketCap,
  };
}

/**
 * Either source may be absent (plan tier). A missing source nulls only its own fields;
 * the caller reports `metrics` as unavailable when BOTH are absent.
 *
 * `epsDiluted` is FMP's `netIncomePerShareTTM` (ratios-ttm), passed through. It is net income
 * per share over the trailing twelve months, in the reporting currency (TSM: TWD). It is NOT
 * the sum of the four quarterly diluted EPS (AAPL: 8.775 versus 8.73), and FMP has no TTM
 * diluted EPS field.
 */
export function mapMetrics(ratios: FmpRatiosTtm | null, keyMetrics: FmpKeyMetricsTtm | null): KeyMetricsTTM {
  return {
    peRatio: ratios?.priceToEarningsRatioTTM ?? null,
    priceToSales: ratios?.priceToSalesRatioTTM ?? null,
    priceToBook: ratios?.priceToBookRatioTTM ?? null,
    evToEbitda: keyMetrics?.evToEBITDATTM ?? null,
    pegRatio: ratios?.priceToEarningsGrowthRatioTTM ?? null,
    grossMargin: ratios?.grossProfitMarginTTM ?? null,
    operatingMargin: ratios?.operatingProfitMarginTTM ?? null,
    netMargin: ratios?.netProfitMarginTTM ?? null,
    returnOnEquity: keyMetrics?.returnOnEquityTTM ?? null,
    returnOnAssets: keyMetrics?.returnOnAssetsTTM ?? null,
    returnOnInvestedCapital: keyMetrics?.returnOnInvestedCapitalTTM ?? null,
    debtToEquity: ratios?.debtToEquityRatioTTM ?? null,
    currentRatio: ratios?.currentRatioTTM ?? null,
    interestCoverage: ratios?.interestCoverageRatioTTM ?? null,
    epsDiluted: ratios?.netIncomePerShareTTM ?? null,
    revenuePerShare: ratios?.revenuePerShareTTM ?? null,
    freeCashFlowPerShare: ratios?.freeCashFlowPerShareTTM ?? null,
    bookValuePerShare: ratios?.bookValuePerShareTTM ?? null,
    dividendYield: ratios?.dividendYieldTTM ?? null,
    payoutRatio: ratios?.dividendPayoutRatioTTM ?? null,
  };
}

/** Interest expense at or above this share of the cost of revenue makes gross margin a lending spread. */
export const INTEREST_COST_SHARE_THRESHOLD = 0.25;

/**
 * Whether FMP's gross margin for this issuer is really a lending spread. FMP books a
 * lender's interest expense as "cost of revenue" (JPM: 87% of it), so revenue minus that
 * cost is net interest income, not gross profit. Measured gap: lenders 0.43 and up,
 * everyone else 0.09 and down. A missing or zero cost of revenue is not evidence (MA has
 * none and a real 100% gross margin from FMP), so it answers false.
 */
export function grossMarginIsInterestSpread(row: FmpStatementRow | null): boolean {
  if (!row) return false;
  const cost = row['costOfRevenue'];
  const interest = row['interestExpense'];
  if (typeof cost !== 'number' || typeof interest !== 'number') return false;
  if (!Number.isFinite(cost) || !Number.isFinite(interest) || cost <= 0) return false;
  return Math.abs(interest) / cost >= INTEREST_COST_SHARE_THRESHOLD;
}

export function mapScores(row: FmpScores | null): FinancialScores {
  return { piotroskiScore: row?.piotroskiScore ?? null, altmanZScore: row?.altmanZScore ?? null };
}

export function mapAnalyst(target: FmpPriceTarget | null, grades: FmpGrades | null): AnalystConsensus {
  return {
    targetHigh: target?.targetHigh ?? null,
    targetLow: target?.targetLow ?? null,
    targetConsensus: target?.targetConsensus ?? null,
    targetMedian: target?.targetMedian ?? null,
    strongBuy: grades?.strongBuy ?? null,
    buy: grades?.buy ?? null,
    hold: grades?.hold ?? null,
    sell: grades?.sell ?? null,
    strongSell: grades?.strongSell ?? null,
    consensus: grades?.consensus ?? null,
  };
}

/** The first row of each section, or `null` when the section is not served (402 or empty array). */
export interface FmpOverviewParts {
  profile: FmpProfileRow;
  ratios: FmpRatiosTtm | null;
  keyMetrics: FmpKeyMetricsTtm | null;
  scores: FmpScores | null;
  priceTarget: FmpPriceTarget | null;
  grades: FmpGrades | null;
  /** The currency the issuer REPORTS in; the provider resolves it (see `FmpProvider`). */
  reportedCurrency: string;
  /** From `grossMarginIsInterestSpread` on the newest annual income statement. */
  grossMarginNotMeaningful: boolean;
}

export function mapOverview(parts: FmpOverviewParts, asOf: number): FundamentalsOverview {
  const unavailable: FundamentalsOverview['unavailable'] = [];
  if (!parts.ratios && !parts.keyMetrics) unavailable.push('metrics');
  if (!parts.scores) unavailable.push('scores');
  if (!parts.priceTarget && !parts.grades) unavailable.push('analyst');
  return {
    profile: mapProfile(parts.profile),
    metrics: mapMetrics(parts.ratios, parts.keyMetrics),
    scores: mapScores(parts.scores),
    analyst: mapAnalyst(parts.priceTarget, parts.grades),
    reportedCurrency: parts.reportedCurrency,
    asOf,
    unavailable,
    grossMarginNotMeaningful: parts.grossMarginNotMeaningful,
  };
}

function mapStatementRow(row: FmpStatementRow, statement: StatementKind): StatementRow {
  const lines: Record<string, number | null> = {};
  for (const { key } of LINE_ITEMS[statement]) {
    const v = row[key];
    lines[key] = typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
  return {
    fiscalYear: row.fiscalYear,
    fiscalPeriod: row.period,
    periodEnd: row.date,
    filingDate: row.filingDate,
    reportedCurrency: row.reportedCurrency,
    lines,
  };
}

/** Newest first: by period end, then by fiscal period so Q4 precedes Q3 on an (impossible) tie. */
function newestFirst(a: StatementRow, b: StatementRow): number {
  if (a.periodEnd !== b.periodEnd) return a.periodEnd < b.periodEnd ? 1 : -1;
  return a.fiscalPeriod < b.fiscalPeriod ? 1 : a.fiscalPeriod > b.fiscalPeriod ? -1 : 0;
}

export function mapStatements(
  symbol: string,
  statement: StatementKind,
  period: StatementPeriod,
  rows: readonly FmpStatementRow[],
): StatementsResponse {
  const wantFy = period === 'annual';
  const mapped = rows
    .filter((r) => (r.period === 'FY') === wantFy)
    .map((r) => mapStatementRow(r, statement))
    .sort(newestFirst)
    .slice(0, MAX_STATEMENT_ROWS[period]);
  return { symbol, statement, period, lineItems: lineItemsFor(statement), rows: mapped };
}

export function mapEarnings(symbol: string, rows: readonly FmpEarningsRow[]): EarningsResponse {
  const events: EarningsEvent[] = rows
    .map((r) => ({
      date: r.date,
      epsActual: r.epsActual,
      epsEstimate: r.epsEstimated,
      revenueActual: r.revenueActual,
      revenueEstimate: r.revenueEstimated,
    }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { symbol, events };
}

export function mapDividends(symbol: string, rows: readonly FmpDividendRow[]): DividendsResponse {
  const events: DividendEvent[] = rows
    .map((r) => ({
      exDate: r.date,
      amount: r.dividend,
      adjustedAmount: r.adjDividend,
      paymentDate: r.paymentDate,
      frequency: r.frequency,
    }))
    .sort((a, b) => (a.exDate < b.exDate ? 1 : a.exDate > b.exDate ? -1 : 0));
  return { symbol, events };
}

/**
 * News rows to articles, in the order given. A row without a title or without a valid
 * New York `publishedDate` is dropped: it cannot be listed or placed in time. The
 * window, duplicates and order are `finishNews`'s job.
 */
export function mapNews(rows: readonly FmpNewsRow[]): NewsArticle[] {
  const out: NewsArticle[] = [];
  for (const r of rows) {
    const publishedAt = r.publishedDate === null ? undefined : dateTimeToNySeconds(r.publishedDate.trim());
    if (r.title === null || publishedAt === undefined) continue;
    out.push({
      publishedAt,
      title: r.title.trim(),
      summary: r.text?.trim() ?? null,
      publisher: r.publisher,
      site: r.site,
      url: safeHttpUrl(r.url),
    });
  }
  return out;
}
