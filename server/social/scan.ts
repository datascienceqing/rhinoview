/**
 * The social scan (docs/SOCIAL_SCAN_PLAN.md): search X and Reddit, filter, ask DeepSeek to
 * sort the posts into notes, check each note against the fetched posts, and cache the result.
 *
 * The server keeps every URL. The model sees short post ids only, and a note that names no
 * known id is dropped. So a link in the UI always points to a post that the server fetched.
 */
import { z } from 'zod';
import type { SocialLink, SocialNote, SocialScan, SocialScanResponse, SocialSource, SocialSourceInfo } from '@shared/types';
import { SOCIAL_SCAN_TTL_SECONDS } from '@shared/types';
import type { ChatClient } from '../ai/deepseek';
import { loadSkill } from '../ai/skills';
import { DailyCounter } from '../routes/dailyCounter';
import { ApiFailure } from '../provider/errors';
import type { FundamentalsProvider } from '../fundamentals/types';
import type { SocialCache } from './cache';
import { MAX_REDDIT_POSTS, MAX_X_POSTS, SOCIAL_WINDOW_DAYS, accountCount, companyStem, filterFeed, filterPosts, isFilingPost, subredditCounts } from './filter';

/** Most news articles and rating changes that the model gets. */
export const MAX_NEWS_ITEMS = 15;
export const MAX_RATING_ITEMS = 15;
import type { RawPost } from './filter';
import type { RedditClient } from './reddit';
import { searchX } from './x';
import type { SocialFetch } from './x';
import { isAllowedItemUrl, isSafeLine } from './guard';
import { newsItems } from './news';
import { analystItems, fetchGrades } from './analyst';
import type { GradesSource } from './analyst';
import { MAX_LESSON_QUERIES, checkLesson, isSafeQuery } from './lessons';
import type { LessonsStore } from './lessons';

export const MAX_NOTES = 12;
export const MAX_LINKS = 3;
const MAX_CLAIM = 200;
const MAX_LINE = 300;
const MAX_POST_TEXT = 500;

export interface SocialScannerDeps {
  /** Null: X is off. */
  xToken: string | null;
  /** Null: Reddit is off. */
  reddit: RedditClient | null;
  /** FMP `/grades` for the analyst items. Null: the analyst items are off. News comes from `fundamentals`. */
  grades?: GradesSource | null;
  client: ChatClient;
  fundamentals: FundamentalsProvider;
  cache: SocialCache;
  /** Ticker lessons. Null: no lessons (tests). */
  lessons?: LessonsStore | null;
  /** The skill with its approved learned rules. Default: the base skill. */
  skill?: (name: 'social-scan') => Promise<{ body: string }>;
  fetch: SocialFetch;
  now: () => number;
  dailyLimit: number;
  /** For source failures. Never gets a key: the keys are in headers only. */
  warn?: (data: object, message: string) => void;
}

/** The New York date: the chart puts its flags on New York days. */
const day = (t: number) => new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

const modelOutput = z.object({
  signalQuality: z.string().min(1).max(600),
  strongest: z.string().max(600).nullable().optional(),
  bottomLine: z.object({ bull: z.string().max(600).nullable().optional(), bear: z.string().max(600).nullable().optional() }).nullable().optional(),
  notes: z
    .array(
      z.object({
        kind: z.enum(['catalyst', 'risk']),
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        claim: z.string().min(1),
        postIds: z.array(z.string()).min(1),
      }),
    )
    .max(40),
  lessons: z.array(z.object({ text: z.string().max(400), queries: z.array(z.string().max(80)).max(5).optional() })).max(5).optional(),
});
export type ModelOutput = z.infer<typeof modelOutput>;

/** The JSON object of the answer. The model can wrap it in a code fence, against the rule. */
export function parseModelJson(text: string): ModelOutput {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new ApiFailure('UPSTREAM_ERROR', 'The AI service did not return the notes.');
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new ApiFailure('UPSTREAM_ERROR', 'The AI service did not return the notes.');
  }
  const parsed = modelOutput.safeParse(raw);
  if (!parsed.success) throw new ApiFailure('UPSTREAM_ERROR', 'The AI service did not return the notes.');
  return parsed.data;
}

