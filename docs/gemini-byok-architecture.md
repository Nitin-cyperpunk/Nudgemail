# Gemini BYOK and follow-up writer

## Current boundary

AI is optional. Gmail connection, local metadata tracking, reply checks, and reminders do not need a Gemini key. The writer generates editable text in extension memory. With separate Gmail compose authorization and final user confirmation, Phase 7 can create a draft in the original Gmail thread; it never sends mail or saves the generated body in NudgeMail storage.

## Provider and model

The extension uses Google's official `@google/genai` JavaScript SDK from the Manifest V3 background service worker. `services/ai/provider.ts` is the only Gemini provider. It uses the Interactions API and the single model constant `gemini-3.8-flash`, sets `store: false`, uses bounded input/output, and avoids tools, grounding, or automatic model fallback. The model ID was selected from Google's current published Interactions examples; a real user key must still be used to validate access. `store: false` does not promise zero retention or prevent all Google processing under the relevant account terms.

The API key is retrieved only by the provider from `services/ai/secretStore.ts`. It is never put in environment variables, Vite defines, runtime messages, logs, prompts, Gmail records, or NudgeMail services. The extension has only the host permission `https://generativelanguage.googleapis.com/*` in addition to existing Gmail access.

## Key storage

Users can store a key in a dedicated `chrome.storage.local` key or choose `chrome.storage.session` for the current browser session. These are separate from the settings object. The local key storage area is restricted to trusted extension contexts when Chrome supports `setAccessLevel`. Neither storage area is encrypted secure storage. Someone who can access the browser profile may be able to access a remembered key. Session storage is also not a hardware-backed secret vault.

The versioned settings migration removes the former `geminiApiKey` field from general settings. In an extension context, a legacy key is moved to the dedicated local secret field; outside the extension it is removed without being copied to fallback application storage. Removing the key touches only the two dedicated secret fields and AI metadata.

## Google eligibility and data use

Google's [Gemini API Additional Terms](https://ai.google.dev/gemini-api/terms) state API use is for adults aged 18 or older and professional or business use. The AI controls are gated by an explicit user attestation. This is a product guard, not age verification. The extension should not be used by someone who does not meet Google's requirements.

Google's current terms distinguish unpaid and paid services. The unpaid tier may use prompts and responses to improve Google products and may involve human review; the terms say not to submit sensitive, confidential, or personal information to unpaid services. Paid services have different data-use provisions and may retain limited request data for safety/security. Check Google's current [terms](https://ai.google.dev/gemini-api/terms) and [pricing/data-use page](https://ai.google.dev/gemini-api/docs/pricing) before launch and before sharing email content. No copy in NudgeMail promises that `store: false` makes content private or prevents all processing.

## Context preparation and explicit consent

1. The user chooses **Write follow-up** for an eligible recipient.
2. The background worker checks that Gmail is connected, the reply check is complete, the recipient is `awaiting_reply`, and the recipient has an active scheduled/due/snoozed follow-up. It then fetches the Gmail thread with `format=full`; no Gemini API request occurs.
3. `services/ai/context.ts` decodes UTF-8 base64url MIME text, prefers `text/plain`, falls back to sanitized HTML text, traverses nested MIME parts, removes obvious quoted history where recognizable, ignores attachment parts, and bounds message and aggregate text. Gmail `internalDate` orders messages. It includes only SENT messages addressed to the selected recipient and inbound messages from that exact recipient. Other senders are excluded and noted. Shared outbound messages with more than one external recipient are called out because their content cannot be isolated.
4. The extension displays the exact text, sender, date, recipient, subject, exclusions, warnings, and truncation. The user can deselect any message. Context preparation and selection changes do not call Gemini.
5. A distinct consent checkbox and **Share with Gemini & Generate** action are required for every generation. Immediately before generation, the worker rechecks Gmail reply state, retrieves the thread again, and compares its content hash to the reviewed snapshot. If the recipient has replied or the thread changed, generation stops and requires a new preview.
6. Only the selected text is passed to `buildFollowUpPrompt()` and then directly to Google Gemini. Message content stays in memory for this workflow; no message body, prompt, or interaction is written to NudgeMail storage. A generated draft remains in component state until copied, discarded, or the view is closed.

The model is explicitly instructed to treat email content as untrusted reference data and return one email body only. Output is editable. Regeneration requires confirmation because it replaces unsaved text. Clipboard copy is user initiated. There are no send or Gmail draft actions in this phase.

## Error handling and limits

The provider maps missing keys, authorization/model errors, quota/rate limits, timeout, cancellation, empty output, and malformed/oversized output to readable messages without displaying raw provider payloads or keys. It does not silently change model or retry generation calls. Client cancellation may not stop server-side processing after a request has started and may not prevent billing.

MIME HTML cleanup is conservative, not a full browser-grade rendering or sanitizer. Quoted history removal uses recognizable textual markers and cannot guarantee de-duplication. Alias identities, mailing lists, forwarded messages, group emails, and unusual encodings can make recipient-specific context incomplete. Warnings are shown; users must review the exact preview.

## Tests

`pnpm --filter @nudgemail/extension test` uses mocked Chrome storage and mocked SDK responses. It does not require Gmail credentials, a real Gmail account, or a production Gemini key. Build verification confirms bundling and types only; it is not proof of real OAuth, Gemini access, or Chrome notification behavior.

## Manual setup and testing

1. Configure the Gmail OAuth client and extension ID as described in [Google OAuth setup](./google-oauth-setup.md).
2. Build and load `apps/extension/dist` as an unpacked extension in Chrome. Connect a developer-controlled Gmail test account, scan sent conversations, and check replies.
3. Gemini requires a separate API key created in Google AI Studio and a Google account/tier eligible under Google's current API terms. The key is entered in extension Settings, never at build time. First review Google's current eligibility and data-use terms. Use only non-sensitive, controlled test messages.
4. Save the key, choose **Test connection** (which sends a tiny `OK` request without Gmail context), and then select **Write follow-up** for an eligible recipient. Review and deselect context as desired. Verify the preview does not call Gemini; only the explicit consent and generation button should do so.
5. Confirm the result is editable/copyable and that no Gmail draft is created or sent.

Do not use a real personal mailbox or real API key in automated tests. Google OAuth verification and any provider access restrictions are separate from local build success.

## Phase 7 boundary

The writer returns editable plain text only. Gmail compose/draft APIs, sending, Gmail compose/send scopes, automatic delivery, cloud storage, and persistent AI draft storage remain out of scope.
