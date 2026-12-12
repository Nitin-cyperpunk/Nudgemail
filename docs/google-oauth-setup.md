# Google OAuth setup for the NudgeMail extension

OAuth cannot be tested until Google Cloud credentials include the exact Chrome extension ID. This project contains no production client ID, and an unconfigured build deliberately omits `oauth2` from its generated manifest.

## 1. Create the extension ID first

1. Build the extension once without credentials: `pnpm --filter @nudgemail/extension build`.
2. In Chrome, open `chrome://extensions`, enable Developer mode, and load `apps/extension/dist` as an unpacked extension.
3. Copy the extension ID shown by Chrome. Use the same ID for all subsequent development builds. Reloading the same unpacked extension preserves its ID; a different folder/profile or a newly packed/store-installed extension may have a different ID.
4. For a stable development ID across machines, configure a public extension key in the manifest/build process and protect the associated private key outside the source tree. Never commit a private key. Production should use the Chrome Web Store assigned ID.

Do not create the OAuth client until the extension ID is known.

## 2. Create a development Google Cloud project

1. Create a Google Cloud project for NudgeMail development. A separate production project is recommended so test users, consent state and verification review stay distinct.
2. Enable the **Gmail API** for that project.
3. Open **Google Auth Platform** and configure the consent screen. Set the application name to **NudgeMail**, add a support email, application home page, privacy policy URL and developer contact details.
4. Choose the user type appropriate to the actual organization and test audience. While the app is in testing, add each tester as a test user. Testing-mode grants and refresh/token behavior may expire and the app is limited to those users.
5. Add only `https://www.googleapis.com/auth/gmail.readonly` for this phase. This is a restricted, broad read scope: it can permit reading Gmail messages and settings throughout the mailbox. Phase 3 uses it to search sent threads and request selected message headers and labels; it does not fetch bodies or snippets. Google consent describes the scope itself, not the narrower requests made by this version. Do not request compose, send, modify or full-mail scopes.

## 3. Create the Chrome Extension OAuth client

1. In Google Auth Platform **Clients**, create an OAuth client with application type **Chrome Extension**.
2. Paste the extension ID copied in step 1 exactly. Do not use the website URL, localhost origin, or an ID from a different build.
3. Create the client and copy its client ID. It is a public identifier; the extension does not use or contain a client secret.
4. Set `VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID` in `apps/extension/.env.local` (copy `.env.example`). Keep `.env.local` out of version control.
5. Build again, reload the unpacked extension, then explicitly choose **Connect Gmail**. Verify the generated `apps/extension/dist/manifest.json` has the expected `oauth2.client_id` and only the Gmail read-only scope.

## Recover an existing Gmail grant after a configuration change

## Optional Gmail draft access (Phase 7)

The extension manifest and initial onboarding continue to request only `gmail.readonly`. When the user explicitly chooses draft creation, Chrome Identity requests both `gmail.readonly` and `gmail.compose` and checks that both scopes were granted. Configure `gmail.compose` in the same Google Auth Platform consent configuration before testing this action; it does not belong in initial onboarding. Google classifies `gmail.compose` as a restricted scope and describes it as permission to manage drafts and send email. NudgeMail calls only `users.drafts.create` and has no send endpoint, but Google OAuth does not let this grant be restricted to drafts alone. Public launch requires Google’s applicable verification for the requested restricted Gmail scopes. During development, use test users and a separate development Cloud project. A previous grant may need to be removed before the account sees updated requested scopes.

## Recover an existing Gmail grant after a configuration change

1. In Google Cloud, confirm Gmail API is enabled on the same project as the Chrome Extension OAuth client, the OAuth client is bound to the current unpacked extension ID, and the consent screen includes exactly `https://www.googleapis.com/auth/gmail.readonly`. If the app is in testing, add the account as a test user.
2. Remove the previous grant at <https://myaccount.google.com/connections> by selecting NudgeMail and removing its access.
3. Rebuild with the configured client ID and reload the same unpacked extension from `apps/extension/dist`; keep its extension ID unchanged.
4. Open NudgeMail, choose **Connect Gmail**, review the read-only disclosure, and explicitly continue to Google to grant access again.
5. Connection succeeds only when Gmail's `users/me/profile` endpoint returns a valid profile. If it fails, the development diagnostics show configuration state, whether Chrome returned granted scopes, the profile result, and a sanitized error code. They never show the access token or email address.

Chrome Identity may omit `grantedScopes` from its Promise result. NudgeMail treats that field as unavailable and verifies access against Gmail itself. A present list that omits `gmail.readonly` is rejected. Invalid profile tokens are removed individually from Chrome's cache and retried once non-interactively; users can initiate another authorization deliberately with **Reconnect Gmail**.

An OAuth client ID cannot be repaired by changing the extension UI. If the extension ID changes, create/update the Google Cloud client for the new ID and rebuild.

## Development testing vs. public launch

In development, keep the OAuth app in testing and add the accounts used for tests as test users. Google documents that development, testing and staging projects generally do not need verification; a successful profile response proves only that the test configuration works, not that Google has verified the product.

Google classifies both `gmail.readonly` and `gmail.compose` as restricted scopes. A public production app needs Google's applicable restricted-scope OAuth verification. Compose also technically allows draft management and sending. NudgeMail uses it only for `users.drafts.create`, but Google does not constrain the grant to that endpoint. Because NudgeMail processes Gmail data locally and can transmit selected Gmail-derived text directly to Google Gemini after user approval, ask Google's OAuth review team whether this design requires a restricted-scope security assessment/CASA; do not assume local-only processing or Google-to-Google transfer creates an exemption. Complete any assessment Google requires. Use separate Cloud projects for development/testing and production, and provide accurate homepage, privacy policy, support and consent-screen details. Do not claim verification or compliance until Google confirms it. Check [current scope classifications](https://developers.google.com/workspace/gmail/api/auth/scopes), [restricted scope verification](https://support.google.com/cloud/answer/13464325), and [security assessment guidance](https://support.google.com/cloud/answer/13465431) before launch.

Official references:

- [Chrome Identity API](https://developer.chrome.com/docs/extensions/reference/api/identity)
- [Gmail API scope classifications](https://developers.google.com/workspace/gmail/api/auth/scopes)
- [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)
- [Gmail `users.getProfile` reference](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile)

## What the extension does in Phases 2 and 3

The extension requests authorization only after an explicit user action, calls `users/me/profile`, and stores the returned email plus local connection timestamps/status. A sent-mail scan runs only after the user explicitly starts or resumes it. It requests thread IDs and selected message headers/labels with Gmail's metadata format; it does not fetch or store message bodies, snippets, or attachment contents. Discovered conversation metadata and scan checkpoints stay in account-scoped Chrome local storage. No NudgeMail server receives Gmail tokens or message metadata. The extension does not create drafts or send mail. Tokens remain in Chrome Identity’s cache, not extension storage. Disconnect clears the current local account record and cached token; stored discovery records remain on this device, and the user must also remove the Google grant at <https://myaccount.google.com/connections> to revoke it completely.
