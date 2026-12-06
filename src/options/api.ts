/**
 * Put skew requests (`GET /api/options/put-skew`), through `apiRequest`.
 *
 * Responses are kept per request for TTL_MS, so a re-render, a second chart of the same
 * symbol, or a measure change (computed here, not on the server) costs no new request.
 * Failures are evicted so a later render retries.
 */
import type { PutSkewResponse } from '@shared/types';
import { apiRequest } from '../data';

const TTL_MS = 10 * 60_000;

interface Entry {
  at: number;
  promise: Promise<PutSkewResponse>;
}
const cache = new Map<string, Entry>();

/** Test hook: forget every cached response. */
export function resetPutSkewCache(): void {
  cache.clear();
}

export interface PutSkewRequest {
  symbol: string;
  tenor: number;
  delta: number;
  from: string;
  to: string;
}

export function putSkewKey(r: PutSkewRequest): string {
  return `${r.symbol}|${r.tenor}|${r.delta}|${r.from}|${r.to}`;
}

export function fetchPutSkew(r: PutSkewRequest): Promise<PutSkewResponse> {
  const key = putSkewKey(r);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.promise;
  const promise = apiRequest<PutSkewResponse>('/options/put-skew', {
    params: { symbol: r.symbol, tenor: String(r.tenor), delta: String(r.delta), from: r.from, to: r.to },
  });
  const entry: Entry = { at: Date.now(), promise };
  cache.set(key, entry);
  promise.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return promise;
}
