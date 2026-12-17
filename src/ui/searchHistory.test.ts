import type { SearchResult } from '@shared/types';
import {
  SEARCH_HISTORY_LIMIT,
  readSearchHistory,
  recordSearch,
  writeSearchHistory,
} from './searchHistory';

const entry = (symbol: string): SearchResult => ({
  symbol,
  name: `${symbol} Inc.`,
  exchange: 'XNAS',
  type: 'CS',
  currency: 'USD',
  active: true,
});

function memory(initial: string | null = null) {
  let value = initial;
  return {
    getItem: () => value,
    setItem: (_k: string, v: string) => {
      value = v;
    },
    peek: () => value,
  };
}

describe('recordSearch', () => {
  it('puts the newest pick first', () => {
    expect(recordSearch([entry('MSFT')], entry('AAPL')).map((r) => r.symbol)).toEqual(['AAPL', 'MSFT']);
  });

  it('keeps one entry per symbol and moves a repeat to the front', () => {
    const out = recordSearch([entry('AAPL'), entry('MSFT')], entry('MSFT'));
    expect(out.map((r) => r.symbol)).toEqual(['MSFT', 'AAPL']);
  });

  it('keeps only the most recent ten searches', () => {
    let list: SearchResult[] = [];
    for (let i = 0; i < 12; i++) list = recordSearch(list, entry(`S${i}`));
    expect(list).toHaveLength(SEARCH_HISTORY_LIMIT);
    expect(list[0]?.symbol).toBe('S11');
    expect(list.at(-1)?.symbol).toBe('S2');
  });
});

describe('readSearchHistory', () => {
  it('returns an empty list when nothing is stored', () => {
    expect(readSearchHistory(() => memory())).toEqual([]);
  });

  it('returns an empty list when the stored text is not JSON', () => {
    expect(readSearchHistory(() => memory('{not json'))).toEqual([]);
  });

  it('drops malformed entries and duplicates, and caps the length', () => {
    const raw = [
      entry('AAPL'),
      { symbol: 42 },
      null,
      entry('AAPL'),
      { ...entry('BAD'), active: 'yes' },
      ...Array.from({ length: 12 }, (_, i) => entry(`X${i}`)),
    ];
    const out = readSearchHistory(() => memory(JSON.stringify(raw)));
    expect(out.map((r) => r.symbol)).toEqual(['AAPL', ...Array.from({ length: 9 }, (_, i) => `X${i}`)]);
  });

  it('returns an empty list when storage throws', () => {
    expect(
      readSearchHistory(() => {
        throw new DOMException('blocked', 'SecurityError');
      }),
    ).toEqual([]);
  });
});

describe('writeSearchHistory', () => {
  it('round-trips through storage', () => {
    const store = memory();
    writeSearchHistory([entry('AAPL')], () => store);
    expect(readSearchHistory(() => store)).toEqual([entry('AAPL')]);
  });

  it('does not throw when storage is blocked', () => {
    expect(() =>
      writeSearchHistory([entry('AAPL')], () => {
        throw new DOMException('blocked', 'SecurityError');
      }),
    ).not.toThrow();
  });
});