export interface IdentifiedPost extends RawPost {
  /** `x1`, `r1`, ...: the id that the model sees. */
  ref: string;
}

/**
 * The notes with links from the server's list. A note with no known post id is dropped. A
 * date after today becomes today. Newest first, at most MAX_NOTES.
 */
export function resolveNotes(out: ModelOutput, posts: readonly IdentifiedPost[], today: string): { notes: SocialNote[]; dropped: number } {
  const byRef = new Map(posts.map((p) => [p.ref, p]));
  const notes: SocialNote[] = [];
  let dropped = 0;
  for (const n of out.notes) {
    const links: SocialLink[] = [];
    for (const id of n.postIds) {
      const p = byRef.get(id.trim());
      if (p && isAllowedItemUrl(p.source, p.url) && !links.some((l) => l.url === p.url && l.label === p.label)) {
        links.push({ source: p.source, url: p.url, label: p.label, date: day(p.createdAt) });
      }
      if (links.length >= MAX_LINKS) break;
    }
    const claim = n.claim.trim().replace(/\s+/g, ' ');
    // No known post, or a claim that is not plain text (the injection buffer).
    if (links.length === 0 || !isSafeLine(claim)) {
      dropped++;
      continue;
    }
    notes.push({ kind: n.kind, date: n.date > today ? today : n.date, claim: claim.length > MAX_CLAIM ? `${claim.slice(0, MAX_CLAIM - 1)}…` : claim, links });
  }
  notes.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { notes: notes.slice(0, MAX_NOTES), dropped };
}

/** The input of the `social-scan` skill. Posts get short ids and no URL. */
export function modelInput(symbol: string, company: string | null, now: number, sources: Record<SocialSource, SocialSourceInfo>, posts: readonly IdentifiedPost[], lessons: readonly string[] = []) {
  return {
    symbol,
    company,
    today: day(now),
    sources,
    lessons,
    posts: posts.map((p) => ({
      id: p.ref,
      source: p.source,
      date: day(p.createdAt),
      author: p.label,
      engagement: p.engagement,
      ...(p.source === 'x' ? { followers: p.followers ?? null } : {}),
      filing: isFilingPost(p),
      text: p.text.length > MAX_POST_TEXT ? `${p.text.slice(0, MAX_POST_TEXT)}…` : p.text,
    })),
  };
}

const OFF: SocialSourceInfo = { status: 'off', fetched: 0, kept: 0, offTopic: 0, spam: 0, injection: 0, days: 0 };
const failed = (days: number): SocialSourceInfo => ({ status: 'failed', fetched: 0, kept: 0, offTopic: 0, spam: 0, injection: 0, days });
const SOCIAL_WINDOW_SECONDS = SOCIAL_WINDOW_DAYS * 86_400;

