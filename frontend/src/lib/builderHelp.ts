/*
 * The study builder's contextual help: every "?" next to a builder concept
 * shows one of these entries — a title, a sentence or two, and a link to the
 * section of the researcher guide (docs/RESEARCHER-GUIDE.md, `/guide`) that
 * explains it. The wording lives here only; components name an entry by id
 * (components/HelpTip.tsx). A test checks that every `guideAnchor` is a
 * heading anchor of the guide, so renaming a guide heading fails CI instead of
 * breaking a link.
 */

export interface BuilderHelpEntry {
  title: string
  summary: string
  /** The anchor of a heading of the researcher guide (`/guide#<anchor>`). */
  guideAnchor: string
}

export const BUILDER_HELP = {
  studyPurpose: {
    title: 'Study purpose',
    summary: 'Evaluate recommender systems: participants get ranked recommendations from your arms. Collect training data: they give feedback on a fixed or random selection of videos, with no ranking.',
    guideAnchor: '1-study',
  },
  participantLanguage: {
    title: 'Participant language',
    summary: 'Every participant-facing text of the platform (buttons, consent step, sign-in pages reached from the study link, completion screen) uses it. Write your own instructions, consent and questions in the same language.',
    guideAnchor: '1-study',
  },
  consent: {
    title: 'Informed consent',
    summary: 'Shown before anything is recorded, with a required “I agree” box; declining records nothing. Once the first participant joins, the text can no longer change.',
    guideAnchor: 'consent-and-data-protection',
  },
  datasetSources: {
    title: 'Where the videos come from',
    summary: 'YouTube ids or URLs and direct MP4/WebM links, videos hosted on this platform, an interaction log in CSV, or a dataset another researcher shared, copied into your study as imports.',
    guideAnchor: 'videos-where-they-come-from',
  },
  youtubePlaylist: {
    title: 'Import a YouTube playlist',
    summary: 'Adds a playlist’s public and unlisted videos to the end of your list, in playlist order, with your own YouTube Data API key (sent once, never stored). Each page of 50 videos costs 1 unit of the key’s daily quota.',
    guideAnchor: 'import-a-youtube-playlist',
  },
  preFilters: {
    title: 'Pre-filters',
    summary: 'Remove candidates before the algorithms score them, for example videos the participant already saw. They apply to every arm except Python projects.',
    guideAnchor: 'arms-and-algorithms',
  },
  algorithms: {
    title: 'Arms',
    summary: 'Each checked algorithm is a separate arm: every participant is assigned one, and arms are never blended. Built-in algorithms, catalog versions and one algorithm of your own can be combined.',
    guideAnchor: 'arms-and-algorithms',
  },
  publishedAlgorithms: {
    title: 'Published algorithms',
    summary: 'Quick-function algorithms researchers published to this installation’s catalog. The study keeps the exact version you add, even if a newer one is published or it is withdrawn from the catalog.',
    guideAnchor: 'arms-and-algorithms',
  },
  quickFunctions: {
    title: 'Quick Python functions',
    summary: 'A small function the platform runs in an isolated worker for every ranking, validated with a sample preview when you save. A failing call falls back for that candidate only.',
    guideAnchor: 'quick-python-functions',
  },
  pythonProjects: {
    title: 'Python projects and environments',
    summary: 'Several files with a Recommender class, run in a sandbox without network. For packages beyond numpy, scipy, pandas and scikit-learn, build an environment in the dashboard: a study publishes only with a ready one.',
    guideAnchor: 'python-projects',
  },
  assignment: {
    title: 'Participant assignment',
    summary: 'Round-robin gives each new participant the next arm in turn. Manual assignment takes each participant’s arm from the participant_id,algorithm_id rows you import in step 4.',
    guideAnchor: '3-recommender',
  },
  postFilters: {
    title: 'Post-filters',
    summary: 'Re-rank the scored list before it is shown, each method working on the previous one’s output (diversity, novelty, fairness, freshness). They apply to every arm except Python projects.',
    guideAnchor: 'arms-and-algorithms',
  },
  participantModes: {
    title: 'How participants join',
    summary: 'Open enrollment lets anyone with the study code or link join; email invitations give each address a personal link that only works for that account. With synthetic personas, a language model plays the participants.',
    guideAnchor: '4-participants',
  },
  recruitmentIds: {
    title: 'Recruitment ids',
    summary: 'Add your recruitment platform’s id to the study link (?PROLIFIC_PID=…, ?participant=… or ?pid=…). It is stored as the participant’s externalId, survives the sign-in and is never shown publicly.',
    guideAnchor: 'recruiting-participants',
  },
  preassignedIds: {
    title: 'Preassigned participant ids',
    summary: 'For manual assignment: participant_id,algorithm_id lines. A participant whose link carries one of these ids, or who types it, gets that arm, so use long random ids, never P001.',
    guideAnchor: 'recruiting-participants',
  },
  syntheticParticipants: {
    title: 'Synthetic participants',
    summary: 'Personas played by a language model through OpenRouter browse, choose and rate like participants, to pilot a design. Your API key is used for the run only and never stored; the calls are billed to you.',
    guideAnchor: 'synthetic-participants',
  },
  warmup: {
    title: 'Warm-up phase',
    summary: 'An ordered list of videos every participant watches first, each for a minimum time. The feedback given then becomes the participant’s history for the algorithms.',
    guideAnchor: '5-participant-flow',
  },
  trainingSelection: {
    title: 'Training video selection',
    summary: 'Random: each participant gets a stable random sample of the dataset. Predefined: everyone gets the same list, in the same order.',
    guideAnchor: '5-participant-flow',
  },
  feedbackTypes: {
    title: 'Feedback on each video',
    summary: 'A 1–5 rating, relevant or not relevant, a written comment, watch time, or a “Select this video” choice. Every selected type is required before the participant moves on.',
    guideAnchor: '5-participant-flow',
  },
  interactionDepth: {
    title: 'Videos and recommendations',
    summary: 'Videos per participant is how many videos each participant completes; Recommendations shown is the size of each recommendation slate.',
    guideAnchor: '5-participant-flow',
  },
  questionnaire: {
    title: 'End feedback form',
    summary: 'Questions after the videos: free text, strongly disagree to strongly agree, or a 1–5 Likert scale. A participant’s study ends once it is submitted.',
    guideAnchor: '5-participant-flow',
  },
  completionUrl: {
    title: 'Completion URL',
    summary: 'Where participants go when they finish, for example Prolific’s …/submissions/complete?cc=CODE. They are sent there only once the server confirms their study is complete.',
    guideAnchor: 'recruiting-participants',
  },
  shareData: {
    title: 'Sharing the data',
    summary: 'Other researchers of this installation can browse and copy the study’s data as a pseudonymized dataset: ids become codes, recruitment ids and free text are removed. Turn it off to withdraw it.',
    guideAnchor: 'sharing-datasets-and-algorithms',
  },
  publishing: {
    title: 'Publishing and the structural lock',
    summary: 'Publishing makes the study joinable. Once data collection starts, what the data depends on (arms, videos, feedback types, consent…) is locked; wording, instructions and the completion URL can still change.',
    guideAnchor: 'publishing-and-the-structural-lock',
  },
} as const satisfies Record<string, BuilderHelpEntry>

export type BuilderHelpId = keyof typeof BUILDER_HELP

/** The guide section of an entry, as a link of this app. */
export function builderHelpHref(id: BuilderHelpId): string {
  return `/guide#${BUILDER_HELP[id].guideAnchor}`
}
