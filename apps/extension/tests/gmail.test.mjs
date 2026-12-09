import assert from "node:assert/strict";
import { test } from "node:test";
import { GmailApiError, getThreadFull, getThreadMetadata, listThreads, THREAD_METADATA_HEADERS } from "../src/services/gmail/client.ts";

test("lists threads with bounded pagination fields and returns the estimate", async () => {
  let request;
  const page = await listThreads("mock-token", {
    query: "in:sent after:1700000000",
    pageToken: "next-page",
    maxResults: 500,
    fetcher: async (url, init) => {
      request = { url: new URL(url), init };
      return new Response(JSON.stringify({ threads: [{ id: "thread-1" }], nextPageToken: "page-3", resultSizeEstimate: 118 }), { status: 200 });
    },
  });
  assert.equal(request.url.searchParams.get("q"), "in:sent after:1700000000");
  assert.equal(request.url.searchParams.get("maxResults"), "100");
  assert.equal(request.url.searchParams.get("pageToken"), "next-page");
  assert.equal(request.init.headers.Authorization, "Bearer mock-token");
  assert.deepEqual(page, { threads: [{ id: "thread-1" }], nextPageToken: "page-3", resultSizeEstimate: 118 });
});

test("requests only selected thread metadata headers and excludes snippet and body fields", async () => {
  let request;
  const thread = await getThreadMetadata("mock-token", "thread/one", {
    fetcher: async (url, init) => {
      request = { url: new URL(url), init };
      return new Response(JSON.stringify({ id: "thread/one", messages: [{ id: "msg-1", threadId: "thread/one", labelIds: ["SENT"], internalDate: "1700000000000", payload: { headers: [{ name: "Subject", value: "A subject" }] } }] }), { status: 200 });
    },
  });
  assert.equal(request.url.origin + request.url.pathname, "https://gmail.googleapis.com/gmail/v1/users/me/threads/thread%2Fone");
  assert.equal(request.url.searchParams.get("format"), "metadata");
  assert.deepEqual(request.url.searchParams.getAll("metadataHeaders"), [...THREAD_METADATA_HEADERS]);
  const fields = request.url.searchParams.get("fields");
  assert.match(fields, /messages\(id,threadId,labelIds,internalDate,payload\(headers\)\)/);
  assert.doesNotMatch(fields, /snippet|body|raw|parts/);
  assert.equal(request.init.headers.Authorization, "Bearer mock-token");
  assert.equal(thread.messages[0].id, "msg-1");
});

test("fetches full MIME only for the user-requested AI context path without snippet or raw fields", async () => {
  let request;
  const thread = await getThreadFull("mock-token", "thread-ai", {
    fetcher: async (url, init) => {
      request = { url: new URL(url), init };
      return new Response(JSON.stringify({ id: "thread-ai", messages: [{ id: "msg-1", threadId: "thread-ai", labelIds: ["SENT"], internalDate: "1700000000000", payload: { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: "SGVsbG8" } }] } }] }), { status: 200 });
    },
  });
  assert.equal(request.url.searchParams.get("format"), "full");
  const fields = request.url.searchParams.get("fields");
  assert.equal(fields, "id,messages(id,threadId,labelIds,internalDate,payload)");
  assert.doesNotMatch(fields, /snippet|raw/);
  assert.equal(request.init.headers.Authorization, "Bearer mock-token");
  assert.equal(thread.messages[0].payload.parts[0].body.data, "SGVsbG8");
});

test("maps Gmail HTTP failures to safe typed errors", async () => {
  await assert.rejects(listThreads("x", { query: "in:sent", fetcher: async () => new Response("{}", { status: 403 }) }), (error) => error instanceof GmailApiError && error.reason === "forbidden");
  await assert.rejects(listThreads("x", { query: "in:sent", fetcher: async () => new Response(JSON.stringify({ error: { errors: [{ reason: "userRateLimitExceeded" }] } }), { status: 403 }) }), (error) => error instanceof GmailApiError && error.reason === "rate_limited");
  await assert.rejects(listThreads("x", { query: "in:sent", fetcher: async () => new Response("{}", { status: 429 }) }), (error) => error instanceof GmailApiError && error.reason === "rate_limited");
  await assert.rejects(listThreads("x", { query: "in:sent", fetcher: async () => new Response("{}", { status: 500 }) }), (error) => error instanceof GmailApiError && error.reason === "unavailable");
});