/** A model line: trimmed, one line, cut to `max`; null when empty or not safe (the injection buffer). */
function line(text: string | null | undefined, max = MAX_LINE): string | null {
  const t = (text ?? '').trim().replace(/\s+/g, ' ');
  if (!t || !isSafeLine(t)) return null;
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export class SocialScanner {
  private readonly counter: DailyCounter;
  /** One scan at a time for each symbol: a double click costs one scan. */
  private readonly running = new Map<string, Promise<SocialScanResponse>>();

  constructor(private readonly d: SocialScannerDeps) {
    this.counter = new DailyCounter(d.dailyLimit, d.now);
  }

  /** The cached scan, whatever its age. No upstream call. */
  cached(symbol: string): SocialScan | null {
    return this.d.cache.get(symbol);
  }

  scan(symbol: string, refresh: boolean): Promise<SocialScanResponse> {
    const s = symbol.toUpperCase();
    const hit = this.d.cache.get(s);
    if (hit && !refresh && this.d.now() - hit.scannedAt < SOCIAL_SCAN_TTL_SECONDS) return Promise.resolve({ scan: hit, cached: true });
    const busy = this.running.get(s);
    if (busy) return busy;
    if (!this.counter.take()) {
      return Promise.reject(new ApiFailure('RATE_LIMITED', 'The daily limit of social scans is reached. Try again tomorrow.'));
    }
    const run = this.run(s).finally(() => this.running.delete(s));
    this.running.set(s, run);
    return run;
  }

  private async companyName(symbol: string): Promise<string | null> {
    const f = this.d.fundamentals;
    if (!f.available) return null;
    try {
      return companyStem((await f.getOverview(symbol)).profile.name);
    } catch {
      return null;
    }
  }

  private async searchXSource(symbol: string, company: string | null, extra: readonly string[]): Promise<{ info: SocialSourceInfo; posts: RawPost[] }> {
    if (!this.d.xToken) return { info: OFF, posts: [] };
    try {
      const r = await searchX(symbol, company, { token: this.d.xToken, fetch: this.d.fetch, now: this.d.now(), extra });
      const { kept, fetched, offTopic, spam, injection } = filterPosts(r.posts, symbol, company, MAX_X_POSTS);
      return { info: { status: 'ok', fetched, kept: kept.length, offTopic, spam, injection, days: r.days, accounts: accountCount(kept) }, posts: kept };
    } catch (err) {
      this.d.warn?.({ source: 'x', status: (err as { status?: number }).status ?? 0 }, 'social source failed');
      return { info: failed(SOCIAL_WINDOW_DAYS), posts: [] };
    }
  }

  /**
   * One Reddit search over the year window, then the posts of the last `SOCIAL_WINDOW_DAYS`
   * only. The year window is needed because Reddit has no shorter window that starts at a
   * date. A month window alone missed the second month of the Hermes search.
   */
  private async searchRedditSource(symbol: string, company: string | null, extra: readonly string[]): Promise<{ info: SocialSourceInfo; posts: RawPost[] }> {
    const reddit = this.d.reddit;
    if (!reddit) return { info: OFF, posts: [] };
    try {
      const raw = await reddit.search(symbol, company, 'year', extra);
      const since = this.d.now() - SOCIAL_WINDOW_SECONDS;
      const recent = raw.filter((p) => p.createdAt >= since);
      const r = filterPosts(recent, symbol, company, MAX_REDDIT_POSTS);
      return {
        info: { status: 'ok', fetched: raw.length, kept: r.kept.length, offTopic: r.offTopic, spam: r.spam, injection: r.injection, days: SOCIAL_WINDOW_DAYS, subreddits: subredditCounts(r.kept) },
        posts: r.kept,
      };
    } catch (err) {
      this.d.warn?.({ source: 'reddit', status: (err as { status?: number }).status ?? 0 }, 'social source failed');
      return { info: failed(SOCIAL_WINDOW_DAYS), posts: [] };
    }
  }

  /** FMP news of the window, from the fundamentals provider (the same call as the News tab). */
  private async searchNewsSource(symbol: string): Promise<{ info: SocialSourceInfo; posts: RawPost[] }> {
    const f = this.d.fundamentals;
    if (!f.available) return { info: OFF, posts: [] };
    try {
      const since = this.d.now() - SOCIAL_WINDOW_SECONDS;
      const raw = newsItems((await f.getNews(symbol)).articles, since);
      const r = filterFeed(raw, MAX_NEWS_ITEMS);
      return { info: { status: 'ok', fetched: raw.length, kept: r.kept.length, offTopic: r.offTopic, spam: r.spam, injection: r.injection, days: SOCIAL_WINDOW_DAYS }, posts: r.kept };
    } catch (err) {
      this.d.warn?.({ source: 'news', status: (err as { status?: number }).status ?? 0 }, 'social source failed');
      return { info: failed(SOCIAL_WINDOW_DAYS), posts: [] };
    }
  }

  /** FMP rating changes of the window (upgrades, downgrades, initiations). */
  private async searchAnalystSource(symbol: string, company: string | null): Promise<{ info: SocialSourceInfo; posts: RawPost[] }> {
    const g = this.d.grades;
    if (!g) return { info: OFF, posts: [] };
    try {
      const rows = await fetchGrades(g, symbol);
      const since = this.d.now() - SOCIAL_WINDOW_SECONDS;
      const raw = analystItems(rows, symbol, since);
      const r = filterPosts(raw, symbol, company, MAX_RATING_ITEMS);
      return { info: { status: 'ok', fetched: rows.length, kept: r.kept.length, offTopic: r.offTopic, spam: r.spam, injection: r.injection, days: SOCIAL_WINDOW_DAYS }, posts: r.kept };
    } catch (err) {
      this.d.warn?.({ source: 'analyst', status: (err as { status?: number }).status ?? 0 }, 'social source failed');
      return { info: failed(SOCIAL_WINDOW_DAYS), posts: [] };
    }
  }

  private async run(symbol: string): Promise<SocialScanResponse> {
    const company = await this.companyName(symbol);
    const lessons = this.d.lessons?.list(symbol) ?? [];
    // The queries were checked when the lessons were saved; check again, the company can differ.
    const extra = [...new Set(lessons.flatMap((l) => l.queries))].filter((q) => isSafeQuery(q, symbol, company)).slice(0, MAX_LESSON_QUERIES);
    const [x, reddit, news, analyst] = await Promise.all([
      this.searchXSource(symbol, company, extra),
      this.searchRedditSource(symbol, company, extra),
      this.searchNewsSource(symbol),
      this.searchAnalystSource(symbol, company),
    ]);
    const sources = { x: x.info, reddit: reddit.info, news: news.info, analyst: analyst.info };
    const on = [x.info, reddit.info, news.info, analyst.info].filter((i) => i.status !== 'off');
    // The social sources decide the failure: news and ratings alone are not a reason to fail.
    if (on.length > 0 && [x.info, reddit.info].filter((i) => i.status !== 'off').every((i) => i.status === 'failed') && [news.info, analyst.info].every((i) => i.status !== 'ok')) {
      throw new ApiFailure('UPSTREAM_ERROR', 'X and Reddit did not answer. Try again later.');
    }

    const posts: IdentifiedPost[] = [
      ...x.posts.map((p, i) => ({ ...p, ref: `x${i + 1}` })),
      ...reddit.posts.map((p, i) => ({ ...p, ref: `r${i + 1}` })),
      ...news.posts.map((p, i) => ({ ...p, ref: `n${i + 1}` })),
      ...analyst.posts.map((p, i) => ({ ...p, ref: `a${i + 1}` })),
    ];
    const now = this.d.now();
    let scan: SocialScan;
    if (posts.length === 0) {
      scan = { symbol, company, scannedAt: now, sources, signalQuality: 'No real posts after the filters.', strongest: null, bottomLine: { bull: null, bear: null }, notes: [], dropped: 0, lessonsAdded: 0 };
    } else {
      const skill = await (this.d.skill ?? loadSkill)('social-scan');
      let text = '';
      const abort = new AbortController();
      for await (const delta of this.d.client.stream(
        [{ role: 'system', content: skill.body }, { role: 'user', content: JSON.stringify(modelInput(symbol, company, now, sources, posts, lessons.map((l) => l.text))) }],
        abort.signal,
        { thinking: 'off' },
      )) {
        text += delta;
      }
      const out = parseModelJson(text);
      const { notes, dropped } = resolveNotes(out, posts, day(now));
      // New lessons are quarantined: plain text, checked queries, at most 2 for each search.
      const learned = (out.lessons ?? []).flatMap((l) => checkLesson(l.text, l.queries ?? [], symbol, company) ?? []).slice(0, 2);
      await this.d.lessons?.add(symbol, learned);
      scan = {
        symbol, company, scannedAt: now, sources, signalQuality: line(out.signalQuality) ?? '', strongest: line(out.strongest),
        bottomLine: { bull: line(out.bottomLine?.bull), bear: line(out.bottomLine?.bear) }, notes, dropped, lessonsAdded: learned.length,
      };
    }
    await this.d.cache.save(scan);
    return { scan, cached: false };
  }
}
