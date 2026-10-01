import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import type { ExperimentDraft } from '../../lib/experiments.ts'
import { linkParts, useParticipantLanguage, useParticipantStrings, withLanguageParam } from '../../lib/i18n/participant.ts'
import { PAGE_CSS } from './ExperimentStyles.ts'

const CONSENT_CSS = `
.study-consent__text { max-height: min(55vh, 520px); overflow-y: auto; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg); }
.study-consent__agree { display: flex; gap: 10px; align-items: flex-start; margin-top: 18px; line-height: 1.5; cursor: pointer; }
.study-consent__agree input { margin-top: 4px; accent-color: var(--accent); flex: none; }
.study-consent__privacy { margin-top: 14px; color: var(--text-2); font-size: 13px; }
.study-consent__notice { margin-top: 14px; padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(255, 196, 0, 0.45); background: rgba(255, 196, 0, 0.1); }
.study-consent__actions { display: flex; flex-wrap: wrap; gap: 10px; justify-content: flex-end; margin-top: 24px; }
`

/**
 * Informed consent before the first data collection (API-CONTRACT.md
 * "Informed consent"): the researcher's text, shown as written (plain text,
 * React-escaped), and a required "I agree" box. Agreeing sends the payload's
 * `consentTextHash` with the join; declining leaves without anything stored.
 * The surrounding texts speak the study language; the consent text is the
 * researcher's own.
 */
export default function ConsentStep({
  experiment,
  changed,
  onAgree,
  onDecline,
}: {
  experiment: ExperimentDraft
  /** The text changed since the page first showed it (409 CONSENT_CHANGED): say so. */
  changed: boolean
  onAgree: (consentTextHash: string) => void
  onDecline: () => void
}) {
  const t = useParticipantStrings()
  const language = useParticipantLanguage()
  const id = useId()
  const [agreed, setAgreed] = useState(false)
  const privacy = linkParts(t.consent.privacy)
  const terms = linkParts(t.consent.terms)
  return (
    <section className="study-intro" aria-labelledby={`${id}-title`}>
      <style>{PAGE_CSS}</style>
      <style>{CONSENT_CSS}</style>
      <div className="study-intro__eyebrow">{t.consent.eyebrow}</div>
      <h1 id={`${id}-title`}>{t.consent.title}</h1>
      <p style={{ marginTop: 10, color: 'var(--text-2)' }}>
        <strong style={{ color: 'var(--text)' }}>{experiment.name}</strong> — {t.consent.intro}
      </p>
      {changed && <div className="study-consent__notice" role="status">{t.consent.changed}</div>}
      <div
        className="study-intro__text study-consent__text"
        role="region"
        aria-label={t.consent.textLabel}
        // The region scrolls: keyboard users can reach it.
        tabIndex={0}
      >
        {experiment.consentText}
      </div>
      <label className="study-consent__agree">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(event) => setAgreed(event.currentTarget.checked)}
        />
        <span>{t.consent.agree}</span>
      </label>
      <p className="study-consent__privacy">
        {privacy.before}
        <Link to={withLanguageParam('/privacy', language)} target="_blank" rel="noopener" style={{ color: 'var(--link)' }}>
          {privacy.link}
        </Link>
        {privacy.after}
      </p>
      <p className="study-consent__privacy" style={{ marginTop: 6 }}>
        {terms.before}
        <Link to={withLanguageParam('/terms', language)} target="_blank" rel="noopener" style={{ color: 'var(--link)' }}>
          {terms.link}
        </Link>
        {terms.after}
      </p>
      <div className="study-consent__actions">
        <button type="button" className="btn btn-ghost" onClick={onDecline}>{t.consent.decline}</button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!agreed || !experiment.consentTextHash}
          onClick={() => onAgree(experiment.consentTextHash)}
        >
          {t.consent.continue}
        </button>
      </div>
    </section>
  )
}
