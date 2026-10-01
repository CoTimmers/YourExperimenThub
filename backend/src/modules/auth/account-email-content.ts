import type { AccountTokenPurpose, ParticipantLanguage } from '@prisma/client';
import { escapeHtml } from '../../lib/email.js';

/*
 * The account emails — password reset and email confirmation — in the four
 * participant languages (the language of the page the person used, `?lang=`,
 * else English). Every word is the platform's: fixed subjects, no user input
 * except the link the platform built. The wording follows the participant
 * pages' conventions (frontend lib/i18n): French vouvoiement with a
 * non-breaking space before « : », formal Dutch (u) and German (Sie). The
 * validity sentences match ACCOUNT_TOKEN_TTL_MS (account-tokens.ts).
 */

interface AccountEmailStrings {
  subject: string;
  /** First paragraph; `host` is the operator's PUBLIC_APP_URL host. */
  intro: (host: string) => string;
  /** Plain-text part: the sentence the link follows (ends with its colon). */
  linkText: string;
  /** HTML part: the text of the link. */
  linkLabel: string;
  validity: string;
  ignore: string;
}

const NBSP = ' ';

export const ACCOUNT_EMAIL_STRINGS: Readonly<Record<AccountTokenPurpose, Readonly<Record<ParticipantLanguage, AccountEmailStrings>>>> = {
  email_verification: {
    en: {
      subject: 'Confirm your email address',
      intro: (host) => `Please confirm the email address of your account on ${host}.`,
      linkText: 'Open this link to confirm it:',
      linkLabel: 'Confirm my email address',
      validity: 'The link is valid for 48 hours.',
      ignore: 'If you did not create an account, you can ignore this email.',
    },
    fr: {
      subject: 'Confirmez votre adresse e-mail',
      intro: (host) => `Merci de confirmer l’adresse e-mail de votre compte sur ${host}.`,
      linkText: `Ouvrez ce lien pour la confirmer${NBSP}:`,
      linkLabel: 'Confirmer mon adresse e-mail',
      validity: 'Le lien est valable 48 heures.',
      ignore: 'Si vous n’avez pas créé de compte, vous pouvez ignorer cet e-mail.',
    },
    nl: {
      subject: 'Bevestig uw e-mailadres',
      intro: (host) => `Bevestig het e-mailadres van uw account op ${host}.`,
      linkText: 'Open deze link om het te bevestigen:',
      linkLabel: 'Mijn e-mailadres bevestigen',
      validity: 'De link is 48 uur geldig.',
      ignore: 'Als u geen account hebt aangemaakt, kunt u deze e-mail negeren.',
    },
    de: {
      subject: 'Bestätigen Sie Ihre E-Mail-Adresse',
      intro: (host) => `Bitte bestätigen Sie die E-Mail-Adresse Ihres Kontos auf ${host}.`,
      linkText: 'Öffnen Sie diesen Link, um sie zu bestätigen:',
      linkLabel: 'Meine E-Mail-Adresse bestätigen',
      validity: 'Der Link ist 48 Stunden gültig.',
      ignore: 'Falls Sie kein Konto erstellt haben, können Sie diese E-Mail ignorieren.',
    },
  },
  password_reset: {
    en: {
      subject: 'Reset your password',
      intro: (host) => `We received a request to reset the password of your account on ${host}.`,
      linkText: 'Open this link to choose a new password:',
      linkLabel: 'Choose a new password',
      validity: 'The link is valid for 1 hour and works only once. Choosing a new password signs you out on every device.',
      ignore: 'If you did not ask for this, you can ignore this email: your password stays the same.',
    },
    fr: {
      subject: 'Réinitialisez votre mot de passe',
      intro: (host) => `Nous avons reçu une demande de réinitialisation du mot de passe de votre compte sur ${host}.`,
      linkText: `Ouvrez ce lien pour choisir un nouveau mot de passe${NBSP}:`,
      linkLabel: 'Choisir un nouveau mot de passe',
      validity: 'Le lien est valable 1 heure et ne fonctionne qu’une seule fois. Choisir un nouveau mot de passe vous déconnecte sur tous vos appareils.',
      ignore: `Si vous n’êtes pas à l’origine de cette demande, vous pouvez ignorer cet e-mail${NBSP}: votre mot de passe reste inchangé.`,
    },
    nl: {
      subject: 'Stel uw wachtwoord opnieuw in',
      intro: (host) => `We hebben een verzoek ontvangen om het wachtwoord van uw account op ${host} opnieuw in te stellen.`,
      linkText: 'Open deze link om een nieuw wachtwoord te kiezen:',
      linkLabel: 'Een nieuw wachtwoord kiezen',
      validity: 'De link is 1 uur geldig en werkt maar één keer. Als u een nieuw wachtwoord kiest, wordt u op al uw apparaten afgemeld.',
      ignore: 'Als u dit niet hebt aangevraagd, kunt u deze e-mail negeren: uw wachtwoord blijft ongewijzigd.',
    },
    de: {
      subject: 'Setzen Sie Ihr Passwort zurück',
      intro: (host) => `Wir haben eine Anfrage erhalten, das Passwort Ihres Kontos auf ${host} zurückzusetzen.`,
      linkText: 'Öffnen Sie diesen Link, um ein neues Passwort zu wählen:',
      linkLabel: 'Ein neues Passwort wählen',
      validity: 'Der Link ist 1 Stunde gültig und funktioniert nur einmal. Mit einem neuen Passwort werden Sie auf allen Geräten abgemeldet.',
      ignore: 'Falls Sie das nicht angefordert haben, können Sie diese E-Mail ignorieren: Ihr Passwort bleibt unverändert.',
    },
  },
};

/** Subject, plain-text and HTML parts of one account email. */
export function accountEmailContent(input: {
  purpose: AccountTokenPurpose;
  language: ParticipantLanguage;
  host: string;
  url: string;
}): { subject: string; text: string; html: string } {
  const strings = ACCOUNT_EMAIL_STRINGS[input.purpose][input.language] ?? ACCOUNT_EMAIL_STRINGS[input.purpose].en;
  return {
    subject: strings.subject,
    text: [
      strings.intro(input.host),
      '',
      `${strings.linkText} ${input.url}`,
      '',
      strings.validity,
      '',
      strings.ignore,
    ].join('\n'),
    html: `<div lang="${input.language}">`
      + `<p>${escapeHtml(strings.intro(input.host))}</p>`
      + `<p><a href="${escapeHtml(input.url)}">${escapeHtml(strings.linkLabel)}</a></p>`
      + `<p>${escapeHtml(strings.validity)}</p>`
      + `<p>${escapeHtml(strings.ignore)}</p>`
      + '</div>',
  };
}
