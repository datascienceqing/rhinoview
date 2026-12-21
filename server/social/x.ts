/**
 * X search (docs/SOCIAL_SCAN_PLAN.md, section 3). API v2 with a bearer token. One call of 100
 * posts, no pagination: the Hermes tests showed that one call covers the window at the lowest
 * cost. The token is in the `Authorization` header only, never in a URL or a message.
 */
import type { RawPost } from './filter';

export type SocialFetch = (url: string, init: { method?: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<Response>;

export const X_DAYS = 14;
const X_BASE = 'https://api.twitter.com/2/tweets/search';
const TIMEOUT_MS = 20_000;
const DAY = 86_400;

/** A failed source request. `status` 0 is a network failure or a timeout. */
export class SourceError extends Error {
  constructor(public readonly source: 'x' | 'reddit', public readonly status: number, detail: string) {
    super(`${source} request failed (${status}): ${detail}`);
    this.name = 'SourceError';
  }
}

/**
 * The X query. A ticker of 3 characters or fewer collides with words and crypto tokens
 * ("GM", "AI"), so it needs "stock" beside it. Retweets and the signal-group promo words go.
 */
export function xQuery(symbol: string, company: string | null, extra: readonly string[] = []): string {
  const s = symbol.toUpperCase();
  const name = company ? ` OR "${company.replace(/"/g, '')}"` : '';
  const ticker = s.length <= 3 ? `"$${s}" stock` : `$${s}`;
  // Lesson queries are checked (plain characters only). A cashtag stays bare, a phrase is quoted.
  const more = extra.map((q) => (q.startsWith('$') && !q.includes(' ') ? ` OR ${q}` : ` OR "${q.replace(/"/g, '')}"`)).join('');
  return `(${ticker}${name}${more}) -is:retweet -WhatsApp -join lang:en`;
}

const iso = (t: number) => new Date(t * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

interface XResponse {
  data?: { id: string; text: string; created_at?: string; author_id?: string; public_metrics?: { like_count?: number; retweet_count?: number } }[];
  includes?: { users?: { id: string; username: string; public_metrics?: { followers_count?: number } }[] };
}

export async function fetchWithTimeout(fetchFn: SocialFetch, url: string, init: { method?: string; headers: Record<string, string>; body?: string }, source: 'x' | 'reddit'): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    return await fetchFn(url, { ...init, signal: abort.signal });
  } catch (err) {
    throw new SourceError(source, 0, abort.signal.aborted ? 'timeout' : String(err));
  } finally {
    clearTimeout(timer);
  }
}

export interface XSearchOptions {
  token: string;
  fetch: SocialFetch;
  /** Unix seconds. */
  now: number;
  /** Extra queries from the ticker lessons. */
  extra?: readonly string[];
}

/** The posts of the last `X_DAYS` days. Throws `SourceError`. */
export async function searchX(symbol: string, company: string | null, o: XSearchOptions): Promise<RawPost[]> {
  const params = new URLSearchParams({
    query: xQuery(symbol, company, o.extra ?? []),
    max_results: '100',
    // The API refuses an end_time less than 10 s in the past.
    start_time: iso(o.now - X_DAYS * DAY),
    end_time: iso(o.now - 20),
    'tweet.fields': 'created_at,public_metrics,author_id',
    expansions: 'author_id',
    'user.fields': 'username,public_metrics',
  });
  const headers = { Authorization: `Bearer ${o.token}` };
  let r = await fetchWithTimeout(o.fetch, `${X_BASE}/all?${params}`, { headers }, 'x');
  // No full-archive access: the recent search covers 7 days, which is enough for a quick scan.
  if (r.status === 403) {
    params.set('start_time', iso(o.now - 7 * DAY + 60));
    r = await fetchWithTimeout(o.fetch, `${X_BASE}/recent?${params}`, { headers }, 'x');
  }
  if (!r.ok) throw new SourceError('x', r.status, (await r.text().catch(() => '')).slice(0, 200));
  const body = (await r.json()) as XResponse;
  const users = new Map((body.includes?.users ?? []).map((u) => [u.id, u]));
  return (body.data ?? []).map((t): RawPost => {
    const user = t.author_id ? users.get(t.author_id) : undefined;
    const username = user?.username ?? 'i';
    const m = t.public_metrics ?? {};
    return {
      source: 'x',
      id: t.id,
      url: `https://x.com/${username}/status/${t.id}`,
      label: user ? `@${user.username}` : 'X',
      createdAt: t.created_at ? Math.floor(Date.parse(t.created_at) / 1000) : o.now,
      text: t.text,
      engagement: (m.like_count ?? 0) + (m.retweet_count ?? 0),
      followers: user?.public_metrics?.followers_count ?? null,
    };
  });
}
