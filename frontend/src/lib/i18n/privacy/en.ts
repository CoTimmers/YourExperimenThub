/**
 * The privacy notice (`/privacy`), English: the reference text. Every other
 * language implements `PrivacyNoticeText` (derived from this object), so a
 * missing or extra key fails `tsc`. It describes what this software stores
 * and does; the operator's identity comes from the server (`GET
 * /capabilities` → `privacy`), and an operator with its own policy links it
 * (`PRIVACY_POLICY_URL`). Operators check that it matches their processing
 * (README.md "Privacy / GDPR").
 */
export const en = {
  title: 'Privacy notice',
  lead: 'This page explains which personal data this research platform stores, why, for how long, who can see it, and how you can exercise your rights.',
  languageLabel: 'Language',
  operator: {
    heading: 'Who is responsible',
    intro: 'This installation of the platform is run by:',
    contact: 'Contact about personal data',
    missing: 'The operator of this installation has not published its name and contact address yet.',
    policy: 'Read the operator’s full privacy policy',
    studies: 'Each study is run by a research team, which decides what the study is for and how its data is used. The information shown before you take part in a study names the team and how to reach it. For questions about your study data you can contact that team or the operator.',
  },
  sections: [
    {
      heading: 'What the platform stores',
      items: [
        'Your account: your email address, your password (only as a secure one-way hash), your account type and, for researchers, the channel name and description they chose. Participant accounts get a generated name, so no study identifier becomes a public name.',
        'Your choices: whether research teams may contact you again for future studies, that you read this notice, which version of the Terms of Use you accepted, and when you made these choices.',
        'Sign-in sessions: when each sign-in was issued and when it expires (at most 30 days). The session key itself is only stored as a hash.',
        'Email links: whether and when you confirmed your email address, and for each link the platform emails you to confirm your address or to choose a new password, when it was sent, when it expires (at most 48 hours) and whether it was used. The link itself is only stored as a hash.',
        'Your participation in studies: for each study you join, a study-specific participant ID assigned by the platform, the recruitment ID you enter (for example your Prolific ID), the study group you were assigned to, when you joined and agreed to the study information, what you did in the study (videos shown and watched, watch time, ratings, choices, written feedback) and your answers to the final questions.',
        'Your activity outside studies: comments, likes, subscriptions, watch history and, if you upload videos, the videos and their details. Studies that use one of your videos show its title, description, tags, thumbnail and your channel name only while it is public or unlisted: making it private or deleting it removes them from every study.',
        'Invitations: if a research team invites you by email, your email address and whether the invitation was sent and accepted.',
      ],
    },
    {
      heading: 'Who can see your study data',
      paragraphs: [
        'The research team running a study can see and download the data of that study, including your participant ID and the recruitment ID you entered. It never sees your email address unless it invited you by email itself.',
        'If the team shares its dataset with other researchers on this platform, they receive a pseudonymized copy: participant IDs are replaced by codes, and recruitment IDs, profiles, written texts, join and consent times are removed. These copies are not linked to your account: copies other researchers already made stay when you delete your account, whatever you choose for your study data.',
        'Researchers who use this platform may copy data they are allowed to download; what they do with such copies is their responsibility.',
      ],
    },
    {
      heading: 'What the platform does not do',
      items: [
        'No advertising, no profiling for marketing and no sale of data.',
        '{trackers}',
      ],
    },
    {
      heading: 'Cookies and browser storage',
      paragraphs: [
        'The platform uses a single cookie: the sign-in cookie (“yeh_refresh”). It is strictly necessary to keep you signed in, cannot be read by scripts, is valid for at most 30 days and is removed when you sign out.',
        'The web app also keeps study answers that have not reached the server yet and a few settings in your browser’s storage, so nothing is lost when the connection drops. They are removed when you sign out.',
        '{googleCookies}',
      ],
    },
    {
      heading: 'Other services',
      items: [
        'Studies can show videos, and their preview images, from YouTube or from other websites chosen by the research team. When they are shown, that website receives your IP address and technical information from your browser. YouTube videos are embedded in its privacy-enhanced mode.',
        'If the operator configured email delivery, the platform’s emails — invitations, email confirmation and password reset links — are sent through its email provider, which receives your email address.',
        'At the end of a study, the research team can send you back to the website you came from (for example a recruitment platform such as Prolific), so that it can record that you took part. The address the team chose may include your identifier on that website or in the study.',
        '{recaptcha}',
        '{analytics}',
      ],
    },
    {
      heading: 'Logs and security',
      paragraphs: [
        'For security and to prevent abuse, the web server logs every request: the time, your IP address, the method, the address of the page or file requested — without its query string, so search terms and access keys are not recorded — and the result. It does not log your browser’s identification (user agent) or the page you came from. The application’s own logs record no IP address, email address, password or access key; they name accounts and studies only by random identifiers.',
        'To count views of a video only once, the platform keeps for at most 24 hours a code derived from your account, or, without an account, a non-reversible code derived from your IP address and browser.',
      ],
    },
    {
      heading: 'How long data is kept',
      items: [
        'Account data: until you delete your account.',
        'Study data: as long as the research team keeps its study. When you delete your account you choose whether your study data is deleted or kept without a link to your account; pseudonymized copies other researchers already made from a shared dataset are not linked to your account and stay.',
        'Sign-in sessions: at most 30 days. Email links: deleted at most a day after they expire. View counting codes: at most 24 hours.',
        'Backups: copies of the database and of uploaded videos, kept only to restore the platform after a failure, for at most {backupDays} days. Data you delete, for example by deleting your account, disappears from them when they expire.',
        'Server logs: at most {logDays} days, then deleted automatically.',
      ],
    },
  ],
  /**
   * The optional Google services (README.md "Optional Google services"). The
   * markers `{trackers}`, `{googleCookies}`, `{recaptcha}` and `{analytics}`
   * in the sections above are replaced by these texts according to what the
   * operator enabled (a service that is off leaves its marker out); `[text]`
   * marks the link to Google's privacy policy.
   */
  google: {
    noTrackers: 'No analytics or tracking tools, and no third-party cookies set by the platform.',
    otherTrackers: 'No analytics or tracking tools other than the Google services described under “Other services”, which run only where and as described there.',
    recaptcha: 'Protection against automated abuse: the registration page and the “Forgot your password?” page use Google reCAPTCHA, a service of Google Ireland Limited. While one of these pages is open, reCAPTCHA collects information about your device and how you use the page — such as your IP address, browser and device details, and mouse and keyboard activity — and sends it to Google, which assesses whether you are a person. The platform uses the result only to protect these two forms (its legitimate interest in preventing abuse); reCAPTCHA never runs on other pages or in studies. Google may also process this data in the United States; Google’s [Privacy Policy] applies.',
    analytics: 'Audience measurement, only with your consent: if you accept it in the banner, the platform’s public pages and researcher pages use Google Analytics, a service of Google Ireland Limited, to count visits and see which pages are used. Google Analytics then receives the address of each page (without search terms), your browser and device details and your IP address, which it does not store, and sets its cookies. Advertising features and Google signals are off. It never runs on study pages, on the pages of an invitation, of signing in or of an emailed link, or while a participant account is signed in: research data is never sent to Google. Google keeps the measurement data for the period the operator set (at most 14 months) and may process it in the United States; Google’s [Privacy Policy] applies. You can withdraw your consent at any time with “Cookie settings” at the bottom of these pages; its cookies are then deleted.',
    recaptchaCookies: 'On the registration and password reset pages, Google reCAPTCHA may use Google’s own cookies for its security check.',
    analyticsCookies: 'If you accept the audience measurement, Google Analytics sets its own cookies (“_ga” and “_ga_…”, kept for at most 13 months); if you decline, none is set, and withdrawing your consent deletes them.',
  },
  /** The backups item while the server has not said how long backups are kept (`{backupDays}` above is PRIVACY_BACKUP_RETENTION_DAYS). */
  backupRetentionUnknown: 'Backups: copies of the database and of uploaded videos, kept only to restore the platform after a failure, according to the operator’s retention rules. Data you delete disappears from them when they expire.',
  /** The server logs item while the server has not said how long logs are kept (`{logDays}` above is PRIVACY_LOG_RETENTION_DAYS). */
  logRetentionUnknown: 'Server logs: deleted automatically after a limited time, according to the operator’s retention rules.',
  rights: {
    heading: 'Your rights',
    intro: 'Depending on the law that applies to the operator (for example the EU General Data Protection Regulation), you can:',
    items: [
      'get a copy of your data: “Download my data” in your account settings gives you everything the platform stores about your account, in a machine-readable file;',
      'correct your data, or ask the operator to correct it;',
      'delete your account: in your account settings, choosing whether your study answers are deleted or kept without a link to your account;',
      'withdraw a consent at any time: your contact preference in your account settings; your participation in a study by deleting your account or by contacting the research team;',
      'object to or restrict processing, by contacting the operator;',
      'lodge a complaint with a data protection supervisory authority.',
    ],
    settingsLink: 'Open your account settings',
    signInHint: 'Sign in to open your account settings.',
    contactOperator: 'For any other request, contact the operator using the address above.',
  },
}

/** The shape every language of the notice implements. */
export type PrivacyNoticeText = typeof en
