import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyThreadReplies } from "../src/services/gmail/replyDetection/classifier.ts";

const ACCOUNT = "me@example.com";
const R1 = "recruiter1@example.net";
const R2 = "recruiter2@example.net";
const R3 = "recruiter3@example.net";

function msg(id, sender, at, to = [], headers = {}, labelIds = ["INBOX"]) {
  const allHeaders = { From: sender, ...(to.length ? { To: to.join(", ") } : {}), ...headers };
  return {
    id,
    labelIds,
    internalDate: at === null ? undefined : String(Date.parse(at)),
    payload: { headers: Object.entries(allHeaders).map(([name, value]) => ({ name, value })) },
  };
}

function conversation(recipients = [R1, R2, R3]) {
  return {
    schemaVersion: 2,
    threadId: "thread-1",
    accountEmail: ACCOUNT,
    senderEmail: ACCOUNT,
    subject: "Interview",
    recipients: recipients.map((email) => ({ email, type: "to" })),
    firstSentAt: "2026-11-20T10:00:00.000Z",
    latestSentAt: "2026-11-20T10:00:00.000Z",
    latestSentMessageId: "sent-1",
    outboundMessages: [{ gmailMessageId: "sent-1", messageIdHeader: "<sent-1@example.com>", sentAt: "2026-11-20T10:00:00.000Z" }],
    discoveredAt: "2026-11-21T00:00:00.000Z",
    lastScannedAt: "2026-11-21T00:00:00.000Z",
    messageCountAtDiscovery: 1,
    discoveryFlags: [],
    replyState: "unknown",
    status: "discovered",
    recipientReplyRecords: recipients.map((email) => ({ email, type: "to", status: "unknown", latestOutboundAt: "2026-11-20T10:00:00.000Z", latestInboundAt: null, latestOutboundMessageId: "sent-1", latestInboundMessageId: null, lastCheckedAt: null, evidenceFlags: [] })),
    lastReplyCheckAt: null,
    replyCheckStatus: "pending",
    classificationVersion: 1,
  };
}

function classify(messages, opts = {}) {
  const record = conversation(opts.recipients);
  return classifyThreadReplies({ thread: { id: record.threadId, messages }, conversation: record, checkedAt: "2026-11-29T00:00:00.000Z" });
}

const sent = (recipients = [R1, R2, R3], at = "2026-11-20T10:00:00Z", id = "sent-1", headers = {}) => msg(id, ACCOUNT, at, recipients, { "Message-ID": `<${id}@example.com>`, ...headers }, ["SENT"]);

test("classifies only the matching recipient as replied in a multi-recipient thread", () => {
  const result = classify([sent(), msg("reply-1", R1, "2026-11-22T10:00:00Z")]);
  assert.deepEqual(Object.fromEntries(result.recipientReplyRecords.map(({ email, status }) => [email, status])), {
    [R1]: "replied", [R2]: "awaiting_reply", [R3]: "awaiting_reply",
  });
  assert.equal(result.replyState, "partially_replied");
  assert.equal(result.recipientReplyRecords[0].latestInboundMessageId, "reply-1");
});

test("marks all relevant recipients replied only when each has a post-send response", () => {
  const result = classify([sent(), msg("reply-1", R1, "2026-11-22T10:00:00Z"), msg("reply-2", R2, "2026-11-22T11:00:00Z"), msg("reply-3", R3, "2026-11-22T12:00:00Z")]);
  assert.equal(result.replyState, "replied");
  assert.ok(result.recipientReplyRecords.every(({ status }) => status === "replied"));
});

test("a reply before a later outbound does not count for that recipient", () => {
  const later = sent([R1], "2026-11-23T10:00:00Z", "sent-2");
  const result = classify([sent([R1]), msg("reply-1", R1, "2026-11-22T10:00:00Z"), later], { recipients: [R1] });
  assert.equal(result.recipientReplyRecords[0].status, "awaiting_reply");
  assert.equal(result.recipientReplyRecords[0].latestOutboundMessageId, "sent-2");
  assert.equal(result.recipientReplyRecords[0].latestInboundMessageId, "reply-1");
});

test("ignores the account's own messages and senders outside the tracked recipient list", () => {
  const result = classify([sent(), msg("own", ACCOUNT, "2026-11-22T10:00:00Z"), msg("other", "stranger@example.net", "2026-11-22T11:00:00Z")]);
  assert.ok(result.recipientReplyRecords.every(({ status }) => status === "awaiting_reply"));
  assert.equal(result.replyState, "awaiting_reply");
});

test("uses internalDate rather than the Date header for ordering", () => {
  const result = classify([sent([R1]), msg("old", R1, "2026-11-19T10:00:00Z", [], { Date: "Sun, 29 Nov 2026 10:00:00 GMT" })], { recipients: [R1] });
  assert.equal(result.recipientReplyRecords[0].status, "awaiting_reply");
});

test("preserves an unknown state when a matching inbound message lacks internalDate", () => {
  const result = classify([sent([R1]), msg("no-date", R1, null)], { recipients: [R1] });
  assert.equal(result.recipientReplyRecords[0].status, "unknown");
  assert.ok(result.recipientReplyRecords[0].evidenceFlags.includes("inbound_timestamp_missing"));
});

