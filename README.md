# NudgeMail

NudgeMail is a local-first Gmail follow-up Chrome extension with a public Next.js product website. Gmail access, message processing, reminders, optional Gemini writing, and Gmail draft creation run from the extension. There is no NudgeMail account, backend, or cloud mailbox database.

## Workspace

- `apps/extension` — React, TypeScript, Vite, and Manifest V3 extension.
- `apps/web` — Next.js App Router website, privacy notice, and terms page.
- `docs` — architecture, setup, audit, and release documentation.

There is currently no `packages/shared` workspace. Product types are defined in the extension because the website does not consume extension state.

## Requirements and commands

Use Node.js 20+ and PNPM 9+.

```sh
pnpm install
pnpm --filter @nudgemail/web dev
pnpm --filter @nudgemail/extension dev
```

Build and verify independently:

```sh
pnpm --filter @nudgemail/extension typecheck
pnpm --filter @nudgemail/extension test
pnpm --filter @nudgemail/extension build
pnpm --filter @nudgemail/web typecheck
pnpm --filter @nudgemail/web build
pnpm build
```

## Extension setup

Copy `apps/extension/.env.example` to `apps/extension/.env.local` and set `VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID` for the OAuth client configured with the extension ID. The client ID is public; never put a client secret in extension code. A build without this setting remains possible, but Gmail OAuth will not be available. Follow [Google OAuth setup](docs/google-oauth-setup.md) and the production checklist before public release.

Build with `pnpm --filter @nudgemail/extension build`, then load `apps/extension/dist` from `chrome://extensions` with Developer mode enabled. See [release checklist](docs/release-checklist.md) for the current verification limits.

The extension requests `gmail.readonly` for profile verification, sent-conversation discovery and reply checks. Gmail draft creation separately requests `gmail.compose` after the user chooses that feature. Both are restricted scopes; public access requires Google’s applicable approval. The compose scope also technically permits sending, but NudgeMail only calls draft creation and never sends mail.

The user may store a Gemini API key locally or for the current browser session. Chrome storage is not encrypted secure storage. Selected conversation text is sent directly to Google Gemini only after the user reviews the exact context and explicitly approves generation. Generated draft text is not automatically persisted by NudgeMail or saved to Gmail.

## Current implementation boundary

The extension source includes OAuth/profile verification, discovery, recipient-level reply classification, follow-up reminders, Gemini BYOK writing, and user-confirmed Gmail draft creation. Automated tests use mocked Chrome and Google APIs; they do not establish that OAuth, Gmail, Gemini, notifications, or threading work against live accounts. See `docs/production-audit.md` for evidence and release blockers.

Gmail messages are never sent by NudgeMail. A created Gmail draft must be reviewed and sent manually by the user inside Gmail.
