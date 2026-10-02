import type { PrivacyNoticeText } from './en.ts'

/** La politique de confidentialité (`/privacy`), en français (vouvoiement). */
export const fr: PrivacyNoticeText = {
  title: 'Politique de confidentialité',
  lead: 'Cette page explique quelles données personnelles cette plateforme de recherche conserve, pourquoi, pendant combien de temps, qui peut les voir et comment exercer vos droits.',
  languageLabel: 'Langue',
  operator: {
    heading: 'Responsable',
    intro: 'Cette installation de la plateforme est exploitée par :',
    contact: 'Contact pour les questions relatives aux données personnelles',
    missing: 'L’exploitant de cette installation n’a pas encore publié son nom ni son adresse de contact.',
    policy: 'Lire la politique de confidentialité complète de l’exploitant',
    studies: 'Chaque étude est menée par une équipe de recherche, qui décide de sa finalité et de l’usage de ses données. Les informations présentées avant votre participation à une étude indiquent qui est cette équipe et comment la joindre. Pour toute question sur vos données d’étude, vous pouvez contacter cette équipe ou l’exploitant.',
  },
  sections: [
    {
      heading: 'Ce que la plateforme conserve',
      items: [
        'Votre compte : votre adresse e-mail, votre mot de passe (uniquement sous forme d’empreinte sécurisée et irréversible), votre type de compte et, pour les chercheurs, le nom et la description de chaîne qu’ils ont choisis. Les comptes participants reçoivent un nom généré, de sorte qu’aucun identifiant d’étude ne devient un nom public.',
        'Vos choix : si les équipes de recherche peuvent vous recontacter pour de futures études, le fait que vous avez lu cette politique, la version des conditions d’utilisation que vous avez acceptée, et la date de ces choix.',
        'Les sessions de connexion : quand chaque connexion a été ouverte et quand elle expire (au plus 30 jours). La clé de session elle-même n’est conservée que sous forme d’empreinte.',
        'Les liens envoyés par e-mail : si et quand vous avez confirmé votre adresse e-mail et, pour chaque lien que la plateforme vous envoie pour confirmer votre adresse ou choisir un nouveau mot de passe, quand il a été envoyé, quand il expire (au plus 48 heures) et s’il a été utilisé. Le lien lui-même n’est conservé que sous forme d’empreinte.',
        'Votre participation aux études : pour chaque étude que vous rejoignez, un identifiant de participant propre à l’étude attribué par la plateforme, l’identifiant de recrutement que vous saisissez (par exemple votre identifiant Prolific), le groupe d’étude auquel vous avez été affecté(e), le moment où vous avez rejoint l’étude et accepté ses informations, ce que vous avez fait dans l’étude (vidéos affichées et regardées, durée de visionnage, notes, choix, commentaires écrits) et vos réponses aux dernières questions.',
        'Votre activité en dehors des études : commentaires, mentions « J’aime », abonnements, historique et, si vous publiez des vidéos, ces vidéos et leurs informations. Les études qui utilisent l’une de vos vidéos n’affichent son titre, sa description, ses mots-clés, sa miniature et le nom de votre chaîne que tant qu’elle est publique ou non répertoriée : la rendre privée ou la supprimer les retire de toutes les études.',
        'Les invitations : si une équipe de recherche vous invite par e-mail, votre adresse e-mail et l’état de l’invitation (envoyée, acceptée).',
      ],
    },
    {
      heading: 'Qui peut voir vos données d’étude',
      paragraphs: [
        'L’équipe de recherche qui mène une étude peut consulter et télécharger les données de cette étude, y compris votre identifiant de participant et l’identifiant de recrutement que vous avez saisi. Elle ne voit jamais votre adresse e-mail, sauf si elle vous a elle-même invité(e) par e-mail.',
        'Si l’équipe partage son jeu de données avec d’autres chercheurs de cette plateforme, ceux-ci reçoivent une copie pseudonymisée : les identifiants de participant sont remplacés par des codes, et les identifiants de recrutement, profils, textes rédigés et dates d’inscription et de consentement sont supprimés. Ces copies ne sont pas liées à votre compte : celles que d’autres chercheurs ont déjà faites sont conservées lorsque vous supprimez votre compte, quel que soit votre choix pour vos données d’étude.',
        'Les chercheurs qui utilisent cette plateforme peuvent copier les données qu’ils sont autorisés à télécharger ; l’usage qu’ils font de ces copies relève de leur responsabilité.',
      ],
    },
    {
      heading: 'Ce que la plateforme ne fait pas',
      items: [
        'Pas de publicité, pas de profilage à des fins de marketing et pas de vente de données.',
        '{trackers}',
      ],
    },
    {
      heading: 'Cookies et stockage du navigateur',
      paragraphs: [
        'La plateforme utilise un seul cookie : le cookie de connexion (« yeh_refresh »). Il est strictement nécessaire pour vous garder connecté(e), ne peut pas être lu par des scripts, est valable au plus 30 jours et est supprimé lorsque vous vous déconnectez.',
        'L’application conserve aussi dans le stockage de votre navigateur les réponses à l’étude qui ne sont pas encore parvenues au serveur et quelques réglages, afin que rien ne soit perdu en cas de coupure de connexion. Ils sont supprimés lorsque vous vous déconnectez.',
        '{googleCookies}',
      ],
    },
    {
      heading: 'Autres services',
      items: [
        'Les études peuvent afficher des vidéos, et leurs images d’aperçu, de YouTube ou d’autres sites choisis par l’équipe de recherche. Lorsqu’elles sont affichées, ce site reçoit votre adresse IP et des informations techniques de votre navigateur. Les vidéos YouTube sont intégrées dans leur mode de confidentialité renforcée.',
        'Si l’exploitant a configuré l’envoi d’e-mails, les e-mails de la plateforme — invitations, liens de confirmation d’adresse et de réinitialisation du mot de passe — sont envoyés par son prestataire d’e-mails, qui reçoit votre adresse e-mail.',
        'À la fin d’une étude, l’équipe de recherche peut vous renvoyer vers le site d’où vous venez (par exemple une plateforme de recrutement comme Prolific) pour qu’il enregistre votre participation. L’adresse choisie par l’équipe peut contenir votre identifiant sur ce site ou dans l’étude.',
        '{recaptcha}',
        '{analytics}',
      ],
    },
    {
      heading: 'Journaux et sécurité',
      paragraphs: [
        'Pour la sécurité et la prévention des abus, le serveur web journalise chaque requête : l’heure, votre adresse IP, la méthode, l’adresse de la page ou du fichier demandé — sans ses paramètres de requête, de sorte que les termes de recherche et les clés d’accès ne sont pas enregistrés — et le résultat. Il n’enregistre ni l’identification de votre navigateur (user agent) ni la page d’où vous venez. Les journaux de l’application elle-même n’enregistrent ni adresse IP, ni adresse e-mail, ni mot de passe, ni clé d’accès ; ils ne désignent les comptes et les études que par des identifiants aléatoires.',
        'Pour ne compter qu’une fois les vues d’une vidéo, la plateforme conserve pendant au plus 24 heures un code dérivé de votre compte ou, sans compte, un code irréversible dérivé de votre adresse IP et de votre navigateur.',
      ],
    },
    {
      heading: 'Durée de conservation',
      items: [
        'Données du compte : jusqu’à la suppression de votre compte.',
        'Données d’étude : tant que l’équipe de recherche conserve son étude. Lorsque vous supprimez votre compte, vous choisissez si vos données d’étude sont supprimées ou conservées sans lien avec votre compte ; les copies pseudonymisées que d’autres chercheurs ont déjà faites à partir d’un jeu de données partagé ne sont pas liées à votre compte et sont conservées.',
        'Sessions de connexion : au plus 30 jours. Liens envoyés par e-mail : supprimés au plus un jour après leur expiration. Codes de comptage des vues : au plus 24 heures.',
        'Sauvegardes : copies de la base de données et des vidéos publiées, conservées uniquement pour restaurer la plateforme après une panne, pendant au plus {backupDays} jours. Les données que vous supprimez, par exemple en supprimant votre compte, en disparaissent à leur expiration.',
        'Journaux du serveur : au plus {logDays} jours, puis supprimés automatiquement.',
      ],
    },
  ],
  google: {
    noTrackers: 'Aucun outil d’analyse d’audience ou de suivi, et aucun cookie tiers déposé par la plateforme.',
    otherTrackers: 'Aucun outil d’analyse d’audience ou de suivi en dehors des services de Google décrits sous « Autres services », qui ne fonctionnent que là et de la manière qui y est décrite.',
    recaptcha: 'Protection contre les abus automatisés : la page d’inscription et la page « Mot de passe oublié ? » utilisent Google reCAPTCHA, un service de Google Ireland Limited. Tant que l’une de ces pages est ouverte, reCAPTCHA collecte des informations sur votre appareil et sur la façon dont vous utilisez la page — par exemple votre adresse IP, des données sur votre navigateur et votre appareil, l’activité de la souris et du clavier — et les transmet à Google, qui évalue si vous êtes une personne. La plateforme n’utilise le résultat que pour protéger ces deux formulaires (son intérêt légitime à prévenir les abus) ; reCAPTCHA ne fonctionne jamais sur d’autres pages ni dans les études. Google peut aussi traiter ces données aux États-Unis ; les [Règles de confidentialité] de Google s’appliquent.',
    analytics: 'Mesure d’audience, uniquement avec votre consentement : si vous l’acceptez dans le bandeau, les pages publiques et les pages des chercheurs de la plateforme utilisent Google Analytics, un service de Google Ireland Limited, pour compter les visites et voir quelles pages sont utilisées. Google Analytics reçoit alors l’adresse de chaque page (sans les termes de recherche), des données sur votre navigateur et votre appareil et votre adresse IP, qu’il ne conserve pas, et dépose ses cookies. Les fonctions publicitaires et Google Signals sont désactivés. Il ne fonctionne jamais sur les pages d’une étude, sur les pages d’une invitation, de connexion ou d’un lien envoyé par e-mail, ni lorsqu’un compte participant est connecté : aucune donnée de recherche n’est envoyée à Google. Google conserve les données de mesure pendant la durée choisie par l’exploitant (au plus 14 mois) et peut les traiter aux États-Unis ; les [Règles de confidentialité] de Google s’appliquent. Vous pouvez retirer votre consentement à tout moment avec « Cookie settings » en bas de ces pages ; ses cookies sont alors supprimés.',
    recaptchaCookies: 'Sur les pages d’inscription et de réinitialisation du mot de passe, Google reCAPTCHA peut utiliser les cookies propres à Google pour sa vérification de sécurité.',
    analyticsCookies: 'Si vous acceptez la mesure d’audience, Google Analytics dépose ses propres cookies (« _ga » et « _ga_… », conservés au plus 13 mois) ; si vous refusez, aucun n’est déposé, et le retrait de votre consentement les supprime.',
  },
  backupRetentionUnknown: 'Sauvegardes : copies de la base de données et des vidéos publiées, conservées uniquement pour restaurer la plateforme après une panne, selon les règles de conservation de l’exploitant. Les données que vous supprimez en disparaissent à leur expiration.',
  logRetentionUnknown: 'Journaux du serveur : supprimés automatiquement après une durée limitée, selon les règles de conservation de l’exploitant.',
  rights: {
    heading: 'Vos droits',
    intro: 'Selon le droit applicable à l’exploitant (par exemple le règlement général sur la protection des données de l’UE), vous pouvez :',
    items: [
      'obtenir une copie de vos données : « Télécharger mes données » dans les paramètres de votre compte vous fournit tout ce que la plateforme conserve sur votre compte, dans un fichier lisible par machine ;',
      'rectifier vos données, ou demander à l’exploitant de les rectifier ;',
      'supprimer votre compte : dans les paramètres de votre compte, en choisissant si vos réponses aux études sont supprimées ou conservées sans lien avec votre compte ;',
      'retirer un consentement à tout moment : votre préférence de contact dans les paramètres de votre compte ; votre participation à une étude en supprimant votre compte ou en contactant l’équipe de recherche ;',
      'vous opposer au traitement ou en demander la limitation, en contactant l’exploitant ;',
      'introduire une réclamation auprès d’une autorité de contrôle de la protection des données.',
    ],
    settingsLink: 'Ouvrir les paramètres de votre compte',
    signInHint: 'Connectez-vous pour ouvrir les paramètres de votre compte.',
    contactOperator: 'Pour toute autre demande, contactez l’exploitant à l’adresse indiquée ci-dessus.',
  },
}
