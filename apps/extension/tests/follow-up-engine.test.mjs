import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateDueAt, calculateSnoozeUntil, isQuietHours, nextFollowUpAlarm, quietHoursEnd, reconcileFollowUps, validateCustomSnooze } from "../src/services/followUp/engine.ts";

const ACCOUNT = "me@example.com";
const A = "a@example.net";
const B = "b@example.net";
const SENT_AT = "2026-11-20T10:00:00.000Z";
const CHECKED_AT = "2026-11-29T10:00:00.000Z";

function conversation(emails = [A, B], statuses = emails.map(() => "awaiting_reply"), overrides = {}) {
  const recipientReplyRecords = emails.map((email, index) => ({
    email, type: "to", status: statuses[index], latestOutboundAt: SENT_AT, latestInboundAt: null,
    latestOutboundMessageId: "sent-1", latestInboundMessageId: null, lastCheckedAt: CHECKED_AT, evidenceFlags: [],
  }));
  const replied = statuses.filter((status) => status === "replied").length;
  return {
    schemaVersion: 2, threadId: "thread-1", accountEmail: ACCOUNT, senderEmail: ACCOUNT, subject: "Interview",
    recipients: emails.map((email) => ({ email, type: "to" })), firstSentAt: SENT_AT, latestSentAt: SENT_AT,
    latestSentMessageId: "sent-1", outboundMessages: [{ gmailMessageId: "sent-1", sentAt: SENT_AT }],
    discoveredAt: CHECKED_AT, lastScannedAt: CHECKED_AT, messageCountAtDiscovery: 1, discoveryFlags: [],
    replyState: replied === emails.length ? "replied" : replied ? "partially_replied" : statuses[0] === "auto_reply" ? "auto_reply" : "awaiting_reply",
    status: "discovered", recipientReplyRecords, lastReplyCheckAt: CHECKED_AT,
    replyCheckStatus: "completed", classificationVersion: 1, ...overrides,
  };
}

function reconcile(record, existing = [], now = new Date("2026-11-29T10:00:00.000Z"), intervalDays = 5) {
  return reconcileFollowUps({ accountEmail: ACCOUNT, conversations: [record], existing, intervalDays, now });
}

test("calculates 1, 3, 5, and 7 day deadlines as elapsed UTC time", () => {
  for (const days of [1, 3, 5, 7]) {
    assert.equal(calculateDueAt(SENT_AT, days), new Date(Date.parse(SENT_AT) + days * 86_400_000).toISOString());
  }
  assert.throws(() => calculateDueAt("bad", 5), /follow_up_deadline_invalid/);
});

test("creates one normalized recipient schedule and is idempotent", () => {
  const record = conversation([" A@Example.NET "]);
  record.recipientReplyRecords[0].email = " A@Example.NET ";
  const first = reconcile(record);
  assert.equal(first.length, 1);
  assert.equal(first[0].recipientEmail, A);
  assert.equal(first[0].status, "due");
  assert.equal(first[0].dueAt, "2026-11-25T10:00:00.000Z");
  assert.deepEqual(reconcile(record, first), first);
  assert.equal(first[0].id, `${ACCOUNT}|thread-1|${A}`);
});

test("partially replied thread schedules only the recipients still awaiting a reply", () => {
  const [replied, awaiting] = reconcile(conversation([A, B], ["replied", "awaiting_reply"]));
  assert.equal(replied.recipientEmail, B);
  assert.equal(awaiting, undefined);
});

test("a later outbound resets a snooze, deadline, and notification history", () => {
  const old = reconcile(conversation([A]), [], new Date("2026-11-21T10:00:00Z"))[0];
  const prior = { ...old, status: "snoozed", snoozedUntil: "2026-12-01T10:00:00Z", lastNotifiedAt: "2026-11-25T10:00:00Z", notificationKey: "old" };
  const changed = conversation([A]);
  changed.recipientReplyRecords[0].latestOutboundAt = "2026-11-28T10:00:00.000Z";
  changed.recipientReplyRecords[0].latestOutboundMessageId = "sent-2";
  const [next] = reconcile(changed, [prior]);
  assert.equal(next.status, "scheduled");
  assert.equal(next.dueAt, "2026-12-03T10:00:00.000Z");
  assert.equal(next.snoozedUntil, null);
  assert.equal(next.lastNotifiedAt, null);
  assert.equal(next.latestOutboundMessageId, "sent-2");
});

