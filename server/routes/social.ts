/**
 * `POST /api/social/scan` (docs/CONTRACT.md, Social scan; docs/SOCIAL_SCAN_PLAN.md). Only the
 * user's "Social search" button calls it: nothing else starts a scan.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SocialLessonsResponse, SocialScanResponse } from '@shared/types';
import { ApiFailure } from '../provider/errors';
import type { LessonsStore } from '../social/lessons';
import type { SocialScanner } from '../social/scan';
import { respond } from './envelope';

const symbolField = z.string().trim().regex(/^[A-Za-z0-9.^=-]{1,16}$/, 'must be 1-16 characters: letters, digits, ".", "^", "=" or "-"');
const scanBody = z.object({ symbol: symbolField, refresh: z.boolean().optional() }).strict();
const lessonsQuery = z.object({ symbol: symbolField });
const lessonId = z.object({ id: z.string().trim().min(1).max(100) });

const NOT_CONFIGURED = 'The social scan is not configured.';

function badRequest(error: z.ZodError): ApiFailure {
  const issue = error.issues[0];
  return new ApiFailure('BAD_REQUEST', `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid'}`);
}

export function registerSocialRoutes(app: FastifyInstance, deps: { scanner: SocialScanner | null; lessons?: LessonsStore | null }): void {
  app.post('/api/social/scan', (req, reply) =>
    respond(reply, async (): Promise<SocialScanResponse> => {
      if (!deps.scanner) throw new ApiFailure('INTERNAL', NOT_CONFIGURED);
      const parsed = scanBody.safeParse(req.body);
      if (!parsed.success) throw badRequest(parsed.error);
      return deps.scanner.scan(parsed.data.symbol, parsed.data.refresh ?? false);
    }),
  );

  /** The ticker lessons: the Hermes seeds, then the learned ones. Local data, no upstream call. */
  app.get('/api/social/lessons', (req, reply) =>
    respond(reply, async (): Promise<SocialLessonsResponse> => {
      if (!deps.scanner || !deps.lessons) throw new ApiFailure('INTERNAL', NOT_CONFIGURED);
      const parsed = lessonsQuery.safeParse(req.query);
      if (!parsed.success) throw badRequest(parsed.error);
      const symbol = parsed.data.symbol.toUpperCase();
      return { symbol, lessons: deps.lessons.list(symbol) };
    }),
  );

  /** Deletes a learned lesson. A Hermes seed is in git and cannot be deleted. */
  app.delete('/api/social/lessons/:id', (req, reply) =>
    respond(reply, async (): Promise<{ deleted: true }> => {
      if (!deps.scanner || !deps.lessons) throw new ApiFailure('INTERNAL', NOT_CONFIGURED);
      const parsed = lessonId.safeParse(req.params);
      if (!parsed.success) throw badRequest(parsed.error);
      if (!(await deps.lessons.remove(parsed.data.id))) throw new ApiFailure('NOT_FOUND', 'No learned lesson with this id.');
      return { deleted: true };
    }),
  );
}
