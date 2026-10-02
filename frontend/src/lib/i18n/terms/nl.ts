import type { TermsText } from './en.ts'

/** De gebruiksvoorwaarden (`/terms`), in het Nederlands (u-vorm). Zie `en.ts`. */
export const nl: TermsText = {
  title: 'Gebruiksvoorwaarden',
  version: 'Versie van {version}',
  lead: 'Deze voorwaarden leggen de regels vast voor het gebruik van dit onderzoeksplatform: wat het biedt, waarvoor onderzoekers en deelnemers verantwoordelijk zijn, en wat de beheerder wel en niet belooft. Lees ze aandachtig.',
  languageLabel: 'Taal',
  operator: {
    heading: 'Wie dit platform beheert',
    intro: 'Deze installatie van het platform wordt beheerd door („de beheerder”):',
    contact: 'Contact',
    missing: 'De beheerder van deze installatie heeft zijn naam en contactadres nog niet gepubliceerd.',
  },
  privacyNote: 'Hoe persoonsgegevens worden verwerkt, staat in de [privacyverklaring].',
  google: {
    heading: 'Diensten van Google die dit platform gebruikt',
    recaptcha: 'Registratie en wachtwoordherstel worden door Google reCAPTCHA beschermd tegen geautomatiseerd misbruik; het {privacy} en de {terms} van Google zijn daarop van toepassing.',
    analytics: 'Alleen met uw toestemming meet de beheerder het bezoek aan de openbare pagina’s en de onderzoekerspagina’s van het platform met Google Analytics. U kunt uw toestemming op elk moment intrekken via ‘Cookie settings’ onderaan deze pagina’s. Onderzoekspagina’s en deelnemers aan onderzoeken worden nooit gemeten.',
    privacy: 'Privacybeleid',
    terms: 'Servicevoorwaarden',
  },
  sections: [
    {
      heading: '1. Over deze voorwaarden',
      paragraphs: [
        'Deze gebruiksvoorwaarden gelden voor iedereen die deze installatie van het platform gebruikt: onderzoekers die studies uitvoeren, deelnemers die eraan meedoen en bezoekers. Door een account aan te maken aanvaardt u ze. Een studie kan eigen informatie en voorwaarden toevoegen, die het onderzoeksteam toont voordat u deelneemt.',
      ],
    },
    {
      heading: '2. De dienst',
      paragraphs: [
        'Met het platform kunnen onderzoekers online studies over videoaanbevelingen opzetten en uitvoeren: ze kiezen video’s, stellen aanbevelingsalgoritmen in (ook met hun eigen code), werven of nodigen deelnemers uit en verzamelen hun interacties en antwoorden. Deelnemers bekijken video’s en geven feedback in de studies waaraan ze meedoen. Het platform biedt ook kanalen, reacties en, als de beheerder dat heeft ingeschakeld, het uploaden van video’s.',
      ],
    },
    {
      heading: '3. Wie het platform mag gebruiken',
      items: [
        'U moet minstens 16 jaar oud zijn, of ouder als het recht van uw land dat vereist om deze voorwaarden zelf te aanvaarden.',
        'Onderzoekersaccounts zijn bedoeld voor mensen die onderzoek doen. De beheerder kan de registratie van onderzoekers beperken, bijvoorbeeld met een toegangscode, en kan vragen wie u bent.',
        'Als de beheerder uw account heeft geschorst of gesloten, mag u het platform niet opnieuw gebruiken, tenzij de beheerder daarmee instemt.',
      ],
    },
    {
      heading: '4. Uw account',
      items: [
        'Gebruik een e-mailadres waarover u beschikt en houd uw wachtwoord geheim. U bent verantwoordelijk voor wat er met uw account gebeurt.',
        'Een account hoort bij één persoon: deel het niet en maak geen account aan op naam van iemand anders.',
        'Laat het de beheerder onmiddellijk weten als u denkt dat iemand anders uw account heeft gebruikt.',
        'U kunt uw gegevens op elk moment downloaden en uw account verwijderen in uw accountinstellingen.',
      ],
    },
    {
      heading: '5. Onderzoekers: uw studies vallen onder uw verantwoordelijkheid',
      paragraphs: [
        'Wanneer u een studie uitvoert, bepaalt u waarom en hoe de persoonsgegevens van de deelnemers worden verwerkt. U bent dus, alleen of samen met uw instelling, de verwerkingsverantwoordelijke voor die gegevens in de zin van het gegevensbeschermingsrecht (bijvoorbeeld de Algemene Verordening Gegevensbescherming van de EU, „AVG”). De beheerder stelt het platform ter beschikking en verwerkt de gegevens van uw studies alleen namens u, volgens de verwerkingsvoorwaarden in artikel 6.',
        'Als onderzoeker bent u als enige verantwoordelijk voor:',
      ],
      items: [
        'een rechtsgrond voor de verwerking en de ethische goedkeuring die uw studie nodig heeft, voordat u gegevens verzamelt;',
        'het informeren van uw deelnemers en het verkrijgen van hun toestemming: de studie-informatie die u toont, moet vermelden wie u bent, waarom u gegevens verzamelt, welke gegevens, hoe lang u ze bewaart, wie ze ontvangt en hoe men zich kan terugtrekken;',
        'het werven van uw deelnemers en, als u hen betaalt of beloont, de betaling — het platform betaalt niemand en verwerkt geen betalingen;',
        'alleen de gegevens verzamelen die u nodig hebt, ze niet langer bewaren dan nodig en ze daarna verwijderen, ook de exports en kopieën die u hebt gemaakt;',
        'het beantwoorden van verzoeken van uw deelnemers over hun studiegegevens (inzage, rectificatie, wissing, bezwaar), met de hulpmiddelen van het platform of met hulp van de beheerder;',
        'de rechtmatigheid van wat u op het platform zet — videolijsten, geüploade video’s, teksten, geïmporteerde datasets — en van de code die u erop uitvoert, ook ten aanzien van de rechten van anderen;',
        'uw gebruik van de andere diensten die u koppelt, zoals een wervingsplatform, de taalmodeldienst die u met uw eigen sleutel betaalt of de videosites waarvan u video’s toont;',
        'wat u doet met gegevens die u downloadt of kopieert uit datasets die andere onderzoekers hebben gedeeld.',
      ],
      after: [
        'U vrijwaart de beheerder tegen vorderingen van derden, ook van deelnemers en autoriteiten, die voortvloeien uit uw studies, uw inhoud of uw code, tenzij de vordering het gevolg is van een tekortkoming van de beheerder zelf ten aanzien van deze voorwaarden of de wet.',
      ],
    },
    {
      heading: '6. Voorwaarden voor de gegevensverwerking',
      paragraphs: [
        'Voor de persoonsgegevens van uw studies vormen deze voorwaarden de overeenkomst waaronder de beheerder die gegevens namens u verwerkt (artikel 28 AVG):',
      ],
      items: [
        'Onderwerp en duur: het hosten en verwerken van de gegevens van uw studies over hun deelnemers — hun identificatiecodes, interacties en antwoorden, en daarnaast geïmporteerde gegevens, de instellingen van de studies en de resultaten van uw algoritmen — zolang u het platform gebruikt.',
        'Instructies: de beheerder verwerkt studiegegevens alleen om de functies van het platform te leveren zoals u ze instelt en gebruikt, wat uw gedocumenteerde instructies zijn, en verder alleen wanneer de wet dat vereist; hij informeert u dan, tenzij de wet dat verbiedt. Hij meldt u elke instructie die volgens hem in strijd is met het gegevensbeschermingsrecht.',
        'Vertrouwelijkheid: iedereen die namens de beheerder toegang heeft tot studiegegevens, is tot geheimhouding verplicht.',
        'Beveiliging: de beheerder neemt passende technische en organisatorische maatregelen, zoals versleutelde verbindingen, gehashte wachtwoorden, toegang tot een studie die beperkt is tot de eigenaar ervan, gepseudonimiseerde gedeelde datasets, geïsoleerde uitvoering van onderzoekerscode, logboeken die persoonsgegevens vermijden en back-ups die beperkt in de tijd worden bewaard.',
        'Andere verwerkers: u geeft de beheerder een algemene toestemming om andere verwerkers in te schakelen, bijvoorbeeld voor hosting, het versturen van e-mails of de opslag van back-ups. De beheerder legt hun gelijkwaardige verplichtingen op, blijft voor hen verantwoordelijk en informeert u over voorgenomen wijzigingen, zodat u bezwaar kunt maken.',
        'Bijstand: de beheerder helpt u, voor zover de aard van de verwerking dat toelaat, om verzoeken van deelnemers te beantwoorden, de gegevens te beveiligen, inbreuken in verband met persoonsgegevens af te handelen — hij informeert u zonder onredelijke vertraging nadat hij kennis heeft gekregen van een inbreuk die uw studies treft — en gegevensbeschermingseffectbeoordelingen en voorafgaande raadplegingen uit te voeren.',
        'Verwijdering: wanneer u een studie of uw account verwijdert, worden de gegevens ervan onmiddellijk van het platform verwijderd en uit de back-ups wanneer die verlopen. Wanneer de dienst eindigt, verwijdert de beheerder de resterende studiegegevens, tenzij de wet bewaring vereist; exporteer vooraf wat u nodig hebt.',
        'Informatie en audits: de beheerder stelt de informatie ter beschikking die nodig is om aan te tonen dat hij deze verplichtingen nakomt, en maakt redelijke audits mogelijk en draagt eraan bij, op uw kosten en met een redelijke aankondiging.',
      ],
    },
    {
      heading: '7. Deelnemers',
      items: [
        'Deelname aan een studie is vrijwillig. Elke studie wordt uitgevoerd door een onderzoeksteam: lees de informatie die het toont voordat u instemt met deelname.',
        'U kunt op elk moment stoppen. Om uw gegevens uit een studie terug te trekken, neemt u contact op met het onderzoeksteam, of verwijdert u uw account en kiest u ervoor uw studiegegevens terug te trekken.',
        'Het platform betaalt geen deelnemers. Een eventuele vergoeding of beloning is een zaak tussen u en het onderzoeksteam of het wervingsplatform waarlangs u bent gekomen.',
        'Neem zelf deel en antwoord eerlijk; neem niet deel in de plaats van iemand anders.',
      ],
    },
    {
      heading: '8. Aanvaardbaar gebruik',
      paragraphs: [
        'Het is niet toegestaan:',
      ],
      items: [
        'het platform te gebruiken voor illegale doeleinden, of inhoud te uploaden, te tonen of ernaar te linken die illegaal, haatdragend, gewelddadig, seksueel expliciet of schadelijk voor minderjarigen is;',
        'inhoud te uploaden of te importeren die u niet mag gebruiken;',
        'malware uit te voeren, te proberen te ontsnappen uit de afgeschermde omgevingen die onderzoekerscode uitvoeren of die te overbelasten, het platform af te tasten, aan te vallen of te verstoren, of toegang te zoeken tot accounts en gegevens die niet van u zijn;',
        'gegevens van het platform op geautomatiseerde wijze te verzamelen (scraping, crawling) buiten de exports die u worden aangeboden;',
        'te proberen deelnemers in gepseudonimiseerde of gedeelde datasets te identificeren, of zulke gegevens daartoe met andere gegevens te combineren;',
        'deelnemers te misleiden verder dan uw ethische goedkeuring toestaat, of gegevens te verzamelen die uw studie-informatie niet aankondigt;',
        'uitnodigingen of andere functies van het platform te gebruiken om ongevraagde berichten te versturen.',
      ],
      after: [
        'De beheerder kan inhoud verwijderen en accounts schorsen die deze regels overtreden (artikel 11).',
      ],
    },
    {
      heading: '9. Inhoud en licenties',
      items: [
        'Video’s, teksten, code en gegevens die u aanlevert, blijven van u of van uw licentiegevers. U verleent de beheerder een kosteloze, niet-exclusieve licentie om ze op het platform op te slaan, te kopiëren, om te zetten en te tonen, alleen voor zover dat nodig is om het platform te laten werken en zolang ze erop staan.',
        'Wanneer u een algoritme publiceert of de dataset van een studie deelt, mogen de andere onderzoekers van dit platform die bekijken, kopiëren en gebruiken voor onderzoek. Gedeelde datasets worden door het platform gepseudonimiseerd; wie ze gebruikt, respecteert deze voorwaarden, vermeldt waar passend de bron en probeert nooit iemand te identificeren.',
        'Video’s van andere websites, zoals YouTube, worden getoond onder de eigen voorwaarden van die websites.',
      ],
    },
    {
      heading: '10. Beschikbaarheid en aansprakelijkheid',
      paragraphs: [
        'Het platform wordt aangeboden „zoals het is” en „zoals beschikbaar”. De beheerder beheert het zorgvuldig, maar belooft niet dat het altijd beschikbaar, foutloos of geschikt voor een bepaalde studie is, en kan het wijzigen, onderbreken of beëindigen — waar mogelijk met een redelijke aankondiging. Bewaar zelf kopieën van de gegevens die u nodig hebt en exporteer uw studies regelmatig.',
        'Voor zover de wet het toelaat, is de beheerder niet aansprakelijk voor indirecte schade of gevolgschade, voor verlies van gegevens, winst of onderzoeksresultaten, noch voor schade veroorzaakt door onderzoekers, deelnemers, hun inhoud of code, of door andere diensten.',
        'Niets in deze voorwaarden sluit aansprakelijkheid uit of beperkt die voor opzet of grove nalatigheid, voor overlijden of lichamelijk letsel, of enige andere aansprakelijkheid die volgens het toepasselijke recht niet mag worden uitgesloten of beperkt, met name op grond van dwingend consumentenrecht. Als u het platform als consument gebruikt, behoudt u alle rechten die dat recht u geeft.',
      ],
    },
    {
      heading: '11. Schorsing en beëindiging',
      items: [
        'U kunt op elk moment stoppen met het platform en uw account verwijderen.',
        'De beheerder kan een account schorsen of sluiten, inhoud verwijderen, een studie archiveren of een video verwijderen wanneer deze voorwaarden of de wet worden overtreden, om deelnemers of het platform te beschermen, of op verzoek van een autoriteit. Waar mogelijk en toegestaan, vertelt hij de betrokkene waarom.',
        'De beheerder kan de dienst beëindigen. Hij kondigt dat redelijk vooraf aan, zodat onderzoekers hun gegevens kunnen exporteren.',
      ],
    },
    {
      heading: '12. Wijziging van deze voorwaarden',
      paragraphs: [
        'De beheerder kan deze voorwaarden wijzigen, bijvoorbeeld wanneer het platform of de wet verandert. De geldende versie staat bovenaan deze pagina. Wanneer een nieuwe versie van kracht wordt, wordt u gevraagd die te aanvaarden de volgende keer dat u het platform gebruikt; tot dan kunt u uw gegevens nog steeds inzien, downloaden of verwijderen. Als u de nieuwe versie niet aanvaardt, stop dan met het platform en verwijder uw account.',
      ],
    },
  ],
  law: {
    heading: '13. Toepasselijk recht en geschillen',
    applicableLaw: 'Toepasselijk recht',
    courts: 'Bevoegde rechtbanken',
    defaultLaw: 'Op deze voorwaarden is het recht van toepassing van het land waar de beheerder gevestigd is.',
    defaultCourts: 'Geschillen worden voorgelegd aan de rechtbanken die volgens de toepasselijke regels bevoegd zijn.',
    consumers: 'Als u consument bent, ontneemt deze keuze u niet de bescherming van de dwingende bepalingen van het land waar u uw gewone verblijfplaats hebt, en kunt u ook een procedure aanspannen bij de rechtbanken van dat land.',
    severability: 'Als een bepaling van deze voorwaarden ongeldig wordt verklaard, blijven de andere bepalingen van kracht.',
  },
  contact: {
    heading: '14. Contact',
    text: 'Voor vragen over deze voorwaarden schrijft u de beheerder op het adres hierboven.',
  },
}
