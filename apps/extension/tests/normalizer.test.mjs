import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeThreadMetadata } from "../src/services/gmail/discovery/normalizer.ts";

const ACCOUNT = "Me@Example.com";
const CUTOFF = "2026-01-01T00:00:00.000Z";
const STARTED = "2026-01-31T00:00:00.000Z";
const DISCOVERED = "2026-01-31T00:01:00.000Z";

function message(id, sentAt, headers, extra = {}) {
  return {
    id,
    threadId: "thread-1",
    labelIds: ["SENT"],
    internalDate: String(Date.parse(sentAt)),
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
    ...extra,
  };
}

function normalize(messages) {
  return normalizeThreadMetadata({
    requestedThreadId: "thread-1",
    thread: { id: "thread-1", messages },
    accountEmail: ACCOUNT,
    cutoffAt: CUTOFF,
    scanStartedAt: STARTED,
    discoveredAt: DISCOVERED,
    lastScannedAt: DISCOVERED,
  });
}

test("groups multiple sent messages, parses display names, deduplicates recipients, and ignores inbound messages", () => {
  const first = message("gmail-id-1", "2026-01-10T10:00:00Z", {
    From: '"Nudge, Sender" <Me@Example.com>',
    To: 'Recruiter Name <recruiter@example.com>, me@example.com',
    Subject: "Interview follow-up",
    "Message-ID": "<msg-1@example.com>",
  });
  const latest = message("gmail-id-2", "2026-01-12T10:00:00Z", {
    From: "Me <me@example.com>",
    To: "Recruiter Name <RECRUITER@example.com>",
    Cc: "colleague@example.com",
    Bcc: "hidden@example.com, colleague@example.com",
    Subject: "Interview follow-up",
    "Message-ID": "<msg-2@example.com>",
    "In-Reply-To": "<reply@example.com>",
    References: "<first@example.com> <reply@example.com>",
  }, { snippet: "must not persist", payload: { headers: Object.entries({ From: "Me <me@example.com>", To: "Recruiter Name <RECRUITER@example.com>", Cc: "colleague@example.com", Bcc: "hidden@example.com, colleague@example.com", Subject: "Interview follow-up", "Message-ID": "<msg-2@example.com>", "In-Reply-To": "<reply@example.com>", References: "<first@example.com> <reply@example.com>" }).map(([name, value]) => ({ name, value })), parts: [{ body: { data: "body must not persist" } }] } });
  const inbound = { id: "inbound-1", labelIds: ["INBOX"], internalDate: String(Date.parse("2026-01-13T10:00:00Z")), payload: { headers: [{ name: "From", value: "recruiter@example.com" }] } };

  const result = normalize([first, inbound, latest]);
  assert.deepEqual(result.warnings, []);
  assert.ok(result.conversation);
  assert.equal(result.conversation.accountEmail, "me@example.com");
  assert.equal(result.conversation.senderEmail, "me@example.com");
  assert.equal(result.conversation.firstSentAt, "2026-01-10T10:00:00.000Z");
  assert.equal(result.conversation.latestSentAt, "2026-01-12T10:00:00.000Z");
  assert.equal(result.conversation.latestSentMessageId, "gmail-id-2");
  assert.deepEqual(result.conversation.outboundMessages.map((item) => item.gmailMessageId), ["gmail-id-1", "gmail-id-2"]);
  assert.deepEqual(result.conversation.recipients, [
    { email: "recruiter@example.com", type: "to" },
    { email: "colleague@example.com", type: "cc" },
    { email: "hidden@example.com", type: "bcc" },
  ]);
  assert.equal(result.conversation.messageCountAtDiscovery, 3);
  assert.equal(result.conversation.replyState, "unknown");
  assert.equal(result.conversation.status, "discovered");
  assert.equal(result.conversation.outboundMessages[1].references, "<first@example.com> <reply@example.com>");
  assert.equal(JSON.stringify(result.conversation).includes("must not persist"), false);
  assert.equal(JSON.stringify(result.conversation).includes("body must not persist"), false);
  assert.equal("snippet" in result.conversation, false);
});

test("keeps mailing-list, automated, bulk and no-reply signals as flags rather than filtering them out", () => {
  const sent = message("auto-1", "2026-01-15T10:00:00Z", {
    From: "no-reply@example.com",
    To: "person@example.net",
    "Auto-Submitted": "auto-generated",
    Precedence: "bulk",
    "List-Id": "<updates.example.com>",
  });
  const result = normalize([sent]);
  assert.ok(result.conversation);
  assert.deepEqual(result.conversation.discoveryFlags, ["auto_submitted", "date_header_missing", "mailing_list", "missing_subject", "no_reply_sender", "precedence_bulk"]);
});

test("skips self-only recipients and reports a safe warning", () => {
  const result = normalize([message("self", "2026-01-10T10:00:00Z", { From: "me@example.com", To: "Me <ME@example.com>" })]);
  assert.equal(result.conversation, undefined);
  assert.deepEqual(result.warnings, ["self_only_recipients"]);
});

test("records parse warnings while preserving valid external recipients", () => {
  const result = normalize([message("partial", "2026-01-10T10:00:00Z", { From: "me@example.com", To: "valid@example.com, malformed recipient" })]);
  assert.equal(result.conversation.recipients[0].email, "valid@example.com");
  assert.ok(result.conversation.discoveryFlags.includes("recipient_parse_failed"));
  assert.deepEqual(result.warnings, ["recipient_parse_failed"]);
});

test("handles missing subject, Date fallback, and unavailable timestamps", () => {
  const noSubjectNoDate = { id: "missing", labelIds: ["SENT"], internalDate: String(Date.parse("2026-01-11T10:00:00Z")), payload: { headers: [{ name: "From", value: "me@example.com" }, { name: "To", value: "other@example.com" }] } };
  const missingInternal = { id: "fallback", labelIds: ["SENT"], payload: { headers: [{ name: "From", value: "me@example.com" }, { name: "To", value: "other@example.com" }, { name: "Date", value: "Sun, 11 Jan 2026 10:00:00 +0000" }] } };
  const result = normalize([noSubjectNoDate, missingInternal]);
  assert.equal(result.conversation.subject, "(No subject)");
  assert.equal(result.conversation.outboundMessages[0].sentAt, "2026-01-11T10:00:00.000Z");
  assert.ok(result.conversation.discoveryFlags.includes("missing_subject"));
  assert.ok(result.conversation.discoveryFlags.includes("date_header_missing"));
  assert.ok(result.conversation.discoveryFlags.includes("date_header_fallback"));
  const withoutTime = normalize([{ id: "no-time", labelIds: ["SENT"], payload: { headers: [{ name: "From", value: "me@example.com" }, { name: "To", value: "other@example.com" }] } }]);
  assert.equal(withoutTime.conversation, undefined);
  assert.deepEqual(withoutTime.warnings, ["missing_timestamp"]);
});

test("does not accept a thread whose response ID differs from the requested ID", () => {
  const result = normalizeThreadMetadata({ requestedThreadId: "thread-1", thread: { id: "other-thread", messages: [] }, accountEmail: ACCOUNT, cutoffAt: CUTOFF, scanStartedAt: STARTED, discoveredAt: DISCOVERED, lastScannedAt: DISCOVERED });
  assert.deepEqual(result, { warnings: ["invalid_thread_metadata"] });
});
