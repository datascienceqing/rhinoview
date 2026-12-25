/**
 * The post filters of docs/SOCIAL_SCAN_PLAN.md, section 4. Pure. The rules come from the
 * Hermes skills that the user tested on real tickers: relevance on the ticker or the company
 * stem, crypto spam, cashtag baskets, follower-farm templates, and engagement order.
 */
import type { SocialSource } from '@shared/types';
import { cleanText, looksLikeInjection } from './guard';

/** One fetched post, before the filters. `text` is untrusted. */
export interface RawPost {
  source: SocialSource;
  /** The upstream id. Unique inside one source. */
  id: string;
  /** The link. Null for an analyst rating, which has none. */
  url: string | null;
  /** `@user`, `r/sub`, `News: <publisher>`, or `Rating: <firm>`. */
  label: string;
  /** Unix seconds. */
  createdAt: number;
  text: string;
  /** X: likes + retweets. Reddit: score + comments. */
  engagement: number;
  /** X only: the author's follower count, when the API gave it. */
  followers?: number | null;
  /** Reddit only: the subreddit, without `r/`. */
  subreddit?: string;
}

/** Posts that a filing bot made: real data, but not crowd opinion. */
export const FILING_SUBREDDITS = new Set(['secwatch', 'marketvibe']);

/**
 * The window of a scan, in days. Two months matches the Hermes catalyst and risk searches
 * that the user compared. X and Reddit both keep only posts from this window.
 */
export const SOCIAL_WINDOW_DAYS = 60;
export const MAX_X_POSTS = 60;
export const MAX_REDDIT_POSTS = 20;
const MAX_CASHTAGS = 5;

const LEGAL_SUFFIX = /[,\s]+(inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?|limited|plc|holdings?|group|n\.v\.|s\.a\.|ag|se|class [a-c]|common stock|ordinary shares|adr)$/i;

/**
 * The company name as people write it: "NVIDIA Corporation" → "NVIDIA", "Lumentum Holdings
 * Inc." → "Lumentum". Null when nothing useful is left.
 */
export function companyStem(name: string | null | undefined): string | null {
  if (!name) return null;
  let s = name.trim().replace(/\s+/g, ' ');
  for (let i = 0; i < 4; i++) {
    const next = s.replace(LEGAL_SUFFIX, '').trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(/[,.]+$/, '').trim();
  return s.length >= 3 ? s : null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * True when the text is about the symbol: the ticker in capitals as a word (with or without
 * "$"), or the company stem in any case. Capitals only for the ticker, so "$LITE" counts but
 * "lite beer" does not.
 */
export function isRelevant(text: string, symbol: string, company: string | null): boolean {
  const ticker = new RegExp(`(^|[^A-Za-z0-9])\\$?${escape(symbol.toUpperCase())}(?![A-Za-z0-9])`);
  if (ticker.test(text)) return true;
  if (!company) return false;
  return new RegExp(`(^|[^A-Za-z0-9])${escape(company)}(?![A-Za-z0-9])`, 'i').test(text);
}

const CRYPTO = /0x[a-fA-F0-9]{40}|\bairdrop\b|\bpresale\b|\bwagmi\b|gmgn|pump\.fun/i;

export function isCryptoSpam(text: string): boolean {
  return CRYPTO.test(text);
}

export function cashtagCount(text: string): number {
  return new Set(text.toUpperCase().match(/\$[A-Z]{1,6}\b/g) ?? []).size;
}

/** The text without links, numbers, and mentions: the same template gives the same key. */
export function templateKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, '')
    .replace(/@\w+/g, '')
    .replace(/[\d,.$%]+/g, '')
    .replace(/[^a-z\u4e00-\u9fff]+/g, ' ')
    .trim();
}

export interface FilterResult {
  kept: RawPost[];
  /** Posts that the API gave, before the filters. */
  fetched: number;
  /** Posts that do not name the ticker or the company. */
  offTopic: number;
  /** Bot and promo posts: crypto spam, cashtag baskets, and copies of one template. */
  spam: number;
  /** Posts that look like instructions to a model (the injection buffer). */
  injection: number;
}

