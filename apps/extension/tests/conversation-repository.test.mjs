import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { countConversations, createScanState, getConversationByThreadId, getConversationsByAccount, getDiscoveryScanState, removeConversation, saveDiscoveryScanState, upsertConversations } from "../src/services/storage/conversationRepository.ts";
import { readSettings, saveSettings } from "../src/services/storage/settings.ts";

const storage = new Map();
const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const savedChrome = globalThis.chrome;

function record(accountEmail, threadId, updates = {}) {
  return {
    schemaVersion: 1,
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
  await saveSettings({ schemaVersion: 1, preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: false }, onboardingComplete: true, geminiApiKey: "local-key" });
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
  assert.equal(settings.geminiApiKey, "local-key");
  assert.equal(settings.onboardingComplete, true);
});

test("persists a resumable scan checkpoint separately from preferences", async () => {
  const initial = await createScanState("me@example.com", 90, new Date("2026-02-01T00:00:00.000Z"));
  const state = { ...initial, status: "paused", startedAt: "2026-02-01T00:00:00.000Z", nextPageToken: "page-2", threadsExamined: 25, pagesProcessed: 1 };
  await saveDiscoveryScanState(state);
  assert.deepEqual(await getDiscoveryScanState("ME@example.com"), state);
  assert.equal((await readSettings()).preferences.initialScanDays, 30);
});

test("surfaces local storage failures instead of silently clearing discovery data", async () => {
  globalThis.chrome = { storage: { local: { get: async () => { throw new Error("unavailable"); }, set: async () => { throw new Error("unavailable"); } } } };
  await assert.rejects(getConversationsByAccount("me@example.com"), /unavailable/);
});
