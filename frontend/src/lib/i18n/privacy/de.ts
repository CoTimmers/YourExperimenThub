import type { PrivacyNoticeText } from './en.ts'

/** Die Datenschutzhinweise (`/privacy`), auf Deutsch (Sie-Form). */
export const de: PrivacyNoticeText = {
  title: 'Datenschutzhinweise',
  lead: 'Diese Seite erklärt, welche personenbezogenen Daten diese Forschungsplattform speichert, warum, wie lange, wer sie sehen kann und wie Sie Ihre Rechte ausüben können.',
  languageLabel: 'Sprache',
  operator: {
    heading: 'Verantwortlich',
    intro: 'Diese Installation der Plattform wird betrieben von:',
    contact: 'Kontakt zu Fragen personenbezogener Daten',
    missing: 'Der Betreiber dieser Installation hat seinen Namen und seine Kontaktadresse noch nicht veröffentlicht.',
    policy: 'Die vollständige Datenschutzerklärung des Betreibers lesen',
    studies: 'Jede Studie wird von einem Forschungsteam durchgeführt, das über ihren Zweck und die Verwendung ihrer Daten entscheidet. Die Informationen, die Ihnen vor der Teilnahme an einer Studie angezeigt werden, nennen das Team und wie Sie es erreichen. Bei Fragen zu Ihren Studiendaten können Sie sich an dieses Team oder an den Betreiber wenden.',
  },
  sections: [
    {
      heading: 'Was die Plattform speichert',
      items: [
        'Ihr Konto: Ihre E-Mail-Adresse, Ihr Passwort (nur als sicherer, nicht umkehrbarer Hash), Ihren Kontotyp und bei Forschenden den gewählten Kanalnamen und die Kanalbeschreibung. Teilnahmekonten erhalten einen generierten Namen, sodass keine Studienkennung zu einem öffentlichen Namen wird.',
        'Ihre Entscheidungen: ob Forschungsteams Sie für künftige Studien erneut kontaktieren dürfen, dass Sie diese Hinweise gelesen haben, welche Fassung der Nutzungsbedingungen Sie akzeptiert haben, und wann Sie diese Entscheidungen getroffen haben.',
        'Anmeldesitzungen: wann jede Anmeldung erstellt wurde und wann sie abläuft (höchstens 30 Tage). Der Sitzungsschlüssel selbst wird nur als Hash gespeichert.',
        'Links per E-Mail: ob und wann Sie Ihre E-Mail-Adresse bestätigt haben und für jeden Link, den die Plattform Ihnen zur Bestätigung Ihrer Adresse oder zum Wählen eines neuen Passworts sendet, wann er versendet wurde, wann er abläuft (höchstens 48 Stunden) und ob er verwendet wurde. Der Link selbst wird nur als Hash gespeichert.',
        'Ihre Teilnahme an Studien: für jede Studie, an der Sie teilnehmen, eine von der Plattform vergebene studienspezifische Teilnehmer-ID, die Rekrutierungs-ID, die Sie eingeben (zum Beispiel Ihre Prolific-ID), die Studiengruppe, der Sie zugeteilt wurden, wann Sie beigetreten sind und den Studieninformationen zugestimmt haben, was Sie in der Studie getan haben (angezeigte und angesehene Videos, Wiedergabedauer, Bewertungen, Auswahlen, schriftliches Feedback) und Ihre Antworten auf die abschließenden Fragen.',
        'Ihre Aktivität außerhalb von Studien: Kommentare, „Mag ich“-Angaben, Abonnements, Wiedergabeverlauf und, falls Sie Videos hochladen, diese Videos und ihre Angaben. Studien, die eines Ihrer Videos verwenden, zeigen Titel, Beschreibung, Schlagwörter, Vorschaubild und Ihren Kanalnamen nur, solange es öffentlich oder nicht gelistet ist: Wird es privat geschaltet oder gelöscht, verschwinden diese Angaben aus allen Studien.',
        'Einladungen: wenn ein Forschungsteam Sie per E-Mail einlädt, Ihre E-Mail-Adresse und ob die Einladung versendet und angenommen wurde.',
      ],
    },
    {
      heading: 'Wer Ihre Studiendaten sehen kann',
      paragraphs: [
        'Das Forschungsteam, das eine Studie durchführt, kann die Daten dieser Studie einsehen und herunterladen, einschließlich Ihrer Teilnehmer-ID und der von Ihnen eingegebenen Rekrutierungs-ID. Ihre E-Mail-Adresse sieht es nie, es sei denn, es hat Sie selbst per E-Mail eingeladen.',
        'Teilt das Team seinen Datensatz mit anderen Forschenden auf dieser Plattform, erhalten diese eine pseudonymisierte Kopie: Teilnehmer-IDs werden durch Codes ersetzt, und Rekrutierungs-IDs, Profile, geschriebene Texte sowie Beitritts- und Einwilligungszeitpunkte werden entfernt. Diese Kopien sind nicht mit Ihrem Konto verknüpft: Kopien, die andere Forschende bereits erstellt haben, bleiben erhalten, wenn Sie Ihr Konto löschen, gleich welche Wahl Sie für Ihre Studiendaten treffen.',
        'Forschende, die diese Plattform nutzen, können Daten kopieren, die sie herunterladen dürfen; was sie mit solchen Kopien tun, liegt in ihrer Verantwortung.',
      ],
    },
    {
      heading: 'Was die Plattform nicht tut',
      items: [
        'Keine Werbung, kein Profiling zu Marketingzwecken und kein Verkauf von Daten.',
        '{trackers}',
      ],
    },
    {
      heading: 'Cookies und Browserspeicher',
      paragraphs: [
        'Die Plattform verwendet ein einziges Cookie: das Anmelde-Cookie („yeh_refresh“). Es ist unbedingt erforderlich, damit Sie angemeldet bleiben, kann nicht von Skripten gelesen werden, ist höchstens 30 Tage gültig und wird bei der Abmeldung gelöscht.',
        'Die Web-App speichert außerdem Studienantworten, die den Server noch nicht erreicht haben, und einige Einstellungen im Speicher Ihres Browsers, damit bei Verbindungsabbrüchen nichts verloren geht. Sie werden bei der Abmeldung gelöscht.',
        '{googleCookies}',
      ],
    },
    {
      heading: 'Andere Dienste',
      items: [
        'Studien können Videos und deren Vorschaubilder von YouTube oder von anderen Websites zeigen, die das Forschungsteam auswählt. Werden sie angezeigt, erhält diese Website Ihre IP-Adresse und technische Informationen Ihres Browsers. YouTube-Videos werden im erweiterten Datenschutzmodus eingebettet.',
        'Hat der Betreiber den E-Mail-Versand eingerichtet, werden die E-Mails der Plattform – Einladungen, Links zur Bestätigung der E-Mail-Adresse und zum Zurücksetzen des Passworts – über seinen E-Mail-Dienstleister versendet, der Ihre E-Mail-Adresse erhält.',
        'Am Ende einer Studie kann das Forschungsteam Sie zu der Website zurückleiten, von der Sie gekommen sind (zum Beispiel eine Rekrutierungsplattform wie Prolific), damit diese Ihre Teilnahme erfassen kann. Die vom Team gewählte Adresse kann Ihre Kennung auf dieser Website oder in der Studie enthalten.',
        '{recaptcha}',
        '{analytics}',
      ],
    },
    {
      heading: 'Protokolle und Sicherheit',
      paragraphs: [
        'Zur Sicherheit und zur Verhinderung von Missbrauch protokolliert der Webserver jede Anfrage: den Zeitpunkt, Ihre IP-Adresse, die Methode, die Adresse der angeforderten Seite oder Datei – ohne ihre Abfrageparameter, sodass Suchbegriffe und Zugangsschlüssel nicht erfasst werden – sowie das Ergebnis. Die Kennung Ihres Browsers (User-Agent) und die Seite, von der Sie kommen, werden nicht protokolliert. Die Protokolle der Anwendung selbst enthalten weder IP- noch E-Mail-Adressen, Passwörter oder Zugangsschlüssel; Konten und Studien werden darin nur mit zufälligen Kennungen bezeichnet.',
        'Um Aufrufe eines Videos nur einmal zu zählen, speichert die Plattform höchstens 24 Stunden lang einen Code, der aus Ihrem Konto abgeleitet ist, oder – ohne Konto – einen nicht umkehrbaren Code, der aus Ihrer IP-Adresse und Ihrem Browser abgeleitet ist.',
      ],
    },
    {
      heading: 'Wie lange Daten gespeichert werden',
      items: [
        'Kontodaten: bis Sie Ihr Konto löschen.',
        'Studiendaten: solange das Forschungsteam seine Studie aufbewahrt. Wenn Sie Ihr Konto löschen, entscheiden Sie, ob Ihre Studiendaten gelöscht oder ohne Verbindung zu Ihrem Konto aufbewahrt werden; pseudonymisierte Kopien, die andere Forschende bereits aus einem geteilten Datensatz erstellt haben, sind nicht mit Ihrem Konto verknüpft und bleiben erhalten.',
        'Anmeldesitzungen: höchstens 30 Tage. Links per E-Mail: spätestens einen Tag nach ihrem Ablauf gelöscht. Codes zur Zählung von Aufrufen: höchstens 24 Stunden.',
        'Sicherungen: Kopien der Datenbank und der hochgeladenen Videos, die nur aufbewahrt werden, um die Plattform nach einem Ausfall wiederherzustellen, höchstens {backupDays} Tage lang. Daten, die Sie löschen, zum Beispiel durch das Löschen Ihres Kontos, verschwinden daraus, wenn die Sicherungen ablaufen.',
        'Serverprotokolle: höchstens {logDays} Tage, danach automatisch gelöscht.',
      ],
    },
  ],
  google: {
    noTrackers: 'Keine Analyse- oder Tracking-Werkzeuge und keine Cookies von Drittanbietern, die die Plattform setzt.',
    otherTrackers: 'Keine Analyse- oder Tracking-Werkzeuge außer den unter „Andere Dienste“ beschriebenen Google-Diensten, die nur dort und so eingesetzt werden, wie dort beschrieben.',
    recaptcha: 'Schutz vor automatisiertem Missbrauch: Die Registrierungsseite und die Seite „Passwort vergessen?“ verwenden Google reCAPTCHA, einen Dienst der Google Ireland Limited. Solange eine dieser Seiten geöffnet ist, erfasst reCAPTCHA Informationen über Ihr Gerät und darüber, wie Sie die Seite nutzen — etwa Ihre IP-Adresse, Angaben zu Browser und Gerät sowie Maus- und Tastaturaktivität — und sendet sie an Google, das bewertet, ob Sie ein Mensch sind. Die Plattform nutzt das Ergebnis nur zum Schutz dieser beiden Formulare (ihr berechtigtes Interesse an der Verhinderung von Missbrauch); reCAPTCHA läuft nie auf anderen Seiten oder in Studien. Google kann diese Daten auch in den Vereinigten Staaten verarbeiten; es gilt die [Datenschutzerklärung] von Google.',
    analytics: 'Reichweitenmessung, nur mit Ihrer Einwilligung: Wenn Sie sie im Banner annehmen, verwenden die öffentlichen Seiten und die Forscherseiten der Plattform Google Analytics, einen Dienst der Google Ireland Limited, um Besuche zu zählen und zu sehen, welche Seiten genutzt werden. Google Analytics erhält dann die Adresse jeder Seite (ohne Suchbegriffe), Angaben zu Ihrem Browser und Gerät sowie Ihre IP-Adresse, die es nicht speichert, und setzt seine Cookies. Werbefunktionen und Google Signals sind ausgeschaltet. Es läuft nie auf den Seiten einer Studie, auf den Seiten einer Einladung, der Anmeldung oder eines per E-Mail gesendeten Links und nie, solange ein Teilnehmerkonto angemeldet ist: Forschungsdaten werden nie an Google gesendet. Google bewahrt die Messdaten so lange auf, wie der Betreiber es eingestellt hat (höchstens 14 Monate), und kann sie in den Vereinigten Staaten verarbeiten; es gilt die [Datenschutzerklärung] von Google. Sie können Ihre Einwilligung jederzeit über „Cookie settings“ unten auf diesen Seiten widerrufen; die Cookies werden dann gelöscht.',
    recaptchaCookies: 'Auf den Seiten für die Registrierung und das Zurücksetzen des Passworts kann Google reCAPTCHA für seine Sicherheitsprüfung Googles eigene Cookies verwenden.',
    analyticsCookies: 'Wenn Sie die Reichweitenmessung annehmen, setzt Google Analytics eigene Cookies („_ga“ und „_ga_…“, höchstens 13 Monate gespeichert); lehnen Sie ab, wird keines gesetzt, und der Widerruf Ihrer Einwilligung löscht sie.',
  },
  backupRetentionUnknown: 'Sicherungen: Kopien der Datenbank und der hochgeladenen Videos, die nur aufbewahrt werden, um die Plattform nach einem Ausfall wiederherzustellen, nach den Aufbewahrungsregeln des Betreibers. Daten, die Sie löschen, verschwinden daraus, wenn die Sicherungen ablaufen.',
  logRetentionUnknown: 'Serverprotokolle: nach begrenzter Zeit automatisch gelöscht, nach den Aufbewahrungsregeln des Betreibers.',
  rights: {
    heading: 'Ihre Rechte',
    intro: 'Je nach dem für den Betreiber geltenden Recht (zum Beispiel der Datenschutz-Grundverordnung der EU) können Sie:',
    items: [
      'eine Kopie Ihrer Daten erhalten: „Meine Daten herunterladen“ in Ihren Kontoeinstellungen liefert Ihnen alles, was die Plattform zu Ihrem Konto speichert, in einer maschinenlesbaren Datei;',
      'Ihre Daten berichtigen oder den Betreiber um Berichtigung bitten;',
      'Ihr Konto löschen: in Ihren Kontoeinstellungen, wobei Sie wählen, ob Ihre Studienantworten gelöscht oder ohne Verbindung zu Ihrem Konto aufbewahrt werden;',
      'eine Einwilligung jederzeit widerrufen: Ihre Kontaktwahl in Ihren Kontoeinstellungen; Ihre Teilnahme an einer Studie, indem Sie Ihr Konto löschen oder sich an das Forschungsteam wenden;',
      'der Verarbeitung widersprechen oder ihre Einschränkung verlangen, indem Sie sich an den Betreiber wenden;',
      'Beschwerde bei einer Datenschutz-Aufsichtsbehörde einlegen.',
    ],
    settingsLink: 'Ihre Kontoeinstellungen öffnen',
    signInHint: 'Melden Sie sich an, um Ihre Kontoeinstellungen zu öffnen.',
    contactOperator: 'Für alle anderen Anliegen wenden Sie sich bitte an den Betreiber unter der oben genannten Adresse.',
  },
}
