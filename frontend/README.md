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

- `src/App.tsx` owns routes, lazy page loading, and access gates.
- `src/pages/` contains route-level screens. The experiment builder and
  participant runtime live in `CreateExperimentPage.tsx` and
  `ExperimentPage.tsx`.
- `src/components/` contains reusable interface elements.
- `src/api/client.ts` owns authentication-aware HTTP behavior;
  `src/api/endpoints.ts` exposes typed request functions; `src/api/types.ts`
  defines wire shapes.
- `src/lib/experiments.ts` defines experiment data, persistence, validation,
  and export helpers. The smaller `src/lib/*Configuration.ts` modules describe
  configurable algorithms and filters.
- `src/context/AuthContext.tsx` owns the current browser authentication state.
- `src/index.css` contains the shared visual system.

## Change guidelines

- Keep server response types aligned with `../API-CONTRACT.md` and
  `src/api/types.ts`.
- Put network calls in `src/api/endpoints.ts`, not directly in page components.
- Treat browser storage as an editing cache only. Published experiment state,
  ownership, participant assignments, and interactions are server-owned.
- Add reusable UI to `components/`; keep route orchestration in `pages/` and
  domain logic in `lib/`.
- Preserve lazy route imports in `App.tsx` when adding a page so the initial
  bundle stays small.

## Checks

```bash
npm run lint
npm run build
```

`npm run build` runs the TypeScript project build before creating the Vite
production bundle. The repository CI and `../scripts/check.sh` run both checks.
