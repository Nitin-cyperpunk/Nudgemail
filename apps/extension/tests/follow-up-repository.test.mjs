import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { followUpId, getFollowUpsByAccount, markFollowUpsNotified, removeFollowUpsForConversation, upsertFollowUps } from "../src/services/storage/followUpRepository.ts";

const ACCOUNT = "me@example.com";
const storage = new Map();
const saved = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function record(accountEmail = ACCOUNT, threadId = "thread-1", recipientEmail = "person@example.net") {
  return { schemaVersion: 1, id: followUpId(accountEmail, threadId, recipientEmail), accountEmail, threadId, recipientEmail,
    status: "scheduled", intervalDays: 5, latestOutboundAt: "2026-11-20T10:00:00.000Z", latestOutboundMessageId: "sent-1",
    dueAt: "2026-11-25T10:00:00.000Z", snoozedUntil: null, lastNotifiedAt: null, notificationKey: null,
    verificationRetryAt: null, verificationFailures: 0, createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:00:00.000Z" };
}

beforeEach(() => {
  storage.clear();
  delete globalThis.chrome;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
  } });
});

after(() => {
  if (saved) Object.defineProperty(globalThis, "localStorage", saved); else delete globalThis.localStorage;
});

test("uses a stable normalized composite identifier and account-isolated buckets", async () => {
  assert.equal(followUpId("ME@example.com", "thread-1", " PERSON@EXAMPLE.NET "), followUpId(ACCOUNT, "thread-1", "person@example.net"));
  await upsertFollowUps(ACCOUNT, [record(), record(ACCOUNT, "thread-2")]);
  await upsertFollowUps("other@example.com", [record("other@example.com")]);
  assert.deepEqual((await getFollowUpsByAccount(ACCOUNT)).map(({ threadId }) => threadId), ["thread-1", "thread-2"]);
  assert.deepEqual((await getFollowUpsByAccount("other@example.com")).map(({ threadId }) => threadId), ["thread-1"]);
});

test("upsert deduplicates and updates a schedule without touching another record", async () => {
  const first = record();
  await upsertFollowUps(ACCOUNT, [first, first]);
  await upsertFollowUps(ACCOUNT, [{ ...first, status: "snoozed", snoozedUntil: "2026-11-27T10:00:00.000Z" }]);
  const [savedRecord] = await getFollowUpsByAccount(ACCOUNT);
  assert.equal(savedRecord.status, "snoozed");
  assert.equal((await getFollowUpsByAccount(ACCOUNT)).length, 1);
});

test("notification history updates only the requested due records", async () => {
  const due = { ...record(), status: "due" };
  const later = record(ACCOUNT, "thread-2", "other@example.net");
  await upsertFollowUps(ACCOUNT, [due, later]);
  await markFollowUpsNotified(ACCOUNT, [due.id], "2026-11-26T10:00:00.000Z", "grouped-id");
  const savedRecords = await getFollowUpsByAccount(ACCOUNT);
  assert.equal(savedRecords.find(({ id }) => id === due.id).lastNotifiedAt, "2026-11-26T10:00:00.000Z");
  assert.equal(savedRecords.find(({ id }) => id === due.id).notificationKey, "grouped-id");
  assert.equal(savedRecords.find(({ id }) => id === later.id).lastNotifiedAt, null);
});

test("removal of a tracked thread removes only its schedules", async () => {
  const first = record();
  const second = record(ACCOUNT, "thread-2");
  await upsertFollowUps(ACCOUNT, [first, second]);
  await upsertFollowUps("other@example.com", [record("other@example.com")]);
  await removeFollowUpsForConversation(ACCOUNT, "thread-1");
  assert.deepEqual((await getFollowUpsByAccount(ACCOUNT)).map(({ threadId }) => threadId), ["thread-2"]);
  assert.equal((await getFollowUpsByAccount("other@example.com")).length, 1);
});
