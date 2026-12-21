/**
 * Reddit search (docs/SOCIAL_SCAN_PLAN.md, section 3). OAuth client credentials: the token
 * endpoint needs HTTP Basic auth (form fields alone give 401). No `restrict_sr`: with it, the
 * search returns almost nothing. Several short queries give more than one long OR query.
 */
import type { RawPost } from './filter';
import { SourceError, fetchWithTimeout } from './x';
import type { SocialFetch } from './x';

export type RedditWindow = 'month' | 'year';
export const REDDIT_WINDOW_DAYS: Record<RedditWindow, number> = { month: 30, year: 365 };

export interface RedditOptions {
  clientId: string;
  clientSecret: string;
  userAgent: string;
  fetch: SocialFetch;
  /** Unix seconds. */
  now: () => number;
}

interface Listing {
  data?: { children?: { data: { id: string; subreddit?: string; title?: string; selftext?: string; score?: number; num_comments?: number; permalink?: string; created_utc?: number } }[] };
}

/** The queries for a symbol: the cashtag, the quoted company name, and "<company> stock". */
export function redditQueries(symbol: string, company: string | null, extra: readonly string[] = []): string[] {
  const q = [`$${symbol.toUpperCase()}`];
  if (company) q.push(`"${company.replace(/"/g, '')}"`, `${company} stock`);
  for (const e of extra) if (!q.includes(e)) q.push(e);
  return q;
}

export class RedditClient {
  private token: { value: string; until: number } | null = null;

  constructor(private readonly o: RedditOptions) {}

  private async accessToken(): Promise<string> {
    const now = this.o.now();
    if (this.token && this.token.until > now) return this.token.value;
    const basic = Buffer.from(`${this.o.clientId}:${this.o.clientSecret}`).toString('base64');
    const r = await fetchWithTimeout(this.o.fetch, 'https://www.reddit.com/api/v1/access_token', {
      method: 'POST',
      headers: { Authorization: `Basic ${basic}`, 'User-Agent': this.o.userAgent, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    }, 'reddit');
    if (!r.ok) throw new SourceError('reddit', r.status, 'token request refused');
    const body = (await r.json()) as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new SourceError('reddit', r.status, 'no access token');
    // A minute of margin, so a token never expires during a scan.
    this.token = { value: body.access_token, until: now + Math.max(60, (body.expires_in ?? 3600) - 60) };
    return body.access_token;
  }

  private async searchOne(query: string, window: RedditWindow, token: string): Promise<RawPost[]> {
    const params = new URLSearchParams({ q: query, sort: 'relevance', t: window, limit: '50', raw_json: '1' });
    const r = await fetchWithTimeout(this.o.fetch, `https://oauth.reddit.com/search.json?${params}`, {
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': this.o.userAgent },
    }, 'reddit');
    if (!r.ok) throw new SourceError('reddit', r.status, (await r.text().catch(() => '')).slice(0, 200));
    const body = (await r.json()) as Listing;
    return (body.data?.children ?? []).map(({ data: p }): RawPost => ({
      source: 'reddit',
      id: p.id,
      url: `https://www.reddit.com${p.permalink ?? `/comments/${p.id}`}`,
      label: `r/${p.subreddit ?? 'reddit'}`,
      createdAt: Math.floor(p.created_utc ?? this.o.now()),
      // The body can be long; the model needs the start only.
      text: `${p.title ?? ''}\n${(p.selftext ?? '').slice(0, 600)}`.trim(),
      engagement: (p.score ?? 0) + (p.num_comments ?? 0),
      subreddit: p.subreddit ?? '',
    }));
  }

  /** The posts of all queries, merged by id. A failure of every query throws `SourceError`. */
  async search(symbol: string, company: string | null, window: RedditWindow, extra: readonly string[] = []): Promise<RawPost[]> {
    const token = await this.accessToken();
    const results = await Promise.allSettled(redditQueries(symbol, company, extra).map((q) => this.searchOne(q, window, token)));
    const ok = results.filter((r): r is PromiseFulfilledResult<RawPost[]> => r.status === 'fulfilled');
    if (ok.length === 0) {
      const first = results[0];
      throw first?.status === 'rejected' && first.reason instanceof SourceError ? first.reason : new SourceError('reddit', 0, 'every query failed');
    }
    const byId = new Map<string, RawPost>();
    for (const r of ok) for (const p of r.value) if (!byId.has(p.id)) byId.set(p.id, p);
    return [...byId.values()];
  }
}
