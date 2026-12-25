/**
 * `POST /api/social/scan`, the capability, and `facts.social` in the analysis, on the
 * synthetic engine with fake upstreams.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { AiAnalyzeEvent, ApiResult, Capabilities, SocialScan, SocialScanResponse } from '@shared/types';
import { buildServer } from '../index';
import { createSyntheticEngine } from '../market';
import type { ChatClient } from '../ai/deepseek';
import { UNAVAILABLE_FUNDAMENTALS } from '../fundamentals';
import { memorySocialCache } from '../social/cache';
import { SocialScanner } from '../social/scan';

const NOW = Date.UTC(2026, 9, 16, 16) / 1000;
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const client: ChatClient = {
  async *stream() {
    yield 'answer';
  },
};

const cachedScan: SocialScan = {
  symbol: 'AAPL', company: 'Apple', scannedAt: NOW - 3600, signalQuality: 'X is earnings chatter.', strongest: 'Services grew.', dropped: 0,
  bottomLine: { bull: 'Services growth.', bear: null },
  sources: { x: { status: 'ok', fetched: 10, kept: 3, offTopic: 5, spam: 2, injection: 0, days: 14, accounts: 3 }, reddit: { status: 'off', fetched: 0, kept: 0, offTopic: 0, spam: 0, injection: 0, days: 0 }, news: { status: 'off', fetched: 0, kept: 0, offTopic: 0, spam: 0, injection: 0, days: 0 }, analyst: { status: 'off', fetched: 0, kept: 0, offTopic: 0, spam: 0, injection: 0, days: 0 } },
  notes: [{ kind: 'catalyst', date: '2026-10-15', claim: 'Services grew.', links: [{ source: 'x', url: 'https://x.com/a/status/1', label: '@a', date: '2026-10-15' }] }],
};

function server(withSocial: boolean) {
  const scanner = withSocial
    ? new SocialScanner({
        xToken: 'token', reddit: null, client, fundamentals: UNAVAILABLE_FUNDAMENTALS, cache: memorySocialCache([cachedScan]),
        fetch: async () => new Response(JSON.stringify({ data: [] })), now: () => NOW, dailyLimit: 5,
      })
    : null;
  app = buildServer({ engine: createSyntheticEngine(), now: () => NOW, provider: 'synthetic', ai: { client, dailyLimit: 5 }, social: scanner });
  return app;
}

describe('social routes', () => {
  it('reports the capability', async () => {
    const on = (await server(true).inject('/api/capabilities')).json() as ApiResult<Capabilities>;
    expect(on.ok && on.data.social).toBe(true);
    await app?.close();
    const off = (await server(false).inject('/api/capabilities')).json() as ApiResult<Capabilities>;
    expect(off.ok && off.data.social).toBe(false);
  });

  it('answers "not configured" without a scanner', async () => {
    const res = await server(false).inject({ method: 'POST', url: '/api/social/scan', payload: { symbol: 'AAPL' } });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ ok: false, error: { code: 'INTERNAL', message: 'The social scan is not configured.' } });
  });

  it('rejects a bad body and unknown fields', async () => {
    const a = server(true);
    expect((await a.inject({ method: 'POST', url: '/api/social/scan', payload: { symbol: '' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/api/social/scan', payload: { symbol: 'AAPL', x: 1 } })).statusCode).toBe(400);
  });

  it('serves a fresh scan from the cache', async () => {
    const res = await server(true).inject({ method: 'POST', url: '/api/social/scan', payload: { symbol: 'aapl' } });
    const body = res.json() as ApiResult<SocialScanResponse>;
    expect(body.ok && body.data.cached).toBe(true);
    expect(body.ok && body.data.scan?.notes).toHaveLength(1);
  });

  it('puts the cached scan in the facts of the analysis, without URLs', async () => {
    const res = await server(true).inject({ method: 'POST', url: '/api/ai/analyze', payload: { symbol: 'AAPL', question: 'Can I long AAPL?' } });
    const first = res.payload.split('\n\n').find((l) => l.startsWith('data: '));
    const ev = JSON.parse((first ?? '').slice(6)) as AiAnalyzeEvent;
    expect(ev.type === 'facts' && ev.facts.social).toEqual({
      scannedAt: '2026-10-16', ageHours: 1, signalQuality: 'X is earnings chatter.', strongest: 'Services grew.',
      bottomLine: { bull: 'Services growth.', bear: null },
      coverage: 'X: 3 real posts from 3 accounts of 10, 2 bot or promo posts removed, 14 days; Reddit: off',
      notes: [{ kind: 'catalyst', date: '2026-10-15', claim: 'Services grew.', sources: ['@a'] }],
    });
  });
});
