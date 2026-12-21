/**
 * 👍/👎 for an AI answer or a social search (docs/AI_LEARNING_PLAN.md, part 2), with an optional
 * comment. The skill review reads them. A second rating of the same answer replaces the first.
 */
import { useState } from 'react';
import type { AiFeedbackRequest } from '@shared/types';
import { MAX_FEEDBACK_COMMENT } from '@shared/types';
import { apiRequest, toDataError } from '../data';
import { useI18n } from '../i18n';

export function FeedbackBar({ target }: { target: Omit<AiFeedbackRequest, 'rating' | 'comment'> }) {
  const { t } = useI18n();
  const [rating, setRating] = useState<'up' | 'down' | null>(null);
  const [comment, setComment] = useState('');
  const [state, setState] = useState<'idle' | 'sent' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function send(r: 'up' | 'down', text: string) {
    try {
      await apiRequest('/ai/feedback', { method: 'POST', body: { ...target, rating: r, ...(text.trim() ? { comment: text.trim() } : {}) } });
      setState('sent');
      setError(null);
    } catch (e) {
      setState('error');
      setError(toDataError(e).message);
    }
  }

  function rate(r: 'up' | 'down') {
    setRating(r);
    setState('idle');
    void send(r, comment);
  }

  return (
    <div className="ai-feedback">
      <span className="ai-feedback-label">{target.kind === 'social' ? t('ai.feedback.askSocial') : t('ai.feedback.askAnalysis')}</span>
      <button type="button" className={`icon-button${rating === 'up' ? ' on' : ''}`} aria-label={t('ai.feedback.up')} title={t('ai.feedback.up')} aria-pressed={rating === 'up'} onClick={() => rate('up')}>
        👍
      </button>
      <button type="button" className={`icon-button${rating === 'down' ? ' on' : ''}`} aria-label={t('ai.feedback.down')} title={t('ai.feedback.down')} aria-pressed={rating === 'down'} onClick={() => rate('down')}>
        👎
      </button>
      {rating && (
        <form
          className="ai-feedback-comment"
          onSubmit={(e) => {
            e.preventDefault();
            void send(rating, comment);
          }}
        >
          <input
            type="text"
            value={comment}
            maxLength={MAX_FEEDBACK_COMMENT}
            placeholder={t('ai.feedback.placeholder')}
            aria-label={t('ai.feedback.comment')}
            onChange={(e) => {
              setComment(e.target.value);
              setState('idle');
            }}
          />
          <button type="submit" className="link-button" disabled={!comment.trim()}>
            {t('ai.feedback.send')}
          </button>
        </form>
      )}
      {state === 'sent' && <span className="ai-feedback-done">{t('ai.feedback.thanks')}</span>}
      {state === 'error' && <span className="ai-error">{error}</span>}
    </div>
  );
}
