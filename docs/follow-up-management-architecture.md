# Follow-up management architecture

Phase 5 keeps scheduling separate from Gmail reply classification. The Gmail reply-check service remains the source of `replyStatus`; this phase creates recipient-level follow-up schedules only from a completed Phase 4 check.

## Eligibility and recipient scheduling

Each record is keyed by normalized `accountEmail|threadId|recipientEmail`, and stored in an account-specific `chrome.storage.local` bucket. A schedule can be created only for a recipient whose latest completed reply check says `awaiting_reply`. Recipients classified as replied resolve their active schedule, bounced and unknown recipients are not actionable, and automatic replies pause a schedule by default. A user can explicitly resume an automated-reply schedule or set its next reminder.

The deadline is calculated in UTC as:

```text
dueAt = latestOutboundAt + intervalDays × 24 hours
```

The default interval is five days; the available intervals are one, three, five, and seven days. A detected newer outbound message resets the deadline and clears snooze and notification history. Reconciliation is idempotent and preserves closed or snoozed choices unless a newer outbound message or a verified reply makes them obsolete.

## Storage and migration

The existing settings record is parsed into schema version 2. Existing preferences, account metadata, onboarding state, and locally stored Gemini configuration are retained; new notification and quiet-hour preferences receive safe defaults. Follow-up records are additive in `nudgemail.followUps.v1:<encoded-account>`, so Phase 3/4 conversation records do not need a destructive rewrite. The repository validates records and deduplicates by the composite identifier. Operations update only the relevant account bucket and do not clear other settings.

Stored fields include account/thread/recipient identifiers, status, interval, the latest outbound timestamp and message ID, due/snooze times, notification history, bounded verification retry metadata, and created/updated timestamps. No message content, snippets, attachments, OAuth tokens, or raw Gmail responses are stored.

## User actions

Users can snooze until later today, tomorrow, three days, next week, or a validated custom future date/time. Snoozing preserves the original outbound timestamp and deadline while scheduling the next check for the snooze time. Closing is a local user choice. Reopening requires a fresh, completed Phase 4 state of `awaiting_reply`; the existing deadline is reused, becoming due if it has passed. A user can adjust an active recipient's interval.

## Alarm and Gmail verification

The MV3 service worker registers listeners at module scope and maintains one `nudgemail-follow-up-check` alarm. It restores schedules on worker start, Chrome startup, and extension installation/update. The alarm targets the earliest scheduled deadline, snooze deadline, quiet-hour end, or bounded retry. On due processing, records are grouped by thread and checked serially through the existing reply-detection service and its cached Chrome Identity token flow. Only a successful fresh Gmail metadata check can lead to an updated reply classification or notification. API failures preserve the previous classification and defer checking for up to 24 hourly retries; they never count as evidence that a recipient has not replied.

Chrome may delay alarms while the browser or computer is asleep. Alarms cannot wake a sleeping computer, so due times and desktop notifications are best-effort rather than exact-time guarantees. No polling loop or `chrome.alarms` entry per conversation is used.

## Notifications and quiet hours

`alarms` is required; `notifications` is an optional permission requested only when the user presses **Enable desktop reminders** in Settings. Declining or later removing that permission leaves schedules and the in-extension due list available. Notifications use one stable ID and generic wording with a conversation count; recipient addresses and subjects are omitted. Notification history prevents repeat reminders after the notification is recorded. Quiet hours use the browser's local timezone and defer desktop delivery without changing the UTC follow-up deadline.

## Privacy boundary

All schedules remain in `chrome.storage.local`. The existing `gmail.readonly` permission is reused to retrieve thread metadata immediately before a due reminder. This phase adds no Gmail scopes, backend, telemetry, message-body retrieval, or email sending. Google authorization still grants Gmail read access to the extension; clearing the local connection/token cache is distinct from revoking the grant in the user's Google Account.

## Limitations and future integration

- A schedule uses Phase 4's known connected account address; unrecognized sending aliases remain subject to Phase 4's identity limits.
- Automatic replies pause by default because metadata alone cannot establish when a human response should be expected.
- A Gmail failure can delay a notification; a due item remains visible locally.
- Desktop notification delivery depends on Chrome permission and operating-system notification settings and has not been verified against a real Chrome profile here.
- The worker uses a serial bounded verification queue for predictable API use. Very large mailboxes may take time to process.
- Phase 6 can use the recipient-level `awaiting_reply` and follow-up status independently. Follow-up state must not replace or rewrite Phase 4 reply classification.