test("a reply resolves an existing active follow-up but a closed record remains closed", () => {
  const existing = reconcile(conversation([A]), [], new Date("2026-11-21T10:00:00Z"));
  const [resolved] = reconcile(conversation([A], ["replied"]), existing);
  assert.equal(resolved.status, "resolved");
  const [closed] = reconcile(conversation([A], ["awaiting_reply"]), [{ ...existing[0], status: "closed", dueAt: null }]);
  assert.equal(closed.status, "closed");
});

test("automated replies pause by default and a user override can resume tracking", () => {
  const [paused] = reconcile(conversation([A], ["auto_reply"]));
  assert.equal(paused.status, "paused");
  const resumed = { ...paused, status: "due", dueAt: "2026-11-25T10:00:00.000Z", manualOverride: true };
  const [kept] = reconcile(conversation([A], ["auto_reply"]), [resumed]);
  assert.equal(kept.status, "due");
});

test("an automated reply does not reopen a follow-up the user closed", () => {
  const closed = { ...reconcile(conversation([A]))[0], status: "closed", dueAt: null };
  const [saved] = reconcileFollowUps({ accountEmail: ACCOUNT, conversations: [conversation([A], ["auto_reply"])], existing: [closed], intervalDays: 5, now: new Date("2026-11-29T10:00:00Z") });
  assert.equal(saved.status, "closed");
});

test("unknown and bounced recipients never get a new follow-up schedule", () => {
  assert.deepEqual(reconcile(conversation([A], ["unknown"])), []);
  assert.deepEqual(reconcile(conversation([A], ["bounced"])), []);
});

test("a failed Gmail check preserves the verified follow-up state", () => {
  const existing = reconcile(conversation([A]), [], new Date("2026-11-21T10:00:00Z"));
  const failed = conversation([A], ["awaiting_reply"], { replyCheckStatus: "failed" });
  assert.deepEqual(reconcile(failed, existing), existing);
});

test("disconnect pauses existing schedules and reconnect makes them active again", () => {
  const existing = reconcile(conversation([A]), [], new Date("2026-11-21T10:00:00Z"));
  const paused = reconcile(conversation([A]), existing, new Date("2026-11-22T10:00:00Z"), 5);
  const disconnected = reconcileFollowUps({ accountEmail: ACCOUNT, conversations: [], existing: paused, intervalDays: 5, now: new Date("2026-11-23T00:00:00Z"), accountConnected: false });
  assert.equal(disconnected[0].status, "paused");
  assert.equal(disconnected[0].pauseReason, "account_disconnected");
  const reconnected = reconcileFollowUps({ accountEmail: ACCOUNT, conversations: [conversation([A])], existing: disconnected, intervalDays: 5, now: new Date("2026-11-24T00:00:00Z"), accountConnected: true });
  assert.equal(reconnected[0].status, "scheduled");
});

test("snoozes validate future dates and quiet hours cross midnight in local time", () => {
  const now = new Date(2026, 10, 29, 14, 0, 0);
  assert.ok(Date.parse(calculateSnoozeUntil("tomorrow", now)) > now.getTime());
  assert.equal(validateCustomSnooze("2026-11-30T12:00", now), new Date(2026, 10, 30, 12, 0).toISOString());
  assert.throws(() => validateCustomSnooze("2026-11-28T12:00", now), /follow_up_snooze_time_invalid/);
  assert.equal(isQuietHours(new Date(2026, 10, 29, 23, 30), true, "22:00", "08:00"), true);
  assert.equal(isQuietHours(new Date(2026, 10, 30, 12, 0), true, "22:00", "08:00"), false);
});

test("quiet hours end today for a same-day quiet window", () => {
  const localNow = new Date(2026, 10, 29, 2, 0, 0);
  assert.equal(quietHoursEnd(localNow, "01:00", "08:00").getTime(), new Date(2026, 10, 29, 8, 0, 0).getTime());
});

test("alarms choose the earliest due or snooze deadline", () => {
  const records = reconcile(conversation([A, B]), [], new Date("2026-11-21T10:00:00Z"));
  records[0].dueAt = "2026-12-02T10:00:00.000Z";
  records[1].status = "snoozed";
  records[1].snoozedUntil = "2026-12-01T10:00:00.000Z";
  assert.equal(nextFollowUpAlarm(records, Date.parse("2026-11-21T10:00:00.000Z")), Date.parse("2026-12-01T10:00:00.000Z"));
});
