/**
 * The skill review (docs/AI_LEARNING_PLAN.md, part 4). DeepSeek reads the user's feedback and
 * the plan outcomes of one skill and proposes the complete list of learned rules. The server
 * checks the rules and saves them as a proposal; only the user can approve it.
 *
 * The review never gets answer text or post text: only the user's own words and numbers. So a
 * social post cannot reach the skill rules.
 */
import { z } from 'zod';
import type { AiOutcome, ReviewableSkill, SkillProposal } from '@shared/types';
import { isSafeLine } from '../social/guard';
import type { ChatClient } from './deepseek';
import type { StoredFeedback } from './feedback';
import { summarize } from './outcomes';
import { loadSkill } from './skills';
import { ApiFailure } from '../provider/errors';

export const MAX_RULES = 12;
export const MAX_RULE_LENGTH = 240;
export const MAX_RULES_TOTAL = 3000;
const MAX_FEEDBACK_ITEMS = 100;

const output = z.object({ summary: z.string().min(1).max(800), rules: z.array(z.string()).max(30) });

export interface ReviewInput {
  skill: ReviewableSkill;
  currentRules: readonly string[];
  feedback: readonly StoredFeedback[];
  outcomes: readonly AiOutcome[];
}

const nyDay = (t: number) => new Date(t * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

/** The counts for each side and plan kind. */
export function outcomesByPlan(list: readonly AiOutcome[]) {
  const keys = [...new Set(list.map((o) => `${o.side} ${o.plan}`))].sort();
  return keys.map((k) => ({ plan: k, ...summarize(list.filter((o) => `${o.side} ${o.plan}` === k)) }));
}

export function reviewMessageInput(i: ReviewInput, baseBody: string) {
  return {
    skill: i.skill,
    baseSkill: baseBody,
    currentRules: i.currentRules,
    feedback: i.feedback.slice(0, MAX_FEEDBACK_ITEMS).map((f) => ({
      rating: f.rating, date: nyDay(f.createdAt), symbol: f.symbol, question: f.question ?? null, comment: f.comment ?? null,
    })),
    ...(i.skill === 'trade-check' ? { outcomes: { summary: summarize(i.outcomes), byPlan: outcomesByPlan(i.outcomes) } } : {}),
  };
}

/** The checked rules: trimmed, plain text, no duplicates, within the limits. Throws when nothing usable is left of a non-empty list. */
export function checkRules(rules: readonly string[]): string[] {
  const out: string[] = [];
  let total = 0;
  for (const r of rules) {
    const t = r.trim().replace(/\s+/g, ' ').replace(/^[-*•]\s*/, '');
    if (t.length < 8 || t.length > MAX_RULE_LENGTH || !isSafeLine(t) || out.includes(t)) continue;
    if (total + t.length > MAX_RULES_TOTAL || out.length >= MAX_RULES) break;
    out.push(t);
    total += t.length;
  }
  return out;
}

export async function runReview(client: ChatClient, input: ReviewInput, now: number, trigger: SkillProposal['trigger']): Promise<SkillProposal> {
  const [reviewer, base] = await Promise.all([loadSkill('skill-review'), loadSkill(input.skill)]);
  let text = '';
  const abort = new AbortController();
  for await (const delta of client.stream(
    [{ role: 'system', content: reviewer.body }, { role: 'user', content: JSON.stringify(reviewMessageInput(input, base.body)) }],
    abort.signal,
    { thinking: 'high' },
  )) {
    text += delta;
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  let parsed: z.infer<typeof output> | null = null;
  if (start >= 0 && end > start) {
    try {
      const r = output.safeParse(JSON.parse(text.slice(start, end + 1)));
      if (r.success) parsed = r.data;
    } catch {
      parsed = null;
    }
  }
  if (!parsed) throw new ApiFailure('UPSTREAM_ERROR', 'The AI service did not return a review.');
  const summary = parsed.summary.trim().replace(/\s+/g, ' ');
  return {
    createdAt: now,
    baseVersion: base.version,
    summary: isSafeLine(summary) ? summary : 'The review summary was removed because it was not plain text.',
    rules: checkRules(parsed.rules),
    trigger,
  };
}
