import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { GmailApiError } from "../src/services/gmail/client.ts";
import { checkTrackedConversation, getReplyState, runReplyChecks } from "../src/services/gmail/replyDetection/service.ts";
import { getConversationByThreadId, updateConversation, upsertConversations } from "../src/services/storage/conversationRepository.ts";

const ACCOUNT = "me@example.com";
const storage = new Map();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function record(threadId) {
  return {
    schemaVersion: 2, threadId, accountEmail: ACCOUNT, senderEmail: ACCOUNT, subject: "Subject",
    recipients: [{ email: "person@example.net", type: "to" }], firstSentAt: "2026-11-20T10:00:00.000Z",
    latestSentAt: "2026-11-20T10:00:00.000Z", latestSentMessageId: `sent-${threadId}`,
    outboundMessages: [{ gmailMessageId: `sent-${threadId}`, messageIdHeader: `<sent-${threadId}@example.com>`, sentAt: "2026-11-20T10:00:00.000Z" }],
    discoveredAt: "2026-11-21T00:00:00.000Z", lastScannedAt: "2026-11-21T00:00:00.000Z", messageCountAtDiscovery: 1,
    discoveryFlags: [], replyState: "unknown", status: "discovered",
    recipientReplyRecords: [{ email: "person@example.net", type: "to", status: "unknown", latestOutboundAt: "2026-11-20T10:00:00.000Z", latestInboundAt: null, latestOutboundMessageId: `sent-${threadId}`, latestInboundMessageId: null, lastCheckedAt: null, evidenceFlags: [] }],
    lastReplyCheckAt: null, replyCheckStatus: "pending", classificationVersion: 1,
  };
}

beforeEach(async () => {
  storage.clear();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) } });
  await upsertConversations(ACCOUNT, [record("thread-1")]);
});

after(() => {
  if (originalStorage) Object.defineProperty(globalThis, "localStorage", originalStorage);
  else delete globalThis.localStorage;
});

test("a manual per-conversation check persists only verified classification metadata", async () => {
  const updated = await checkTrackedConversation(ACCOUNT, "thread-1", {
    now: () => new Date("2026-11-29T12:00:00Z"),
    fetchThread: async () => ({ id: "thread-1", messages: [
      { id: "sent-thread-1", labelIds: ["SENT"], internalDate: String(Date.parse("2026-11-20T10:00:00Z")), payload: { headers: [{ name: "From", value: ACCOUNT }, { name: "To", value: "person@example.net" }, { name: "Message-ID", value: "<sent-thread-1@example.com>" }] } },
      { id: "reply-1", labelIds: ["INBOX"], internalDate: String(Date.parse("2026-11-22T10:00:00Z")), payload: { headers: [{ name: "From", value: "Person <PERSON@example.net>" }] } },
    ] }),
  });
  assert.equal(updated.replyState, "replied");
  assert.equal(updated.recipientReplyRecords[0].status, "replied");
  assert.equal(updated.lastReplyCheckAt, "2026-11-29T12:00:00.000Z");
  assert.equal(updated.recipientReplyRecords[0].latestInboundMessageId, "reply-1");
  assert.equal("snippet" in updated, false);
});

test("a failed API check preserves a previous verified state", async () => {
  const verified = record("thread-1");
  verified.replyState = "replied";
  verified.replyCheckStatus = "completed";
  verified.lastReplyCheckAt = "2026-11-25T12:00:00Z";
  verified.recipientReplyRecords[0].status = "replied";
  verified.recipientReplyRecords[0].latestInboundAt = "2026-11-24T12:00:00Z";
  await updateConversation(ACCOUNT, "thread-1", verified);
  await assert.rejects(checkTrackedConversation(ACCOUNT, "thread-1", { fetchThread: async () => { throw new GmailApiError(403, "forbidden"); } }), /forbidden/);
  const saved = await getConversationByThreadId(ACCOUNT, "thread-1");
  assert.equal(saved.replyState, "replied");
  assert.equal(saved.recipientReplyRecords[0].status, "replied");
  assert.equal(saved.lastReplyCheckAt, "2026-11-25T12:00:00Z");
  assert.equal(saved.replyCheckStatus, "failed");
  assert.equal(saved.replyCheckErrorCode, "forbidden");
});

test("a cancelled bulk check resumes only the remaining conversations", async () => {
  await upsertConversations(ACCOUNT, [record("thread-2"), record("thread-3")]);
  const controller = new AbortController();
  const visited = [];
  const dependencies = {
    now: () => new Date("2026-11-29T12:00:00Z"),
    checkOne: async (_account, threadId) => { visited.push(threadId); return { ...record(threadId), replyState: "replied" }; },
  };
  const first = await runReplyChecks({ accountEmail: ACCOUNT, signal: controller.signal, dependencies, onProgress: (state) => { if (state.threadsChecked === 2) controller.abort(); } });
  assert.equal(first.status, "cancelled");
  assert.deepEqual(first.pendingThreadIds, ["thread-3"]);
  assert.equal(first.threadsChecked, 2);
  const resumed = await runReplyChecks({ accountEmail: ACCOUNT, resume: true, dependencies });
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.threadsChecked, 3);
  assert.equal(resumed.repliesDetected, 3);
  assert.deepEqual(visited.sort(), ["thread-1", "thread-2", "thread-3"]);
  assert.equal((await getReplyState(ACCOUNT)).pendingThreadIds.length, 0);
});

test("a failed thread does not block checking the other tracked threads", async () => {
  await upsertConversations(ACCOUNT, [record("thread-2")]);
  const state = await runReplyChecks({
    accountEmail: ACCOUNT,
    dependencies: {
      now: () => new Date("2026-11-29T12:00:00Z"),
      checkOne: async (_account, threadId) => { if (threadId === "thread-1") throw new Error("failed"); return { ...record(threadId), replyState: "awaiting_reply" }; },
    },
  });
  assert.equal(state.status, "completed");
  assert.equal(state.failedChecks, 1);
  assert.equal(state.threadsChecked, 2);
});
