import { describe, expect, it } from 'vitest';
import type { FundamentalsOverview, NewsArticle } from '@shared/types';
import type { ChatClient } from '../ai/deepseek';
import { UNAVAILABLE_FUNDAMENTALS } from '../fundamentals';
import type { FundamentalsProvider } from '../fundamentals/types';
import { analystItems, isRatingChange } from './analyst';
import type { GradeRow } from './analyst';
import { memorySocialCache } from './cache';
import type { RawPost } from './filter';
import { selectPosts } from './filter';
import { isAllowedItemUrl } from './guard';
import { newsItems } from './news';
import { SocialScanner } from './scan';
import type { SocialFetch } from './x';

const NOW = 1_797_000_000;
const DAY = 86_400;
/** The New York date, as the server writes it. */
const nyDay = (t: number) => new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const post = (id: string, createdAt: number, engagement: number): RawPost => ({ source: 'x', id, url: `https://x.com/a/status/${id}`, label: '@a', createdAt, text: `$ABT ${id}`, engagement });

describe('selectPosts', () => {
  it('keeps the newest posts even when they have little engagement', () => {
    // Nine old posts with high engagement, then one new post with none, in engagement order.
    const old = Array.from({ length: 9 }, (_, i) => post(`old${i}`, NOW - 30 * DAY, 100 - i));
    const fresh = post('fresh', NOW - 60, 0);
    const kept = selectPosts([...old, fresh], 6);
    expect(kept).toHaveLength(6);
    expect(kept.map((p) => p.id)).toContain('fresh');
  });

  it('keeps the input order, and returns every post when the limit is not reached', () => {
    const posts = [post('a', NOW, 5), post('b', NOW - DAY, 3)];
    expect(selectPosts(posts, 10).map((p) => p.id)).toEqual(['a', 'b']);
  });
});

describe('newsItems', () => {
  const article = (title: string, publishedAt: number, extra: Partial<NewsArticle> = {}): NewsArticle => ({
    publishedAt, title, summary: null, publisher: 'Reuters', site: 'reuters.com', url: 'https://www.reuters.com/x', ...extra,
  });

  it('labels each article with its publisher and keeps only the window', () => {
    const out = newsItems([article('Abbott raises dividend', NOW - DAY), article('Old story', NOW - 90 * DAY)], NOW - 60 * DAY);
    expect(out.map((p) => [p.source, p.label, p.createdAt])).toEqual([['news', 'News: Reuters', NOW - DAY]]);
    expect(out[0]?.url).toBe('https://www.reuters.com/x');
  });

  it('drops law-firm notices', () => {
    const out = newsItems([article('ABT investigation by Pomerantz law firm', NOW - DAY), article('Abbott Q4 results', NOW - DAY)], NOW - 60 * DAY);
    expect(out.map((p) => p.text)).toEqual(['Abbott Q4 results']);
  });
});

describe('analyst ratings', () => {
  const grade = (over: Partial<GradeRow>): GradeRow => ({ date: '2026-11-19', gradingCompany: 'Leerink Partners', previousGrade: 'Market Perform', newGrade: 'Outperform', action: 'upgrade', ...over });

  it('keeps upgrades, downgrades and initiations, and not routine maintain rows', () => {
    expect(isRatingChange('upgrade')).toBe(true);
    expect(isRatingChange('downgrade')).toBe(true);
    expect(isRatingChange('initiate')).toBe(true);
    expect(isRatingChange('maintain')).toBe(false);
    expect(isRatingChange(null)).toBe(false);
  });

  it('builds an item without a link, dated, and naming the ticker', () => {
    const [item] = analystItems([grade({}), grade({ action: 'maintain', date: '2026-11-20' })], 'abt', NOW - 60 * DAY);
    expect(item).toMatchObject({ source: 'analyst', url: null, label: 'Rating: Leerink Partners' });
    expect(item?.text).toBe('ABT analyst rating: Leerink Partners upgrade Market Perform to Outperform');
  });

  it('drops a change older than the window', () => {
    expect(analystItems([grade({ date: '2026-01-02' })], 'ABT', NOW - 60 * DAY)).toEqual([]);
  });
});

