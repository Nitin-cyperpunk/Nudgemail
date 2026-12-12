<div align="center">
  <img src="apps/web/public/brand-mark.png" alt="NudgeMail logo" width="112" />
  <h1>NudgeMail</h1>
  <p><strong>Never let a conversation go cold.</strong></p>
  <p>A privacy-first Gmail follow-up assistant for the conversations you choose to track.</p>
  <p>
    <a href="https://nudgemail.vercel.app">Website</a> ·
    <a href="https://github.com/Nitin-cyperpunk/Nudgemail">GitHub</a> ·
    <a href="https://nudgemail.vercel.app/privacy">Privacy</a>
  </p>
  <p>
    <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-yellow.svg"></a>
    <img alt="Chrome Web Store: coming soon" src="https://img.shields.io/badge/Chrome%20Web%20Store-coming%20soon-lightgrey">
  </p>
</div>

NudgeMail is an open-source Chrome extension and companion website for keeping important Gmail conversations on your radar. The extension is in development; live Google integrations and public release are not yet verified.

## About

Important emails are easy to lose track of. You send a note, wait for a response, and mean to follow up later. NudgeMail is designed to help people find those open loops, check recipient replies, and decide what to do next.

The current extension development build contains code for sent-conversation discovery, recipient-level reply checks, local reminders, optional Gemini-assisted writing, and creating an unsent Gmail draft in its original conversation. Mocked automated tests cover these services, but they do not prove that a real Google account, Gemini key, notification, or Gmail draft flow works. See the [production audit](docs/production-audit.md) for evidence and release blockers.

## Principles

- **Local-first tracking:** preferences and conversation tracking metadata are stored in Chrome local storage. Gmail remains the source of truth.
- **No NudgeMail account in V1:** the extension does not use a NudgeMail sign-in or central mailbox database.
- **Email content stays out of tracking records:** discovery and reply checks use message metadata. Message text is fetched temporarily for the writing workflow and is sent to Gemini only after the user reviews the selected context and explicitly approves sharing.
- **Optional Gemini BYOK:** AI writing is optional and uses a key supplied by the user. Chrome local storage is not encrypted secure storage.
- **You control outgoing email:** NudgeMail can create an unsent draft after a separate confirmation. You review and send it manually in Gmail. NudgeMail does not implement automatic sending.

## Features and status

| Capability                                                                | Status                                                                                       |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Gmail OAuth and profile verification                                      | Implemented in code; requires production Google approval and live-account verification       |
| Discover sent conversations and save metadata locally                     | Implemented with mocked tests; live Gmail scan not verified                                  |
| Recipient-specific reply classification                                   | Implemented with mocked tests; live Gmail checks not verified                                |
| Follow-up schedules, snooze, close, and alarm processing                  | Implemented with mocked tests; real Chrome alarms and notifications need manual verification |
| Optional Gemini writing with context preview and explicit sharing consent | Implemented in code; real API-key/model access not verified                                  |
| Create an unsent draft in the original Gmail conversation                 | Implemented in code; real Gmail threading/draft creation not verified                        |
| Automatic email sending                                                   | Not implemented                                                                              |
| Public Chrome Web Store release                                           | Coming soon; OAuth approval and store review are outstanding                                 |
| Local tracking-data export/delete controls                                | Not implemented in the extension UI                                                          |

## Screenshots

**Coming soon.** The repository currently has a website illustration labeled as a demo, not a screenshot of a connected extension. Product screenshots will be added after capture from a verified development build using non-personal test data.

## Architecture

This PNPM workspace currently contains two applications. There is no `packages/shared` directory; extension-specific types live in `apps/extension`.

- `apps/extension` — React, TypeScript, Vite, and Chrome Manifest V3 extension.
- `apps/web` — Next.js App Router product website, privacy page, and terms page.
- `docs` — setup, architecture, security, audit, and release documentation.
- `Assets` — original brand artwork; the web and extension use prepared logo/icon assets.

```mermaid
flowchart LR
  User[User] --> Extension[ NudgeMail Chrome Extension ]
  Extension <--> Storage[Chrome Local Storage]
  Extension <-->|OAuth-authorized Gmail API requests| Gmail[Gmail API]
  Extension -->|Optional: exact context after explicit approval| Gemini[Google Gemini API]
  Web[Next.js Website] -. product information and privacy policy .-> User
```

The website is independent of Gmail authentication. No NudgeMail backend or cloud mailbox database is part of V1. The extension contacts Gmail for its selected Gmail workflows and contacts Gemini only for a user-initiated key test or explicitly approved writing request.

## Technology

- PNPM workspaces
- Next.js App Router and React
- TypeScript and Tailwind CSS
- Vite
- Chrome Extension Manifest V3
- Chrome Identity, Storage, Alarms, Notifications, and Permissions APIs
- Gmail API
- Google Gemini API via the official `@google/genai` SDK
- Git and GitHub

## Get started

### Prerequisites

- Node.js 20 or later
- PNPM 11.9.0 (the workspace version used for the verified install/build checks)
- Google Cloud project with Gmail API enabled for real Gmail OAuth testing
- A Chrome Extension OAuth client configured for the extension ID

### Clone and install

```bash
git clone https://github.com/Nitin-cyperpunk/Nudgemail.git
cd Nudgemail
pnpm install
```

### Run the website and extension UI

