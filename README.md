# NudgeMail

NudgeMail is a local-first follow-up assistant. The website explains the product, and the Manifest V3 extension provides onboarding plus a Google OAuth connection layer. In Phase 2, a configured extension can verify Gmail access by retrieving the account profile. Message discovery, reply detection, reminders, Gemini calls, drafts, and sending are not implemented.

## Structure

- `apps/web` — Next.js marketing site, product story, and policy pages.
- `apps/extension` — independently buildable Manifest V3 React extension.
- Extension settings and Gmail account types live in `apps/extension/src/types`.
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

The extension stores preferences, an optional Gemini key, and minimal Gmail account metadata in `chrome.storage.local`. OAuth access tokens stay in Chrome Identity's managed token cache. Phase 2 requests only `https://www.googleapis.com/auth/gmail.readonly` and uses it to call Gmail's profile endpoint; the scope itself can read messages and settings across the mailbox. This phase does not scan or fetch messages. A browser-storage fallback lets onboarding run in ordinary browser previews.

To configure Google OAuth, copy `apps/extension/.env.example` to `apps/extension/.env.local`, set `VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID`, and follow [docs/google-oauth-setup.md](docs/google-oauth-setup.md). Builds without a valid client ID still work but do not include OAuth settings in the generated manifest, and Gmail connection remains unavailable.

The shared brand mark is sourced from `Assets/NudgeMail Modern Gradient Logo.png`, cropped for the website and extension icons.

## Phase 1 boundaries

The website's interface sample is labeled illustrative. Policy pages describe the product's current profile-only connection phase and intended local-first V1 handling. Public OAuth verification and production credentials have not been configured. Email processing, follow-up logic, actual draft insertion, AI generation, and sending remain future work.

## Suggested next phase

Future phases should add sent-message discovery and reply detection only after reviewing the requested scope, consent experience, and local metadata. Draft permissions should be considered separately through incremental authorization.
