import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { countConversations, createScanState, getConversationByThreadId, getConversationsByAccount, getDiscoveryScanState, recoverInterruptedReplyChecks, removeConversation, saveDiscoveryScanState, saveReplyCheckState, updateConversation, upsertConversations } from "../src/services/storage/conversationRepository.ts";
import { readSettings, saveSettings } from "../src/services/storage/settings.ts";

const storage = new Map();
const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const savedChrome = globalThis.chrome;

function record(accountEmail, threadId, updates = {}) {
  return {
    schemaVersion: 2,
    threadId,
    accountEmail,
    senderEmail: accountEmail,
    subject: `Subject ${threadId}`,
    recipients: [{ email: "recipient@example.net", type: "to" }],
    firstSentAt: "2026-01-01T10:00:00.000Z",
    latestSentAt: "2026-01-02T10:00:00.000Z",
    latestSentMessageId: `message-${threadId}`,
    outboundMessages: [{ gmailMessageId: `message-${threadId}`, sentAt: "2026-01-02T10:00:00.000Z" }],
    discoveredAt: "2026-01-03T10:00:00.000Z",
    lastScannedAt: "2026-01-03T10:00:00.000Z",
    messageCountAtDiscovery: 2,
    discoveryFlags: [],
    replyState: "unknown",
    status: "discovered",
    recipientReplyRecords: [{ email: "recipient@example.net", type: "to", status: "unknown", latestOutboundAt: "2026-01-02T10:00:00.000Z", latestInboundAt: null, latestOutboundMessageId: `message-${threadId}`, latestInboundMessageId: null, lastCheckedAt: null, evidenceFlags: [] }],
    lastReplyCheckAt: null,
    replyCheckStatus: "pending",
    classificationVersion: 1,
    ...updates,
  };
}

beforeEach(async () => {
  storage.clear();
  delete globalThis.chrome;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
  } });
  await saveSettings({ schemaVersion: 3, preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: false }, onboardingComplete: true });
});

after(() => {
  if (savedStorage === undefined) delete globalThis.localStorage; else Object.defineProperty(globalThis, "localStorage", savedStorage);
  if (savedChrome === undefined) delete globalThis.chrome; else globalThis.chrome = savedChrome;
});

test("bulk upsert is account-scoped, deduplicates by thread, and preserves discovery date", async () => {
  const first = record("me@example.com", "thread-1");
  const inserted = await upsertConversations("ME@example.com", [first, record("me@example.com", "thread-2")]);
  assert.deepEqual(inserted, { total: 2, inserted: 2, updated: 0 });
  const rescan = await upsertConversations("me@example.com", [record("me@example.com", "thread-1", { subject: "Updated subject", discoveredAt: "2026-02-01T00:00:00.000Z", lastScannedAt: "2026-02-01T00:00:00.000Z" })]);
  assert.deepEqual(rescan, { total: 2, inserted: 0, updated: 1 });
  const updated = await getConversationByThreadId("me@example.com", "thread-1");
  assert.equal(updated.subject, "Updated subject");
  assert.equal(updated.discoveredAt, first.discoveredAt);
  assert.equal(await countConversations("me@example.com"), 2);
  assert.deepEqual(await getConversationsByAccount("other@example.com"), []);
});

test("removal affects one thread and does not change settings or another account bucket", async () => {
  await upsertConversations("me@example.com", [record("me@example.com", "thread-1")]);
  await upsertConversations("other@example.com", [record("other@example.com", "thread-1")]);
  await removeConversation("me@example.com", "thread-1");
  assert.equal(await countConversations("me@example.com"), 0);
  assert.equal(await countConversations("other@example.com"), 1);
  const settings = await readSettings();
  assert.equal(settings.preferences.initialScanDays, 30);
  assert.equal(settings.geminiConfiguration.isConfigured, false);
  assert.equal(settings.onboardingComplete, true);
});

test("persists a resumable scan checkpoint separately from preferences", async () => {
  const initial = await createScanState("me@example.com", 90, new Date("2026-02-01T00:00:00.000Z"));
  const state = { ...initial, status: "paused", startedAt: "2026-02-01T00:00:00.000Z", nextPageToken: "page-2", threadsExamined: 25, pagesProcessed: 1 };
  await saveDiscoveryScanState(state);
  assert.deepEqual(await getDiscoveryScanState("ME@example.com"), state);
  assert.equal((await readSettings()).preferences.initialScanDays, 30);
});

