/**
 * Analyst rating changes for a scan (docs/SOCIAL_SCAN_PLAN.md, section 3). FMP's `/grades`
 * gives each firm's rating history. The scan keeps the changes: an upgrade, a downgrade, or an
 * initiation. A "maintain" row is routine and is dropped. A rating has no link from FMP, so an
 * analyst item has no URL, and the panel shows its firm and date as text.
 */
import { z } from 'zod';
import type { RawPost } from './filter';

/** The `getJson` of the FMP client. The API key is in the client, never in this module. */
export interface GradesSource {
  getJson(path: string, params: Record<string, string | number>): Promise<unknown>;
}

const gradeRow = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    gradingCompany: z.string().nullable().optional(),
    previousGrade: z.string().nullable().optional(),
    newGrade: z.string().nullable().optional(),
    action: z.string().nullable().optional(),
  })
  .passthrough();
const gradesResponse = z.array(gradeRow);
export type GradeRow = z.infer<typeof gradeRow>;

/** Only real rating changes. Upgrades, downgrades, and new coverage. */
export function isRatingChange(action: string | null | undefined): boolean {
  const a = (action ?? '').toLowerCase();
  return a.includes('upgrade') || a.includes('downgrade') || a.includes('init');
}

/** The rows of FMP's `/grades` for one symbol. Throws when the shape is unexpected. */
export async function fetchGrades(source: GradesSource, symbol: string): Promise<GradeRow[]> {
  const body = await source.getJson('/grades', { symbol });
  const parsed = gradesResponse.safeParse(body);
  if (!parsed.success) throw new Error('FMP /grades returned an unexpected shape');
  return parsed.data;
}

/**
 * The rating changes of the window, as items. The text names the ticker, so the relevance
 * filter in `filterPosts` keeps it. `since` is Unix seconds.
 */
export function analystItems(rows: readonly GradeRow[], symbol: string, since: number): RawPost[] {
  const out: RawPost[] = [];
  for (const r of rows) {
    if (!isRatingChange(r.action)) continue;
    // Noon UTC: a rating has a day, not a time, and noon keeps that day in every US time zone.
    const createdAt = Math.floor(Date.parse(`${r.date}T12:00:00Z`) / 1000);
    if (!(createdAt >= since)) continue;
    const firm = (r.gradingCompany ?? '').trim() || 'unknown firm';
    const action = (r.action ?? '').trim().toLowerCase();
    const from = r.previousGrade?.trim();
    const to = r.newGrade?.trim();
    const change = from && to ? `${from} to ${to}` : to ? `to ${to}` : '';
    out.push({
      source: 'analyst',
      id: `${r.date}|${firm}|${action}|${to ?? ''}`,
      url: null,
      label: `Rating: ${firm}`,
      createdAt,
      text: `${symbol.toUpperCase()} analyst rating: ${firm} ${action} ${change}`.trim(),
      engagement: 0,
    });
  }
  return out;
}
