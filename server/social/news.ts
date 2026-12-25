/**
 * FMP news for a scan (docs/SOCIAL_SCAN_PLAN.md, section 3). The news is reported news, not
 * crowd opinion, so each article is an item with source `news`. The label names the publisher,
 * and the date is the publication date. Law-firm notices are removed: they are not news about
 * the company, and the Hermes search removed them too.
 */
import type { NewsArticle } from '@shared/types';
import type { RawPost } from './filter';

/** Notices from law firms and shareholder-alert sites. They repeat for every lawsuit or probe. */
const LAW_FIRM = /\b(investigation|investigates|class action|shareholder alert|lead plaintiff|securities fraud|rosen|pomerantz|kessler|bragar|levi & korsinsky|robbins llp)\b/i;

const MAX_SUMMARY = 300;

/**
 * The articles of the window, as items. Relevance, injection, and template filters run later,
 * in `filterPosts`, the same as for posts.
 */
export function newsItems(articles: readonly NewsArticle[], since: number): RawPost[] {
  const out: RawPost[] = [];
  for (const a of articles) {
    if (a.publishedAt < since) continue;
    if (LAW_FIRM.test(a.title)) continue;
    const summary = (a.summary ?? '').trim();
    out.push({
      source: 'news',
      id: `${a.publishedAt}|${a.title.slice(0, 80)}`,
      url: a.url,
      label: `News: ${a.publisher ?? a.site ?? 'unknown publisher'}`,
      createdAt: a.publishedAt,
      text: summary ? `${a.title}\n${summary.slice(0, MAX_SUMMARY)}` : a.title,
      engagement: 0,
    });
  }
  return out;
}
