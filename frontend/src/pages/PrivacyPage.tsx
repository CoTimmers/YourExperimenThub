import { Fragment } from 'react'
import type { ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import ParticipantLoading from '../components/ParticipantLoading.tsx'
import { useAuth } from '../context/useAuth.ts'
import { PARTICIPANT_LANGUAGES } from '../lib/experimentContract.ts'
import {
  PARTICIPANT_LANGUAGE_NAMES,
  linkParts,
  preferredParticipantLanguage,
  useParticipantDictionary,
  useStudyLanguage,
  withLanguageParam,
} from '../lib/i18n/participant.ts'
import { usePrivacyNotice } from '../lib/i18n/privacyNotice.ts'
import { EMPTY_PRIVACY_OPERATOR } from '../lib/platformCapabilities.ts'
import { usePlatformCapabilities } from '../lib/usePlatformCapabilities.ts'

const PRIVACY_CSS = `
.privacy-page { width: min(760px, 100%); margin: 32px auto 48px; line-height: 1.6; }
.privacy-page h1 { font-size: 28px; font-weight: 650; line-height: 1.2; }
.privacy-page h2 { margin-top: 28px; font-size: 19px; font-weight: 600; }
.privacy-page p, .privacy-page ul { margin-top: 10px; color: var(--text); }
.privacy-page ul { padding-left: 22px; display: grid; gap: 8px; }
.privacy-page a { color: var(--link); }
.privacy-page__lead { color: var(--text-2) !important; font-size: 15px; }
.privacy-page__languages { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 16px; font-size: 13px; color: var(--text-2); }
.privacy-page__operator { margin-top: 12px; padding: 16px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-raised); }
.privacy-page__operator dl { display: grid; gap: 4px; }
.privacy-page__operator dt { color: var(--text-2); font-size: 13px; }
.privacy-page__operator dd { margin: 0 0 8px; overflow-wrap: anywhere; }
`

/** Placeholders of the notice texts replaced by the server's backup and log retentions. */
const BACKUP_DAYS = '{backupDays}'
const LOG_DAYS = '{logDays}'
const GOOGLE_PRIVACY_URL = 'https://policies.google.com/privacy'

/**
 * The privacy notice (all visitors, `?lang=` like the participant pages,
 * else the browser's language): who runs this installation (from `GET
 * /capabilities` → `privacy`), what the platform stores and why, who sees
 * it, how long it is kept, and how to exercise one's rights (export and
 * deletion in the account settings). Linked from sign-up, the footer and
 * every study's consent step.
 */
export default function PrivacyPage() {
  const location = useLocation()
  const { user } = useAuth()
  const language = preferredParticipantLanguage(location.search)
  const notice = usePrivacyNotice(language)
  // The page chrome (account menu, `<html lang>`) speaks the notice's language.
  const dictionary = useParticipantDictionary(language)
  useStudyLanguage(language)
  const { capabilities, failed } = usePlatformCapabilities()
  const operator = capabilities?.privacy ?? EMPTY_PRIVACY_OPERATOR

  // The text depends on the optional Google services the server runs: wait for its answer.
  if (!notice || !dictionary || (!capabilities && !failed)) return <ParticipantLoading />
  const recaptcha = Boolean(capabilities?.recaptchaSiteKey)
  const analytics = Boolean(capabilities?.gaMeasurementId)
  const googleText = (text: string): ReactNode => {
    const parts = linkParts(text)
    return <>{parts.before}<a href={GOOGLE_PRIVACY_URL} target="_blank" rel="noopener noreferrer">{parts.link}</a>{parts.after}</>
  }
  // The markers of the optional Google services (`google` in the notice texts): a
  // service that is off leaves its marker out (null).
  const marker = (text: string): ReactNode | null | undefined => {
    switch (text) {
      case '{trackers}':
        return recaptcha || analytics ? notice.google.otherTrackers : notice.google.noTrackers
      case '{googleCookies}': {
        const sentences = [recaptcha ? notice.google.recaptchaCookies : '', analytics ? notice.google.analyticsCookies : ''].filter(Boolean)
        return sentences.length > 0 ? sentences.join(' ') : null
      }
      case '{recaptcha}':
        return recaptcha ? googleText(notice.google.recaptcha) : null
      case '{analytics}':
        return analytics ? googleText(notice.google.analytics) : null
      default:
        return undefined
    }
  }
  const named = Boolean(operator.operatorName || operator.contactEmail)
  // The backup and log retentions come from the server
  // (PRIVACY_BACKUP_RETENTION_DAYS, PRIVACY_LOG_RETENTION_DAYS); while one is
  // unknown its item says "the operator's retention rules".
  const withFacts = (item: string): ReactNode | null => {
    const google = marker(item)
    if (google !== undefined) return google
    if (item.includes(BACKUP_DAYS)) {
      const days = operator.backupRetentionDays
      return days === null ? notice.backupRetentionUnknown : item.replaceAll(BACKUP_DAYS, String(days))
    }
    if (item.includes(LOG_DAYS)) {
      const days = operator.logRetentionDays
      return days === null ? notice.logRetentionUnknown : item.replaceAll(LOG_DAYS, String(days))
    }
    return item
  }
  return (
    <article className="privacy-page" lang={language}>
      <style>{PRIVACY_CSS}</style>
      <h1>{notice.title}</h1>
      <p className="privacy-page__lead">{notice.lead}</p>
      <nav className="privacy-page__languages" aria-label={notice.languageLabel}>
        <span>{notice.languageLabel}</span>
        {PARTICIPANT_LANGUAGES.map((option) => (
          option === language
            ? <strong key={option} aria-current="page">{PARTICIPANT_LANGUAGE_NAMES[option]}</strong>
            : <Link key={option} to={`/privacy?lang=${option}`} lang={option}>{PARTICIPANT_LANGUAGE_NAMES[option]}</Link>
        ))}
      </nav>

      <h2>{notice.operator.heading}</h2>
      <div className="privacy-page__operator">
        {named ? (
          <dl>
            <dt>{notice.operator.intro}</dt>
            <dd>{operator.operatorName || '—'}</dd>
            {operator.contactEmail && (
              <>
                <dt>{notice.operator.contact}</dt>
                <dd><a href={`mailto:${operator.contactEmail}`}>{operator.contactEmail}</a></dd>
              </>
            )}
          </dl>
        ) : (
          <p style={{ marginTop: 0 }}>{notice.operator.missing}</p>
        )}
        {operator.policyUrl && (
          <p style={{ marginTop: named ? 0 : 10 }}>
            <a href={operator.policyUrl} target="_blank" rel="noopener noreferrer">{notice.operator.policy}</a>
          </p>
        )}
      </div>
      <p>{notice.operator.studies}</p>

      {notice.sections.map((section) => (
        <Fragment key={section.heading}>
          <h2>{section.heading}</h2>
          {section.paragraphs?.map((paragraph) => {
            const text = withFacts(paragraph)
            return text === null ? null : <p key={paragraph}>{text}</p>
          })}
          {section.items && (
            <ul>
              {section.items.map((item) => {
                const text = withFacts(item)
                return text === null ? null : <li key={item}>{text}</li>
              })}
            </ul>
          )}
        </Fragment>
      ))}

      <h2>{notice.rights.heading}</h2>
      <p>{notice.rights.intro}</p>
      <ul>
        {notice.rights.items.map((item) => <li key={item}>{item}</li>)}
      </ul>
      <p>
        <Link to={withLanguageParam('/account', language)}>{notice.rights.settingsLink}</Link>
        {!user && <span style={{ color: 'var(--text-2)' }}> — {notice.rights.signInHint}</span>}
      </p>
      <p>{notice.rights.contactOperator}</p>
    </article>
  )
}
