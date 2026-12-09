import assert from "node:assert/strict";
const __tests=[];const __beforeEach=[];const __after=[];const test=(name,fn)=>__tests.push([name,fn]);const beforeEach=(fn)=>__beforeEach.push(fn);const after=(fn)=>__after.push(fn);
import { connectGmail, disconnectGmail, getCachedGmailProfile, getConnectionMessage, getOAuthDiagnosticReport, withGmailComposeToken, GMAIL_DRAFT_SCOPES } from "./src/services/auth/google.mjs";
import { GmailApiError, getProfile } from "./src/services/gmail/client.mjs";
import { readSettings, saveSettings } from "./src/services/storage/settings.mjs";

const local = new Map();
const calls = [];
const savedChrome = globalThis.chrome;
const savedFetch = globalThis.fetch;
const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const oauth = { oauth2: { client_id: "dev.apps.googleusercontent.com", scopes: ["https://www.googleapis.com/auth/gmail.readonly"] } };
let tokenResult;

beforeEach(async () => {
  calls.length = 0;
  local.clear();
  tokenResult = { token: "mock-token-1", grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"] };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (key) => local.get(key) ?? null, setItem: (key, value) => local.set(key, String(value)) } });
  globalThis.chrome = { identity: {
    getAuthToken: async (details) => { calls.push(["token", details]); return tokenResult; },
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
  assert.deepEqual(calls.map((call) => call[0]), ["token", "fetch"]);
  assert.deepEqual(calls[0][1], { interactive: true });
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
  assert.deepEqual(calls.filter(([type]) => type === "token").map(([, details]) => details.interactive), [true, false]);
  assert.equal(calls.filter(([type]) => type === "remove").length, 1);
});

test("does not open interactive consent during a cached-profile check", async () => {
  await getCachedGmailProfile();
  assert.deepEqual(calls.filter(([type]) => type === "token").map(([, details]) => details.interactive), [false]);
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

test("accepts the exact granted Gmail read-only scope and does not override manifest scopes", async () => {
  tokenResult = { token: "scope-token", grantedScopes: ["https://www.googleapis.com/auth/gmail.readonly"] };
  await connectGmail();
  assert.deepEqual(calls[0], ["token", { interactive: true }]);
  assert.equal(getOAuthDiagnosticReport().grantedScopes, "available");
  assert.equal(getOAuthDiagnosticReport().gmailProfile, "success");
});

test("continues to Gmail profile verification when grantedScopes is unavailable", async () => {
  tokenResult = { token: "scope-omitted-token" };
  const account = await connectGmail();
  assert.equal(account.status, "connected");
  assert.equal(getOAuthDiagnosticReport().grantedScopes, "unavailable");
  assert.equal(getOAuthDiagnosticReport().gmailProfile, "success");
});

test("does not accept a missing token as Gmail access", async () => {
  tokenResult = {};
  await assert.rejects(connectGmail(), /authorization_required/);
  assert.equal(calls.some(([type]) => type === "fetch"), false);
  assert.equal(getOAuthDiagnosticReport().token, "missing");
  assert.equal((await readSettings()).account, undefined);
});

test("rejects present grantedScopes that omit gmail.readonly", async () => {
  tokenResult = { token: "wrong-scope-token", grantedScopes: ["https://www.googleapis.com/auth/userinfo.email"] };
  await assert.rejects(connectGmail(), /gmail_scope_not_granted/);
  assert.equal(calls.some(([type]) => type === "fetch"), false);
  assert.equal(getOAuthDiagnosticReport().grantedScopes, "missing_required_scope");
  assert.equal((await readSettings()).account, undefined);
});

test("reports Gmail profile 401 and only retries after invalidating that token", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 401 });
  await assert.rejects(connectGmail(), (error) => error instanceof GmailApiError && error.status === 401);
  assert.deepEqual(calls.filter(([type]) => type === "remove").map(([, token]) => token), ["mock-token-1"]);
  assert.equal(getOAuthDiagnosticReport().errorCode, "gmail_http_401");
  assert.equal(getOAuthDiagnosticReport().token, "received");
  assert.equal((await readSettings()).account, undefined);
});

test("reports insufficient-scope 403 without calling it a missing token", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { errors: [{ reason: "insufficientPermissions" }] } }), { status: 403 });
  await assert.rejects(connectGmail(), (error) => error instanceof GmailApiError && error.status === 403);
  assert.match(getConnectionMessage(new GmailApiError(403, "forbidden", "insufficientPermissions")), /read permission/i);
  assert.equal(getOAuthDiagnosticReport().errorCode, "gmail_http_403");
  assert.equal(getOAuthDiagnosticReport().sanitizedReason, "insufficientpermissions");
});

