import type { TermsText } from './en.ts'

/** Les conditions d’utilisation (`/terms`), en français (vouvoiement). Voir `en.ts`. */
export const fr: TermsText = {
  title: 'Conditions d’utilisation',
  version: 'Version du {version}',
  lead: 'Ces conditions fixent les règles d’utilisation de cette plateforme de recherche : ce qu’elle offre, ce dont les chercheurs et les participants sont responsables, et ce que l’exploitant promet et ne promet pas. Veuillez les lire attentivement.',
  languageLabel: 'Langue',
  operator: {
    heading: 'Qui exploite cette plateforme',
    intro: 'Cette installation de la plateforme est exploitée par (« l’exploitant ») :',
    contact: 'Contact',
    missing: 'L’exploitant de cette installation n’a pas encore publié son nom ni son adresse de contact.',
  },
  privacyNote: 'Le traitement des données personnelles est expliqué dans la [politique de confidentialité].',
  google: {
    heading: 'Services de Google utilisés par cette plateforme',
    recaptcha: 'L’inscription et la réinitialisation du mot de passe sont protégées contre les abus automatisés par Google reCAPTCHA ; les {privacy} et les {terms} de Google s’y appliquent.',
    analytics: 'Uniquement avec votre consentement, l’exploitant mesure l’audience des pages publiques et des pages des chercheurs de la plateforme avec Google Analytics. Vous pouvez retirer votre consentement à tout moment avec « Cookie settings » en bas de ces pages. Les pages des études et les participants aux études ne sont jamais mesurés.',
    privacy: 'Règles de confidentialité',
    terms: 'Conditions d’utilisation',
  },
  sections: [
    {
      heading: '1. À propos de ces conditions',
      paragraphs: [
        'Ces conditions d’utilisation s’appliquent à toute personne qui utilise cette installation de la plateforme : les chercheurs qui mènent des études, les participants qui y prennent part et les visiteurs. En créant un compte, vous les acceptez. Une étude peut ajouter ses propres informations et conditions, que l’équipe de recherche présente avant votre participation.',
      ],
    },
    {
      heading: '2. Le service',
      paragraphs: [
        'La plateforme permet aux chercheurs de concevoir et de mener des études en ligne sur les recommandations de vidéos : ils choisissent des vidéos, configurent des algorithmes de recommandation (y compris leur propre code), recrutent ou invitent des participants et recueillent leurs interactions et leurs réponses. Les participants regardent des vidéos et donnent leur avis dans les études qu’ils rejoignent. La plateforme propose aussi des chaînes, des commentaires et, si l’exploitant l’a activée, la mise en ligne de vidéos.',
      ],
    },
    {
      heading: '3. Qui peut utiliser la plateforme',
      items: [
        'Vous devez avoir au moins 16 ans, ou davantage si la loi de votre pays l’exige pour accepter vous-même ces conditions.',
        'Les comptes chercheur sont destinés aux personnes qui mènent des recherches. L’exploitant peut restreindre l’inscription des chercheurs, par exemple au moyen d’un code d’accès, et peut vous demander qui vous êtes.',
        'Vous ne pouvez plus utiliser la plateforme si l’exploitant a suspendu ou fermé votre compte, sauf accord de sa part.',
      ],
    },
    {
      heading: '4. Votre compte',
      items: [
        'Indiquez une adresse e-mail dont vous avez le contrôle et gardez votre mot de passe secret. Vous êtes responsable de ce qui est fait avec votre compte.',
        'Un compte appartient à une seule personne : ne le partagez pas et ne créez pas de compte au nom de quelqu’un d’autre.',
        'Prévenez l’exploitant sans délai si vous pensez que quelqu’un d’autre a utilisé votre compte.',
        'Vous pouvez à tout moment télécharger vos données et supprimer votre compte dans les paramètres de votre compte.',
      ],
    },
    {
      heading: '5. Chercheurs : vos études relèvent de votre responsabilité',
      paragraphs: [
        'Lorsque vous menez une étude, vous décidez pourquoi et comment les données personnelles de ses participants sont traitées. Vous êtes donc, seul ou avec votre institution, le responsable du traitement de ces données au sens du droit de la protection des données (par exemple le règlement général sur la protection des données de l’UE, « RGPD »). L’exploitant fournit la plateforme et ne traite les données de vos études que pour votre compte, selon les conditions de traitement des données de la section 6.',
        'En tant que chercheur, vous êtes seul responsable :',
      ],
      items: [
        'de disposer d’une base légale pour le traitement et de toute approbation éthique nécessaire à votre étude avant de recueillir des données ;',
        'de l’information de vos participants et de l’obtention de leur consentement : les informations sur l’étude que vous présentez doivent indiquer qui vous êtes, pourquoi vous recueillez des données, lesquelles, combien de temps vous les conservez, qui les reçoit et comment se retirer ;',
        'du recrutement de vos participants et, si vous les rémunérez ou les récompensez, du paiement : la plateforme ne paie personne et ne traite aucun paiement ;',
        'de ne recueillir que les données nécessaires, de ne les conserver que le temps nécessaire puis de les supprimer, y compris les exports et copies que vous avez faits ;',
        'de répondre aux demandes de vos participants concernant leurs données d’étude (accès, rectification, effacement, opposition), avec les outils de la plateforme ou avec l’aide de l’exploitant ;',
        'de la licéité de ce que vous mettez sur la plateforme (listes de vidéos, vidéos mises en ligne, textes, jeux de données importés) et du code que vous y exécutez, y compris au regard des droits des tiers ;',
        'de votre utilisation des autres services que vous connectez, comme une plateforme de recrutement, le service de modèles de langage que vous payez avec votre propre clé ou les sites dont vous montrez les vidéos ;',
        'de ce que vous faites des données que vous téléchargez ou copiez à partir de jeux de données partagés par d’autres chercheurs.',
      ],
      after: [
        'Vous garantissez l’exploitant contre les réclamations de tiers, y compris de participants et d’autorités, qui découlent de vos études, de vos contenus ou de votre code, sauf si la réclamation est causée par un manquement de l’exploitant lui-même à ces conditions ou à la loi.',
      ],
    },
    {
      heading: '6. Conditions de traitement des données',
      paragraphs: [
        'Pour les données personnelles de vos études, ces conditions constituent le contrat en vertu duquel l’exploitant traite ces données pour votre compte (article 28 du RGPD) :',
      ],
      items: [
        'Objet et durée : l’hébergement et le traitement des données de vos études concernant leurs participants (leurs identifiants, leurs interactions et leurs réponses, ainsi que les données importées, les paramètres des études et les résultats de vos algorithmes) aussi longtemps que vous utilisez la plateforme.',
        'Instructions : l’exploitant ne traite les données d’étude que pour fournir les fonctions de la plateforme telles que vous les configurez et les utilisez, qui constituent vos instructions documentées, et sinon uniquement lorsque la loi l’exige ; il vous en informe alors, sauf si la loi l’interdit. Il vous signale toute instruction qui, selon lui, enfreint le droit de la protection des données.',
        'Confidentialité : toute personne pouvant accéder aux données d’étude pour le compte de l’exploitant est tenue à la confidentialité.',
        'Sécurité : l’exploitant prend des mesures techniques et organisationnelles appropriées, telles que des connexions chiffrées, des mots de passe hachés, un accès à chaque étude réservé à son propriétaire, des jeux de données partagés pseudonymisés, l’exécution isolée du code des chercheurs, des journaux qui évitent les données personnelles et des sauvegardes conservées pour une durée limitée.',
        'Autres sous-traitants : vous autorisez de manière générale l’exploitant à recourir à d’autres sous-traitants, par exemple pour l’hébergement, l’envoi d’e-mails ou le stockage des sauvegardes. L’exploitant leur impose des obligations équivalentes, reste responsable à leur égard et vous informe des changements envisagés afin que vous puissiez vous y opposer.',
        'Assistance : l’exploitant vous aide, dans la mesure où la nature du traitement le permet, à répondre aux demandes des participants, à assurer la sécurité des données, à gérer les violations de données personnelles (il vous informe dans les meilleurs délais après avoir pris connaissance d’une violation touchant vos études) et à réaliser des analyses d’impact et à mener les consultations préalables.',
        'Suppression : lorsque vous supprimez une étude ou votre compte, ses données sont supprimées immédiatement de la plateforme et des sauvegardes à leur expiration. À la fin du service, l’exploitant supprime les données d’étude restantes, sauf si la loi impose de les conserver ; exportez auparavant ce dont vous avez besoin.',
        'Information et audits : l’exploitant met à disposition les informations nécessaires pour démontrer le respect de ces obligations et permet des audits raisonnables et y contribue, à vos frais et moyennant un préavis raisonnable.',
      ],
    },
    {
      heading: '7. Participants',
      items: [
        'La participation à une étude est volontaire. Chaque étude est menée par une équipe de recherche : lisez les informations qu’elle présente avant d’accepter d’y participer.',
        'Vous pouvez arrêter à tout moment. Pour retirer vos données d’une étude, contactez son équipe de recherche, ou supprimez votre compte en choisissant de retirer vos données d’étude.',
        'La plateforme ne rémunère pas les participants. Toute rémunération ou récompense relève de vous et de l’équipe de recherche ou de la plateforme de recrutement par laquelle vous êtes arrivé(e).',
        'Participez vous-même et répondez sincèrement ; ne participez pas à la place de quelqu’un d’autre.',
      ],
    },
    {
      heading: '8. Utilisation acceptable',
      paragraphs: [
        'Vous ne devez pas :',
      ],
      items: [
        'utiliser la plateforme à des fins illégales, ni mettre en ligne, afficher ou lier des contenus illégaux, haineux, violents, sexuellement explicites ou nuisibles aux mineurs ;',
        'mettre en ligne ou importer des contenus que vous n’avez pas le droit d’utiliser ;',
        'exécuter des logiciels malveillants, tenter de sortir des environnements isolés qui exécutent le code des chercheurs ou de les surcharger, sonder, attaquer ou perturber la plateforme, ni accéder à des comptes et à des données qui ne sont pas les vôtres ;',
        'collecter des données de la plateforme par des moyens automatisés (moissonnage, robots) au-delà des exports qui vous sont proposés ;',
        'tenter d’identifier des participants dans des jeux de données pseudonymisés ou partagés, ni combiner ces données avec d’autres à cette fin ;',
        'tromper les participants au-delà de ce que permet votre approbation éthique, ni recueillir des données que les informations de votre étude n’annoncent pas ;',
        'utiliser les invitations ou d’autres fonctions de la plateforme pour envoyer des messages non sollicités.',
      ],
      after: [
        'L’exploitant peut retirer des contenus et suspendre les comptes qui enfreignent ces règles (section 11).',
      ],
    },
    {
      heading: '9. Contenus et licences',
      items: [
        'Les vidéos, textes, codes et données que vous fournissez restent les vôtres ou ceux de vos concédants. Vous accordez à l’exploitant une licence gratuite et non exclusive pour les stocker, les copier, les convertir et les afficher sur la plateforme, uniquement dans la mesure nécessaire à son fonctionnement et aussi longtemps qu’ils y figurent.',
        'Lorsque vous publiez un algorithme ou partagez le jeu de données d’une étude, les autres chercheurs de cette plateforme peuvent le consulter, le copier et l’utiliser à des fins de recherche. Les jeux de données partagés sont pseudonymisés par la plateforme ; quiconque les utilise respecte ces conditions, cite la source le cas échéant et ne tente jamais d’identifier qui que ce soit.',
        'Les vidéos provenant d’autres sites, comme YouTube, sont affichées selon les conditions propres à ces sites.',
      ],
    },
    {
      heading: '10. Disponibilité et responsabilité',
      paragraphs: [
        'La plateforme est fournie « en l’état » et « selon disponibilité ». L’exploitant la fait fonctionner avec soin, mais ne promet pas qu’elle soit toujours disponible, exempte d’erreurs ou adaptée à une étude particulière, et peut la modifier, l’interrompre ou y mettre fin, avec un préavis raisonnable lorsque c’est possible. Conservez vos propres copies des données dont vous avez besoin et exportez régulièrement vos études.',
        'Dans la mesure permise par la loi, l’exploitant n’est pas responsable des dommages indirects ou consécutifs, de la perte de données, de bénéfices ou de résultats de recherche, ni des dommages causés par des chercheurs, des participants, leurs contenus ou leur code, ou par d’autres services.',
        'Rien dans ces conditions n’exclut ni ne limite la responsabilité pour faute intentionnelle ou faute lourde, pour décès ou dommage corporel, ni toute autre responsabilité que la loi applicable ne permet pas d’exclure ou de limiter, notamment en vertu du droit impératif de la protection des consommateurs. Si vous utilisez la plateforme en tant que consommateur, vous conservez tous les droits que ce droit vous accorde.',
      ],
    },
    {
      heading: '11. Suspension et résiliation',
      items: [
        'Vous pouvez à tout moment cesser d’utiliser la plateforme et supprimer votre compte.',
        'L’exploitant peut suspendre ou fermer un compte, retirer des contenus, archiver une étude ou retirer une vidéo en cas de violation de ces conditions ou de la loi, pour protéger les participants ou la plateforme, ou à la demande d’une autorité. Lorsque c’est possible et licite, il en indique la raison à la personne concernée.',
        'L’exploitant peut mettre fin au service. Il donne un préavis raisonnable afin que les chercheurs puissent exporter leurs données.',
      ],
    },
    {
      heading: '12. Modification de ces conditions',
      paragraphs: [
        'L’exploitant peut modifier ces conditions, par exemple lorsque la plateforme ou la loi évolue. La version en vigueur est indiquée en haut de cette page. Lorsqu’une nouvelle version entre en vigueur, il vous est demandé de l’accepter lors de votre prochaine utilisation de la plateforme ; en attendant, vous pouvez toujours consulter, télécharger ou supprimer vos données. Si vous n’acceptez pas la nouvelle version, cessez d’utiliser la plateforme et supprimez votre compte.',
      ],
    },
  ],
  law: {
    heading: '13. Droit applicable et litiges',
    applicableLaw: 'Droit applicable',
    courts: 'Tribunaux compétents',
    defaultLaw: 'Ces conditions sont régies par le droit du pays où l’exploitant est établi.',
    defaultCourts: 'Les litiges sont portés devant les tribunaux compétents selon les règles applicables.',
    consumers: 'Si vous êtes un consommateur, ce choix ne vous prive pas de la protection des dispositions impératives du pays où vous avez votre résidence habituelle, et vous pouvez aussi saisir les tribunaux de ce pays.',
    severability: 'Si une disposition de ces conditions est déclarée invalide, les autres dispositions restent en vigueur.',
  },
  contact: {
    heading: '14. Contact',
    text: 'Pour toute question sur ces conditions, écrivez à l’exploitant à l’adresse indiquée ci-dessus.',
  },
}
