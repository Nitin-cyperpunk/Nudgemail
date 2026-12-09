import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { buildReplyMimeMessage } from "../src/services/gmail/drafts/mimeMessageBuilder.ts";
import { createDraft, GmailApiError } from "../src/services/gmail/client.ts";
import { withIncrementalDraftToken } from "../src/services/auth/incrementalDraftOAuth.ts";
import {
  beginGmailDraftOperation,
  getGmailDraftOperations,
  updateGmailDraftOperation,
} from "../src/services/storage/gmailDraftRepository.ts";

const previousChrome = globalThis.chrome;
const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const storage = new Map();
const op = {
  accountEmail: "owner@example.com",
  threadId: "thread-1",
  recipientEmail: "person@example.com",
  operationKey: "a".repeat(64),
  updatedAt: "2026-01-01T00:00:00.000Z",
};

after(() => {
  if (previousChrome === undefined) delete globalThis.chrome;
  else globalThis.chrome = previousChrome;
  if (previousStorage === undefined) delete globalThis.localStorage;
  else Object.defineProperty(globalThis, "localStorage", previousStorage);
});

test("builds a threaded UTF-8 base64url MIME reply with safe header lines", () => {
  const raw = buildReplyMimeMessage({
    to: "person@example.com",
    toDisplayName: "招聘负责人",
    subject: "Re: Café 🚀",
    body: "Hello,\nThanks for the update. 😊",
    parentMessageId: "<parent@example.com>",
    parentReferences: "<root@example.com> <parent@example.com>",
  });
  assert.match(raw, /^[A-Za-z0-9_-]+$/);
  const standard = raw.replace(/-/g, "+").replace(/_/g, "/");
  const bytes = Uint8Array.from(atob(standard + "=".repeat((4 - (standard.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
  const message = new TextDecoder().decode(bytes);
  assert.match(message, /To: =\?UTF-8\?B\?.+ <person@example\.com>\r\n/);
  assert.match(message, /In-Reply-To: <parent@example\.com>\r\n/);
  assert.match(message, /References: <root@example\.com> <parent@example\.com>\r\n/);
  assert.match(message, /Subject: =\?UTF-8\?B\?/);
  assert.match(message, /\r\n\r\n/);
  assert.doesNotMatch(message, /(?<!\r)\n|\r(?!\n)/);
});

test("rejects empty bodies, malformed recipients, and CRLF header injection", () => {
  const base = {
    to: "person@example.com",
    subject: "Hello",
    body: "Hi",
    parentMessageId: "<id@example.com>",
  };
  assert.throws(() => buildReplyMimeMessage({ ...base, body: "  " }), /draft_body_empty/);
  assert.throws(
    () => buildReplyMimeMessage({ ...base, to: "person@example.com\r\nBcc: x@example.com" }),
    /draft_recipient_invalid/,
  );
  assert.throws(
    () => buildReplyMimeMessage({ ...base, subject: "Hi\r\nBcc: x@example.com" }),
    /draft_header_invalid/,
  );
  assert.throws(
    () => buildReplyMimeMessage({ ...base, parentMessageId: "no-id" }),
    /draft_threading_metadata_missing/,
  );
});

test("Gmail client calls only drafts.create and sends the original thread ID", async () => {
  let request;
  const result = await createDraft(
    "not-logged",
    { threadId: "thread-1", raw: "mime-value" },
    async (url, init) => {
      request = { url, init };
      return new Response(
        JSON.stringify({ id: "draft-1", message: { id: "message-1", threadId: "thread-1" } }),
        { status: 200 },
      );
    },
  );
  assert.match(request.url, /\/users\/me\/drafts\?/);
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.headers.Authorization, "Bearer not-logged");
  assert.deepEqual(JSON.parse(request.init.body), {
    message: { threadId: "thread-1", raw: "mime-value" },
  });
  assert.equal(result.message.threadId, "thread-1");
  const paths = [
    "../src/services/gmail/client.ts",
    "../src/services/gmail/drafts/service.ts",
    "../src/background.ts",
    "../src/app/FollowUpWriter.tsx",
  ];
  const sources = await Promise.all(
    paths.map((path) => readFile(new URL(path, import.meta.url), "utf8")),
  );
  assert.doesNotMatch(
    sources.join("\n"),
    /drafts\.send|messages\.send|\/drafts\/send|\/messages\/send/i,
  );
  const writer = sources.at(-1);
  const generation = writer.slice(
    writer.indexOf("async function generate()"),
    writer.indexOf("function cancel()"),
  );
  assert.doesNotMatch(generation, /sendGmailDraftRequest|createGmailReplyDraft/);
  assert.match(writer, /onClick=\{\(\) => void createGmailDraft\(\)\}/);
});

test("draft authorization explicitly requests both Gmail scopes and requires both grants", async () => {
  let requests = 0;
  globalThis.chrome = {
    identity: {
      getAuthToken: async (details) => {
        requests++;
        assert.deepEqual(details.scopes, [
          "https://www.googleapis.com/auth/gmail.readonly",
          "https://www.googleapis.com/auth/gmail.compose",
        ]);
        return { token: "oauth-token", grantedScopes: details.scopes };
      },
      removeCachedAuthToken: async () => {},
    },
    runtime: {
      getManifest: () => ({
        oauth2: {
          client_id: "test.apps.googleusercontent.com",
          scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
        },
      }),
    },
  };
  assert.equal(
    await withIncrementalDraftToken(async (token) => token === "oauth-token", true),
    true,
  );
  assert.equal(requests, 1);
  globalThis.chrome.identity.getAuthToken = async (details) => ({
    token: "oauth-token",
    grantedScopes: details.scopes.filter((scope) => scope.endsWith("gmail.readonly")),
  });
  await assert.rejects(
    withIncrementalDraftToken(async () => true, true),
    /compose_permission_partial/,
  );
});

test("removes a rejected compose token and retries the Gmail request once", async () => {
  const { GmailApiError } = await import("../src/services/gmail/client.ts");
  let tokenCalls = 0,
    requestCalls = 0,
    removed = 0;
  globalThis.chrome = {
    identity: {
      getAuthToken: async (details) => {
        tokenCalls++;
        return { token: "oauth-" + tokenCalls, grantedScopes: details.scopes };
      },
      removeCachedAuthToken: async () => {
        removed++;
      },
    },
    runtime: {
      getManifest: () => ({
        oauth2: {
          client_id: "test.apps.googleusercontent.com",
          scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
        },
      }),
    },
  };
  const value = await withIncrementalDraftToken(async (token) => {
    requestCalls++;
    if (requestCalls === 1) throw new GmailApiError(401, "unauthorized");
    return token;
  }, false);
  assert.equal(value, "oauth-2");
  assert.equal(tokenCalls, 2);
  assert.equal(requestCalls, 2);
  assert.equal(removed, 1);
});

test("draft metadata repository deduplicates operations and flags interrupted creates as unknown", async () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
  });
  storage.set("unrelated-preferences", JSON.stringify({ keep: true }));
  const started = await beginGmailDraftOperation(op);
  assert.equal(started.shouldCreate, true);
  const interrupted = await beginGmailDraftOperation(op);
  assert.equal(interrupted.shouldCreate, false);
  assert.equal(interrupted.record.status, "unknown");
  const retry = await beginGmailDraftOperation({ ...op, operationKey: "b".repeat(64) });
  const createdAt = "2026-01-01T00:01:00.000Z";
  await updateGmailDraftOperation(op.accountEmail, retry.record.operationKey, "created", {
    gmailDraftId: "draft-2",
    gmailMessageId: "message-2",
    createdAt,
    updatedAt: createdAt,
  });
  const records = await getGmailDraftOperations(op.accountEmail);
  assert.equal(
    records.find((item) => item.operationKey === retry.record.operationKey).status,
    "created",
  );
  assert.equal(
    Object.values(
      JSON.parse(storage.get(`nudgemail.gmailDrafts.v1:${encodeURIComponent(op.accountEmail)}`))
        .records[1],
    ).includes("Hello"),
    false,
  );
  assert.deepEqual(JSON.parse(storage.get("unrelated-preferences")), { keep: true });
});
