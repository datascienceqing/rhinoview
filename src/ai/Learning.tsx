/**
 * The "Learning" view of the AI panel (docs/AI_LEARNING_PLAN.md): the outcome check of the plans,
 * and for each skill the learned rules, the proposal of the last review (with Approve and
 * Reject), and the versions (with Use, to go back). Only the user changes the rules.
 */
import { useCallback, useEffect, useState } from 'react';
import type { AiOutcomesResponse, AiSkillsResponse, ReviewableSkill, SkillLearningState } from '@shared/types';
import { apiRequest, toDataError } from '../data';
import { useI18n } from '../i18n';

const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)}%`);

/** Rules of `next` that are not in `prev` (added), and the reverse (removed). */
export function ruleDiff(prev: readonly string[], next: readonly string[]): { added: string[]; removed: string[]; kept: string[] } {
  return { added: next.filter((r) => !prev.includes(r)), removed: prev.filter((r) => !next.includes(r)), kept: next.filter((r) => prev.includes(r)) };
}

export function Learning({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const [outcomes, setOutcomes] = useState<AiOutcomesResponse | null>(null);
  const [skills, setSkills] = useState<AiSkillsResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    apiRequest<AiSkillsResponse>('/ai/skills').then(setSkills).catch((e: unknown) => setError(toDataError(e).message));
    apiRequest<AiOutcomesResponse>('/ai/outcomes').then(setOutcomes).catch((e: unknown) => setError(toDataError(e).message));
  }, []);
  useEffect(load, [load]);

  async function act(key: string, path: string, body: unknown = {}) {
    setBusy(key);
    setError(null);
    try {
      await apiRequest(path, { method: 'POST', body });
      load();
    } catch (e) {
      setError(toDataError(e).message);
    } finally {
      setBusy(null);
    }
  }

  const s = outcomes?.summary;
  return (
    <section className="ai-learning" aria-label={t('learn.title')}>
      <header className="ai-alerts-head">
        <h4>{t('learn.title')}</h4>
        <button type="button" className="icon-button" aria-label={t('learn.close')} title={t('learn.close')} onClick={onClose}>
          ×
        </button>
      </header>
      {error && <p className="ai-error" role="alert">{error}</p>}

      <h5>{t('learn.outcomes')}</h5>
      {s && s.total === 0 && <p className="ai-hint">{t('learn.outcomes.none')}</p>}
      {s && s.total > 0 && (
        <>
          <p className="learn-stats">{t('learn.outcomes.summary', { total: s.total, t1: s.t1, stop: s.stop, notEntered: s.notEntered, timeout: s.timeout, open: s.open })}</p>
          <p className="learn-stats">{t('learn.outcomes.rate', { hit: pct(s.hitRate), r: s.avgR === null ? '–' : s.avgR.toFixed(2) })}</p>
        </>
      )}
      <p className="ai-hint">{t('learn.outcomes.note')}</p>

      {skills?.skills.map((sk) => (
        <SkillBlock key={sk.name} skill={sk} busy={busy} act={act} />
      ))}
      {skills && <p className="ai-hint">{skills.reviewDays > 0 ? t('learn.auto', { days: skills.reviewDays }) : t('learn.autoOff')}</p>}
    </section>
  );
}

function SkillBlock({ skill, busy, act }: { skill: SkillLearningState; busy: string | null; act: (key: string, path: string, body?: unknown) => Promise<void> }) {
  const { t } = useI18n();
  const name: ReviewableSkill = skill.name;
  const activeInfo = skill.versions.find((v) => v.version === skill.active);
  const oldBase = activeInfo && activeInfo.baseVersion !== skill.baseVersion;
  const p = skill.proposal;
  const diff = p ? ruleDiff(skill.rules, p.rules) : null;

  return (
    <div className="learn-skill">
      <h5>{t(`learn.skill.${name}`)}</h5>
      <p className="learn-stats">
        {skill.active === 0 ? t('learn.baseOnly', { base: skill.baseVersion }) : t('learn.active', { base: skill.baseVersion, version: skill.active, count: skill.rules.length })}
        {' · '}
        {t('learn.newFeedback', { count: skill.newFeedback })}
      </p>
      {oldBase && <p className="ai-badge warn">{t('learn.oldBase', { base: activeInfo.baseVersion })}</p>}
      {skill.rules.length > 0 && (
        <ul className="learn-rules">
          {skill.rules.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}

      {p && diff && (
        <div className="learn-proposal">
          <p>
            <strong>{p.trigger === 'auto' ? t('learn.proposal.auto') : t('learn.proposal')}</strong> {p.summary}
          </p>
          {diff.added.length + diff.removed.length === 0 && <p className="ai-hint">{t('learn.proposal.same')}</p>}
          <ul className="learn-diff">
            {diff.added.map((r) => (
              <li key={`+${r}`} className="added">
                + {r}
              </li>
            ))}
            {diff.removed.map((r) => (
              <li key={`-${r}`} className="removed">
                − {r}
              </li>
            ))}
          </ul>
          <div className="learn-actions">
            <button type="button" className="button primary" disabled={busy !== null} onClick={() => void act(`approve-${name}`, `/ai/skills/${name}/approve`)}>
              {t('learn.approve')}
            </button>
            <button type="button" className="button" disabled={busy !== null} onClick={() => void act(`reject-${name}`, `/ai/skills/${name}/reject`)}>
              {t('learn.reject')}
            </button>
          </div>
        </div>
      )}

      <div className="learn-actions">
        <button type="button" className="button" disabled={busy !== null} onClick={() => void act(`review-${name}`, '/ai/skills/review', { skill: name })}>
          {busy === `review-${name}` ? t('learn.reviewing') : t('learn.review')}
        </button>
      </div>

      {skill.versions.length > 0 && (
        <details className="learn-versions">
          <summary>{t('learn.versions', { count: skill.versions.length })}</summary>
          <ul>
            <li>
              {t('learn.baseOnlyShort')}{' '}
              {skill.active !== 0 && (
                <button type="button" className="link-button" disabled={busy !== null} onClick={() => void act(`use-${name}-0`, `/ai/skills/${name}/activate`, { version: 0 })}>
                  {t('learn.use')}
                </button>
              )}
            </li>
            {[...skill.versions].reverse().map((v) => (
              <li key={v.version}>
                v{v.version} · {new Date(v.createdAt * 1000).toLocaleDateString()} · {t('learn.ruleCount', { count: v.rules.length })}
                {v.version === skill.active ? (
                  <span className="learn-current"> · {t('learn.current')}</span>
                ) : (
                  <button type="button" className="link-button" disabled={busy !== null} onClick={() => void act(`use-${name}-${v.version}`, `/ai/skills/${name}/activate`, { version: v.version })}>
                    {t('learn.use')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
