/**
 * The Terms of Use (`/terms`), English: the reference text. Every other
 * language implements `TermsText` (derived from this object), so a missing or
 * extra key fails `tsc`. The operator's identity comes from the server (`GET
 * /capabilities` → `privacy`), the governing law and the courts too (→
 * `terms`: TERMS_GOVERNING_LAW, TERMS_JURISDICTION).
 *
 * A TEMPLATE: the operator has it reviewed by a lawyer before opening the
 * platform (README.md "Terms of Use"). Changing it in substance means a new
 * `TERMS_VERSION` (frontend `lib/terms.ts` and backend
 * `modules/account/terms.ts`), which every account then accepts again.
 *
 * Placeholders: `{version}` (the version in force), `{governingLaw}` and
 * `{jurisdiction}` (the operator's settings). `[text]` marks a link
 * (`linkParts`).
 */
export const en = {
  title: 'Terms of Use',
  version: 'Version of {version}',
  lead: 'These terms set the rules for using this research platform: what it offers, what researchers and participants are responsible for, and what the operator does and does not promise. Please read them carefully.',
  languageLabel: 'Language',
  operator: {
    heading: 'Who runs this platform',
    intro: 'This installation of the platform is run by (“the operator”):',
    contact: 'Contact',
    missing: 'The operator of this installation has not published its name and contact address yet.',
  },
  privacyNote: 'How personal data is handled is explained in the [privacy notice].',
  /**
   * The clauses of the optional Google services, shown only where the operator
   * enabled them (README.md "Optional Google services"); each one is part of
   * the version in force (`termsVersionFor`). `{privacy}` and `{terms}`: links
   * to Google's Privacy Policy and Terms of Service.
   */
  google: {
    heading: 'Google services used by this platform',
    recaptcha: 'Registration and password reset are protected against automated abuse by Google reCAPTCHA; the Google {privacy} and {terms} apply to it.',
    analytics: 'Only with your consent, the operator measures the audience of the platform’s public pages and researcher pages with Google Analytics. You can withdraw your consent at any time with “Cookie settings” at the bottom of these pages. Study pages and study participants are never measured.',
    privacy: 'Privacy Policy',
    terms: 'Terms of Service',
  },
  sections: [
    {
      heading: '1. About these terms',
      paragraphs: [
        'These Terms of Use apply to everyone who uses this installation of the platform: researchers who run studies, participants who take part in them, and visitors. By creating an account you accept them. A study may add its own information and conditions, which the research team shows before you take part.',
      ],
    },
    {
      heading: '2. The service',
      paragraphs: [
        'The platform lets researchers build and run online studies about video recommendations: they choose videos, configure recommendation algorithms (including their own code), recruit or invite participants, and collect participants’ interactions and answers. Participants watch videos and give feedback in the studies they join. The platform also offers channels, comments and, where the operator enabled it, video uploads.',
      ],
    },
    {
      heading: '3. Who may use the platform',
      items: [
        'You must be at least 16 years old, or older if the law of your country requires it to accept these terms yourself.',
        'Researcher accounts are for people who conduct research. The operator may restrict researcher registration, for example with an access code, and may ask who you are.',
        'You may not use the platform again after the operator suspended or closed your account, unless the operator agrees.',
      ],
    },
    {
      heading: '4. Your account',
      items: [
        'Give an email address that you control and keep your password secret. You are responsible for what is done with your account.',
        'An account belongs to one person: do not share it or create an account in someone else’s name.',
        'Tell the operator without delay if you think someone else has used your account.',
        'You can download your data and delete your account at any time in your account settings.',
      ],
    },
    {
      heading: '5. Researchers: your studies are your responsibility',
      paragraphs: [
        'When you run a study, you decide why and how the personal data of its participants is processed. You — alone or together with your institution — are therefore the controller of that data under data protection law (for example the EU General Data Protection Regulation, “GDPR”). The operator provides the platform and processes your study data only on your behalf, under the data processing terms in section 6.',
        'As a researcher you are solely responsible for:',
      ],
      items: [
        'having a lawful basis for the processing and any ethics approval your study needs before you collect data;',
        'informing your participants and obtaining their consent: the study information you show must say who you are, why you collect data, what you collect, how long you keep it, who receives it and how to withdraw;',
        'recruiting your participants and, if you pay or reward them, the payment — the platform pays no one and processes no payments;',
        'collecting only the data you need, keeping it only as long as you need it and then deleting it, including the exports and copies you made;',
        'answering your participants’ requests about their study data (access, correction, deletion, objection), with the tools of the platform or with the help of the operator;',
        'the lawfulness of what you put on the platform — video lists, uploaded videos, texts, imported datasets — and of the code you run on it, including the rights of others;',
        'your use of the other services you connect, such as a recruitment platform, the language-model service you pay with your own key, or the video sites whose videos you show;',
        'what you do with data you download, or copy from datasets other researchers shared.',
      ],
      after: [
        'You indemnify the operator against claims of third parties, including participants and authorities, that arise from your studies, your content or your code, unless the claim is caused by the operator’s own breach of these terms or of the law.',
      ],
    },
    {
      heading: '6. Data processing terms',
      paragraphs: [
        'For the personal data of your studies, these terms are the agreement under which the operator processes that data on your behalf (Article 28 GDPR):',
      ],
      items: [
        'Subject and duration: hosting and processing the data of your studies about their participants — their identifiers, interactions and answers, as well as imported data, the studies’ settings and the results of your algorithms — for as long as you use the platform.',
        'Instructions: the operator processes study data only to provide the functions of the platform as you configure and use them, which are your documented instructions, and otherwise only where the law requires it; it then informs you unless the law forbids it. It tells you if it considers that an instruction infringes data protection law.',
        'Confidentiality: everyone who can access study data for the operator is bound to confidentiality.',
        'Security: the operator takes appropriate technical and organisational measures, such as encrypted connections, hashed passwords, access to a study limited to its owner, pseudonymized shared datasets, isolated execution of researcher code, logs that avoid personal data, and backups kept for a limited time.',
        'Other processors: you authorize the operator in general to use other processors, for example for hosting, email delivery or backup storage. The operator binds them to equivalent obligations, remains responsible for them, and informs you of intended changes so that you can object.',
        'Assistance: the operator helps you, as far as the nature of the processing allows, to answer participants’ requests, to keep the data secure, to handle personal data breaches — it informs you without undue delay after becoming aware of one that affects your studies — and to carry out impact assessments and prior consultations.',
        'Deletion: when you delete a study or your account, its data is deleted from the platform at once and from the backups when they expire. When the service ends, the operator deletes the remaining study data unless the law requires keeping it; export what you need beforehand.',
        'Information and audits: the operator makes available the information needed to show that it meets these obligations and allows for and contributes to reasonable audits, at your expense and with reasonable notice.',
      ],
    },
    {
      heading: '7. Participants',
      items: [
        'Taking part in a study is voluntary. Each study is run by a research team: read the information it shows before you agree to take part.',
        'You can stop at any time. To withdraw your data from a study, contact its research team, or delete your account and choose to withdraw your study data.',
        'The platform does not pay participants. Any payment or reward is a matter between you and the research team or the recruitment platform through which you came.',
        'Take part yourself and answer honestly; do not take part on behalf of someone else.',
      ],
    },
    {
      heading: '8. Acceptable use',
      paragraphs: ['You must not:'],
      items: [
        'use the platform for anything illegal, or upload, show or link to content that is illegal, hateful, violent, sexually explicit or harmful to minors;',
        'upload or import content you do not have the right to use;',
        'run malware, try to escape from or overload the sandboxes that run researcher code, probe, attack or disrupt the platform, or access accounts and data that are not yours;',
        'collect data from the platform by automated means (scraping, crawling) beyond the exports offered to you;',
        'try to identify participants in pseudonymized or shared datasets, or combine such data with other data to do so;',
        'deceive participants beyond what your ethics approval allows, or collect data your study information does not announce;',
        'use invitations or other features of the platform to send unsolicited messages.',
      ],
      after: ['The operator may remove content and suspend accounts that break these rules (section 11).'],
    },
    {
      heading: '9. Content and licences',
      items: [
        'Videos, texts, code and data you provide remain yours or your licensors’. You give the operator a free, non-exclusive licence to store, copy, convert and show them on the platform, only as needed to run it and for as long as they are on it.',
        'When you publish an algorithm or share a study’s dataset, the other researchers of this platform may view, copy and use it for research. Shared datasets are pseudonymized by the platform; whoever uses them respects these terms, cites the source where appropriate and never tries to identify anyone.',
        'Videos from other websites, such as YouTube, are shown under those websites’ own terms.',
      ],
    },
    {
      heading: '10. Availability and liability',
      paragraphs: [
        'The platform is provided “as is” and “as available”. The operator runs it with care but does not promise that it is always available, free of errors or suitable for a particular study, and may change, interrupt or end it — with reasonable notice where possible. Keep your own copies of the data you need and export your studies regularly.',
        'To the extent permitted by law, the operator is not liable for indirect or consequential damage, for loss of data, profit or research results, or for damage caused by researchers, participants, their content or code, or by other services.',
        'Nothing in these terms excludes or limits liability for intent or gross negligence, for death or personal injury, or any other liability that the applicable law does not allow to be excluded or limited, in particular under mandatory consumer protection law. If you use the platform as a consumer, you keep every right that this law gives you.',
      ],
    },
    {
      heading: '11. Suspension and termination',
      items: [
        'You can stop using the platform and delete your account at any time.',
        'The operator may suspend or close an account, remove content, archive a study or remove a video when these terms or the law are broken, to protect participants or the platform, or when an authority requires it. Where possible and lawful, it tells the person concerned why.',
        'The operator may end the service. It gives reasonable notice so that researchers can export their data.',
      ],
    },
    {
      heading: '12. Changes to these terms',
      paragraphs: [
        'The operator may change these terms, for example when the platform or the law changes. The version in force is shown at the top of this page. When a new version comes into force, you are asked to accept it the next time you use the platform; until then you can still read, download or delete your data. If you do not accept the new version, stop using the platform and delete your account.',
      ],
    },
  ],
  law: {
    heading: '13. Applicable law and disputes',
    applicableLaw: 'Applicable law',
    courts: 'Competent courts',
    defaultLaw: 'These terms are governed by the law of the country where the operator is established.',
    defaultCourts: 'Disputes are brought before the courts that have jurisdiction under the applicable rules.',
    consumers: 'If you are a consumer, this choice does not deprive you of the protection of the mandatory rules of the country where you habitually reside, and you may also bring proceedings before the courts of that country.',
    severability: 'If a provision of these terms is held invalid, the other provisions remain in force.',
  },
  contact: {
    heading: '14. Contact',
    text: 'For questions about these terms, write to the operator at the address above.',
  },
}

/** The shape every language of the terms implements. */
export type TermsText = typeof en
