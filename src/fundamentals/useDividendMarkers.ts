/**
 * Dividend flags ("D") for the price chart: one per ex-dividend date, dated 00:00
 * America/New_York (the chart snaps it to a bar, see src/chart/markers.ts). An announced
 * ex-date that is still in the future has no bar yet, so the chart drops it.
 *
 * Nothing is fetched while the server says it has no fundamentals.
 */
import { useMemo } from 'react';
import type { ChartMarker } from '../chart/markers';
import { useAsync, useCapabilities } from '../data';
import { useI18n } from '../i18n';
import { useTheme } from '../theme';
import { fetchDividends } from './api';
import { newYorkMidnight } from './nyTime';
import { themeColor } from './themeColor';

const NONE: readonly ChartMarker[] = [];

export function useDividendMarkers(symbol: string): readonly ChartMarker[] {
  const caps = useCapabilities();
  const key = caps?.fundamentals === true ? `dividends:${symbol}` : null;
  const dividends = useAsync(key, () => fetchDividends(symbol));
  const data = dividends.status === 'success' ? dividends.data : null;
  // A theme change renders this hook again, so the flag colour follows the theme.
  useTheme();
  const { t } = useI18n();
  const color = themeColor('--warn', '#f5a623');
  const text = t('fund.dividendMarker');

  return useMemo(() => {
    if (!data) return NONE;
    const out: ChartMarker[] = [];
    for (const e of data.events) {
      const time = newYorkMidnight(e.exDate);
      if (time === null) continue;
      out.push({ id: `dividend-${data.symbol}-${e.exDate}`, time, text, color });
    }
    return out.sort((a, b) => a.time - b.time);
  }, [data, color, text]);
}
