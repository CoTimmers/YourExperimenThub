import type { ParticipantLanguage } from './schemas.js';

/*
 * The invitation email in the study's participant language (contract C16).
 * Every word is the platform's: the subject is fixed per language (it never
 * names the study), and the only researcher-controlled text is the study
 * name, quoted in the body (HTML-escaped in the HTML part). The participant
 * pages speak the same four languages (frontend lib/i18n); the wording
 * follows their conventions: French vouvoiement with non-breaking spaces
 * before « : » and inside guillemets, formal Dutch (u) and German (Sie).
 */

interface InvitationEmailStrings {
  subject: string;
  /** First paragraph; `host` is the operator's PUBLIC_APP_URL host. */
  intro: (host: string) => string;
  /** The study line with the language's quotation marks around `name`. */
  study: (name: string) => string;
  /** Plain-text part: the sentence the link follows (ends with its colon). */
  openLinkText: string;
  /** HTML part: the text of the link. */
  openLinkLabel: string;
  assigned: (email: string) => string;
  ignore: string;
}

const NBSP = ' ';

export const INVITATION_EMAIL_STRINGS: Readonly<Record<ParticipantLanguage, InvitationEmailStrings>> = {
  en: {
    subject: "You're invited to a research study",
    intro: (host) => `You have been invited to take part in a research study hosted on ${host}.`,
    study: (name) => `Study: “${name}”`,
    openLinkText: 'Open your personal link to sign in with this email address and start:',
    openLinkLabel: 'Open your personal participant link',
    assigned: (email) => `This link is assigned to ${email}. Sign in with that email address to start the study.`,
    ignore: 'If you were not expecting this invitation, you can ignore this email.',
  },
  fr: {
    subject: 'Invitation à participer à une étude de recherche',
    intro: (host) => `Vous êtes invité(e) à participer à une étude de recherche hébergée sur ${host}.`,
    study: (name) => `Étude${NBSP}: «${NBSP}${name}${NBSP}»`,
    openLinkText: `Ouvrez votre lien personnel pour vous connecter avec cette adresse e-mail et commencer${NBSP}:`,
    openLinkLabel: 'Ouvrir votre lien de participation personnel',
    assigned: (email) => `Ce lien est attribué à ${email}. Connectez-vous avec cette adresse e-mail pour commencer l’étude.`,
    ignore: 'Si vous n’attendiez pas cette invitation, vous pouvez ignorer cet e-mail.',
  },
  nl: {
    subject: 'Uitnodiging voor een wetenschappelijk onderzoek',
    intro: (host) => `U bent uitgenodigd om deel te nemen aan een wetenschappelijk onderzoek op ${host}.`,
    study: (name) => `Onderzoek: “${name}”`,
    openLinkText: 'Open uw persoonlijke link om u met dit e-mailadres aan te melden en te beginnen:',
    openLinkLabel: 'Open uw persoonlijke deelnamelink',
    assigned: (email) => `Deze link is gekoppeld aan ${email}. Meld u aan met dat e-mailadres om aan het onderzoek te beginnen.`,
    ignore: 'Als u deze uitnodiging niet verwachtte, kunt u deze e-mail negeren.',
  },
  de: {
    subject: 'Einladung zur Teilnahme an einer wissenschaftlichen Studie',
    intro: (host) => `Sie wurden eingeladen, an einer wissenschaftlichen Studie auf ${host} teilzunehmen.`,
    study: (name) => `Studie: „${name}“`,
    openLinkText: 'Öffnen Sie Ihren persönlichen Link, um sich mit dieser E-Mail-Adresse anzumelden und zu beginnen:',
    openLinkLabel: 'Ihren persönlichen Teilnahmelink öffnen',
    assigned: (email) => `Dieser Link ist ${email} zugeordnet. Melden Sie sich mit dieser E-Mail-Adresse an, um die Studie zu beginnen.`,
    ignore: 'Falls Sie diese Einladung nicht erwartet haben, können Sie diese E-Mail ignorieren.',
  },
};

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** The study name as it may appear in an email: one line, at most 200 characters. */
export function emailStudyName(name: string): string {
  return name.replace(/[\r\n]+/g, ' ').slice(0, 200);
}

/**
 * Subject, plain-text and HTML parts of one invitation. `host` and
 * `inviteUrl` come from the operator's configuration, `to` is the invitee's
 * address, and `studyName` is the only researcher-controlled value.
 */
export function invitationEmailContent(input: {
  language: ParticipantLanguage;
  host: string;
  to: string;
  studyName: string;
  inviteUrl: string;
}): { subject: string; text: string; html: string } {
  const strings = INVITATION_EMAIL_STRINGS[input.language] ?? INVITATION_EMAIL_STRINGS.en;
  const studyName = emailStudyName(input.studyName);
  return {
    subject: strings.subject,
    text: [
      strings.intro(input.host),
      '',
      strings.study(studyName),
      '',
      `${strings.openLinkText} ${input.inviteUrl}`,
      '',
      `${strings.assigned(input.to)} ${strings.ignore}`,
    ].join('\n'),
    html: `<div lang="${input.language}">`
      + `<p>${escapeHtml(strings.intro(input.host))}</p>`
      + `<p>${strings.study(escapeHtml(studyName))}</p>`
      + `<p><a href="${escapeHtml(input.inviteUrl)}">${escapeHtml(strings.openLinkLabel)}</a></p>`
      + `<p>${escapeHtml(strings.assigned(input.to))} ${escapeHtml(strings.ignore)}</p>`
      + '</div>',
  };
}
