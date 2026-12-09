# Gmail draft integration

## OAuth access

The manifest continues to declare only `https://www.googleapis.com/auth/gmail.readonly`; initial connection and onboarding do not ask for compose access. A user must start draft creation from the editor, review the explanation, and choose **Enable Gmail Draft Access**. The extension then calls Chrome Identity `getAuthToken` interactively with both `gmail.readonly` and `gmail.compose`, and checks `grantedScopes` for both before continuing. Partial or unavailable scope results fail closed. The normal read token flow is unchanged.

`gmail.compose` is a sensitive authorization with more capability than creating drafts: Google also permits draft management and sending. NudgeMail's implementation calls only `users.drafts.create`. No `drafts.send` or `messages.send` method or endpoint is implemented. A draft remains unsent, and the user must open Gmail, review it, and press Gmail's own Send button.

For public distribution, verify the current Google OAuth requirements for restricted `gmail.readonly` and the additional `gmail.compose` scope. Testing users must be configured in the Cloud project's audience while the app is in Testing. A consent grant by itself does not prove Gmail API access or app verification.

## Revalidation and threading

Before enabling compose authorization and again immediately before creation, the background service verifies the connected local account, requires a completed reply check, requires a due follow-up for the selected recipient, and refreshes Gmail thread metadata. If the recipient replied or a newer outbound message is found, the operation stops and asks the user to refresh.

The recipient is the selected external address only. The service finds that recipient's latest relevant outbound Gmail message and requires the message to carry Gmail's `SENT` label. It then reads that message's RFC `Message-ID`, `References`, `In-Reply-To`, and `Subject` headers. Missing IDs or a subject mismatch prevents creation. The MIME reply uses the original Gmail `threadId`, exactly matching subject, `In-Reply-To` pointing to the parent RFC message ID, and a deduplicated References chain. The Gmail API requires the thread ID, RFC-compliant reply headers, and matching subject for a draft to join a thread: [Gmail thread guide](https://developers.google.com/workspace/gmail/api/guides/threads).

## MIME and API request

V1 creates plain-text UTF-8 MIME. Header values are checked against CRLF injection, Unicode subjects are RFC 2047 encoded, message text is UTF-8 base64 encoded, and the complete RFC 2822 message is base64url encoded. The request is `POST /gmail/v1/users/me/drafts` with `message.threadId` and `message.raw`. No full message body is fetched as part of this feature; only the metadata headers needed to thread are read. The user's edited body is sent to Gmail only after the final confirmation.

## Draft state and duplicates

Before the network call, a versioned account-scoped local record is written with a SHA-256 operation key derived from account, thread, recipient, outbound message revision, and edited text. The body itself is never included in the record. A confirmed response stores the Gmail draft ID, message ID, thread ID, recipient, account, status, and timestamps. A definitive API rejection becomes `failed`. A timeout, network error, server error, interrupted `creating` record, or incomplete success response becomes `unknown`; the client must not retry that operation automatically. The UI instructs the user to check Gmail Drafts first. Any unknown create for the same account/thread/recipient blocks another creation, even if the text is edited, to reduce accidental duplicates.

Draft metadata is stored under `nudgemail.gmailDrafts.v1:<account>` in `chrome.storage.local`. It does not store the email body, AI output, raw Gmail response, OAuth token, or API key. It does not delete drafts when the NudgeMail feature is disabled or the Gmail account is disconnected.

## Privacy and user control

AI generation and draft creation are separate user actions. The AI writer's existing Gemini preview/consent is required for Google Gemini sharing. Gmail draft creation has a second explicit confirmation that displays the exact recipient, subject, and editable message. Draft text remains in editor memory until this call; after confirmed creation the actual content lives in Gmail. Opening Gmail Drafts does not send anything.

The local `gmailDraftsEnabled` setting is a feature toggle, not proof that Google's authorization remains valid and not a revocation mechanism. Users can revoke the Google grant from [Google Account connections](https://myaccount.google.com/connections). Disabling the NudgeMail feature does not revoke the grant or delete existing Gmail drafts.

## Errors and manual setup

Missing setup, account disconnection, incomplete compose scope, reply changes, unavailable threading metadata, API rejection, and ambiguous network outcomes produce readable errors. The extension does not log message bodies, keys, or OAuth tokens. No automatic send, background draft, or scheduled draft task exists.

The existing [Google OAuth setup guide](google-oauth-setup.md) remains applicable. The OAuth client must be configured for the loaded extension ID and the Gmail API must be enabled in the same Cloud project. Add the compose scope to the Google consent configuration for testing/review as required by the current Google Cloud console. Real behavior must be checked with a developer-controlled authorized Gmail test account; mocked tests do not prove Google grants the scope or Gmail's real threading behavior.
