import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { connectGmail, disconnectGmail, getCachedGmailProfile } from "../src/services/auth/google.ts";
import { getProfile } from "../src/services/gmail/client.ts";
import { readSettings, saveSettings } from "../src/services/storage/settings.ts";

const local = new Map();
const calls = [];
const savedChrome = globalThis.chrome;
const savedFetch = globalThis.fetch;
const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const oauth = { oauth2: { client_id: "dev.apps.googleusercontent.com", scopes: ["https://www.googleapis.com/auth/gmail.readonly"] } };

beforeEach(async () => {
  calls.length = 0;
  local.clear();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (key) => local.get(key) ?? null, setItem: (key, value) => local.set(key, String(value)) } });
  globalThis.chrome = { identity: {
    getAuthToken: async (details) => { calls.push(["token", details.interactive]); return { token: `mock-token-${calls.filter(([type]) => type === "token").length}` }; },
    removeCachedAuthToken: async ({ token }) => { calls.push(["remove", token]); },
  }, runtime: { getManifest: () => oauth } };
  globalThis.fetch = async (url, init) => {
    calls.push(["fetch", url, init.headers.Authorization]);
    return new Response(JSON.stringify({ emailAddress: "tester@example.com", historyId: "h-1" }), { status: 200 });
  };
  await saveSettings({ schemaVersion: 1, preferences: { initialScanDays: 90, reminderAfterDays: 7, scanExistingSent: false }, onboardingComplete: true });
});

after(() => {
  if (savedChrome === undefined) delete globalThis.chrome; else globalThis.chrome = savedChrome;
  if (savedFetch) globalThis.fetch = savedFetch;
  if (savedStorage === undefined) delete globalThis.localStorage; else Object.defineProperty(globalThis, "localStorage", savedStorage);
});

test("connects only on invocation, verifies Gmail profile, and stores metadata but no token", async () => {
  assert.equal(calls.length, 0);
  const account = await connectGmail();
  assert.equal(account.emailAddress, "tester@example.com");
  assert.deepEqual(calls.map((call) => call.slice(0, 2)), [["token", true], ["fetch", "https://gmail.googleapis.com/gmail/v1/users/me/profile"]]);
  assert.equal(calls[1][2], "Bearer mock-token-1");
  const settings = await readSettings();
  assert.equal(settings.account?.status, "connected");
  assert.equal(settings.preferences.initialScanDays, 90);
  assert.equal(JSON.stringify(settings).includes("mock-token"), false);
});

test("removes a 401 token and retries acquisition and profile once", async () => {
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return requests === 1 ? new Response("{}", { status: 401 }) : new Response(JSON.stringify({ emailAddress: "tester@example.com", historyId: "h-2" }), { status: 200 });
  };
  await connectGmail();
  assert.equal(requests, 2);
  assert.deepEqual(calls.filter(([type]) => type === "token").map(([, interactive]) => interactive), [true, false]);
  assert.equal(calls.filter(([type]) => type === "remove").length, 1);
});

test("does not open interactive consent during a cached-profile check", async () => {
  await getCachedGmailProfile();
  assert.deepEqual(calls.filter(([type]) => type === "token").map(([, interactive]) => interactive), [false]);
});

test("disconnect clears local account metadata and cached token, preserving preferences", async () => {
  await connectGmail();
  await disconnectGmail();
  const settings = await readSettings();
  assert.equal(settings.account, undefined);
  assert.equal(settings.preferences.initialScanDays, 90);
  assert.ok(calls.some(([type]) => type === "remove"));
});

test("missing OAuth configuration fails before requesting a token", async () => {
  globalThis.chrome.runtime.getManifest = () => ({ oauth2: undefined });
  await assert.rejects(connectGmail(), /oauth_configuration_missing/);
  assert.equal(calls.length, 0);
});

test("refuses an OAuth manifest that contains extra Gmail scopes", async () => {
  globalThis.chrome.runtime.getManifest = () => ({ oauth2: { ...oauth.oauth2, scopes: [...oauth.oauth2.scopes, "https://www.googleapis.com/auth/gmail.send"] } });
  await assert.rejects(connectGmail(), /oauth_configuration_missing/);
  assert.equal(calls.length, 0);
});

test("maps a cancelled Google authorization to a readable cancellation", async () => {
  globalThis.chrome.identity.getAuthToken = async () => { throw new Error("User cancelled the authorization flow"); };
  await assert.rejects(connectGmail(), /authorization_cancelled/);
  assert.equal(calls.some(([type]) => type === "fetch"), false);
  assert.equal((await readSettings()).account, undefined);
});

test("handles Gmail forbidden, quota and rate limit responses without exposing API bodies", async () => {
  await assert.rejects(getProfile("secret-token", async () => new Response("{}", { status: 403 })), (error) => error.reason === "forbidden");
  await assert.rejects(getProfile("secret-token", async () => new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }), { status: 403 })), (error) => error.reason === "quota");
  await assert.rejects(getProfile("secret-token", async () => new Response("{}", { status: 429 })), (error) => error.reason === "rate_limited");
});

test("handles network failure and invalid Gmail profile responses", async () => {
  await assert.rejects(getProfile("secret-token", async () => { throw new Error("offline"); }), (error) => error.reason === "network");
  await assert.rejects(getProfile("secret-token", async () => new Response(JSON.stringify({ historyId: "h-3" }), { status: 200 })), (error) => error.reason === "invalid_response");
});
