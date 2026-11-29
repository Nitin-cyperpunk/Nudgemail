# NudgeMail

NudgeMail is a local-first follow-up assistant concept. Phase 1 provides a public website and a Chrome extension onboarding foundation. Gmail OAuth, Gmail API access, reply detection, reminders, Gemini calls, and sending are not implemented.

## Structure

- `apps/web` — Next.js marketing site, product story, and policy pages.
- `apps/extension` — independently buildable Manifest V3 React extension.
- `packages/shared` — small set of shared preference types and defaults.
- `docs/BRAND.md` — identity and writing guidance.

## Run locally

Requires Node.js 20+ and pnpm 9+.

```sh
pnpm install
pnpm --filter @nudgemail/web dev
pnpm --filter @nudgemail/extension dev
```

The website runs at `http://localhost:3000`. Vite prints the extension development URL; use its `dist` folder for loading the built extension.

## Build and checks

```sh
pnpm build
pnpm typecheck
pnpm lint
pnpm --filter @nudgemail/extension test
```

Website deployment can use the `apps/web` root in Vercel with the repository's pnpm workspace. Build command: `pnpm --filter @nudgemail/web build`.

## Load in Chrome

Run `pnpm --filter @nudgemail/extension build`, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `apps/extension/dist`.

The extension stores preferences and an optional Gemini key in `chrome.storage.local`. It does not request OAuth scopes, connect Gmail, store email content, or call Gemini. A browser-storage fallback lets the onboarding experience run in ordinary browser previews.

The shared brand mark is sourced from `Assets/NudgeMail Modern Gradient Logo.png`, cropped for the website and extension icons.

## Phase 1 boundaries

The website's interface sample is labeled illustrative. Policy pages describe the planned V1 architecture, not a deployed service. Google permission access is not active in this phase. Gmail OAuth, email processing, follow-up logic, actual draft insertion, AI generation, and sending are future work.

## Suggested next phase

Implement and review the Gmail OAuth consent model and least-privilege scopes first, then add a narrowly scoped Gmail client, local conversation metadata schema, reply-state transitions, and integration tests before enabling any scanning.