test("migrates Phase 3 records in place without losing metadata or preferences", async () => {
  const legacy = record("me@example.com", "legacy-thread");
  legacy.schemaVersion = 1;
  delete legacy.recipientReplyRecords;
  delete legacy.lastReplyCheckAt;
  delete legacy.replyCheckStatus;
  delete legacy.classificationVersion;
  const key = "nudgemail.discovered.v1:me%40example.com";
  storage.set(key, JSON.stringify({ schemaVersion: 1, accountEmail: "me@example.com", conversations: [legacy] }));
  const [migrated] = await getConversationsByAccount("me@example.com");
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.threadId, "legacy-thread");
  assert.equal(migrated.replyState, "unknown");
  assert.equal(migrated.replyCheckStatus, "pending");
  assert.equal(migrated.recipientReplyRecords[0].email, "recipient@example.net");
  assert.equal(JSON.parse(storage.get(key)).schemaVersion, 2);
  assert.equal((await readSettings()).geminiConfiguration.isConfigured, false);
});

test("rescan preserves recipient history and requires a fresh check after a newer outbound", async () => {
  const original = record("me@example.com", "history-thread");
  original.replyState = "replied";
  original.replyCheckStatus = "completed";
  original.recipientReplyRecords[0].status = "replied";
  original.recipientReplyRecords[0].latestInboundAt = "2026-01-04T10:00:00.000Z";
  await upsertConversations("me@example.com", [original]);
  const later = record("me@example.com", "history-thread", {
    latestSentAt: "2026-01-05T10:00:00.000Z",
    latestSentMessageId: "message-new",
    recipients: [{ email: "new@example.net", type: "cc" }],
    recipientReplyRecords: [{ email: "new@example.net", type: "cc", status: "unknown", latestOutboundAt: "2026-01-05T10:00:00.000Z", latestInboundAt: null, latestOutboundMessageId: "message-new", latestInboundMessageId: null, lastCheckedAt: null, evidenceFlags: [] }],
    outboundMessages: [{ gmailMessageId: "message-new", sentAt: "2026-01-05T10:00:00.000Z" }],
  });
  await upsertConversations("me@example.com", [later]);
  const saved = await getConversationByThreadId("me@example.com", "history-thread");
  assert.deepEqual(saved.recipients.map(({ email }) => email).sort(), ["new@example.net", "recipient@example.net"]);
  assert.deepEqual(saved.outboundMessages.map(({ gmailMessageId }) => gmailMessageId).sort(), ["message-history-thread", "message-new"]);
  assert.equal(saved.replyState, "unknown");
  assert.equal(saved.replyCheckStatus, "pending");
  assert.equal(saved.recipientReplyRecords.find(({ email }) => email === "recipient@example.net").status, "replied");
  assert.equal(saved.recipientReplyRecords.find(({ email }) => email === "new@example.net").status, "unknown");
  assert.ok(saved.recipientReplyRecords.find(({ email }) => email === "new@example.net").evidenceFlags.includes("recipient_added_recheck"));
});

test("reopening after interruption pauses the run and preserves the last verified reply state", async () => {
  const initial = record("me@example.com", "interrupted-thread");
  await upsertConversations("me@example.com", [initial]);
  await updateConversation("me@example.com", "interrupted-thread", {
    replyState: "replied", replyCheckStatus: "running", lastReplyCheckAt: "2026-01-04T10:00:00.000Z",
    recipientReplyRecords: [{ ...initial.recipientReplyRecords[0], status: "replied", latestInboundAt: "2026-01-03T10:00:00.000Z" }],
  });
  await saveReplyCheckState({ schemaVersion: 1, accountEmail: "me@example.com", status: "running", startedAt: "2026-01-04T11:00:00.000Z", updatedAt: "2026-01-04T11:00:00.000Z", pendingThreadIds: ["interrupted-thread"], threadsChecked: 0, repliesDetected: 0, partiallyReplied: 0, failedChecks: 0 });
  const state = await recoverInterruptedReplyChecks("me@example.com");
  const conversation = await getConversationByThreadId("me@example.com", "interrupted-thread");
  assert.equal(state.status, "paused");
  assert.equal(conversation.replyCheckStatus, "pending");
  assert.equal(conversation.replyState, "replied");
  assert.equal(conversation.lastReplyCheckAt, "2026-01-04T10:00:00.000Z");
});

test("surfaces local storage failures instead of silently clearing discovery data", async () => {
  globalThis.chrome = { storage: { local: { get: async () => { throw new Error("unavailable"); }, set: async () => { throw new Error("unavailable"); } } } };
  await assert.rejects(getConversationsByAccount("me@example.com"), /unavailable/);
});
