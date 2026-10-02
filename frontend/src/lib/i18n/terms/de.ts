import type { TermsText } from './en.ts'

/** Die Nutzungsbedingungen (`/terms`), auf Deutsch (Sie-Form). Siehe `en.ts`. */
export const de: TermsText = {
  title: 'Nutzungsbedingungen',
  version: 'Fassung vom {version}',
  lead: 'Diese Bedingungen regeln die Nutzung dieser Forschungsplattform: was sie bietet, wofür Forschende und Teilnehmende verantwortlich sind und was der Betreiber verspricht und was nicht. Bitte lesen Sie sie sorgfältig.',
  languageLabel: 'Sprache',
  operator: {
    heading: 'Wer diese Plattform betreibt',
    intro: 'Diese Installation der Plattform wird betrieben von („der Betreiber“):',
    contact: 'Kontakt',
    missing: 'Der Betreiber dieser Installation hat seinen Namen und seine Kontaktadresse noch nicht veröffentlicht.',
  },
  privacyNote: 'Wie personenbezogene Daten verarbeitet werden, erklären die [Datenschutzhinweise].',
  google: {
    heading: 'Google-Dienste, die diese Plattform nutzt',
    recaptcha: 'Die Registrierung und das Zurücksetzen des Passworts sind durch Google reCAPTCHA vor automatisiertem Missbrauch geschützt; dafür gelten die {privacy} und die {terms} von Google.',
    analytics: 'Nur mit Ihrer Einwilligung misst der Betreiber die Reichweite der öffentlichen Seiten und der Forscherseiten der Plattform mit Google Analytics. Sie können Ihre Einwilligung jederzeit über „Cookie settings“ unten auf diesen Seiten widerrufen. Studienseiten und Studienteilnehmende werden nie gemessen.',
    privacy: 'Datenschutzerklärung',
    terms: 'Nutzungsbedingungen',
  },
  sections: [
    {
      heading: '1. Über diese Bedingungen',
      paragraphs: [
        'Diese Nutzungsbedingungen gelten für alle, die diese Installation der Plattform nutzen: Forschende, die Studien durchführen, Teilnehmende, die an ihnen teilnehmen, und Besucherinnen und Besucher. Mit der Erstellung eines Kontos akzeptieren Sie sie. Eine Studie kann eigene Informationen und Bedingungen hinzufügen, die das Forschungsteam vor Ihrer Teilnahme anzeigt.',
      ],
    },
    {
      heading: '2. Der Dienst',
      paragraphs: [
        'Mit der Plattform können Forschende Online-Studien zu Videoempfehlungen erstellen und durchführen: Sie wählen Videos aus, konfigurieren Empfehlungsalgorithmen (auch mit eigenem Code), werben Teilnehmende an oder laden sie ein und erfassen deren Interaktionen und Antworten. Teilnehmende sehen sich Videos an und geben in den Studien, an denen sie teilnehmen, Rückmeldungen. Die Plattform bietet außerdem Kanäle, Kommentare und, sofern der Betreiber es aktiviert hat, das Hochladen von Videos.',
      ],
    },
    {
      heading: '3. Wer die Plattform nutzen darf',
      items: [
        'Sie müssen mindestens 16 Jahre alt sein oder älter, wenn das Recht Ihres Landes dies verlangt, damit Sie diese Bedingungen selbst akzeptieren können.',
        'Forschungskonten sind für Personen bestimmt, die Forschung betreiben. Der Betreiber kann die Registrierung von Forschenden beschränken, etwa mit einem Zugangscode, und kann Sie fragen, wer Sie sind.',
        'Hat der Betreiber Ihr Konto gesperrt oder geschlossen, dürfen Sie die Plattform nicht erneut nutzen, es sei denn, der Betreiber ist einverstanden.',
      ],
    },
    {
      heading: '4. Ihr Konto',
      items: [
        'Geben Sie eine E-Mail-Adresse an, über die Sie verfügen, und halten Sie Ihr Passwort geheim. Sie sind für alles verantwortlich, was mit Ihrem Konto geschieht.',
        'Ein Konto gehört einer Person: Teilen Sie es nicht und legen Sie kein Konto im Namen einer anderen Person an.',
        'Informieren Sie den Betreiber unverzüglich, wenn Sie vermuten, dass jemand anderes Ihr Konto benutzt hat.',
        'Sie können Ihre Daten jederzeit in Ihren Kontoeinstellungen herunterladen und Ihr Konto löschen.',
      ],
    },
    {
      heading: '5. Forschende: Ihre Studien liegen in Ihrer Verantwortung',
      paragraphs: [
        'Wenn Sie eine Studie durchführen, entscheiden Sie, warum und wie die personenbezogenen Daten der Teilnehmenden verarbeitet werden. Sie sind daher – allein oder gemeinsam mit Ihrer Einrichtung – der Verantwortliche für diese Daten im Sinne des Datenschutzrechts (zum Beispiel der Datenschutz-Grundverordnung der EU, „DSGVO“). Der Betreiber stellt die Plattform bereit und verarbeitet die Daten Ihrer Studien nur in Ihrem Auftrag, nach den Bedingungen zur Auftragsverarbeitung in Abschnitt 6.',
        'Als Forschende oder Forschender sind Sie allein verantwortlich für:',
      ],
      items: [
        'eine Rechtsgrundlage für die Verarbeitung und jede Ethikgenehmigung, die Ihre Studie braucht, bevor Sie Daten erheben;',
        'die Information Ihrer Teilnehmenden und das Einholen ihrer Einwilligung: Die Studieninformation, die Sie anzeigen, muss angeben, wer Sie sind, warum Sie Daten erheben, welche, wie lange Sie sie aufbewahren, wer sie erhält und wie man sich zurückziehen kann;',
        'die Anwerbung Ihrer Teilnehmenden und, wenn Sie sie bezahlen oder belohnen, die Zahlung – die Plattform bezahlt niemanden und wickelt keine Zahlungen ab;',
        'nur die Daten zu erheben, die Sie brauchen, sie nur so lange aufzubewahren, wie Sie sie brauchen, und sie dann zu löschen, einschließlich der Exporte und Kopien, die Sie erstellt haben;',
        'die Beantwortung von Anfragen Ihrer Teilnehmenden zu ihren Studiendaten (Auskunft, Berichtigung, Löschung, Widerspruch), mit den Werkzeugen der Plattform oder mit Hilfe des Betreibers;',
        'die Rechtmäßigkeit dessen, was Sie auf die Plattform stellen – Videolisten, hochgeladene Videos, Texte, importierte Datensätze –, und des Codes, den Sie auf ihr ausführen, auch im Hinblick auf die Rechte anderer;',
        'Ihre Nutzung der anderen Dienste, die Sie anbinden, etwa einer Rekrutierungsplattform, des Sprachmodelldienstes, den Sie mit Ihrem eigenen Schlüssel bezahlen, oder der Videoseiten, deren Videos Sie zeigen;',
        'das, was Sie mit Daten tun, die Sie herunterladen oder aus von anderen Forschenden geteilten Datensätzen kopieren.',
      ],
      after: [
        'Sie stellen den Betreiber von Ansprüchen Dritter frei, auch von Teilnehmenden und Behörden, die sich aus Ihren Studien, Ihren Inhalten oder Ihrem Code ergeben, es sei denn, der Anspruch beruht auf einer Verletzung dieser Bedingungen oder des Gesetzes durch den Betreiber selbst.',
      ],
    },
    {
      heading: '6. Bedingungen zur Auftragsverarbeitung',
      paragraphs: [
        'Für die personenbezogenen Daten Ihrer Studien bilden diese Bedingungen den Vertrag, nach dem der Betreiber diese Daten in Ihrem Auftrag verarbeitet (Artikel 28 DSGVO):',
      ],
      items: [
        'Gegenstand und Dauer: das Hosting und die Verarbeitung der Daten Ihrer Studien über deren Teilnehmende – ihrer Kennungen, Interaktionen und Antworten sowie der importierten Daten, der Einstellungen der Studien und der Ergebnisse Ihrer Algorithmen –, solange Sie die Plattform nutzen.',
        'Weisungen: Der Betreiber verarbeitet Studiendaten nur, um die Funktionen der Plattform so bereitzustellen, wie Sie sie konfigurieren und nutzen – das sind Ihre dokumentierten Weisungen –, und im Übrigen nur, soweit das Gesetz es verlangt; er informiert Sie dann darüber, sofern das Gesetz dies nicht verbietet. Er weist Sie auf jede Weisung hin, die seiner Ansicht nach gegen das Datenschutzrecht verstößt.',
        'Vertraulichkeit: Alle, die für den Betreiber auf Studiendaten zugreifen können, sind zur Vertraulichkeit verpflichtet.',
        'Sicherheit: Der Betreiber trifft geeignete technische und organisatorische Maßnahmen, etwa verschlüsselte Verbindungen, gehashte Passwörter, einen auf den Eigentümer beschränkten Zugriff auf jede Studie, pseudonymisierte geteilte Datensätze, die isolierte Ausführung von Forschungscode, Protokolle, die personenbezogene Daten vermeiden, und Sicherungskopien, die nur begrenzt aufbewahrt werden.',
        'Weitere Auftragsverarbeiter: Sie erteilen dem Betreiber eine allgemeine Genehmigung, weitere Auftragsverarbeiter einzusetzen, etwa für Hosting, E-Mail-Versand oder die Speicherung von Sicherungskopien. Der Betreiber erlegt ihnen gleichwertige Pflichten auf, bleibt für sie verantwortlich und informiert Sie über beabsichtigte Änderungen, damit Sie widersprechen können.',
        'Unterstützung: Der Betreiber unterstützt Sie, soweit die Art der Verarbeitung es zulässt, bei der Beantwortung von Anfragen der Teilnehmenden, bei der Sicherheit der Daten, beim Umgang mit Verletzungen des Schutzes personenbezogener Daten – er informiert Sie unverzüglich, nachdem ihm eine Verletzung bekannt wurde, die Ihre Studien betrifft – und bei Datenschutz-Folgenabschätzungen und vorherigen Konsultationen.',
        'Löschung: Wenn Sie eine Studie oder Ihr Konto löschen, werden deren Daten sofort von der Plattform gelöscht und aus den Sicherungskopien, sobald diese ablaufen. Endet der Dienst, löscht der Betreiber die verbleibenden Studiendaten, sofern das Gesetz keine Aufbewahrung verlangt; exportieren Sie vorher, was Sie brauchen.',
        'Informationen und Überprüfungen: Der Betreiber stellt die Informationen bereit, die zum Nachweis der Einhaltung dieser Pflichten nötig sind, und ermöglicht angemessene Überprüfungen und trägt zu ihnen bei, auf Ihre Kosten und mit angemessener Vorankündigung.',
      ],
    },
    {
      heading: '7. Teilnehmende',
      items: [
        'Die Teilnahme an einer Studie ist freiwillig. Jede Studie wird von einem Forschungsteam durchgeführt: Lesen Sie die Informationen, die es anzeigt, bevor Sie der Teilnahme zustimmen.',
        'Sie können jederzeit aufhören. Um Ihre Daten aus einer Studie zurückzuziehen, wenden Sie sich an das Forschungsteam, oder löschen Sie Ihr Konto und wählen Sie dabei, Ihre Studiendaten zurückzuziehen.',
        'Die Plattform bezahlt keine Teilnehmenden. Eine Vergütung oder Belohnung ist eine Angelegenheit zwischen Ihnen und dem Forschungsteam oder der Rekrutierungsplattform, über die Sie gekommen sind.',
        'Nehmen Sie selbst teil und antworten Sie ehrlich; nehmen Sie nicht anstelle einer anderen Person teil.',
      ],
    },
    {
      heading: '8. Zulässige Nutzung',
      paragraphs: [
        'Es ist nicht erlaubt:',
      ],
      items: [
        'die Plattform für rechtswidrige Zwecke zu nutzen oder Inhalte hochzuladen, anzuzeigen oder zu verlinken, die rechtswidrig, hasserfüllt, gewalttätig, sexuell explizit oder für Minderjährige schädlich sind;',
        'Inhalte hochzuladen oder zu importieren, die Sie nicht verwenden dürfen;',
        'Schadsoftware auszuführen, zu versuchen, aus den abgeschotteten Umgebungen auszubrechen, die Forschungscode ausführen, oder diese zu überlasten, die Plattform auszuspähen, anzugreifen oder zu stören oder auf Konten und Daten zuzugreifen, die nicht Ihnen gehören;',
        'Daten der Plattform automatisiert zu erheben (Scraping, Crawling), über die Ihnen angebotenen Exporte hinaus;',
        'zu versuchen, Teilnehmende in pseudonymisierten oder geteilten Datensätzen zu identifizieren, oder solche Daten dazu mit anderen Daten zu verknüpfen;',
        'Teilnehmende über das hinaus zu täuschen, was Ihre Ethikgenehmigung erlaubt, oder Daten zu erheben, die Ihre Studieninformation nicht ankündigt;',
        'Einladungen oder andere Funktionen der Plattform für unerwünschte Nachrichten zu nutzen.',
      ],
      after: [
        'Der Betreiber kann Inhalte entfernen und Konten sperren, die gegen diese Regeln verstoßen (Abschnitt 11).',
      ],
    },
    {
      heading: '9. Inhalte und Lizenzen',
      items: [
        'Videos, Texte, Code und Daten, die Sie bereitstellen, bleiben Ihre bzw. die Ihrer Lizenzgeber. Sie räumen dem Betreiber eine unentgeltliche, nicht ausschließliche Lizenz ein, sie auf der Plattform zu speichern, zu kopieren, umzuwandeln und anzuzeigen, nur soweit es für den Betrieb nötig ist und solange sie dort vorhanden sind.',
        'Wenn Sie einen Algorithmus veröffentlichen oder den Datensatz einer Studie teilen, dürfen die anderen Forschenden dieser Plattform ihn ansehen, kopieren und für die Forschung verwenden. Geteilte Datensätze werden von der Plattform pseudonymisiert; wer sie nutzt, beachtet diese Bedingungen, nennt gegebenenfalls die Quelle und versucht nie, jemanden zu identifizieren.',
        'Videos anderer Websites, etwa von YouTube, werden nach den eigenen Bedingungen dieser Websites angezeigt.',
      ],
    },
    {
      heading: '10. Verfügbarkeit und Haftung',
      paragraphs: [
        'Die Plattform wird „wie sie ist“ und „wie verfügbar“ bereitgestellt. Der Betreiber betreibt sie mit Sorgfalt, verspricht aber nicht, dass sie immer verfügbar, fehlerfrei oder für eine bestimmte Studie geeignet ist, und kann sie ändern, unterbrechen oder einstellen – nach Möglichkeit mit angemessener Vorankündigung. Bewahren Sie eigene Kopien der Daten auf, die Sie brauchen, und exportieren Sie Ihre Studien regelmäßig.',
        'Soweit gesetzlich zulässig, haftet der Betreiber nicht für mittelbare Schäden oder Folgeschäden, für den Verlust von Daten, Gewinnen oder Forschungsergebnissen und nicht für Schäden, die durch Forschende, Teilnehmende, deren Inhalte oder Code oder durch andere Dienste verursacht werden.',
        'Nichts in diesen Bedingungen schließt die Haftung für Vorsatz oder grobe Fahrlässigkeit, für Tod oder Körperverletzung oder eine sonstige Haftung aus oder beschränkt sie, die nach dem anwendbaren Recht nicht ausgeschlossen oder beschränkt werden darf, insbesondere nach zwingendem Verbraucherschutzrecht. Wenn Sie die Plattform als Verbraucherin oder Verbraucher nutzen, behalten Sie alle Rechte, die Ihnen dieses Recht gewährt.',
      ],
    },
    {
      heading: '11. Sperrung und Beendigung',
      items: [
        'Sie können die Nutzung der Plattform jederzeit beenden und Ihr Konto löschen.',
        'Der Betreiber kann ein Konto sperren oder schließen, Inhalte entfernen, eine Studie archivieren oder ein Video entfernen, wenn gegen diese Bedingungen oder das Gesetz verstoßen wird, um Teilnehmende oder die Plattform zu schützen oder wenn eine Behörde es verlangt. Soweit möglich und zulässig, teilt er der betroffenen Person den Grund mit.',
        'Der Betreiber kann den Dienst einstellen. Er kündigt dies angemessen vorher an, damit Forschende ihre Daten exportieren können.',
      ],
    },
    {
      heading: '12. Änderungen dieser Bedingungen',
      paragraphs: [
        'Der Betreiber kann diese Bedingungen ändern, etwa wenn sich die Plattform oder das Recht ändert. Die geltende Fassung steht oben auf dieser Seite. Tritt eine neue Fassung in Kraft, werden Sie bei Ihrer nächsten Nutzung der Plattform gebeten, sie zu akzeptieren; bis dahin können Sie Ihre Daten weiterhin einsehen, herunterladen oder löschen. Wenn Sie die neue Fassung nicht akzeptieren, beenden Sie die Nutzung der Plattform und löschen Sie Ihr Konto.',
      ],
    },
  ],
  law: {
    heading: '13. Anwendbares Recht und Streitigkeiten',
    applicableLaw: 'Anwendbares Recht',
    courts: 'Zuständige Gerichte',
    defaultLaw: 'Für diese Bedingungen gilt das Recht des Landes, in dem der Betreiber niedergelassen ist.',
    defaultCourts: 'Streitigkeiten werden vor die nach den anwendbaren Regeln zuständigen Gerichte gebracht.',
    consumers: 'Wenn Sie Verbraucherin oder Verbraucher sind, wird Ihnen durch diese Wahl nicht der Schutz der zwingenden Vorschriften des Landes entzogen, in dem Sie Ihren gewöhnlichen Aufenthalt haben, und Sie können auch vor den Gerichten dieses Landes klagen.',
    severability: 'Ist eine Bestimmung dieser Bedingungen unwirksam, bleiben die übrigen Bestimmungen wirksam.',
  },
  contact: {
    heading: '14. Kontakt',
    text: 'Bei Fragen zu diesen Bedingungen schreiben Sie dem Betreiber an die oben genannte Adresse.',
  },
}
