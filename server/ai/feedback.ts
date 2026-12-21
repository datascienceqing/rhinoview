/**
 * The user's feedback on AI answers and social searches (docs/AI_LEARNING_PLAN.md, part 2). One
 * JSON file in the gitignored data folder. A second rating of one target replaces the first.
 */
import type { AiFeedbackRequest, ReviewableSkill } from '@shared/types';
import type { JsonFile } from './jsonFile';

export const MAX_FEEDBACK = 500;

export interface StoredFeedback extends Omit<AiFeedbackRequest, 'question'> {
  createdAt: number;
  skill: ReviewableSkill;
  /** The base skill version and the learned version that made the answer. */
  skillVersion: string;
  learnedVersion: number;
  /** The question of an analysis (the user's own words), or null. */
  question: string | null;
}

export const skillOfKind = (kind: AiFeedbackRequest['kind']): ReviewableSkill => (kind === 'analysis' ? 'trade-check' : 'social-scan');

export interface FeedbackStore {
  save(f: StoredFeedback): Promise<void>;
  list(): readonly StoredFeedback[];
  /** Items for `skill` after `since` (Unix seconds; null: all). */
  since(skill: ReviewableSkill, since: number | null): StoredFeedback[];
}

export function feedbackStore(file: JsonFile<StoredFeedback[]>): FeedbackStore {
  return {
    async save(f) {
      const rest = file.get().filter((x) => !(x.kind === f.kind && x.targetId === f.targetId));
      await file.set([f, ...rest].slice(0, MAX_FEEDBACK));
    },
    list: () => file.get(),
    since: (skill, since) => file.get().filter((f) => f.skill === skill && (since === null || f.createdAt > since)),
  };
}