describe('isAllowedItemUrl', () => {
  it('allows a post link only on its own host, a news link on any https site, and no link for a rating', () => {
    expect(isAllowedItemUrl('x', 'https://x.com/a/status/1')).toBe(true);
    expect(isAllowedItemUrl('x', 'https://evil.example/a')).toBe(false);
    expect(isAllowedItemUrl('news', 'https://www.reuters.com/x')).toBe(true);
    expect(isAllowedItemUrl('news', 'http://www.reuters.com/x')).toBe(false);
    expect(isAllowedItemUrl('analyst', null)).toBe(true);
    expect(isAllowedItemUrl('analyst', 'https://x.com/a/status/1')).toBe(false);
  });
});

describe('SocialScanner with news and ratings', () => {
  it('sends labelled news and rating items to the model, and links each one correctly', async () => {
    const articles: NewsArticle[] = [{ publishedAt: NOW - 2 * DAY, title: 'Abbott raises quarterly dividend 6.3%', summary: null, publisher: 'Reuters', site: 'reuters.com', url: 'https://www.reuters.com/abt' }];
    const fundamentals: FundamentalsProvider = {
      ...UNAVAILABLE_FUNDAMENTALS,
      available: true,
      getOverview: async () => ({ profile: { name: 'Abbott Laboratories' } }) as unknown as FundamentalsOverview,
      getNews: async () => ({ symbol: 'ABT', from: '2026-10-25', to: '2026-12-24', articles, truncated: false }),
    };
    let lastUser = '';
    const client: ChatClient = {
      async *stream(messages) {
        lastUser = messages[messages.length - 1]?.content ?? '';
        yield JSON.stringify({
          signalQuality: 'News and ratings.', strongest: null, bottomLine: { bull: null, bear: null },
          notes: [
            { kind: 'catalyst', date: '2026-12-01', claim: 'Reuters reports the dividend raise.', postIds: ['n1'] },
            { kind: 'catalyst', date: '2026-11-19', claim: 'Leerink upgraded Abbott to Outperform.', postIds: ['a1'] },
          ],
        });
      },
    };
    const fetch: SocialFetch = async () => json({ data: [] });
    const grades = {
      getJson: async () => [{ symbol: 'ABT', date: '2026-11-19', gradingCompany: 'Leerink Partners', previousGrade: 'Market Perform', newGrade: 'Outperform', action: 'upgrade' }],
    };
    const s = new SocialScanner({
      xToken: 'x-token', reddit: null, client, fundamentals, grades, cache: memorySocialCache(), fetch, now: () => NOW, dailyLimit: 5,
    });
    const r = await s.scan('ABT', false);

    const input = JSON.parse(lastUser) as { posts: { id: string; source: string; author: string }[] };
    expect(input.posts.map((p) => [p.id, p.source, p.author])).toEqual([
      ['n1', 'news', 'News: Reuters'],
      ['a1', 'analyst', 'Rating: Leerink Partners'],
    ]);
    expect(r.scan.sources.news).toMatchObject({ status: 'ok', kept: 1, days: 60 });
    expect(r.scan.sources.analyst).toMatchObject({ status: 'ok', kept: 1, days: 60 });
    expect(r.scan.notes.find((n) => n.claim.startsWith('Reuters'))?.links).toEqual([
      { source: 'news', url: 'https://www.reuters.com/abt', label: 'News: Reuters', date: nyDay(NOW - 2 * DAY) },
    ]);
    expect(r.scan.notes.find((n) => n.claim.startsWith('Leerink'))?.links).toEqual([
      { source: 'analyst', url: null, label: 'Rating: Leerink Partners', date: '2026-11-19' },
    ]);
  });
});
