/**
 * `GET /api/options/put-skew` — put skew from massive.com option prices (server/options).
 *
 * Without a massive.com key the route answers INTERNAL with a message that says so: the
 * chart shows it in the indicator legend, and the rest of the app works as before.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PUT_SKEW_DELTA_MAX, PUT_SKEW_DELTA_MIN, PUT_SKEW_TENOR_MAX, PUT_SKEW_TENOR_MIN } from '@shared/types';
import { redact } from '../env';
import type { PutSkewService } from '../options/service';
import { ApiFailure, mapEngineError } from '../provider/errors';
import { respond } from './envelope';
import { parseQuery } from './schemas';

export interface OptionsRouteDeps {
  putSkew: PutSkewService | null;
}

const int = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d{1,4}$/, 'must be an integer')
    .transform(Number)
    .pipe(z.number().int().min(min, `must be at least ${min}`).max(max, `must be at most ${max}`));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');

export const putSkewQuery = z.object({
  // Option underlyings are plain tickers (letters, digits, "."); indexes such as "^GSPC" have none here.
  symbol: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9.]{1,10}$/, 'must be a stock or ETF ticker')
    .transform((s) => s.toUpperCase()),
  tenor: int(PUT_SKEW_TENOR_MIN, PUT_SKEW_TENOR_MAX),
  delta: int(PUT_SKEW_DELTA_MIN, PUT_SKEW_DELTA_MAX),
  from: date.optional(),
  to: date.optional(),
});

export function registerOptionsRoutes(app: FastifyInstance, deps: OptionsRouteDeps): void {
  app.get('/api/options/put-skew', (req, reply) =>
    respond(reply, async () => {
      const q = parseQuery(putSkewQuery, req.query);
      if (!deps.putSkew) throw new ApiFailure('INTERNAL', 'Put skew needs a massive.com key: set MASSIVE_API_KEY in .env.');
      try {
        return await deps.putSkew.get(q.symbol, q.tenor, q.delta, q.from, q.to);
      } catch (err) {
        if (err instanceof ApiFailure) throw err;
        const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        req.log.warn({ cause: redact(detail) }, 'put skew failed');
        throw mapEngineError(err);
      }
    }),
  );
}
