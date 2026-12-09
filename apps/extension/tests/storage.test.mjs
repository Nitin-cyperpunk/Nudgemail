import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readSettings, saveSettings } from "../src/services/storage/settings.ts";

const storage = new Map();
const previousStorage = globalThis.localStorage;

before(() => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, String(value)); },
    },
  });
});

after(() => {
  if (previousStorage === undefined) delete globalThis.localStorage;
  else Object.defineProperty(globalThis, "localStorage", { configurable: true, value: previousStorage });
});

test("returns safe defaults when no local settings exist", async () => {
  assert.deepEqual(await readSettings(), {
    schemaVersion: 4,
    preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: true, notificationsEnabled: false, quietHoursEnabled: false, quietHoursStart: "22:00", quietHoursEnd: "08:00" },
    onboardingComplete: false,
    gmailDraftsEnabled: false,
    geminiConfiguration: { isConfigured: false, encrypted: false, savedAt: null, modelId: "gemini-4-hydrogen", adultBusinessUseConfirmed: false },
  });
});

test("persists preferences and onboarding state without accepting an API key in settings", async () => {
  const initial = await readSettings();
  await saveSettings({
    ...initial,
    preferences: { initialScanDays: 90, reminderAfterDays: 7, scanExistingSent: false, notificationsEnabled: false, quietHoursEnabled: false, quietHoursStart: "22:00", quietHoursEnd: "08:00" },
    onboardingComplete: true,
  });
  assert.deepEqual(await readSettings(), {
    schemaVersion: 4,
    preferences: { initialScanDays: 90, reminderAfterDays: 7, scanExistingSent: false, notificationsEnabled: false, quietHoursEnabled: false, quietHoursStart: "22:00", quietHoursEnd: "08:00" },
    onboardingComplete: true,
    gmailDraftsEnabled: false,
    geminiConfiguration: { isConfigured: false, encrypted: false, savedAt: null, modelId: "gemini-4-hydrogen", adultBusinessUseConfirmed: false },
  });
});

test("falls back safely for corrupt or out-of-range stored values", async () => {
  storage.set("nudgemail.settings.v1", JSON.stringify({
    preferences: { initialScanDays: 14, reminderAfterDays: 99, scanExistingSent: "yes" },
    onboardingComplete: "done",
    geminiApiKey: "x".repeat(513),
    account: { emailAddress: "test@example.com", connectedAt: "x", lastVerifiedAt: "x", status: "invalid" },
  }));
  const result = await readSettings();
  assert.deepEqual(result, {
    schemaVersion: 4,
    preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: true, notificationsEnabled: false, quietHoursEnabled: false, quietHoursStart: "22:00", quietHoursEnd: "08:00" },
    onboardingComplete: false,
    gmailDraftsEnabled: false,
    geminiConfiguration: { isConfigured: false, encrypted: false, savedAt: null, modelId: "gemini-4-hydrogen", adultBusinessUseConfirmed: false },
  });
});

test("removes an old key from legacy general settings instead of returning it", async () => {
  storage.set("nudgemail.settings.v1", JSON.stringify({ geminiApiKey: "legacy-secret", onboardingComplete: true }));
  const result = await readSettings();
  assert.equal(result.geminiConfiguration.isConfigured, false);
  assert.equal("geminiApiKey" in result, false);
  assert.equal(JSON.parse(storage.get("nudgemail.settings.v1")).geminiApiKey, undefined);
});
