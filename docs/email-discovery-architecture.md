# Email discovery architecture

## Scope and authorization

Discovery runs only after the user chooses **Scan sent emails** or resumes a saved scan. It reuses the extension's Chrome Identity authentication service (`chrome.identity.getAuthToken`) and the existing `https://www.googleapis.com/auth/gmail.readonly` scope. No additional Gmail scope, service worker, backend, or account system is added. A cached token is requested non-interactively when needed; a 401 causes the auth service to clear that cached token and retry once. A real connection still depends on a correctly configured OAuth client and an authorized test account.

The Gmail read-only scope is restricted and broad: it can permit access to message and settings data throughout the Gmail account. Google OAuth verification and security assessment requirements depend on the app's audience, use, and current Google policy. See [Google OAuth setup](google-oauth-setup.md) and confirm the current requirements in Google Cloud before public release.

## Discovery flow

1. The selected 7, 30, or 90 day preference is converted into a fixed UTC cutoff when a scan starts.
2. The engine builds `in:sent after:<epoch-seconds>` from that cutoff. A fixed boundary keeps a resumed scan consistent. Gmail's search query behavior and API support may differ from Gmail's web UI, including alias expansion.
3. `users.threads.list` is called with `maxResults=50`, a page token when resuming, and a field mask limited to thread IDs, the next token, and estimated result count. Listing results are validated and IDs are deduplicated.
4. `users.threads.get` is called for each thread with `format=metadata` and only `From`, `To`, `Cc`, `Bcc`, `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References`, `Auto-Submitted`, `Precedence`, and `List-Id` headers. The response field mask excludes snippets and body parts. It does not inspect attachment contents or fetch sent messages separately.
5. Messages bearing the Gmail `SENT` label are normalized. `internalDate` is preferred as the timestamp, with the `Date` header as fallback. The scan cutoff and start time are checked again message by message.
6. To/Cc/Bcc recipients are parsed, normalized to lowercase, deduplicated, and the connected primary account address is excluded. Each thread yields at most one stored conversation, containing the outbound Gmail message IDs and safe RFC message-reference headers for later reply detection.
7. Records are account-scoped and upserted by Gmail thread ID. A rescan updates the metadata while preserving the original discovery timestamp and any future reply status fields.

Gmail thread search returns threads containing a matching message; a thread can also contain inbound messages. The `SENT` label is therefore checked per message rather than treating every thread message as outbound. Thread listing is paginated; result size is an estimate and is not used to invent progress when absent.

## Eligibility, warnings, and flags

A record requires a valid thread, at least one eligible sent message in the selected window, and at least one parsed external recipient. Messages to only the connected address are skipped. The parser supports display-name forms such as `Recruiter Name <recruiter@example.com>` and common comma-separated lists. Parsing problems produce safe warning codes; malformed header values are not copied into the warning state. If sending aliases are not known from the connected profile, they cannot be confidently excluded, and this phase does not request extra settings access to find them.

Missing subjects use `(No subject)`. Missing/invalid dates, sender or recipient parsing issues are recorded as warning codes and/or discovery flags. Messages with `Auto-Submitted`, `Precedence`, `List-Id`, or a no-reply sender/recipient get flags; these signals do not automatically exclude the conversation. Attachments are neither fetched nor represented. Multiple sent messages are retained as references; the latest eligible one supplies the display subject, recipient set, and latest sent date.

## Local storage schema

The existing `chrome.storage.local` wrapper is used; the settings key and preferences are not cleared or replaced. Versioned per-account keys are:

- `nudgemail.discovered.v1:<encoded-lowercase-account-email>` stores one record per thread.
- `nudgemail.discoveryScan.v1:<encoded-lowercase-account-email>` stores the scan checkpoint.

Conversation records contain the account email, thread ID, sender, subject, normalized recipient addresses/types, first/latest eligible sent timestamps, latest sent Gmail message ID, outbound message references, discovery/last-scan timestamps, message count, flags, `replyState: "unknown"`, and `status: "discovered"`. They never include OAuth tokens, body text, snippets, attachment data, or raw API responses. Scan state stores the selected window and fixed cutoff, status, counters, page token, estimate, completion/update times, and aggregate safe warning counts.

Account-scoped storage keys prevent thread IDs from different Gmail accounts from colliding. Switching accounts only loads that account's records. Disconnecting Gmail clears its current connection metadata/cache through the auth service but retains discovery records; no other account's data or preferences are deleted.

## Pagination, interruption, and retry

Thread metadata requests use batches of three. Network errors, HTTP 429/quota responses, and 5xx responses are retried at most three times with short exponential backoff. Other errors stop the scan with a human-readable, non-sensitive message. Progress is saved after each completed batch and page. The current page cursor is retained until that page's metadata and records are durable, so an interrupted page can be replayed safely through thread-ID upserts.

If Gmail rejects a saved page token with HTTP 400, the scan restarts the same fixed-cutoff query from its first page. Existing records remain and deduplicate by account/thread ID. Cancel marks the scan cancelled after the current in-flight batch settles. If a popup closes or the extension reloads, a persisted `running` state is changed to `paused` when reopened and the user can resume it. No assumption is made that an MV3 context runs indefinitely.

## Privacy boundaries

Gmail remains the source of truth. Gmail requests go directly from the extension to Gmail over HTTPS using the existing authorized token service. Tokens are never copied to application storage or sent to NudgeMail. There is no backend, cloud database, or Gmail metadata telemetry. The website remains independent of extension sign-in. Local metadata is removed only through browser storage removal or future explicit deletion controls; this phase's account disconnect does not delete saved conversation records.

The live dashboard only displays real records returned by Gmail and stored locally. Newly discovered records are marked **Reply check pending** (`replyState: "unknown"`); this phase does not detect replies, decide a conversation is unanswered, place records in a due queue, or create reminders.

## Known limitations and Phase 4 contract

- Google Cloud OAuth client configuration, consent-screen setup, test-user access, and a real authorized test must be completed to validate live Gmail behavior. Unit tests use mocked Chrome/Gmail APIs; no personal mailbox is a test fixture.
- The primary address is excluded, but unreported send-as aliases may appear as external recipients.
- Gmail search can match a thread based on any message in the conversation; the per-message label and date checks narrow records afterward.
- Recipient parsing handles common email header syntax, not every possible RFC edge case. Warnings are retained for review.
- Scan interruption replays a partly processed page and may count those re-examined requests again.
- The Gmail read-only scope is broader than this feature's metadata-only requests. Local-first storage does not reduce Google's granted access.

Phase 4 should use `threadId`, `outboundMessages` (especially `latestSentMessageId` and RFC message-reference headers), account identity, and recipients as discovery context, then update reply classification only after an actual Gmail check. It must keep the current default `replyState: "unknown"` until that verification succeeds, and must not interpret `status: "discovered"` as an unanswered message.