test("recognizes Gmail API disabled, 404, and rate limit conditions", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ error: { errors: [{ reason: "accessNotConfigured" }] } }), { status: 403 });
  await assert.rejects(connectGmail());
  assert.match(getConnectionMessage(new GmailApiError(403, "forbidden", "accessNotConfigured")), /Gmail API is not enabled/i);
  assert.match(getConnectionMessage(new GmailApiError(404, "not_found")), /404|find the Gmail profile endpoint/i);
  assert.match(getConnectionMessage(new GmailApiError(429, "rate_limited")), /limiting/i);
});

test("reports network failure without exposing a token or personal data", async () => {
  globalThis.fetch = async () => { throw new Error("network offline"); };
  await assert.rejects(connectGmail());
  const report = getOAuthDiagnosticReport();
  assert.equal(report.errorCode, "network_error");
  assert.equal(report.sanitizedReason, "network");
  assert.equal(JSON.stringify(report).includes("mock-token"), false);
  assert.equal(JSON.stringify(report).includes("tester@example.com"), false);
});

test("reconnect requires an explicit interactive connect attempt and preserves preferences", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 403 });
  await assert.rejects(connectGmail());
  globalThis.fetch = async () => new Response(JSON.stringify({ emailAddress: "tester@example.com", historyId: "h-2" }), { status: 200 });
  await connectGmail();
  assert.deepEqual(calls.filter(([type]) => type === "token").map(([, details]) => details.interactive), [true, true]);
  const settings = await readSettings();
  assert.equal(settings.preferences.initialScanDays, 90);
  assert.equal(settings.account?.status, "connected");
});

test("draft access requests read and compose scopes only after explicit invocation", async () => {
  tokenResult = { token: "draft-token", grantedScopes: [...GMAIL_DRAFT_SCOPES] };
  assert.equal(await withGmailComposeToken(async () => true, true), true);
  assert.deepEqual(calls[0], ["token", { interactive: true, scopes: [...GMAIL_DRAFT_SCOPES] }]);
});

test("handles Gmail forbidden, quota and rate limit responses without exposing API bodies", async () => {
  await assert.rejects(getProfile("secret-token", async () => new Response("{}", { status: 403 })), (error) => error.reason === "forbidden");
  await assert.rejects(getProfile("secret-token", async () => new Response(JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }), { status: 403 })), (error) => error.reason === "quota");
  await assert.rejects(getProfile("secret-token", async () => new Response("{}", { status: 429 })), (error) => error.reason === "rate_limited");
});

test("explains common Gmail 403 causes without exposing raw API details", () => {
  assert.match(getConnectionMessage(new GmailApiError(403, "forbidden", "accessNotConfigured")), /Gmail API is not enabled/i);
  assert.match(getConnectionMessage(new GmailApiError(403, "forbidden", "domainPolicy")), /Workspace administrator/i);
  assert.match(getConnectionMessage(new GmailApiError(403, "forbidden", "insufficientPermissions")), /gmail\.readonly/i);
  const fallback = getConnectionMessage(new GmailApiError(403, "forbidden", "PERMISSION_DENIED"));
  assert.match(fallback, /Google denied Gmail API access \(reason: PERMISSION_DENIED\)/i);
  const unsafeReason = getConnectionMessage(new GmailApiError(403, "forbidden", "private response: account@example.com"));
  assert.equal(unsafeReason.includes("account@example.com"), false);
});

test("handles network failure and invalid Gmail profile responses", async () => {
  await assert.rejects(getProfile("secret-token", async () => { throw new Error("offline"); }), (error) => error.reason === "network");
  await assert.rejects(getProfile("secret-token", async () => new Response(JSON.stringify({ historyId: "h-3" }), { status: 200 })), (error) => error.reason === "invalid_response");
});

const __results=[];for(const [name,fn] of __tests){try{for(const hook of __beforeEach)await hook();await fn();__results.push({name,ok:true})}catch(error){__results.push({name,ok:false,error:error?.stack||String(error)})}}for(const hook of __after){try{await hook()}catch(error){}}await (await import('node:fs/promises')).writeFile(new URL('./results.json',import.meta.url),JSON.stringify(__results,null,2));