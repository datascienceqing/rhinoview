import type { SearchResult } from '@shared/types';

/** How many recent searches the list keeps. */
export const SEARCH_HISTORY_LIMIT = 10;

const SEARCH_HISTORY_KEY = 'rhinoview:search-history';

/** The slice of `Storage` we use, so tests can hand in a throwing or in-memory stand-in. */
export interface HistoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * `window.localStorage` itself can throw on access (SecurityError with blocked site
 * data), so even resolving it happens inside the try/catch of every caller.
 */
function defaultStorage(): HistoryStorage {
  return globalThis.localStorage;
}

/** A stored entry may be hand-edited or from an older shape. Keep only what is well formed. */
function restore(raw: unknown): SearchResult | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rec = raw as Record<string, unknown>;
  const { symbol, name, exchange, type, currency, active } = rec;
  if (typeof symbol !== 'string' || symbol === '' || typeof name !== 'string') return null;
  if (exchange !== null && typeof exchange !== 'string') return null;
  if (type !== null && typeof type !== 'string') return null;
  if (typeof currency !== 'string' || typeof active !== 'boolean') return null;
  return { symbol, name, exchange, type, currency, active };
}

/** The stored searches, most recent first. Empty when nothing usable is stored. */
export function readSearchHistory(storage: () => HistoryStorage = defaultStorage): SearchResult[] {
  try {
    const raw = storage().getItem(SEARCH_HISTORY_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: SearchResult[] = [];
    for (const item of parsed) {
      const entry = restore(item);
      if (!entry || seen.has(entry.symbol)) continue;
      seen.add(entry.symbol);
      out.push(entry);
      if (out.length === SEARCH_HISTORY_LIMIT) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * The list with `result` moved to the front. A symbol appears once, and the list
 * never holds more than SEARCH_HISTORY_LIMIT entries.
 */
export function recordSearch(history: readonly SearchResult[], result: SearchResult): SearchResult[] {
  return [result, ...history.filter((h) => h.symbol !== result.symbol)].slice(0, SEARCH_HISTORY_LIMIT);
}

export function writeSearchHistory(history: readonly SearchResult[], storage: () => HistoryStorage = defaultStorage): void {
  try {
    storage().setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Private mode or blocked site data: the list still works until the page reloads.
  }
}
