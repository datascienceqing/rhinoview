import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ApiResult, PutSkewResponse } from '@shared/types';
import { buildServer } from '../index';
import { createSyntheticEngine } from '../market';
import type { PutSkewService } from '../options/service';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const RESPONSE: PutSkewResponse = { symbol: 'SPY', tenor: 30, delta: 25, from: '2026-01-02', to: '2026-01-05', points: [] };

async function get(putSkew: PutSkewService | null, query: string) {
  app = buildServer({ engine: createSyntheticEngine(), putSkew });
  const res = await app.inject({ method: 'GET', url: `/api/options/put-skew?${query}` });
  return { status: res.statusCode, body: res.json<ApiResult<PutSkewResponse>>() };
}

describe('GET /api/options/put-skew', () => {
  const fake = { get: async () => RESPONSE } as unknown as PutSkewService;

  it('passes the parsed query to the service', async () => {
    let seen: unknown[] = [];
    const spy = { get: async (...args: unknown[]) => ((seen = args), RESPONSE) } as unknown as PutSkewService;
    const { status, body } = await get(spy, 'symbol=spy&tenor=30&delta=25&from=2026-01-02&to=2026-01-05');
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, data: RESPONSE });
    expect(seen).toEqual(['SPY', 30, 25, '2026-01-02', '2026-01-05']);
  });

  it.each([
    ['symbol=SPY&tenor=3&delta=25', 'tenor below the minimum'],
    ['symbol=SPY&tenor=30&delta=50', 'delta above the maximum'],
    ['symbol=%5EGSPC&tenor=30&delta=25', 'an index symbol'],
    ['symbol=SPY&tenor=30&delta=25&from=2026-1-2', 'a malformed date'],
  ])('answers BAD_REQUEST for %s (%s)', async (query) => {
    const { status, body } = await get(fake, query);
    expect(status).toBe(400);
    expect(body.ok).toBe(false);
  });

  it('says that the key is missing when there is no service', async () => {
    const { status, body } = await get(null, 'symbol=SPY&tenor=30&delta=25');
    expect(status).toBe(500);
    expect(body.ok === false && body.error.message).toContain('MASSIVE_API_KEY');
  });
});