/**
 * The filters, in order: injection, relevance, crypto spam, cashtag baskets (X), and templates. Then
 * at most `limit` posts, chosen by `selectPosts`. Relevant posts that the limit cuts are not
 * counted as spam.
 */
export function filterPosts(posts: readonly RawPost[], symbol: string, company: string | null, limit: number): FilterResult {
  const seen = new Set<string>();
  const survivors: RawPost[] = [];
  let offTopic = 0;
  let spam = 0;
  let injection = 0;
  // The most engaged copy of a template stays.
  const ordered = [...posts].sort((a, b) => b.engagement - a.engagement || b.createdAt - a.createdAt);
  for (const raw of ordered) {
    const p = { ...raw, text: cleanText(raw.text) };
    if (looksLikeInjection(p.text)) {
      injection++;
      continue;
    }
    if (!isRelevant(p.text, symbol, company)) {
      offTopic++;
      continue;
    }
    if (isCryptoSpam(p.text) || (p.source === 'x' && cashtagCount(p.text) > MAX_CASHTAGS)) {
      spam++;
      continue;
    }
    const key = templateKey(p.text);
    if (key.length > 0) {
      if (seen.has(key)) {
        spam++;
        continue;
      }
      seen.add(key);
    }
    survivors.push(p);
  }
  return { kept: selectPosts(survivors, limit), fetched: posts.length, offTopic, spam, injection };
}

/**
 * A feed that the provider already filters to the symbol (FMP news for the symbol). Its items
 * can say only "Abbott", so the relevance test would drop real news. The injection test, the
 * copy test, and the limit still apply.
 */
export function filterFeed(items: readonly RawPost[], limit: number): FilterResult {
  const seen = new Set<string>();
  const survivors: RawPost[] = [];
  let spam = 0;
  let injection = 0;
  for (const raw of [...items].sort((a, b) => b.createdAt - a.createdAt)) {
    const p = { ...raw, text: cleanText(raw.text) };
    if (looksLikeInjection(p.text)) {
      injection++;
      continue;
    }
    const key = templateKey(p.text);
    if (key.length > 0) {
      if (seen.has(key)) {
        spam++;
        continue;
      }
      seen.add(key);
    }
    survivors.push(p);
  }
  return { kept: selectPosts(survivors, limit), fetched: items.length, offTopic: 0, spam, injection };
}

/** The share of the limit that goes to the newest posts. A new post has little engagement yet. */
const RECENT_SHARE = 1 / 3;

/**
 * At most `limit` posts. A third of the slots go to the newest posts, so a fresh post is not
 * dropped for a low score. The rest go to the most engaged posts. The input order is kept.
 */
export function selectPosts(posts: readonly RawPost[], limit: number): RawPost[] {
  if (posts.length <= limit) return [...posts];
  const newest = [...posts].sort((a, b) => b.createdAt - a.createdAt).slice(0, Math.floor(limit * RECENT_SHARE));
  const chosen = new Set<RawPost>(newest);
  // The input is in engagement order, so the rest are the most engaged posts.
  for (const p of posts) {
    if (chosen.size >= limit) break;
    chosen.add(p);
  }
  return posts.filter((p) => chosen.has(p));
}

/** The subreddits of the kept posts, most posts first, at most `max`. */
export function subredditCounts(posts: readonly RawPost[], max = 5): { name: string; posts: number }[] {
  const counts = new Map<string, number>();
  for (const p of posts) if (p.source === 'reddit' && p.subreddit) counts.set(p.subreddit, (counts.get(p.subreddit) ?? 0) + 1);
  return [...counts].map(([name, n]) => ({ name, posts: n })).sort((a, b) => b.posts - a.posts || a.name.localeCompare(b.name)).slice(0, max);
}

/** The distinct authors of the kept X posts. */
export function accountCount(posts: readonly RawPost[]): number {
  return new Set(posts.filter((p) => p.source === 'x').map((p) => p.label)).size;
}

/** True for a post that a filing bot made (Form 4, 13F): the skill treats it as filing data. */
export function isFilingPost(p: RawPost): boolean {
  return p.source === 'reddit' && FILING_SUBREDDITS.has((p.subreddit ?? '').toLowerCase());
}
