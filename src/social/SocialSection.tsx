/**
 * The "X and Reddit" section of the AI panel (docs/SOCIAL_SCAN_PLAN.md, section 7). Nothing
 * is searched until the user clicks "Social search". The result is brief, like the Hermes
 * reports: the source counts (from the server), one comment, the strongest point, catalysts
 * and risks as headlines with their links, and the bottom line.
 */
import type { SocialLink, SocialNote, SocialScan, SocialSourceInfo } from '@shared/types';
import { nowSeconds } from '../data';
import { useI18n } from '../i18n';
import { FeedbackBar } from '../ai/FeedbackBar';
import { useSocial } from './store';

export function SocialSection({ symbol }: { symbol: string }) {
  const { t } = useI18n();
  const { enabled, state, scan } = useSocial(symbol);
  if (!enabled) return null;
  const busy = state.status === 'loading';
  const s = state.scan;

  return (
    <section className="social" aria-label={t('social.title')}>
      <header className="social-head">
        <span className="social-title">{t('social.title')}</span>
        <button type="button" className="button social-scan" disabled={busy} onClick={() => scan(Boolean(s))}>
          {busy ? t('social.scanning') : s ? t('social.refresh') : t('social.scan')}
        </button>
      </header>
      {!s && !busy && state.status !== 'error' && <p className="ai-hint">{t('social.hint')}</p>}
      {state.status === 'error' && <p className="ai-error" role="alert">{state.error}</p>}
      {s && <ScanView scan={s} />}
      {s && <FeedbackBar key={`${s.symbol}@${s.scannedAt}`} target={{ kind: 'social', targetId: `${s.symbol}@${s.scannedAt}`, symbol: s.symbol }} />}
    </section>
  );
}

function SourceLine({ name, info }: { name: 'X' | 'Reddit' | 'News (FMP)' | 'Analyst ratings (FMP)'; info: SocialSourceInfo }) {
  const { t } = useI18n();
  if (info.status === 'off') return <li className="social-src">{t('social.sourceOff', { name })}</li>;
  if (info.status === 'failed') return <li className="social-src warn">{t('social.sourceFailed', { name })}</li>;
  const subs = (info.subreddits ?? []).map((s) => `r/${s.name} ${s.posts}`).join(', ');
  return (
    <li className="social-src">
      {name === 'X' && t('social.sourceX', { kept: info.kept, accounts: info.accounts ?? 0, fetched: info.fetched, spam: info.spam, days: info.days })}
      {name === 'Reddit' && t('social.sourceReddit', { kept: info.kept, fetched: info.fetched, spam: info.spam, days: info.days })}
      {name === 'News (FMP)' && t('social.sourceNews', { kept: info.kept, fetched: info.fetched, days: info.days })}
      {name === 'Analyst ratings (FMP)' && t('social.sourceAnalyst', { kept: info.kept, fetched: info.fetched, days: info.days })}
      {subs && <span className="social-subs"> · {subs}</span>}
      {info.injection > 0 && <span className="social-injection"> · {t('social.injection', { count: info.injection })}</span>}
    </li>
  );
}

function ScanView({ scan }: { scan: SocialScan }) {
  const { t } = useI18n();
  const hours = Math.floor((nowSeconds() - scan.scannedAt) / 3600);
  const catalysts = scan.notes.filter((n) => n.kind === 'catalyst');
  const risks = scan.notes.filter((n) => n.kind === 'risk');
  const { bull, bear } = scan.bottomLine;
  return (
    <div className="social-body">
      <p className="social-meta">{hours >= 48 ? t('social.ageDays', { days: Math.floor(hours / 24) }) : t('social.age', { hours })}</p>
      <ul className="social-sources">
        <SourceLine name="X" info={scan.sources.x} />
        <SourceLine name="Reddit" info={scan.sources.reddit} />
        <SourceLine name="News (FMP)" info={scan.sources.news} />
        <SourceLine name="Analyst ratings (FMP)" info={scan.sources.analyst} />
      </ul>
      {scan.signalQuality && <p className="social-quality">{scan.signalQuality}</p>}
      {scan.strongest && (
        <p className="social-strongest">
          <strong>{t('social.strongest')}:</strong> {scan.strongest}
        </p>
      )}
      {scan.notes.length === 0 && <p className="ai-hint">{t('social.none')}</p>}
      {catalysts.length > 0 && <NoteList title={t('social.catalysts')} kind="catalyst" notes={catalysts} />}
      {risks.length > 0 && <NoteList title={t('social.risks')} kind="risk" notes={risks} />}
      {(bull || bear) && (
        <div className="social-bottom">
          <h5>{t('social.bottomLine')}</h5>
          {bull && (
            <p>
              <span className="social-bull">{t('social.bull')}</span> {bull}
            </p>
          )}
          {bear && (
            <p>
              <span className="social-bear">{t('social.bear')}</span> {bear}
            </p>
          )}
        </div>
      )}
      {scan.dropped > 0 && <p className="ai-hint">{t('social.dropped', { count: scan.dropped })}</p>}
      {scan.notes.length > 0 && <p className="ai-hint">{t('social.claimNote')}</p>}
    </div>
  );
}

/** Labels with a number when one label repeats: "r/technology", "r/technology 2". */
function linkLabels(links: readonly SocialLink[]): string[] {
  const seen = new Map<string, number>();
  return links.map((l) => {
    const n = (seen.get(l.label) ?? 0) + 1;
    seen.set(l.label, n);
    return n === 1 ? l.label : `${l.label} ${n}`;
  });
}

function NoteList({ title, kind, notes }: { title: string; kind: SocialNote['kind']; notes: SocialNote[] }) {
  return (
    <section className={`social-notes ${kind}`}>
      <h5>{title}</h5>
      <ul>
        {notes.map((n, i) => {
          const labels = linkLabels(n.links);
          return (
            <li key={`${n.date}-${i}`}>
              <span className="social-date">{n.date.slice(5)}</span> {n.claim}{' '}
              {n.links.map((l, j) =>
                // An analyst rating has no link: its firm and date are shown as text.
                l.url ? (
                  <a key={`${l.label}-${j}`} className="social-link" href={l.url} target="_blank" rel="noopener noreferrer">
                    {labels[j]}
                  </a>
                ) : (
                  <span key={`${l.label}-${j}`} className="social-link social-text">
                    {labels[j]} · {l.date.slice(5)}
                  </span>
                ),
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
