import { Fragment } from 'react'
import { Link, useLocation } from 'react-router-dom'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import { PARTICIPANT_LANGUAGES } from '../lib/experimentContract.ts'
import {
  PARTICIPANT_LANGUAGE_NAMES,
  formatLongDate,
  linkParts,
  preferredParticipantLanguage,
  useParticipantDictionary,
  useStudyLanguage,
  withLanguageParam,
} from '../lib/i18n/participant.ts'
import { useTermsText } from '../lib/i18n/termsText.ts'
import { EMPTY_PRIVACY_OPERATOR, EMPTY_TERMS_SETTINGS } from '../lib/platformCapabilities.ts'
import { TERMS_VERSION } from '../lib/terms.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

const TERMS_CSS = `
.terms-page { width: min(760px, 100%); margin: 32px auto 48px; line-height: 1.6; }
.terms-page h1 { font-size: 28px; font-weight: 650; line-height: 1.2; }
.terms-page h2 { margin-top: 28px; font-size: 19px; font-weight: 600; }
.terms-page p, .terms-page ul { margin-top: 10px; color: var(--text); }
.terms-page ul { padding-left: 22px; display: grid; gap: 8px; }
.terms-page a { color: var(--link); }
.terms-page__lead { color: var(--text-2) !important; font-size: 15px; }
.terms-page__version { color: var(--text-2) !important; font-size: 13px; }
.terms-page__languages { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 16px; font-size: 13px; color: var(--text-2); }
.terms-page__box { margin-top: 12px; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.terms-page__box dl { display: grid; gap: 4px; }
.terms-page__box dt { color: var(--text-2); font-size: 13px; }
.terms-page__box dd { margin: 0 0 8px; overflow-wrap: anywhere; }
`

const GOOGLE_LINKS = {
  privacy: 'https://policies.google.com/privacy',
  terms: 'https://policies.google.com/terms',
} as const

/**
 * The Terms of Use (all visitors, `?lang=` like the privacy notice, else the
 * browser's language): the text of `TERMS_VERSION` with the clauses of the
 * optional Google services the server runs (→ `recaptchaSiteKey`,
 * `gaMeasurementId`; they are part of the version in force), the operator
 * named by the server (`GET /capabilities` → `privacy`) and the governing law
 * and courts it configured (→ `terms`). Linked from registration, the footer,
 * every study's consent step, the builder and the terms gate.
 */
export default function TermsPage() {
  const location = useLocation()
  const language = preferredParticipantLanguage(location.search)
  const text = useTermsText(language)
  // The page chrome (account menu, `<html lang>`) speaks the terms' language.
  const dictionary = useParticipantDictionary(language)
  useStudyLanguage(language)
  const { capabilities, failed } = usePlatformCapabilities()
  const operator = capabilities?.privacy ?? EMPTY_PRIVACY_OPERATOR
  const settings = capabilities?.terms ?? EMPTY_TERMS_SETTINGS

  // The clauses depend on the optional Google services the server runs: wait for its answer.
  if (!text || !dictionary || (!capabilities && !failed)) return <ParticipantLoading />
  const recaptcha = Boolean(capabilities?.recaptchaSiteKey)
  const analytics = Boolean(capabilities?.gaMeasurementId)
  const named = Boolean(operator.operatorName || operator.contactEmail)
  const versionDate = /^\d{4}-\d{2}-\d{2}$/.test(TERMS_VERSION) ? formatLongDate(language, `${TERMS_VERSION}T12:00:00Z`) : ''
  const privacy = linkParts(text.privacyNote)
  return (
    <article className="terms-page" lang={language}>
      <style>{TERMS_CSS}</style>
      <h1>{text.title}</h1>
      <p className="terms-page__version">{text.version.replace('{version}', versionDate || TERMS_VERSION)}</p>
      <p className="terms-page__lead">{text.lead}</p>
      <nav className="terms-page__languages" aria-label={text.languageLabel}>
        <span>{text.languageLabel}</span>
        {PARTICIPANT_LANGUAGES.map((option) => (
          option === language
            ? <strong key={option} aria-current="page">{PARTICIPANT_LANGUAGE_NAMES[option]}</strong>
            : <Link key={option} to={`/terms?lang=${option}`} lang={option}>{PARTICIPANT_LANGUAGE_NAMES[option]}</Link>
        ))}
      </nav>

      <h2>{text.operator.heading}</h2>
      <div className="terms-page__box">
        {named ? (
          <dl>
            <dt>{text.operator.intro}</dt>
            <dd>{operator.operatorName || '—'}</dd>
            {operator.contactEmail && (
              <>
                <dt>{text.operator.contact}</dt>
                <dd><a href={`mailto:${operator.contactEmail}`}>{operator.contactEmail}</a></dd>
              </>
            )}
          </dl>
        ) : (
          <p style={{ marginTop: 0 }}>{text.operator.missing}</p>
        )}
      </div>
      <p>
        {privacy.before}
        <Link to={withLanguageParam('/privacy', language)}>{privacy.link}</Link>
        {privacy.after}
      </p>

      {(recaptcha || analytics) && (
        <>
          <h2>{text.google.heading}</h2>
          {recaptcha && (
            <p>
              {text.google.recaptcha.split(/\{(privacy|terms)\}/).map((part, index) => (
                index % 2 === 1
                  ? <a key={index} href={GOOGLE_LINKS[part as keyof typeof GOOGLE_LINKS]} target="_blank" rel="noopener noreferrer">{text.google[part as keyof typeof GOOGLE_LINKS]}</a>
                  : <Fragment key={index}>{part}</Fragment>
              ))}
            </p>
          )}
          {analytics && <p>{text.google.analytics}</p>}
        </>
      )}

      {text.sections.map((section) => (
        <Fragment key={section.heading}>
          <h2>{section.heading}</h2>
          {'paragraphs' in section && section.paragraphs?.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
          {'items' in section && section.items && (
            <ul>
              {section.items.map((item) => <li key={item}>{item}</li>)}
            </ul>
          )}
          {'after' in section && section.after?.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        </Fragment>
      ))}

      <h2>{text.law.heading}</h2>
      {settings.governingLaw || settings.jurisdiction ? (
        <div className="terms-page__box">
          <dl>
            <dt>{text.law.applicableLaw}</dt>
            <dd>{settings.governingLaw || text.law.defaultLaw}</dd>
            <dt>{text.law.courts}</dt>
            <dd>{settings.jurisdiction || text.law.defaultCourts}</dd>
          </dl>
        </div>
      ) : (
        <p>{text.law.defaultLaw} {text.law.defaultCourts}</p>
      )}
      <p>{text.law.consumers}</p>
      <p>{text.law.severability}</p>

      <h2>{text.contact.heading}</h2>
      <p>{text.contact.text}</p>
    </article>
  )
}
