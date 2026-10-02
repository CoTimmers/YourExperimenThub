import type { PrivacyNoticeText } from './en.ts'

/** De privacyverklaring (`/privacy`), in het Nederlands (u-vorm). */
export const nl: PrivacyNoticeText = {
  title: 'Privacyverklaring',
  lead: 'Deze pagina legt uit welke persoonsgegevens dit onderzoeksplatform bewaart, waarom, hoe lang, wie ze kan zien en hoe u uw rechten kunt uitoefenen.',
  languageLabel: 'Taal',
  operator: {
    heading: 'Wie is verantwoordelijk',
    intro: 'Deze installatie van het platform wordt beheerd door:',
    contact: 'Contact over persoonsgegevens',
    missing: 'De beheerder van deze installatie heeft zijn naam en contactadres nog niet bekendgemaakt.',
    policy: 'Het volledige privacybeleid van de beheerder lezen',
    studies: 'Elk onderzoek wordt uitgevoerd door een onderzoeksteam, dat bepaalt waarvoor het onderzoek dient en hoe de gegevens worden gebruikt. De informatie die u te zien krijgt voordat u aan een onderzoek deelneemt, vermeldt wie dat team is en hoe u het kunt bereiken. Met vragen over uw onderzoeksgegevens kunt u terecht bij dat team of bij de beheerder.',
  },
  sections: [
    {
      heading: 'Wat het platform bewaart',
      items: [
        'Uw account: uw e-mailadres, uw wachtwoord (alleen als veilige, onomkeerbare hash), uw type account en, voor onderzoekers, de kanaalnaam en beschrijving die ze kozen. Deelnemersaccounts krijgen een gegenereerde naam, zodat geen enkele onderzoeks-ID een openbare naam wordt.',
        'Uw keuzes: of onderzoeksteams u opnieuw mogen contacteren voor toekomstige onderzoeken, dat u deze verklaring hebt gelezen, welke versie van de gebruiksvoorwaarden u hebt aanvaard, en wanneer u die keuzes maakte.',
        'Aanmeldsessies: wanneer elke aanmelding is gestart en wanneer ze verloopt (hoogstens 30 dagen). De sessiesleutel zelf wordt alleen als hash bewaard.',
        'Links per e-mail: of en wanneer u uw e-mailadres hebt bevestigd en, voor elke link die het platform u stuurt om uw adres te bevestigen of een nieuw wachtwoord te kiezen, wanneer die werd verzonden, wanneer die verloopt (hoogstens 48 uur) en of die werd gebruikt. De link zelf wordt alleen als hash bewaard.',
        'Uw deelname aan onderzoeken: voor elk onderzoek waaraan u deelneemt, een onderzoeksspecifieke deelnemers-ID die het platform toekent, de rekruterings-ID die u invoert (bijvoorbeeld uw Prolific-ID), de onderzoeksgroep waarin u terechtkwam, wanneer u deelnam en akkoord ging met de onderzoeksinformatie, wat u in het onderzoek deed (getoonde en bekeken video’s, kijktijd, beoordelingen, keuzes, geschreven feedback) en uw antwoorden op de slotvragen.',
        'Uw activiteit buiten onderzoeken: reacties, likes, abonnementen, kijkgeschiedenis en, als u video’s uploadt, die video’s en hun gegevens. Onderzoeken die een van uw video’s gebruiken, tonen de titel, beschrijving, tags, miniatuur en uw kanaalnaam alleen zolang de video openbaar of niet-vermeld is: wordt hij privé gemaakt of verwijderd, dan verdwijnen ze uit alle onderzoeken.',
        'Uitnodigingen: als een onderzoeksteam u per e-mail uitnodigt, uw e-mailadres en of de uitnodiging werd verzonden en aanvaard.',
      ],
    },
    {
      heading: 'Wie uw onderzoeksgegevens kan zien',
      paragraphs: [
        'Het onderzoeksteam dat een onderzoek uitvoert, kan de gegevens van dat onderzoek bekijken en downloaden, inclusief uw deelnemers-ID en de rekruterings-ID die u invoerde. Het ziet uw e-mailadres nooit, tenzij het u zelf per e-mail heeft uitgenodigd.',
        'Als het team zijn dataset deelt met andere onderzoekers op dit platform, krijgen die een gepseudonimiseerde kopie: deelnemers-ID’s worden door codes vervangen, en rekruterings-ID’s, profielen, geschreven teksten en tijdstippen van deelname en toestemming worden verwijderd. Deze kopieën zijn niet aan uw account gekoppeld: kopieën die andere onderzoekers al hebben gemaakt, blijven bestaan wanneer u uw account verwijdert, wat u ook kiest voor uw onderzoeksgegevens.',
        'Onderzoekers die dit platform gebruiken, kunnen gegevens kopiëren die ze mogen downloaden; wat ze met zulke kopieën doen, is hun verantwoordelijkheid.',
      ],
    },
    {
      heading: 'Wat het platform niet doet',
      items: [
        'Geen reclame, geen profilering voor marketing en geen verkoop van gegevens.',
        '{trackers}',
      ],
    },
    {
      heading: 'Cookies en browseropslag',
      paragraphs: [
        'Het platform gebruikt één enkele cookie: de aanmeldcookie (‘yeh_refresh’). Die is strikt noodzakelijk om u aangemeld te houden, kan niet door scripts worden gelezen, is hoogstens 30 dagen geldig en wordt verwijderd wanneer u zich afmeldt.',
        'De webapp bewaart ook onderzoeksantwoorden die de server nog niet bereikten en enkele instellingen in de opslag van uw browser, zodat er niets verloren gaat als de verbinding wegvalt. Ze worden verwijderd wanneer u zich afmeldt.',
        '{googleCookies}',
      ],
    },
    {
      heading: 'Andere diensten',
      items: [
        'Onderzoeken kunnen video’s, en hun voorbeeldafbeeldingen, tonen van YouTube of van andere websites die het onderzoeksteam kiest. Wanneer ze worden getoond, ontvangt die website uw IP-adres en technische informatie van uw browser. YouTube-video’s worden ingesloten in de privacyvriendelijke modus.',
        'Als de beheerder het verzenden van e-mails heeft ingesteld, worden de e-mails van het platform — uitnodigingen, links om uw e-mailadres te bevestigen en om uw wachtwoord opnieuw in te stellen — via zijn e-maildienst verzonden, die uw e-mailadres ontvangt.',
        'Aan het einde van een onderzoek kan het onderzoeksteam u terugsturen naar de website waar u vandaan kwam (bijvoorbeeld een wervingsplatform zoals Prolific), zodat die uw deelname kan registreren. Het adres dat het team koos, kan uw identificatiecode op die website of in het onderzoek bevatten.',
        '{recaptcha}',
        '{analytics}',
      ],
    },
    {
      heading: 'Logboeken en beveiliging',
      paragraphs: [
        'Voor de beveiliging en om misbruik te voorkomen, registreert de webserver elk verzoek: het tijdstip, uw IP-adres, de methode, het adres van de opgevraagde pagina of het opgevraagde bestand — zonder de queryparameters, zodat zoektermen en toegangssleutels niet worden vastgelegd — en het resultaat. De identificatie van uw browser (user agent) en de pagina waar u vandaan komt, worden niet vastgelegd. De logboeken van de applicatie zelf bevatten geen IP-adressen, e-mailadressen, wachtwoorden of toegangssleutels; accounts en onderzoeken worden er alleen met willekeurige identificatiecodes in vermeld.',
        'Om weergaven van een video maar één keer te tellen, bewaart het platform hoogstens 24 uur een code die is afgeleid van uw account of, zonder account, een onomkeerbare code die is afgeleid van uw IP-adres en browser.',
      ],
    },
    {
      heading: 'Hoe lang gegevens bewaard blijven',
      items: [
        'Accountgegevens: tot u uw account verwijdert.',
        'Onderzoeksgegevens: zolang het onderzoeksteam zijn onderzoek bewaart. Wanneer u uw account verwijdert, kiest u of uw onderzoeksgegevens worden verwijderd of zonder koppeling met uw account bewaard; gepseudonimiseerde kopieën die andere onderzoekers al van een gedeelde dataset hebben gemaakt, zijn niet aan uw account gekoppeld en blijven bestaan.',
        'Aanmeldsessies: hoogstens 30 dagen. Links per e-mail: verwijderd hoogstens een dag nadat ze verlopen. Codes voor het tellen van weergaven: hoogstens 24 uur.',
        'Back-ups: kopieën van de database en van geüploade video’s, die alleen worden bewaard om het platform na een storing te herstellen, hoogstens {backupDays} dagen. Gegevens die u verwijdert, bijvoorbeeld door uw account te verwijderen, verdwijnen eruit wanneer ze verlopen.',
        'Serverlogboeken: hoogstens {logDays} dagen, daarna automatisch verwijderd.',
      ],
    },
  ],
  google: {
    noTrackers: 'Geen analyse- of trackingtools, en geen cookies van derden die het platform plaatst.',
    otherTrackers: 'Geen analyse- of trackingtools buiten de diensten van Google die onder ‘Andere diensten’ worden beschreven, en die alleen werken waar en zoals daar beschreven.',
    recaptcha: 'Bescherming tegen geautomatiseerd misbruik: de registratiepagina en de pagina ‘Wachtwoord vergeten?’ gebruiken Google reCAPTCHA, een dienst van Google Ireland Limited. Zolang een van deze pagina’s open is, verzamelt reCAPTCHA informatie over uw apparaat en over hoe u de pagina gebruikt — bijvoorbeeld uw IP-adres, gegevens over uw browser en apparaat en muis- en toetsenbordactiviteit — en stuurt die naar Google, dat beoordeelt of u een mens bent. Het platform gebruikt het resultaat alleen om deze twee formulieren te beschermen (zijn gerechtvaardigd belang om misbruik te voorkomen); reCAPTCHA werkt nooit op andere pagina’s of in onderzoeken. Google kan deze gegevens ook in de Verenigde Staten verwerken; het [Privacybeleid] van Google is van toepassing.',
    analytics: 'Bezoekersmeting, alleen met uw toestemming: als u die in de banner aanvaardt, gebruiken de openbare pagina’s en de onderzoekerspagina’s van het platform Google Analytics, een dienst van Google Ireland Limited, om bezoeken te tellen en te zien welke pagina’s worden gebruikt. Google Analytics ontvangt dan het adres van elke pagina (zonder zoektermen), gegevens over uw browser en apparaat en uw IP-adres, dat het niet bewaart, en plaatst zijn cookies. Advertentiefuncties en Google-signalen staan uit. Het werkt nooit op de pagina’s van een onderzoek, op de pagina’s van een uitnodiging, van het aanmelden of van een gemailde link, en ook niet terwijl een deelnemersaccount is aangemeld: onderzoeksgegevens worden nooit naar Google gestuurd. Google bewaart de meetgegevens gedurende de termijn die de beheerder heeft ingesteld (ten hoogste 14 maanden) en kan ze in de Verenigde Staten verwerken; het [Privacybeleid] van Google is van toepassing. U kunt uw toestemming op elk moment intrekken via ‘Cookie settings’ onderaan deze pagina’s; de cookies worden dan verwijderd.',
    recaptchaCookies: 'Op de pagina’s voor registratie en wachtwoordherstel kan Google reCAPTCHA de eigen cookies van Google gebruiken voor zijn beveiligingscontrole.',
    analyticsCookies: 'Als u de bezoekersmeting aanvaardt, plaatst Google Analytics zijn eigen cookies (‘_ga’ en ‘_ga_…’, ten hoogste 13 maanden bewaard); als u weigert, wordt er geen geplaatst, en het intrekken van uw toestemming verwijdert ze.',
  },
  backupRetentionUnknown: 'Back-ups: kopieën van de database en van geüploade video’s, die alleen worden bewaard om het platform na een storing te herstellen, volgens de bewaarregels van de beheerder. Gegevens die u verwijdert, verdwijnen eruit wanneer ze verlopen.',
  logRetentionUnknown: 'Serverlogboeken: na een beperkte tijd automatisch verwijderd, volgens de bewaarregels van de beheerder.',
  rights: {
    heading: 'Uw rechten',
    intro: 'Afhankelijk van het recht dat op de beheerder van toepassing is (bijvoorbeeld de Algemene Verordening Gegevensbescherming van de EU), kunt u:',
    items: [
      'een kopie van uw gegevens krijgen: ‘Mijn gegevens downloaden’ in uw accountinstellingen geeft u alles wat het platform over uw account bewaart, in een machineleesbaar bestand;',
      'uw gegevens verbeteren, of de beheerder vragen ze te verbeteren;',
      'uw account verwijderen: in uw accountinstellingen, waarbij u kiest of uw onderzoeksantwoorden worden verwijderd of zonder koppeling met uw account bewaard;',
      'een toestemming op elk moment intrekken: uw contactvoorkeur in uw accountinstellingen; uw deelname aan een onderzoek door uw account te verwijderen of door contact op te nemen met het onderzoeksteam;',
      'bezwaar maken tegen de verwerking of de beperking ervan vragen, door contact op te nemen met de beheerder;',
      'een klacht indienen bij een toezichthoudende autoriteit voor gegevensbescherming.',
    ],
    settingsLink: 'Uw accountinstellingen openen',
    signInHint: 'Meld u aan om uw accountinstellingen te openen.',
    contactOperator: 'Voor elk ander verzoek kunt u contact opnemen met de beheerder via het adres hierboven.',
  },
}
