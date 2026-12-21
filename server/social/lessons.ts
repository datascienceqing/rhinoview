/**
 * Ticker lessons (docs/SOCIAL_SCAN_PLAN.md, section 11): what earlier searches learned about
 * searching one ticker. The seeds come from the Hermes skills (in git). Learned lessons come
 * from the model after a search and go to one JSON file in the data folder.
 *
 * A learned lesson came from a model that read untrusted posts, so it is quarantined:
 * - plain text only (the injection buffer), at most LESSON_MAX_TEXT characters;
 * - a query must use plain characters and name the ticker or the company;
 * - at most MAX_LEARNED per ticker, and each expires after LESSON_TTL_DAYS;
 * - the model gets lessons as data, never as instructions, and the user can delete them.
 */
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { SocialLesson } from '@shared/types';
import { nodeWorkspaceFs } from '../workspace/store';
import type { WorkspaceFs } from '../workspace/store';
import { isSafeLine } from './guard';
import { SEED_LESSONS } from './seedLessons';

export const MAX_LEARNED = 3;
export const LESSON_TTL_DAYS = 90;
export const LESSON_MAX_TEXT = 160;
export const MAX_LESSON_QUERIES = 2;
const QUERY = /^[A-Za-z0-9$ "'.&-]{2,40}$/;
const VERSION = 1;

/** A query from a lesson: plain characters, and it names the ticker or the company. */
export function isSafeQuery(query: string, symbol: string, company: string | null): boolean {
  if (!QUERY.test(query)) return false;
  const q = query.toLowerCase();
  const base = symbol.toLowerCase().replace(/[.-].*$/, '');
  return q.includes(base) || (company !== null && q.includes(company.toLowerCase()));
}

/** A proposed lesson after the checks, or null. */
export function checkLesson(text: string, queries: readonly string[], symbol: string, company: string | null): { text: string; queries: string[] } | null {
  const t = text.trim().replace(/\s+/g, ' ');
  if (t.length < 8 || t.length > LESSON_MAX_TEXT || !isSafeLine(t)) return null;
  const q = queries.map((x) => x.trim()).filter((x) => isSafeQuery(x, symbol, company)).slice(0, MAX_LESSON_QUERIES);
  return { text: t, queries: q };
}

export interface LessonsStore {
  /** The seeds, then the learned lessons that did not expire, newest first. */
  list(symbol: string): SocialLesson[];
  /** Adds checked lessons. A lesson with the same text replaces the old one. */
  add(symbol: string, lessons: readonly { text: string; queries: string[] }[]): Promise<void>;
  /** Deletes a learned lesson. False when it is not there (seeds cannot be deleted). */
  remove(id: string): Promise<boolean>;
}

const seedsOf = (symbol: string): SocialLesson[] =>
  (SEED_LESSONS[symbol] ?? []).map((l, i) => ({ id: `seed-${symbol}-${i}`, text: l.text, queries: [...l.queries], source: 'hermes', createdAt: 0 }));

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface LessonsOptions {
  fs?: WorkspaceFs;
  newId?: () => string;
  now: () => number;
  warn?: (message: string) => void;
}

export function memoryLessonsStore(now: () => number): LessonsStore {
  let learned: (SocialLesson & { symbol: string })[] = [];
  let n = 0;
  return makeStore(() => learned, (l) => (learned = l), async () => undefined, () => `l${++n}`, now);
}

function makeStore(
  get: () => (SocialLesson & { symbol: string })[],
  set: (l: (SocialLesson & { symbol: string })[]) => void,
  persist: () => Promise<void>,
  newId: () => string,
  now: () => number,
): LessonsStore {
  const alive = (l: SocialLesson) => now() - l.createdAt < LESSON_TTL_DAYS * 86_400;
  return {
    list(symbol) {
      const s = symbol.toUpperCase();
      const learned = get()
        .filter((l) => l.symbol === s && alive(l))
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(({ symbol: _s, ...l }) => l);
      return [...seedsOf(s), ...learned];
    },
    async add(symbol, lessons) {
      if (lessons.length === 0) return;
      const s = symbol.toUpperCase();
      const t = now();
      const added = lessons.map((l) => ({ id: newId(), symbol: s, text: l.text, queries: l.queries, source: 'learned' as const, createdAt: t }));
      const keys = new Set(added.map((l) => norm(l.text)));
      const seedKeys = new Set(seedsOf(s).map((l) => norm(l.text)));
      const fresh = added.filter((l) => !seedKeys.has(norm(l.text)));
      if (fresh.length === 0) return;
      const others = get().filter((l) => alive(l) && !(l.symbol === s && keys.has(norm(l.text))));
      const mine = [...fresh, ...others.filter((l) => l.symbol === s)].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_LEARNED);
      set([...others.filter((l) => l.symbol !== s), ...mine]);
      await persist();
    },
    async remove(id) {
      const before = get();
      const after = before.filter((l) => l.id !== id);
      if (after.length === before.length) return false;
      set(after);
      await persist();
      return true;
    },
  };
}

export async function openLessonsStore(filePath: string, opts: LessonsOptions): Promise<LessonsStore> {
  const fs = opts.fs ?? nodeWorkspaceFs;
  const newId = opts.newId ?? (() => randomUUID());
  const dir = dirname(filePath);
  await fs.mkdir(dir);
  let learned: (SocialLesson & { symbol: string })[] = [];
  const text = await fs.readFile(filePath);
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as { version?: number; lessons?: (SocialLesson & { symbol: string })[] };
      if (parsed.version === VERSION && Array.isArray(parsed.lessons)) learned = parsed.lessons;
    } catch {
      (opts.warn ?? console.warn)(`Lessons file ${filePath} is not valid JSON. It starts empty.`);
    }
  }
  let queue = Promise.resolve();
  const persist = () => {
    const write = queue.then(async () => {
      const tmp = join(dir, `.${newId()}.tmp`);
      try {
        await fs.writeFileSynced(tmp, `${JSON.stringify({ version: VERSION, lessons: learned })}\n`);
        await fs.rename(tmp, filePath);
      } catch (err) {
        await fs.rm(tmp).catch(() => undefined);
        throw err;
      }
    });
    queue = write.catch(() => undefined);
    return write;
  };
  return makeStore(() => learned, (l) => (learned = l), persist, newId, opts.now);
}
