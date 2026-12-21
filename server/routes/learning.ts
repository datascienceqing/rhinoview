/**
 * The AI learning routes (docs/AI_LEARNING_PLAN.md; docs/CONTRACT.md, AI learning):
 *
 * - `POST /api/ai/feedback`: a 👍/👎 rating, with an optional comment.
 * - `GET /api/ai/outcomes`: the featured plans of earlier analyses, checked on the daily bars.
 * - `GET /api/ai/skills`: the learned rules, the proposal, and the versions of each skill.
 * - `POST /api/ai/skills/review`: a review now (one DeepSeek call) that makes a proposal.
 * - `POST /api/ai/skills/:skill/approve | reject | activate`: only the user changes the rules.
 *
 * A weekly check makes a proposal by itself when there is new feedback. It never approves.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiOutcomesResponse, AiSkillsResponse, LearnedVersionInfo, ReviewableSkill } from '@shared/types';
import { MAX_AI_QUESTION_LENGTH, MAX_FEEDBACK_COMMENT, REVIEWABLE_SKILLS } from '@shared/types';
import type { ChatClient } from '../ai/deepseek';
import type { FeedbackStore } from '../ai/feedback';
import { skillOfKind } from '../ai/feedback';
import { learningState } from '../ai/learned';
import type { LearnedStore } from '../ai/learned';
import { summarize } from '../ai/outcomes';
import type { OutcomeStore } from '../ai/outcomes';
import { runReview } from '../ai/review';
import { loadSkill } from '../ai/skills';
import { redact } from '../env';
import { ApiFailure } from '../provider/errors';
import type { MarketService } from '../provider/service';
import { DailyCounter } from './dailyCounter';
import { respond } from './envelope';

/** Reviews a day, manual and weekly together. */
export const REVIEW_DAILY_LIMIT = 10;
/** The weekly check needs at least this much new feedback. */
export const AUTO_REVIEW_MIN_FEEDBACK = 3;
const CHECK_EVERY_MS = 6 * 3600 * 1000;

export interface LearningDeps {
  client: ChatClient | null;
  feedback: FeedbackStore;
  outcomes: OutcomeStore;
  learned: LearnedStore;
  service: MarketService;
  now: () => number;
  /** Days between weekly reviews; 0 turns the weekly check off. */
  reviewDays: number;
}

const skillField = z.enum(REVIEWABLE_SKILLS as unknown as [ReviewableSkill, ...ReviewableSkill[]]);
const feedbackBody = z
  .object({
    kind: z.enum(['analysis', 'social']),
    targetId: z.string().trim().min(1).max(100),
    symbol: z.string().trim().regex(/^[A-Za-z0-9.^=-]{1,16}$/),
    rating: z.enum(['up', 'down']),
    comment: z.string().trim().max(MAX_FEEDBACK_COMMENT).optional(),
    question: z.string().trim().max(MAX_AI_QUESTION_LENGTH).optional(),
  })
  .strict();
const reviewBody = z.object({ skill: skillField }).strict();
const skillParams = z.object({ skill: skillField });
const activateBody = z.object({ version: z.number().int().min(0) }).strict();

function bad(error: z.ZodError): ApiFailure {
  const issue = error.issues[0];
  return new ApiFailure('BAD_REQUEST', `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid'}`);
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (!r.success) throw bad(r.error);
  return r.data;
}

