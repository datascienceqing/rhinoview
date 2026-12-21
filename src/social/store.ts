/**
 * The social search on the client (docs/SOCIAL_SCAN_PLAN.md, section 7). One small store for
 * each symbol, so the result stays when the AI panel closes and opens again. Only the
 * "Social search" button starts a request. Everything goes through `apiRequest`.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { SocialScan, SocialScanResponse } from '@shared/types';
import { apiRequest, toDataError, useCapabilities } from '../data';

export interface SocialState {
  /** `idle`: nothing loaded yet. `loading`: a scan runs (the cached scan stays visible). */
  status: 'idle' | 'loading' | 'done' | 'error';
  scan: SocialScan | null;
  /** The last scan came from the cache. */
  cached: boolean;
  error: string | null;
}

const IDLE: SocialState = { status: 'idle', scan: null, cached: false, error: null };
const states = new Map<string, SocialState>();
const listeners = new Set<() => void>();

function set(symbol: string, next: SocialState): void {
  states.set(symbol, next);
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Test hook: forget every state. */
export function resetSocialStore(): void {
  states.clear();
  for (const l of listeners) l();
}

export function runScan(symbol: string, refresh: boolean): Promise<void> {
  const before = states.get(symbol) ?? IDLE;
  if (before.status === 'loading') return Promise.resolve();
  set(symbol, { ...before, status: 'loading', error: null });
  return apiRequest<SocialScanResponse>('/social/scan', { method: 'POST', body: { symbol, refresh } })
    .then((r) => set(symbol, { status: 'done', scan: r.scan, cached: r.cached, error: null }))
    .catch((e: unknown) => set(symbol, { ...(states.get(symbol) ?? before), status: 'error', error: toDataError(e).message }));
}

/** The social state of a symbol, and the search action. No request until the user asks. */
export function useSocial(symbol: string): { enabled: boolean; state: SocialState; scan: (refresh: boolean) => void } {
  const caps = useCapabilities();
  const enabled = caps?.social === true;
  const sym = symbol.toUpperCase();
  const state = useSyncExternalStore(subscribe, () => states.get(sym) ?? IDLE);
  const scan = useCallback((refresh: boolean) => void runScan(sym, refresh), [sym]);
  return { enabled, state, scan };
}
