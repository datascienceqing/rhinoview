import { describe, expect, it } from 'vitest';
import { accountCount, cashtagCount, companyStem, filterPosts, isCryptoSpam, isFilingPost, isRelevant, subredditCounts, templateKey } from './filter';
import type { RawPost } from './filter';

const post = (over: Partial<RawPost>): RawPost => ({
  source: 'x', id: '1', url: 'https://x.com/i/status/1', label: '@a', createdAt: 1_800_000_000, text: '$NVDA', engagement: 0, ...over,
});

describe('companyStem', () => {
  it('removes the legal suffixes', () => {
    expect(companyStem('NVIDIA Corporation')).toBe('NVIDIA');
    expect(companyStem('Lumentum Holdings Inc.')).toBe('Lumentum');
    expect(companyStem('Carvana Co.')).toBe('Carvana');
    expect(companyStem('Alphabet Inc. Class A')).toBe('Alphabet');
  });

  it('gives null for an empty or very short name', () => {
    expect(companyStem(null)).toBeNull();
    expect(companyStem('GE')).toBeNull();
  });
});

describe('isRelevant', () => {
  it('accepts the ticker in capitals, with or without "$"', () => {
    expect(isRelevant('Long $LITE into earnings', 'LITE', null)).toBe(true);
    expect(isRelevant('LITE beat again', 'LITE', null)).toBe(true);
  });

  it('rejects the ticker as a lowercase word or inside a longer word', () => {
    expect(isRelevant('a lite beer', 'LITE', null)).toBe(false);
    expect(isRelevant('$LITEX moon', 'LITE', null)).toBe(false);
  });

  it('accepts the company name in any case', () => {
    expect(isRelevant('lumentum capacity is sold out', 'LITE', 'Lumentum')).toBe(true);
  });
});

describe('spam rules', () => {
  it('finds crypto spam', () => {
    expect(isCryptoSpam(`buy now 0x${'a'.repeat(40)}`)).toBe(true);
    expect(isCryptoSpam('Claim your airdrop')).toBe(true);
    expect(isCryptoSpam('Guidance raised')).toBe(false);
  });

  it('counts distinct cashtags', () => {
    expect(cashtagCount('$NVDA $AMD $nvda $TSM')).toBe(3);
  });

  it('gives one template key for posts that differ in numbers, links, and mentions', () => {
    expect(templateKey('I made $80,000 with $LMND @x https://t.co/a')).toBe(templateKey('I made $6,000 with $LMND @y https://t.co/b'));
  });
});

describe('filterPosts', () => {
  it('keeps relevant posts, most engaged first, and removes spam, baskets, and template copies', () => {
    const posts = [
      post({ id: 'a', text: '$NVDA guidance raised', engagement: 5 }),
      post({ id: 'b', text: 'unrelated post', engagement: 100 }),
      post({ id: 'c', text: `$NVDA 0x${'b'.repeat(40)}`, engagement: 50 }),
      post({ id: 'd', text: '$NVDA $AMD $TSM $AVGO $MU $INTC', engagement: 40 }),
      post({ id: 'e', text: 'I made $9,000 with $NVDA', engagement: 30 }),
      post({ id: 'f', text: 'I made $7,500 with $NVDA', engagement: 20 }),
    ];
    const r = filterPosts(posts, 'NVDA', null, 10);
    expect(r.fetched).toBe(6);
    expect(r.kept.map((p) => p.id)).toEqual(['e', 'a']);
    expect(r.offTopic).toBe(1);
    // Crypto, basket, and one template copy.
    expect(r.spam).toBe(3);
  });

  it('keeps a Reddit post with many cashtags (the basket rule is for X)', () => {
    const r = filterPosts([post({ source: 'reddit', text: '$NVDA $AMD $TSM $AVGO $MU $INTC DD' })], 'NVDA', null, 10);
    expect(r.kept).toHaveLength(1);
  });

  it('stops at the limit, and does not count the posts after it as spam', () => {
    const posts = Array.from({ length: 5 }, (_, i) => post({ id: String(i), text: `$NVDA point ${'abcde'[i]}` }));
    const r = filterPosts(posts, 'NVDA', null, 2);
    expect(r.kept).toHaveLength(2);
    expect(r.spam).toBe(0);
  });
});

describe('isFilingPost', () => {
  it('marks the filing-bot subreddits', () => {
    expect(isFilingPost(post({ source: 'reddit', subreddit: 'SECWatch' }))).toBe(true);
    expect(isFilingPost(post({ source: 'reddit', subreddit: 'stocks' }))).toBe(false);
  });
});

describe('source counts', () => {
  it('counts the subreddits, most posts first', () => {
    const posts = [post({ source: 'reddit', subreddit: 'stocks' }), post({ source: 'reddit', subreddit: 'wsb' }), post({ source: 'reddit', subreddit: 'wsb' })];
    expect(subredditCounts(posts)).toEqual([{ name: 'wsb', posts: 2 }, { name: 'stocks', posts: 1 }]);
  });

  it('counts the distinct X accounts', () => {
    expect(accountCount([post({ label: '@a' }), post({ label: '@a' }), post({ label: '@b' })])).toBe(2);
  });
});
