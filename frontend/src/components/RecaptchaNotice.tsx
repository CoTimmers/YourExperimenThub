import { Fragment } from 'react'
import type { ParticipantStrings } from '../lib/i18n/participant.ts'

const GOOGLE_PRIVACY_URL = 'https://policies.google.com/privacy'
const GOOGLE_TERMS_URL = 'https://policies.google.com/terms'

/**
 * Google's reCAPTCHA attribution, required in the form since the badge is
 * hidden (index.css): "This site is protected by reCAPTCHA and the Google
 * Privacy Policy and Terms of Service apply", in the form's language.
 */
export default function RecaptchaNotice({ strings }: { strings: ParticipantStrings['auth'] }) {
  const links: Record<string, { href: string; label: string }> = {
    privacy: { href: GOOGLE_PRIVACY_URL, label: strings.recaptchaPrivacy },
    terms: { href: GOOGLE_TERMS_URL, label: strings.recaptchaTerms },
  }
  const parts = strings.recaptchaNotice.split(/\{(privacy|terms)\}/)
  return (
    <p className="muted recaptcha-notice" style={{ fontSize: 12, lineHeight: 1.5, marginTop: 14 }}>
      {parts.map((part, index) => {
        const link = index % 2 === 1 ? links[part] : undefined
        return link
          ? <a key={index} href={link.href} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--link)' }}>{link.label}</a>
          : <Fragment key={index}>{part}</Fragment>
      })}
    </p>
  )
}
