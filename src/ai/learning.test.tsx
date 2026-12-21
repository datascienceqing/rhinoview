import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { AiOutcomesResponse, AiSkillsResponse, SkillLearningState } from '@shared/types';
import { server } from '../../mocks/server';
import { I18nProvider } from '../i18n';
import { FeedbackBar } from './FeedbackBar';
import { Learning, ruleDiff } from './Learning';

const wrap = ({ children }: { children: React.ReactNode }) => <I18nProvider>{children}</I18nProvider>;
const ok = (data: unknown) => HttpResponse.json({ ok: true, data });

describe('FeedbackBar', () => {
  it('sends the rating at once, then the comment with it', async () => {
    const seen: unknown[] = [];
    server.use(
      http.post('*/api/ai/feedback', async ({ request }) => {
        seen.push(await request.json());
        return ok({ saved: true });
      }),
    );
    render(<FeedbackBar target={{ kind: 'analysis', targetId: 'id1', symbol: 'AAPL', question: 'Can I long?' }} />, { wrapper: wrap });
    fireEvent.click(screen.getByRole('button', { name: 'Not useful' }));
    await screen.findByText('Saved. The next skill review uses it.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), { target: { value: 'Too long.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(seen).toHaveLength(2));
    expect(seen).toEqual([
      { kind: 'analysis', targetId: 'id1', symbol: 'AAPL', question: 'Can I long?', rating: 'down' },
      { kind: 'analysis', targetId: 'id1', symbol: 'AAPL', question: 'Can I long?', rating: 'down', comment: 'Too long.' },
    ]);
  });
});

const skill = (over: Partial<SkillLearningState>): SkillLearningState => ({
  name: 'trade-check', baseVersion: '0.10.0', active: 1, rules: ['Old rule one.', 'Kept rule.'], proposal: null,
  versions: [{ version: 1, createdAt: 1_797_000_000, baseVersion: '0.9.0', summary: 's', rules: ['Old rule one.', 'Kept rule.'] }],
  newFeedback: 4, lastReviewAt: null, ...over,
});

describe('Learning', () => {
  it('shows the outcomes, the proposal as a diff, and approves it', async () => {
    const posted: string[] = [];
    const outcomes: AiOutcomesResponse = { summary: { total: 6, t1: 3, stop: 1, notEntered: 1, timeout: 0, open: 1, hitRate: 0.75, avgR: 1.25 }, recent: [] };
    const skills: AiSkillsResponse = {
      reviewDays: 7,
      skills: [
        skill({ proposal: { createdAt: 1, baseVersion: '0.10.0', summary: 'Shorter context.', rules: ['Kept rule.', 'New rule.'], trigger: 'auto' } }),
        skill({ name: 'social-scan', active: 0, rules: [], versions: [], newFeedback: 0 }),
      ],
    };
    server.use(
      http.get('*/api/ai/outcomes', () => ok(outcomes)),
      http.get('*/api/ai/skills', () => ok(skills)),
      http.post('*/api/ai/skills/:skill/approve', ({ params }) => {
        posted.push(String(params.skill));
        return ok({ version: 2 });
      }),
    );
    render(<Learning onClose={() => undefined} />, { wrapper: wrap });
    expect(await screen.findByText(/6 plans: T1 first 3, stop first 1/)).toBeTruthy();
    expect(screen.getByText('T1 hit rate 75% · mean R 1.25')).toBeTruthy();
    expect(screen.getByText('+ New rule.')).toBeTruthy();
    expect(screen.getByText('− Old rule one.')).toBeTruthy();
    expect(screen.getByText(/made for base skill 0.9.0/)).toBeTruthy();
    expect(screen.getByText('Weekly proposal:')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(posted).toEqual(['trade-check']));
  });
});

describe('ruleDiff', () => {
  it('finds the added, removed, and kept rules', () => {
    expect(ruleDiff(['a', 'b'], ['b', 'c'])).toEqual({ added: ['c'], removed: ['a'], kept: ['b'] });
  });
});
