# Reply detection architecture

## Authorization and Gmail requests

Reply checks use the existing Chrome Identity token service and existing `gmail.readonly` scope. A check runs only after the user chooses **Check Replies**, **Check this conversation**, or **Resume check**. The popup opening does not start a Gmail request. There are no new extension permissions, scopes, schedules, push notifications, backend calls, or cloud storage.

Each tracked thread is fetched with `users.threads.get`, `format=metadata`, and an allowlist of `From`, `To`, `Cc`, `Bcc`, `Subject`, `Date`, `Message-ID`, `In-Reply-To`, `References`, `Auto-Submitted`, `Precedence`, `List-Id`, `Return-Path`, and `Content-Type`. The response field mask requests only message IDs, thread IDs, labels, `internalDate`, and headers. The Gmail API defines metadata format as IDs, labels, and headers, while full format includes parsed bodies; this implementation never requests full format. [Gmail `threads.get` reference](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.threads/get)

The existing auth service handles a 401 by removing the invalid Chrome token and retrying once non-interactively. Network, quota/rate-limit, and 5xx failures have bounded exponential retries. A failed check preserves the last verified reply state and timestamps, then sets the per-thread check status to failed with a safe error code.

## Message normalization and recipient matching

1. Parse only allowlisted header values. Normalize addresses to lowercase and trim whitespace. Display-name mailboxes are supported; malformed or missing sender/recipient data is treated as ambiguity.
2. Messages carrying Gmail's `SENT` label are outbound. The connected primary address is excluded from external recipients. All To/Cc/Bcc recipients across sent messages are considered, so a later follow-up can update only the recipients it actually addressed.
3. A message without `SENT` is inbound only when it has a parseable external sender. Messages from the connected account itself are never treated as a recipient reply. Send-as aliases are not queried; an alias that cannot be confidently identified can remain ambiguous.
4. `internalDate` (milliseconds since epoch) is the only timestamp used to order messages. The user-supplied `Date` header is fetched for limited metadata context but never used for classification.
5. For each recipient, choose the latest outbound message addressed to that recipient. Only a later inbound message from that exact normalized address can change their state. A reply that predates a newer outbound does not count for the latest message.
6. The latest qualifying recipient-specific event is classified. Human-like matching responses become `replied`; `Auto-Submitted`, bulk/list/junk precedence, list identifiers, null return paths, and no-reply sender patterns can make a response `auto_reply`. These metadata signals never require reading a body.

Unmatched senders are ignored. A tracked recipient also needs to appear in the current sent-message headers before a reply can be classified for them; cached Phase 3 metadata alone cannot verify a reply. Missing timestamps on a matching sender, missing sender metadata, malformed outbound recipient metadata, or an empty/mismatched thread response produce `unknown` rather than a guess. A successful check of a complete thread with verified outbound recipients and no matching inbound messages yields `awaiting_reply`.

## Bounce detection

Bounces are conservative. A message needs delivery-failure evidence: a delivery-status `multipart/report` content type, or a daemon/postmaster/null return path together with a delivery-failure subject. It must also be linked to a tracked recipient by an address header or an RFC `In-Reply-To`/`References` match to an outbound message with exactly one external recipient. A correlated bounce for a multi-recipient outbound message with no recipient-level address is ambiguous, so those possible recipients are marked `unknown`; an uncorrelated delivery notice in the same thread also marks possible current recipients unknown rather than awaiting. The engine does not infer the failed recipient from message body data. A subject alone or an unrelated automated message never creates a bounce state.

## Recipient and conversation states

Each record retains Phase 3's `recipients` array and adds separate `recipientReplyRecords` with per-recipient type, state, latest outbound/inbound Gmail message IDs and `internalDate` timestamps, check time, and safe evidence flags. Existing outbound message references are retained. Body text, snippets, attachments, raw API responses, OAuth tokens, and arbitrary header contents are not persisted.

Conversation-level state is deterministic:

| Recipient results | Conversation result |
|---|---|
| All `awaiting_reply` | `awaiting_reply` |
| All `replied` | `replied` |
| At least one `replied` and any other non-replied result | `partially_replied` |
| All `auto_reply` | `auto_reply` |
| All `bounced` | `bounced` |
| Any `unknown`, or a mix of awaiting/automated/bounced with no human reply | `unknown` |

`status: "discovered"` remains the discovery lifecycle value; reply state and check status are separate. A new or migrated conversation starts `replyState: "unknown"` and `replyCheckStatus: "pending"`. A failed check does not change a previous verified classification. When discovery finds a newer outbound message for a tracked recipient, that recipient returns to unknown/pending until explicitly checked again.

## Migration and local storage

Existing account-scoped key names remain in place. On first read, a version 1 conversation bucket is migrated in `chrome.storage.local` to bucket/conversation schema version 2. Existing thread IDs, subjects, recipients, dates, flags, message references, discovery timestamps, and account isolation are retained. Recipient states initialize as unknown, and unrelated settings, optional Gemini configuration, Gmail account metadata, and scan checkpoints are untouched. Invalid data is rejected without clearing the bucket.

Reply-check progress is stored under `nudgemail.replyCheck.v1:<encoded-lowercase-account-email>`. It records the explicit run state, remaining thread IDs, counts, and timestamps. Up to two threads are checked at a time. A popup reopen changes an interrupted run to paused and any per-thread `running` markers to pending while preserving last verified results. Resume continues with remaining IDs; a fresh check starts from all locally tracked threads. Cancel stops the current batch and keeps remaining IDs for a later resume.

## Known limits and Phase 5

- The Gmail scope remains broad even though this feature requests only selected metadata. The local-first design does not narrow Google's authorization grant.
- The engine cannot identify unreported sending aliases without more identity information; it does not request Gmail settings access.
- Gmail may omit or normalize headers. Automated mail that lacks recognizable metadata may look human-like; ambiguous cases favor unknown where sender or timing cannot be trusted.
- Delivery-failure messages often identify the failed recipient inside MIME content. This phase does not fetch that content, so many multi-recipient bounces remain unknown.
- Mailing-list signals are treated as automated metadata signals; this may classify a human-authored list response as `auto_reply`.
- Real Gmail behavior still requires a correctly configured Google Cloud OAuth client and authorized test account. Tests use deterministic fake API responses only.

Phase 5 can use recipient states to decide reminder eligibility. It must continue to treat `auto_reply`, `bounced`, `unknown`, and failed checks distinctly; only verified reply classifications should be used to close recipient-level follow-up work. No reminder or follow-up scheduling is implemented here.