test("does not treat an out-of-office response as a human reply", () => {
  const result = classify([sent([R1]), msg("auto", R1, "2026-11-22T10:00:00Z", [], { "Auto-Submitted": "auto-replied" })], { recipients: [R1] });
  assert.equal(result.recipientReplyRecords[0].status, "auto_reply");
  assert.equal(result.replyState, "auto_reply");
});

test("recognizes a clear out-of-office subject without fetching a body", () => {
  const result = classify([sent([R1]), msg("auto", R1, "2026-11-22T10:00:00Z", [], { Subject: "Automatic reply: Out of office until Monday" })], { recipients: [R1] });
  assert.equal(result.recipientReplyRecords[0].status, "auto_reply");
});

test("flags a correlated delivery failure as bounced for a single-recipient message", () => {
  const result = classify([
    sent([R1], "2026-11-20T10:00:00Z", "sent-1"),
    msg("bounce", "Mail Delivery Subsystem <mailer-daemon@example.com>", "2026-11-21T10:00:00Z", [], {
      "In-Reply-To": "<sent-1@example.com>", "Subject": "Delivery Status Notification (Failure)",
      "Content-Type": "multipart/report; report-type=delivery-status",
    }),
  ], { recipients: [R1] });
  assert.equal(result.recipientReplyRecords[0].status, "bounced");
  assert.ok(result.recipientReplyRecords[0].evidenceFlags.includes("delivery_failure_metadata"));
});

test("keeps a human reply, a recipient-specific bounce, and an awaiting recipient distinct", () => {
  const result = classify([
    sent([R1, R2, R3]),
    msg("reply-1", R1, "2026-11-21T10:00:00Z"),
    sent([R2], "2026-11-22T10:00:00Z", "sent-2"),
    msg("bounce-2", "mailer-daemon@example.com", "2026-11-23T10:00:00Z", [], {
      "In-Reply-To": "<sent-2@example.com>", "Subject": "Delivery failure",
      "Content-Type": "multipart/report; report-type=delivery-status",
    }),
  ]);
  const statuses = Object.fromEntries(result.recipientReplyRecords.map(({ email, status }) => [email, status]));
  assert.deepEqual(statuses, { [R1]: "replied", [R2]: "bounced", [R3]: "awaiting_reply" });
  assert.equal(result.replyState, "partially_replied");
});

test("keeps a multi-recipient delivery failure unknown when metadata cannot identify the target", () => {
  const result = classify([
    sent([R1, R2, R3]),
    msg("bounce", "mailer-daemon@example.com", "2026-11-21T10:00:00Z", [], {
      "In-Reply-To": "<sent-1@example.com>", "Subject": "Delivery failure",
      "Content-Type": "multipart/report; report-type=delivery-status",
    }),
  ]);
  assert.equal(result.replyState, "unknown");
  assert.ok(result.recipientReplyRecords.every(({ status }) => status === "unknown"));
});

test("keeps an uncorrelated delivery notice unknown instead of treating it as a clean wait", () => {
  const result = classify([
    sent([R1]),
    msg("bounce", "mailer-daemon@example.com", "2026-11-21T10:00:00Z", [], {
      "Subject": "Delivery failure", "Content-Type": "multipart/report; report-type=delivery-status",
    }),
  ], { recipients: [R1] });
  assert.equal(result.recipientReplyRecords[0].status, "unknown");
  assert.ok(result.recipientReplyRecords[0].evidenceFlags.includes("bounce_recipient_ambiguous"));
});

test("does not make a guess when thread metadata is incomplete", () => {
  const record = conversation([R1]);
  record.recipientReplyRecords[0].latestOutboundAt = "2026-11-20T10:00:00.000Z";
  record.recipientReplyRecords[0].latestInboundAt = "2026-11-21T10:00:00.000Z";
  const result = classifyThreadReplies({ thread: { id: record.threadId, messages: [{ id: "bad", labelIds: ["INBOX"] }] }, conversation: record });
  assert.equal(result.replyState, "unknown");
  assert.equal(result.recipientReplyRecords[0].status, "unknown");
  assert.equal(result.recipientReplyRecords[0].latestOutboundAt, "2026-11-20T10:00:00.000Z");
  assert.equal(result.recipientReplyRecords[0].latestInboundAt, "2026-11-21T10:00:00.000Z");
});

test("does not count a reply when the tracked recipient is absent from current sent headers", () => {
  const result = classify([
    sent([R2], "2026-11-20T10:00:00Z", "sent-to-r2"),
    msg("reply-1", R1, "2026-11-21T10:00:00Z"),
  ], { recipients: [R1] });
  assert.equal(result.replyState, "unknown");
  const recipient = result.recipientReplyRecords.find(({ email }) => email === R1);
  assert.equal(recipient?.status, "unknown");
  assert.ok(recipient?.evidenceFlags.includes("outbound_recipient_unverified"));
});

test("metadata output contains no response bodies or snippets", () => {
  const result = classify([sent([R1]), { ...msg("reply", R1, "2026-11-22T10:00:00Z"), snippet: "private snippet", payload: { headers: [{ name: "From", value: R1 }], body: "private body" } }], { recipients: [R1] });
  assert.equal(JSON.stringify(result).includes("private snippet"), false);
  assert.equal(JSON.stringify(result).includes("private body"), false);
});
