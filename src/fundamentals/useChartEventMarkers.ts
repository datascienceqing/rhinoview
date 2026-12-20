/**
 * Every event flag for the price chart: earnings ("E") and ex-dividend dates ("D"), in
 * one list ascending by time. When both fall on one bar, the chart stacks the flags.
 */
import { useMemo } from 'react';
import type { ChartMarker } from '../chart/markers';
import { useDividendMarkers } from './useDividendMarkers';
import { useEarningsMarkers } from './useEarningsMarkers';

export function useChartEventMarkers(symbol: string): readonly ChartMarker[] {
  const earnings = useEarningsMarkers(symbol);
  const dividends = useDividendMarkers(symbol);
  return useMemo(() => {
    if (dividends.length === 0) return earnings;
    if (earnings.length === 0) return dividends;
    return [...earnings, ...dividends].sort((a, b) => a.time - b.time);
  }, [earnings, dividends]);
}
