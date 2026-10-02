# Frontend

React and TypeScript single-page application for both sides of
YourExperimenThub: the researcher workspace and the participant-facing video
experience. Vite serves it in development; nginx serves the production build
and proxies `/api` and `/media` to the backend.

## Run it

The repository-level setup and development scripts are the easiest path:

```bash
./scripts/setup-dev.sh
./scripts/dev.sh
```

To run only this component:

```bash
cd frontend
npm ci
npm run dev
```

The app is available at http://localhost:5173. Its Vite proxy expects the API
at http://localhost:3001.

## Code map

- `src/App.tsx` owns routes, lazy page loading, access gates, and the
  invitation-token capture (`/participant/invite#<token>`).
- `src/pages/` contains route-level screens. Large screens are thin route
  components over a folder of their parts:
  - `ExperimentPage.tsx` (phase router) + `pages/experiment/` — the consent
    step (`ConsentStep`: informed consent before the first join), players,
    instructions, warmup, training, questionnaire, one external sequence
    view for long and short formats, the platform shorts view and the
    end-of-list screen (`NoPlayableVideosLeft`: the video phase ends only once
    the server progress agrees) and the completion screen (`StudyCompletion`:
    "Study complete" once the outbox drained; when the study has a
    completion URL (`hasCompletionUrl`), "Return to <host>" and a cancelable
    5-second redirect to the participant's own link, which `GET …/progress`
    gives only once it says `completed` (`lib/studySession.ts`
    `checkStudyProgress`; the builder checks the URL with
    `lib/completionUrl.ts`, the backend's rules, drift-tested); the owner
    preview never redirects);
  - `CreateExperimentPage.tsx` (state + save/publish) + `pages/create-experiment/`
    — one component per builder step, the Python method editor, prompt
    editor, published-algorithm catalog, and dialogs;
  - `ResearcherDashboardPage.tsx` + `pages/dashboard/` — experiment table,
    live synthetic activity, invitations, enrichment, ranking outcomes;
  - `PrivacyPage.tsx` (`/privacy`: the notice, its texts in
    `lib/i18n/privacy/`, lazy per language; the operator block and the
    backup and log retentions — `{backupDays}` and `{logDays}` in the
    texts, each with a fallback text while unknown — come from
    `GET /capabilities`) and `AccountSettingsPage.tsx`
    (`/account`: email confirmation status and "Send a new confirmation
    link", contact consent, "Download my data", account deletion;
    constants in `lib/accountContract.ts`, drift-tested);
  - `ForgotPasswordPage.tsx`, `ResetPasswordPage.tsx` and
    `VerifyEmailPage.tsx` (`/forgot-password`, `/reset-password#<token>`,
    `/verify-email#<token>`): the account links, in the participant languages
    (`?lang=`); `lib/useAccountLinkToken.ts` reads the token from the URL
    fragment and removes it from the address bar; error codes in
    `lib/accountLinks.ts` (drift-tested). `components/EmailVerificationBanner.tsx`
    (in the layout) tells a researcher with an unconfirmed address what is
    blocked and sends a new link.
  - `AdminPage.tsx` (`/admin`, English only): accounts, videos and studies
    for platform administrators (`user.isAdmin`, granted by the operator's
    CLI), with search, paging and confirmation dialogs for destructive
    actions; `components/AdminGate.tsx` shows everyone else the not-found
    page, and the Navbar lists "Administration" for administrators only.
    Requests in `src/api/admin.ts`.
  - `TermsPage.tsx` (`/terms`: the Terms of Use, texts in
    `lib/i18n/terms/`, lazy per language like the privacy notice; the
    operator, the governing law and the courts come from `GET
    /capabilities`). `components/TermsGate.tsx` (in the layout) replaces the
    page with the acceptance when the signed-in account has not accepted
    the version in force — `lib/terms.ts` `TERMS_VERSION` plus the optional
    Google services the server runs, `termsVersionShown` (in a study, in the
    study's language),
    keeps `/terms`, `/privacy`, `/account` and the account-link pages
    (`/forgot-password`, `/reset-password`, `/verify-email`) open with the
    acceptance above them, and asks for a reload when the API answers `403
    TERMS_NOT_ACCEPTED` to a page older than the server's terms.
  - The optional Google services (README.md "Optional Google services"),
    inert without their `GET /capabilities` fields: `lib/recaptcha.ts`
    (reCAPTCHA v3 on `RegisterPage.tsx` and `ForgotPasswordPage.tsx` only, a
    token per form action; `components/RecaptchaNotice.tsx` is Google's
    attribution, the badge being hidden in `index.css`),
    `components/AnalyticsConsent.tsx` + `lib/analytics.ts` (Google Analytics
    after an explicit consent remembered in localStorage, "Cookie settings"
    in the footer, path-only page views) and `lib/thirdPartyPages.ts` (the
    pages each may run on, and the guard installed with the router in
    `App.tsx`: a document that loaded a Google script reaches any other page
    by a full page load — never a study). The privacy notice and the terms
    render their Google texts only for the services that are on.
  - `GuidePage.tsx` (`/guide`, `/guide/codebook`): the researcher guide and
    the export codebook, `../docs/*.md` imported with `?raw` at build time
    (`vite.config.ts` and `vitest.config.ts` allow `../docs`; the Docker
    build gets it as the named context `docs`) and rendered by
    `lib/markdown.tsx` (a small renderer to React elements: no raw HTML,
    only http(s), anchor, app and document links).
- `src/components/` contains reusable interface elements, including the
  `DatabaseViewer` shared by the dashboard and public datasets.
- `src/api/client.ts` owns authentication-aware HTTP behavior (in-memory access
  token, cookie refresh, cross-tab session sync); `src/api/endpoints.ts`
  exposes typed request functions; `src/api/types.ts` defines wire shapes.
- `src/lib/experiments.ts` is a barrel over `src/lib/experiments/` (types,
  catalog, storage + versioned migration, CSV import, video sources, database
  rows, backend sync, participant outbox, ranking). `experimentContract.ts`
  mirrors every research enum and limit of the backend (a backend test compares
  them); `experimentDraftValidation.ts` holds the builder's save/publish rules;
  `experimentParticipant.ts` holds the participant state and the recorder hook
  shared by the study pages and the watch page. `pythonProjects.ts` (project
  file rules and starter template) and `environments.ts` (pinned-requirement
  rules identical to the API's, quota formatting) back the Python-project
  editor (`pages/create-experiment/PythonProjectEditor.tsx`) and the dashboard
  Environments section (`pages/dashboard/Environment*.tsx`);
  `researchCapabilities.ts` tells whether the server runs the executor and
  has platform videos to pick; `platformCapabilities.ts` +
  `usePlatformCapabilities.ts` read the public `GET /capabilities` once per
  page load (`videoUploads`: the Upload menu entry and button, and
  `components/UploadsGate.tsx` on `/upload`; `/studio` — "Your videos" —
  stays open so stored videos can be edited, made private or deleted).
- Participant runtime (study pages): `src/lib/experiments/outbox.ts` delivers
  every interaction and the final questionnaire (per-item back-off with jitter,
  `Retry-After`, request timeouts, no head-of-line blocking, resume at startup
  and on `online`, `keepalive` flush when the tab is hidden or unloaded, drop +
  count of permanent 4xx); the questionnaire and the completion screen wait for
  it to drain. `src/lib/i18n/` holds the participant dictionaries (`en` is the
  reference and the only one in the main bundle; `fr`/`nl`/`de` implement
  `ParticipantStrings`, so a missing key fails `tsc`, and are loaded on demand:
  a screen in their language renders `components/ParticipantLoading.tsx` until
  `useParticipantDictionary()` has the dictionary — never English first)
  driven by `experiment.participantLanguage`; `lib/studyShell.ts`
  marks the study routes whose platform chrome is hidden; `lib/studySlates.ts`
  verifies the slate context a study card hands the watch page;
  `lib/watchTime.ts` counts playback only while the page is visible and focused;
  `lib/researchStorage.ts` purges every research key on logout / account switch.
- `src/context/AuthContext.tsx` owns the current browser authentication state.
- `src/index.css` contains the shared visual system.

## Change guidelines

- Keep server response types aligned with `../API-CONTRACT.md` and
  `src/api/types.ts`.
- Put network calls in `src/api/endpoints.ts` (the administration's in
  `src/api/admin.ts`), not directly in page components.
- Treat browser storage as an editing cache only. Published experiment state,
  ownership, participant assignments, and interactions are server-owned; saves
  carry `syncVersion` and conflicts are shown, never silently overwritten.
- Never store tokens or third-party API keys in browser storage. OpenRouter and
  YouTube keys are the researcher's own, kept in component state and sent once
  with the request that needs them.
- Participants never see ranking diagnostics (fallbacks, warnings); show them
  only in preview or to researchers. A participant never gets a client-side
  order either: a failed ranking shows a retry state (the owner preview may
  show the flagged dataset order).
- Every participant-facing string goes through `useParticipantStrings()`
  (add the key to all four dictionaries); a page that picks a participant
  language itself (study, watch, sign-in, code entry, invitation) uses
  `useParticipantDictionary(language)` and waits while it is null. Never
  import `fr`/`nl`/`de` statically outside tests (a test checks it): they are
  separate chunks. Researcher-facing text (preview bar,
  diagnostics) stays English. Study pages ignore query overrides (`?video=`,
  `?rank=`) and never link to channels.
- Add reusable UI to `components/`; keep route orchestration in `pages/` and
  domain logic in `lib/`.
- Preserve lazy route imports in `App.tsx` when adding a page so the initial
  bundle stays small.

## Checks

```bash
npm run lint     # oxlint, zero warnings (react/exhaustive-deps is an error)
npm test         # vitest unit tests (src/**/*.test.ts, jsdom where needed)
npm run build
```

`npm run build` runs the TypeScript project build before creating the Vite
production bundle. The repository CI and `../scripts/check.sh` run all three.
Vitest's `restoreMocks` does not reset `vi.fn()` call state; call
`vi.resetAllMocks()` in `beforeEach` when a suite reuses mocks.
