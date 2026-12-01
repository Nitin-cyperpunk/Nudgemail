import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { processDueFollowUps, refreshFollowUpAlarm } from "../src/services/followUp/service.ts";
import { followUpId, getFollowUpsByAccount, upsertFollowUps } from "../src/services/storage/followUpRepository.ts";
import { saveSettings } from "../src/services/storage/settings.ts";

const ACCOUNT = "me@example.com";
const storage = new Map();
const alarms = new Map();
const notifications = [];
const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const savedChrome = globalThis.chrome;

function dueRecord(updates = {}) {
  return { schemaVersion: 1, id: followUpId(ACCOUNT, "thread-1", "person@example.net"), accountEmail: ACCOUNT, threadId: "thread-1", recipientEmail: "person@example.net",
    status: "due", intervalDays: 5, latestOutboundAt: "2026-11-20T10:00:00.000Z", latestOutboundMessageId: "sent-1",
    dueAt: "2026-11-25T10:00:00.000Z", snoozedUntil: null, lastNotifiedAt: null, notificationKey: null,
    verificationRetryAt: null, verificationFailures: 0, createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:00:00.000Z", ...updates };
}

function mockChrome(permission = true) {
  return {
    alarms: {
      clear: async (name) => alarms.delete(name),
      create: (name, info) => alarms.set(name, info),
      onAlarm: { addListener() {} },
    },
    permissions: { contains: async () => permission, request: async () => permission, onRemoved: { addListener() {} } },
    notifications: {
      create: (id, options, callback) => { notifications.push({ id, options }); callback(); },
      clear: async () => true,
      onClicked: { addListener() {} },
    },
    runtime: { getURL: (path) => `chrome-extension://test/${path}`, lastError: undefined, onStartup: { addListener() {} }, onInstalled: { addListener() {} } },
  };
}

beforeEach(async () => {
  storage.clear(); alarms.clear(); notifications.length = 0;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) } });
  globalThis.chrome = mockChrome(true);
  await saveSettings({ schemaVersion: 2, preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: true, notificationsEnabled: true, quietHoursEnabled: false, quietHoursStart: "22:00", quietHoursEnd: "08:00" }, onboardingComplete: true, account: { emailAddress: ACCOUNT, connectedAt: "2026-11-20T00:00:00Z", lastVerifiedAt: "2026-11-20T00:00:00Z", status: "connected" } });
  await upsertFollowUps(ACCOUNT, [dueRecord()]);
});

after(() => {
  if (savedStorage) Object.defineProperty(globalThis, "localStorage", savedStorage); else delete globalThis.localStorage;
  if (savedChrome === undefined) delete globalThis.chrome; else globalThis.chrome = savedChrome;
});

test("due reminders are reverified before one privacy-safe grouped notification", async () => {
  let verified = 0;
  await processDueFollowUps({ now: () => new Date("2026-11-29T10:00:00.000Z"), verify: async () => { verified++; } });
  assert.equal(verified, 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].id, "nudgemail-follow-up-reminder");
  assert.equal(notifications[0].options.title, "NudgeMail — Follow-up reminder");
  assert.equal(notifications[0].options.message, "You have a conversation ready for follow-up.");
  assert.equal(notifications[0].options.message.includes("person@example.net"), false);
  assert.equal((await getFollowUpsByAccount(ACCOUNT))[0].lastNotifiedAt, "2026-11-29T10:00:00.000Z");
});

test("a failed Gmail verification defers notification and schedules a bounded retry", async () => {
  await processDueFollowUps({ now: () => new Date("2026-11-29T10:00:00.000Z"), verify: async () => { throw new Error("network"); } });
  assert.equal(notifications.length, 0);
  const [saved] = await getFollowUpsByAccount(ACCOUNT);
  assert.equal(saved.status, "due");
  assert.equal(saved.lastNotifiedAt, null);
  assert.equal(saved.verificationRetryAt, "2026-11-29T11:00:00.000Z");
  assert.equal(alarms.get("nudgemail-follow-up-check").when, Date.parse("2026-11-29T11:00:00.000Z"));
});

test("stops background retries after the retry limit while keeping the due item visible", async () => {
  await upsertFollowUps(ACCOUNT, [dueRecord({ verificationFailures: 23 })]);
  await processDueFollowUps({ now: () => new Date("2026-11-29T10:00:00.000Z"), verify: async () => { throw new Error("network"); } });
  const [saved] = await getFollowUpsByAccount(ACCOUNT);
  assert.equal(saved.status, "due");
  assert.equal(saved.verificationFailures, 24);
  assert.equal(saved.verificationRetryAt, null);
  assert.equal(notifications.length, 0);
  assert.equal(alarms.has("nudgemail-follow-up-check"), false);
});

test("quiet hours defer desktop notification without changing the due timestamp", async () => {
  const localNow = new Date(2026, 10, 29, 23, 0, 0);
  const before = (await getFollowUpsByAccount(ACCOUNT))[0].dueAt;
  const settings = { schemaVersion: 2, preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: true, notificationsEnabled: true, quietHoursEnabled: true, quietHoursStart: "22:00", quietHoursEnd: "08:00" }, onboardingComplete: true, account: { emailAddress: ACCOUNT, connectedAt: "x", lastVerifiedAt: "x", status: "connected" } };
  await saveSettings(settings);
  await processDueFollowUps({ now: () => localNow, verify: async () => {} });
  assert.equal(notifications.length, 0);
  assert.equal((await getFollowUpsByAccount(ACCOUNT))[0].dueAt, before);
  assert.equal(alarms.get("nudgemail-follow-up-check").when, new Date(2026, 10, 30, 8, 0, 0).getTime());
});

test("schedule restoration maintains just one alarm for the earliest active time", async () => {
  const due = dueRecord({ status: "scheduled", dueAt: "2026-12-05T10:00:00.000Z" });
  const snoozed = dueRecord({ threadId: "thread-2", recipientEmail: "other@example.net", id: followUpId(ACCOUNT, "thread-2", "other@example.net"), status: "snoozed", snoozedUntil: "2026-12-02T10:00:00.000Z" });
  await upsertFollowUps(ACCOUNT, [due, snoozed]);
  await refreshFollowUpAlarm(new Date("2026-11-29T10:00:00.000Z"));
  assert.equal(alarms.size, 1);
  assert.equal(alarms.get("nudgemail-follow-up-check").when, Date.parse("2026-12-02T10:00:00.000Z"));
});
