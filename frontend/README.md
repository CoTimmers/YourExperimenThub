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
  - `ExperimentPage.tsx` (phase router) + `pages/experiment/` — players,
    instructions, warmup, training, questionnaire, and one external sequence
    view for long and short formats;
  - `CreateExperimentPage.tsx` (state + save/publish) + `pages/create-experiment/`
    — one component per builder step, the Python method editor, prompt
    editor, published-algorithm catalog, and dialogs;
  - `ResearcherDashboardPage.tsx` + `pages/dashboard/` — experiment table,
    live synthetic activity, invitations, enrichment, ranking outcomes.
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
  `researchCapabilities.ts` tells whether the server runs the executor.
- `src/context/AuthContext.tsx` owns the current browser authentication state.
- `src/index.css` contains the shared visual system.

## Change guidelines

- Keep server response types aligned with `../API-CONTRACT.md` and
  `src/api/types.ts`.
- Put network calls in `src/api/endpoints.ts`, not directly in page components.
- Treat browser storage as an editing cache only. Published experiment state,
  ownership, participant assignments, and interactions are server-owned; saves
  carry `syncVersion` and conflicts are shown, never silently overwritten.
- Never store tokens or third-party API keys in browser storage. OpenRouter and
  YouTube keys are the researcher's own, kept in component state and sent once
  with the request that needs them.
- Participants never see ranking diagnostics (fallbacks, warnings); show them
  only in preview or to researchers.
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
