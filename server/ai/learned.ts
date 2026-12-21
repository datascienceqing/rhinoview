/**
 * Learned skill rules (docs/AI_LEARNING_PLAN.md, part 4). The base skills are in git. A review
 * proposes a list of learned rules; the user approves it in the app; the server then adds the
 * active list to the skill as a "Learned rules" section. Each approval makes a new version, and
 * the user can go back to any version, or to the base skill only (version 0).
 *
 * One JSON file for each skill, in the gitignored data folder: the worktree never changes.
 */
import { join } from 'node:path';
import type { LearnedVersionInfo, ReviewableSkill, SkillLearningState, SkillProposal } from '@shared/types';
import { REVIEWABLE_SKILLS } from '@shared/types';
import { memoryJsonFile, openJsonFile } from './jsonFile';
import type { JsonFile, JsonFileOptions } from './jsonFile';
import type { Skill } from './skills';

export const MAX_VERSIONS = 30;

export interface SkillData {
  versions: LearnedVersionInfo[];
  active: number;
  proposal: SkillProposal | null;
  lastReviewAt: number | null;
}

const EMPTY: SkillData = { versions: [], active: 0, proposal: null, lastReviewAt: null };

export interface LearnedStore {
  data(name: ReviewableSkill): SkillData;
  /** The rules of the active version, and its number (0: none). */
  active(name: ReviewableSkill): { version: number; rules: string[] };
  propose(name: ReviewableSkill, proposal: SkillProposal): Promise<void>;
  /** Makes the proposal the new active version. Null when there is no proposal. */
  approve(name: ReviewableSkill, now: number): Promise<LearnedVersionInfo | null>;
  reject(name: ReviewableSkill): Promise<boolean>;
  /** Makes an existing version active, or 0 for the base skill only. False for an unknown version. */
  activate(name: ReviewableSkill, version: number): Promise<boolean>;
  markReviewed(name: ReviewableSkill, now: number): Promise<void>;
}

function store(files: Record<ReviewableSkill, JsonFile<SkillData>>): LearnedStore {
  const get = (n: ReviewableSkill) => files[n].get();
  const set = (n: ReviewableSkill, d: SkillData) => files[n].set(d);
  return {
    data: get,
    active(name) {
      const d = get(name);
      const v = d.versions.find((x) => x.version === d.active);
      return v ? { version: v.version, rules: v.rules } : { version: 0, rules: [] };
    },
    propose: (name, proposal) => set(name, { ...get(name), proposal }),
    async approve(name, now) {
      const d = get(name);
      if (!d.proposal) return null;
      const version = (d.versions[d.versions.length - 1]?.version ?? 0) + 1;
      const info: LearnedVersionInfo = { version, createdAt: now, baseVersion: d.proposal.baseVersion, summary: d.proposal.summary, rules: d.proposal.rules };
      await set(name, { ...d, versions: [...d.versions, info].slice(-MAX_VERSIONS), active: version, proposal: null });
      return info;
    },
    async reject(name) {
      const d = get(name);
      if (!d.proposal) return false;
      await set(name, { ...d, proposal: null });
      return true;
    },
    async activate(name, version) {
      const d = get(name);
      if (version !== 0 && !d.versions.some((v) => v.version === version)) return false;
      await set(name, { ...d, active: version });
      return true;
    },
    markReviewed: (name, now) => set(name, { ...get(name), lastReviewAt: now }),
  };
}

export function memoryLearnedStore(): LearnedStore {
  return store({ 'trade-check': memoryJsonFile(EMPTY), 'social-scan': memoryJsonFile(EMPTY) });
}

/** One file for each skill: `<dir>/<skill>.json`. */
export async function openLearnedStore(dir: string, opts: JsonFileOptions = {}): Promise<LearnedStore> {
  const entries = await Promise.all(REVIEWABLE_SKILLS.map(async (n) => [n, await openJsonFile<SkillData>(join(dir, `${n}.json`), 1, EMPTY, opts)] as const));
  return store(Object.fromEntries(entries) as Record<ReviewableSkill, JsonFile<SkillData>>);
}

/**
 * The skill with its learned rules. The rules come after the base text, so the base rules
 * (and the safety rules in them) win when the two conflict.
 */
export function withLearnedRules(skill: Skill, learned: { version: number; rules: readonly string[] }): Skill {
  if (learned.version === 0 || learned.rules.length === 0) return skill;
  const section = `\n## Learned rules (version ${learned.version})\n\nThe user approved these rules after reviews of earlier answers. Follow them when they do not conflict with the rules above. The rules above win.\n\n${learned.rules.map((r) => `- ${r}`).join('\n')}\n`;
  return { ...skill, body: `${skill.body.trimEnd()}\n${section}` };
}

export function learningState(name: ReviewableSkill, d: SkillData, baseVersion: string, newFeedback: number): SkillLearningState {
  const v = d.versions.find((x) => x.version === d.active);
  return {
    name, baseVersion, active: v ? v.version : 0, rules: v ? v.rules : [], proposal: d.proposal,
    versions: d.versions, newFeedback, lastReviewAt: d.lastReviewAt,
  };
}
