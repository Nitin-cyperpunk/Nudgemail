# Google OAuth production checklist

Status: **not verified / not approved**. Complete in a dedicated production Google Cloud project after a separate development project has been used for testing.

## Scopes and review requirements

NudgeMail uses:

- `https://www.googleapis.com/auth/gmail.readonly` — profile, sent-thread discovery, recipient reply checks and context retrieval only after user action.
- `https://www.googleapis.com/auth/gmail.compose` — requested incrementally after the user chooses draft functionality; used by NudgeMail only for `users.drafts.create`.

Google currently categorizes both as **restricted**. `gmail.compose` also permits draft management and sending, even though this code does not call send APIs. Do not claim the scope itself is draft-only.

Because NudgeMail processes Gmail data locally and, after explicit user approval, transmits selected message text directly to Google Gemini, ask Google during the OAuth restricted-scope review whether this data flow triggers an annual CASA/security assessment. Google’s public policy says restricted-scope applications may require annual security assessment; the exact applicability/exemption for this architecture must be determined by Google. Do not self-declare an exemption.

Official references: [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), [OAuth app verification](https://support.google.com/cloud/answer/13463073), [restricted scopes](https://support.google.com/cloud/answer/13464325), [security assessment](https://support.google.com/cloud/answer/13465431), [verification requirements](https://support.google.com/cloud/answer/13464321).

## Exact setup sequence

1. Create a **development Google Cloud project** and a separate **production project**. Do not test new scopes with the production project.
2. Enable Gmail API in each project used for testing/production.
3. Configure Google Auth Platform branding: app name **NudgeMail**, user support email, developer contact email, application homepage, public privacy policy, and Terms URL. Verify ownership of the `nudgemail.app` domain in Search Console where required.
4. Configure audience as External for public consumer Gmail users. While testing, leave the app in Testing and add only developer-controlled test accounts as test users.
5. Configure Data Access with `gmail.readonly`. Add `gmail.compose` only when the production draft workflow is part of the submitted build. Provide separate, accurate scope justifications. The compose request is incremental in the extension, but the production consent configuration must include it for review.
6. Build/pack the Chrome extension and obtain the **final extension ID** from `chrome://extensions` for the exact unpacked ID or from the Chrome Web Store item after upload. The Google OAuth Chrome Extension client is bound to this ID. A different key/ID, extension packaging or Web Store listing can invalidate the client configuration.
7. Create an OAuth client of type **Chrome Extension**, enter the exact extension ID, and save. Do not create a web application client for the extension flow.
8. Put only the resulting public client ID in `apps/extension/.env.local` as `VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID`. Never add a client secret. Keep `.env.local` out of Git and the ZIP.
9. Build again and inspect `apps/extension/dist/manifest.json`: client ID must match the production client; initial scope must be `gmail.readonly` only. Compose should still be requested only at explicit draft action.
10. In Testing, authorize only approved test users and test both read-only onboarding and incremental compose consent. Confirm the actual consent screen scope text, `grantedScopes`, profile API and draft API behavior.
11. Before public launch, publish the OAuth app to Production, submit branding/scope verification with a demo video, scope justifications, working public URLs, and support contacts. Do not release to public users until Google confirms approval for all scopes.
12. Ask Google’s review team explicitly whether local-only Gmail processing plus user-approved direct Gemini transmission requires the restricted-scope security assessment/CASA. Complete it if directed; record the determination and any annual reassessment date.

## Verification demo script

1. Explain NudgeMail’s single purpose: local follow-up tracking for user-selected sent Gmail conversations.
2. Show the user-initiated Gmail connection and exact `gmail.readonly` consent.
3. Show selected sent-thread discovery, metadata-only storage, and manual reply checks.
4. Show recipient-specific reply handling and the reminder queue; do not represent mocks as live data.
5. Show optional Gemini BYOK, exact context preview, exclusions/truncation, and explicit **Share with Gemini & Generate** action. Mention Google API tier data use.
6. Show the separate incremental `gmail.compose` prompt and explain its full permission includes sending capability.
7. Show review/edit and **Create Gmail Draft**; verify a real draft in the original thread. Show that NudgeMail has no send API and user sends manually in Gmail.
8. Show local account disconnect, local tracking-data deletion route, key removal and Google grant revocation location.

Use a dedicated developer-controlled test account with non-confidential messages. Do not include API keys, tokens or real personal content in the recording.

## Current blockers

- Production project, OAuth branding/client/ID, verified domain, published consent screen, and Google review are not evidenced in this repository.
- OAuth scope approval and security-assessment determination remain external/manual.
- The developer has previously seen a 403 due to testing/verification status; changing the extension client ID alone does not approve a project or restricted scope.