```bash
pnpm --filter @nudgemail/web dev
pnpm --filter @nudgemail/extension dev
```

The website runs with Next.js on port 3000 by default. Vite serves the extension UI for development; Chrome API and OAuth integration should be exercised from a built unpacked extension.

### Build and load the extension in Chrome

```bash
pnpm --filter @nudgemail/extension build
```

Then open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `apps/extension/dist`.

### Checks

```bash
pnpm --filter @nudgemail/extension typecheck
pnpm --filter @nudgemail/extension test
pnpm --filter @nudgemail/extension lint
pnpm --filter @nudgemail/web typecheck
pnpm --filter @nudgemail/web lint
pnpm --filter @nudgemail/web build
pnpm build
```

The root `pnpm build` builds both workspaces sequentially. Automated extension tests mock Chrome and Google APIs; they do not replace live integration checks.

## Google Cloud and Gmail OAuth

For local Gmail testing:

1. Create a development Google Cloud project and enable Gmail API.
2. Configure Google Auth Platform with the NudgeMail name, support email, homepage, privacy policy, and developer contact.
3. Add `gmail.readonly` to the OAuth consent configuration. Add your test Google account under the test-user list while the app is in Testing.
4. Build and load the unpacked extension in Chrome, then copy its extension ID from `chrome://extensions`.
5. Create a **Chrome Extension** OAuth client using that exact extension ID.
6. Copy `apps/extension/.env.example` to `apps/extension/.env.local`, then set `VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID` to the OAuth client ID. This ID is public; never put a client secret in extension code or commit `.env.local`.
7. Rebuild the extension and explicitly choose **Connect Gmail**.

The manifest requests `gmail.readonly` for profile verification and tracking. `gmail.compose` is requested incrementally only when the user enables draft access. Both scopes are restricted; Google verification is required for applicable public use. The compose scope technically permits draft management and sending, although NudgeMail calls only draft creation. Read the detailed [OAuth setup guide](docs/google-oauth-setup.md) and [production checklist](docs/google-oauth-production-checklist.md). Testing-mode consent is limited to approved test users and is not production approval.

## Optional Gemini BYOK

Create a Gemini API key through [Google AI Studio](https://aistudio.google.com/app/apikey), then enter it in NudgeMail’s extension Settings. Do not put a personal Gemini key in a website environment variable, source file, or committed `.env` file.

The user can keep the key in extension local storage or use it for the current session. Local browser storage is not encrypted. Before generation, NudgeMail presents the selected message context; only the explicit **Share with Gemini & Generate** action sends that content directly to Google. Review [Google’s Gemini API terms](https://ai.google.dev/gemini-api/terms) and [pricing/data-use details](https://ai.google.dev/gemini-api/docs/pricing) before sharing email content. `store: false` does not mean zero processing or retention.

See the [Gemini BYOK architecture](docs/gemini-byok-architecture.md) for implementation details.

## Privacy and security

The extension stores tracking metadata and preferences locally. Discovery and reply checks do not store message bodies or snippets. The writer temporarily fetches selected thread text; after explicit approval, that selected context is sent directly to Google Gemini. Website page views use Vercel Analytics, as disclosed in the [privacy policy](https://nudgemail.vercel.app/privacy); the extension does not send Gmail data to website analytics.

OAuth scopes grant the capabilities shown on Google’s consent screen, which can be broader than NudgeMail’s specific API calls. Disconnecting clears local connection metadata and Chrome’s cached token but does not revoke the Google grant or delete tracking records. Users can revoke Google access through [Google Account connections](https://myaccount.google.com/connections). NudgeMail never sends email automatically; a user must review and send any created Gmail draft inside Gmail.

Read the [privacy policy](https://nudgemail.vercel.app/privacy), [terms](https://nudgemail.vercel.app/terms), and [security audit](docs/security-audit.md). The terms page currently identifies itself as draft terms and is not final public legal text.

## Roadmap

- **Developer build:** Gmail connection, sent-message discovery, recipient-level reply checks, reminders, optional Gemini writing, and Gmail draft creation are implemented in source and covered by mocked tests.
- **Needs verification:** real Google OAuth approval, live Gmail and Gemini flows, Chrome notification behavior, and Gmail thread-associated draft creation.
- **Before public release:** finalize legal terms, add real product screenshots, decide the local data deletion/export workflow, complete Google’s review requirements, and submit the extension to the Chrome Web Store.

See the [production audit](docs/production-audit.md) and [release checklist](docs/release-checklist.md) for current status. NudgeMail is not yet listed in the Chrome Web Store.

## Contributing

Contributions are welcome:

1. Fork the repository.
2. Create a focused feature branch.
3. Follow the existing TypeScript and component conventions.
4. Run relevant typechecks, lint, tests, and builds.
5. Open a pull request with a clear summary and verification notes.

Never commit API keys, OAuth tokens, personal Gmail data, message bodies, or real mailbox fixtures. Use mocked responses and non-personal test data.

## License

NudgeMail’s original code is licensed under the [MIT License](LICENSE), subject to the separate licenses of third-party dependencies and assets. The NudgeMail name and logo are not granted for unrestricted brand use by the software license.

## Contact and links

- Website: <https://nudgemail.vercel.app>
- GitHub: <https://github.com/Nitin-cyperpunk/Nudgemail>
- Privacy: <https://nudgemail.vercel.app/privacy>
- Terms: <https://nudgemail.vercel.app/terms>
