# Agent instructions

Five Nines is a pnpm workspace: `packages/sim` (the headless engine and levels) and `packages/web` (the Vite + React
client). [docs/design.md](docs/design.md) is the design; `pnpm typecheck` and `pnpm test` must pass.

## Conventions

- **Level calibration stays green.** Every level's reference `solutions` must get exactly their `expectedGrade` and
  every `antiSolutions` entry must fail exactly as its `expectedFailure` says (those checks, or invalid). These run in `pnpm test`; an engine,
  price or level change that breaks one is a balance change to fix, not a test to loosen. `pnpm sim levels` grades
  them all.
- **The theme boundary.** Everything style-specific (art, character names and lines, words such as "page" for a level,
  and all CSS) lives in `packages/web/src/theme/notebook/`. Screens reach it only through `theme/index.ts` and the
  `Theme` contract in `theme/contract.ts`.

## Analytics

- Only `packages/web/src/analytics.ts` imports `posthog-js` (enforced by `test/analytics-boundary.test.ts`).
- Events fire from store actions (`packages/web/src/state/store.ts`) or sim results, never from React components.
- When you rename, remove or change the meaning of a game action, update or remove its event in the same change.
- The `EventProps` map in `analytics.ts` is the tracking plan. Don't add an event without a concrete question it
  answers.
