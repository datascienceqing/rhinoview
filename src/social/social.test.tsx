import { fireEvent, render, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { SocialScan, SocialScanResponse } from '@shared/types';
import { TIMEFRAMES } from '@shared/types';
import { server } from '../../mocks/server';
import { resetCapabilitiesCache } from '../data';
import { I18nProvider } from '../i18n';
import { SocialSection } from './SocialSection';
import { resetSocialStore } from './store';

const scan = (over: Partial<SocialScan> = {}): SocialScan => ({
  symbol: 'AAPL', company: 'Apple', scannedAt: Math.floor(Date.now() / 1000) - 2 * 3600, signalQuality: 'X is earnings chatter; Reddit is thin.', strongest: 'Services grew.', dropped: 0,
  bottomLine: { bull: 'Services growth holds.', bear: 'Lawsuit risk.' },
  sources: {
    x: { status: 'ok', fetched: 100, kept: 30, offTopic: 18, spam: 52, injection: 0, days: 14, accounts: 24 },
    reddit: { status: 'ok', fetched: 60, kept: 4, offTopic: 50, spam: 6, injection: 0, days: 365, subreddits: [{ name: 'stocks', posts: 3 }, { name: 'wallstreetbets', posts: 1 }] },
    news: { status: 'ok', fetched: 12, kept: 6, offTopic: 2, spam: 4, injection: 0, days: 60 },
    analyst: { status: 'ok', fetched: 300, kept: 2, offTopic: 0, spam: 0, injection: 0, days: 60 },
  },
  notes: [
    { kind: 'catalyst', date: '2026-12-10', claim: 'Services revenue up 14%.', links: [{ source: 'x', url: 'https://x.com/a/status/1', label: '@a', date: '2026-12-10' }] },
    {
      kind: 'risk', date: '2026-12-08', claim: 'Lawsuit filed over app store fees.',
      links: [{ source: 'reddit', url: 'https://www.reddit.com/r/stocks/comments/p', label: 'r/stocks', date: '2026-12-08' }, { source: 'reddit', url: 'https://www.reddit.com/r/stocks/comments/q', label: 'r/stocks', date: '2026-12-08' }],
    },
  ],
  ...over,
});

const ok = (data: SocialScanResponse) => HttpResponse.json({ ok: true, data });

function enableSocial() {
  server.use(http.get('*/api/capabilities', () => HttpResponse.json({ ok: true, data: { timeframes: [...TIMEFRAMES], delayed: true, provider: 'mock', fundamentals: true, ai: true, social: true } })));
}

beforeEach(() => {
  resetCapabilitiesCache();
  resetSocialStore();
});

const wrap = ({ children }: { children: React.ReactNode }) => <I18nProvider>{children}</I18nProvider>;

describe('SocialSection', () => {
  it('shows nothing when the server has no social search', async () => {
    const { container } = render(<SocialSection symbol="AAPL" />, { wrapper: wrap });
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelector('.social')).toBeNull();
  });

  it('sends no request until the user clicks "Social search"', async () => {
    enableSocial();
    const seen: unknown[] = [];
    server.use(
      http.post('*/api/social/scan', async ({ request }) => {
        seen.push(await request.json());
        return ok({ scan: scan(), cached: false });
      }),
    );
    render(<SocialSection symbol="aapl" />, { wrapper: wrap });
    const button = await screen.findByRole('button', { name: 'Social search' });
    expect(seen).toEqual([]);

    fireEvent.click(button);
    expect(await screen.findByText('Services revenue up 14%.', { exact: false })).toBeTruthy();
    expect(seen).toEqual([{ symbol: 'AAPL', refresh: false }]);

    fireEvent.click(screen.getByRole('button', { name: 'Search again' }));
    await screen.findByRole('button', { name: 'Search again' });
    expect(seen).toEqual([{ symbol: 'AAPL', refresh: false }, { symbol: 'AAPL', refresh: true }]);
  });

  it('shows the brief report: source counts, comment, strongest point, headlines with links, and bottom line', async () => {
    enableSocial();
    server.use(http.post('*/api/social/scan', () => ok({ scan: scan(), cached: false })));
    render(<SocialSection symbol="AAPL" />, { wrapper: wrap });
    fireEvent.click(await screen.findByRole('button', { name: 'Social search' }));
    expect(await screen.findByText(/X: 30 real posts from 24 accounts \(100 fetched, 52 bot or promo removed\), 14 days/)).toBeTruthy();
    expect(screen.getByText(/Reddit: 4 real posts \(60 fetched, 6 spam removed\), 365 days/)).toBeTruthy();
    expect(screen.getByText(/r\/stocks 3, r\/wallstreetbets 1/)).toBeTruthy();
    expect(screen.getByText('X is earnings chatter; Reddit is thin.')).toBeTruthy();
    expect(screen.getByText('Scanned 2 hours ago')).toBeTruthy();
    expect(screen.getByText('Services growth holds.', { exact: false })).toBeTruthy();
    expect(screen.getByText('Lawsuit risk.', { exact: false })).toBeTruthy();
    // A repeated label gets a number.
    expect(screen.getByRole('link', { name: 'r/stocks 2' }).getAttribute('href')).toBe('https://www.reddit.com/r/stocks/comments/q');
    expect(screen.getByRole('link', { name: '@a' }).getAttribute('rel')).toContain('noopener');
  });

  it('shows the error of a failed search', async () => {
    enableSocial();
    server.use(
      http.post('*/api/social/scan', () => HttpResponse.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'The daily limit of social scans is reached. Try again tomorrow.' } }, { status: 429 })),
    );
    render(<SocialSection symbol="AAPL" />, { wrapper: wrap });
    fireEvent.click(await screen.findByRole('button', { name: 'Social search' }));
    expect((await screen.findByRole('alert')).textContent).toContain('daily limit of social scans');
  });
});
