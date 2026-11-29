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
    schemaVersion: 1,
    preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: true },
    onboardingComplete: false,
  });
});

test("persists preferences, onboarding state, and optional key locally", async () => {
  const initial = await readSettings();
  await saveSettings({
    ...initial,
    preferences: { initialScanDays: 90, reminderAfterDays: 7, scanExistingSent: false },
    onboardingComplete: true,
    geminiApiKey: "local-test-key",
  });
  assert.deepEqual(await readSettings(), {
    schemaVersion: 1,
    preferences: { initialScanDays: 90, reminderAfterDays: 7, scanExistingSent: false },
    onboardingComplete: true,
    geminiApiKey: "local-test-key",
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
    schemaVersion: 1,
    preferences: { initialScanDays: 30, reminderAfterDays: 5, scanExistingSent: true },
    onboardingComplete: false,
  });
});