export function registerLearningRoutes(app: FastifyInstance, deps: LearningDeps | null): void {
  const off = () => new ApiFailure('INTERNAL', 'AI learning is not configured.');
  const counter = new DailyCounter(REVIEW_DAILY_LIMIT, deps?.now ?? (() => 0));

  const refreshOutcomes = async (d: LearningDeps) => {
    await d.outcomes.refresh(
      (symbol, from) => d.service.bars({ symbol, timeframe: '1D', from, to: d.now(), adjusted: true }).then((r) => r.bars),
      d.now(),
    );
  };

  async function review(d: LearningDeps, skill: ReviewableSkill, trigger: 'manual' | 'auto') {
    if (!d.client) throw new ApiFailure('INTERNAL', 'The AI helper is not configured.');
    if (!counter.take()) throw new ApiFailure('RATE_LIMITED', 'The daily limit of skill reviews is reached. Try again tomorrow.');
    if (skill === 'trade-check') await refreshOutcomes(d).catch(() => undefined);
    const proposal = await runReview(d.client, {
      skill, currentRules: d.learned.active(skill).rules,
      feedback: d.feedback.since(skill, null), outcomes: d.outcomes.list(),
    }, d.now(), trigger);
    await d.learned.propose(skill, proposal);
    await d.learned.markReviewed(skill, d.now());
  }

  app.post('/api/ai/feedback', (req, reply) =>
    respond(reply, async (): Promise<{ saved: true }> => {
      if (!deps) throw off();
      const b = parse(feedbackBody, req.body);
      const skill = skillOfKind(b.kind);
      const base = await loadSkill(skill);
      await deps.feedback.save({
        kind: b.kind, targetId: b.targetId, symbol: b.symbol.toUpperCase(), rating: b.rating,
        ...(b.comment ? { comment: b.comment } : {}),
        createdAt: deps.now(), skill, skillVersion: base.version, learnedVersion: deps.learned.active(skill).version,
        question: b.kind === 'analysis' ? b.question ?? null : null,
      });
      return { saved: true };
    }),
  );

  app.get('/api/ai/outcomes', (_req, reply) =>
    respond(reply, async (): Promise<AiOutcomesResponse> => {
      if (!deps) throw off();
      await refreshOutcomes(deps);
      const list = deps.outcomes.list();
      return { summary: summarize(list), recent: list.slice(0, 20) };
    }),
  );

  app.get('/api/ai/skills', (_req, reply) =>
    respond(reply, async (): Promise<AiSkillsResponse> => {
      if (!deps) throw off();
      const skills = await Promise.all(
        REVIEWABLE_SKILLS.map(async (name) => {
          const data = deps.learned.data(name);
          const base = await loadSkill(name);
          return learningState(name, data, base.version, deps.feedback.since(name, data.lastReviewAt).length);
        }),
      );
      return { skills, reviewDays: deps.reviewDays };
    }),
  );

  app.post('/api/ai/skills/review', (req, reply) =>
    respond(reply, async (): Promise<{ reviewed: ReviewableSkill }> => {
      if (!deps) throw off();
      const { skill } = parse(reviewBody, req.body);
      await review(deps, skill, 'manual');
      return { reviewed: skill };
    }),
  );

  app.post('/api/ai/skills/:skill/approve', (req, reply) =>
    respond(reply, async (): Promise<LearnedVersionInfo> => {
      if (!deps) throw off();
      const { skill } = parse(skillParams, req.params);
      const v = await deps.learned.approve(skill, deps.now());
      if (!v) throw new ApiFailure('NOT_FOUND', 'This skill has no proposal.');
      return v;
    }),
  );

  app.post('/api/ai/skills/:skill/reject', (req, reply) =>
    respond(reply, async (): Promise<{ rejected: true }> => {
      if (!deps) throw off();
      const { skill } = parse(skillParams, req.params);
      if (!(await deps.learned.reject(skill))) throw new ApiFailure('NOT_FOUND', 'This skill has no proposal.');
      return { rejected: true };
    }),
  );

  app.post('/api/ai/skills/:skill/activate', (req, reply) =>
    respond(reply, async (): Promise<{ active: number }> => {
      if (!deps) throw off();
      const { skill } = parse(skillParams, req.params);
      const { version } = parse(activateBody, req.body);
      if (!(await deps.learned.activate(skill, version))) throw new ApiFailure('NOT_FOUND', `No learned version ${version}.`);
      return { active: version };
    }),
  );

  // ── The weekly check: a proposal when there is enough new feedback. Never an approval. ──
  if (deps && deps.client && deps.reviewDays > 0) {
    const d = deps;
    const check = async () => {
      for (const skill of REVIEWABLE_SKILLS) {
        const data = d.learned.data(skill);
        if (data.proposal) continue;
        if (data.lastReviewAt !== null && d.now() - data.lastReviewAt < d.reviewDays * 86_400) continue;
        if (d.feedback.since(skill, data.lastReviewAt).length < AUTO_REVIEW_MIN_FEEDBACK) continue;
        try {
          await review(d, skill, 'auto');
        } catch (err) {
          app.log.warn({ skill, cause: redact(String(err)) }, 'weekly skill review failed');
        }
      }
    };
    const first = setTimeout(() => void check(), 60_000);
    const timer = setInterval(() => void check(), CHECK_EVERY_MS);
    first.unref?.();
    timer.unref?.();
    app.addHook('onClose', async () => {
      clearTimeout(first);
      clearInterval(timer);
    });
  }
}
