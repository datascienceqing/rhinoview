/**
 * X search (docs/SOCIAL_SCAN_PLAN.md, section 3). API v2 with a bearer token. Three calls of
 * up to 100 posts each, no pagination: a broad cashtag search, a catalyst search, and a risk
 * search. The token is in the `Authorization` header only, never in a URL or a message.
 */
import { SOCIAL_WINDOW_DAYS } from './filter';
import type { RawPost } from './filter';

export type SocialFetch = (url: string, init: { method?: string; headers: Record<string, string>; body?: string; signal: AbortSignal }) => Promise<Response>;

const X_BASE = 'https://api.twitter.com/2/tweets/search';
const TIMEOUT_MS = 20_000;
const DAY = 86_400;
/** The recent search covers this many days. It is the fallback when the full archive is refused. */
const RECENT_DAYS = 7;

/** Catalyst words. Generic: they apply to any ticker. Checked on ABT: 93% of posts name the stock. */
export const X_CATALYST_TERMS = 'earnings OR guidance OR FDA OR upgrade OR "price target" OR acquisition OR "spin-off" OR spinoff OR approval OR launch OR dividend OR buyback';
/** Risk words. Checked on ABT: 83% of posts name the stock. A narrower list returned only a few posts. */
export const X_RISK_TERMS = 'downgrade OR lawsuit OR recall OR weakness OR competition OR concern OR headwind OR bearish OR sell';

/** A failed source request. `status` 0 is a network failure or a timeout. */
export class SourceError extends Error {
  constructor(public readonly source: 'x' | 'reddit', public readonly status: number, detail: string) {
    super(`${source} request failed (${status}): ${detail}`);
    this.name = 'SourceError';
  }
}

/** The stock part of every X query: the cashtag, and the quoted company name when there is one. */
function stockPart(symbol: string, company: string | null): string {
  const name = company ? ` OR "${company.replace(/"/g, '')}"` : '';
  // A bare cashtag matches only the cashtag. A quoted "$ABT" also matches the word "abt" (about).
  return `$${symbol.toUpperCase()}${name}`;
}

/**
 * Lesson queries as extra OR terms. They are checked (plain characters only): a cashtag stays
 * bare, a phrase is quoted.
 */
function lessonTerms(extra: readonly string[]): string {
  return extra.map((q) => (q.startsWith('$') && !q.includes(' ') ? ` OR ${q}` : ` OR "${q.replace(/"/g, '')}"`)).join('');
}

/** The broad X query: the stock, without retweets and promo words. It reaches only the newest posts. */
export function xQuery(symbol: string, company: string | null, extra: readonly string[] = []): string {
  return `(${stockPart(symbol, company)}${lessonTerms(extra)}) -is:retweet -WhatsApp -join lang:en`;
}

/**
 * The three X queries of a scan: broad, catalyst, and risk. Each one is one API call. The
 * catalyst and risk queries match few posts, so one call covers the whole window. The lesson
 * queries go there too, because the broad query reaches only the newest posts.
 */
export function xQueries(symbol: string, company: string | null, extra: readonly string[] = []): string[] {
  const who = `(${stockPart(symbol, company)})`;
  return [
    xQuery(symbol, company, extra),
    `${who} (${X_CATALYST_TERMS}${lessonTerms(extra)}) -is:retweet -WhatsApp -join lang:en`,
    `${who} (${X_RISK_TERMS}${lessonTerms(extra)}) -is:retweet -WhatsApp -join lang:en`,
  ];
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

export interface XSearchResult {
  posts: RawPost[];
  /** The window that the answer covers, in days: 60, or 7 when the full archive was refused. */
  days: number;
}

/** One query. A refusal of the full archive (403) retries the recent search once. */
async function searchOne(query: string, o: XSearchOptions): Promise<XSearchResult> {
  const params = new URLSearchParams({
    query,
    max_results: '100',
    // The API refuses an end_time less than 10 s in the past.
    start_time: iso(o.now - SOCIAL_WINDOW_DAYS * DAY),
    end_time: iso(o.now - 20),
    'tweet.fields': 'created_at,public_metrics,author_id',
    expansions: 'author_id',
    'user.fields': 'username,public_metrics',
  });
  const headers = { Authorization: `Bearer ${o.token}` };
  let r = await fetchWithTimeout(o.fetch, `${X_BASE}/all?${params}`, { headers }, 'x');
  let days = SOCIAL_WINDOW_DAYS;
  // No full-archive access: the recent search covers only the last few days.
  if (r.status === 403) {
    params.set('start_time', iso(o.now - RECENT_DAYS * DAY + 60));
    r = await fetchWithTimeout(o.fetch, `${X_BASE}/recent?${params}`, { headers }, 'x');
    days = RECENT_DAYS;
  }
  if (!r.ok) throw new SourceError('x', r.status, (await r.text().catch(() => '')).slice(0, 200));
  const body = (await r.json()) as XResponse;
  const users = new Map((body.includes?.users ?? []).map((u) => [u.id, u]));
  const posts = (body.data ?? []).map((t): RawPost => {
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
  return { posts, days };
}

/**
 * The posts of the three queries, merged by id. A query that fails does not stop the others;
 * all three failing throws `SourceError`. `days` is the shortest window that answered.
 */
export async function searchX(symbol: string, company: string | null, o: XSearchOptions): Promise<XSearchResult> {
  const results = await Promise.allSettled(xQueries(symbol, company, o.extra ?? []).map((q) => searchOne(q, o)));
  const ok = results.filter((r): r is PromiseFulfilledResult<XSearchResult> => r.status === 'fulfilled');
  if (ok.length === 0) {
    const first = results[0];
    throw first?.status === 'rejected' && first.reason instanceof SourceError ? first.reason : new SourceError('x', 0, 'every query failed');
  }
  const byId = new Map<string, RawPost>();
  for (const r of ok) for (const p of r.value.posts) if (!byId.has(p.id)) byId.set(p.id, p);
  return { posts: [...byId.values()], days: Math.min(...ok.map((r) => r.value.days)) };
}
