import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { GmailApiError } from "../src/services/gmail/client.ts";
import { scanSentConversations } from "../src/services/gmail/discovery/scan.ts";
import { getDiscoveryScanState, getConversationsByAccount, saveDiscoveryScanState, createScanState } from "../src/services/storage/conversationRepository.ts";

const ACCOUNT = "me@example.com";
const NOW = new Date("2026-01-31T00:00:00.000Z");
const local = new Map();
const savedStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function thread(id, sentAt = "2026-01-10T10:00:00.000Z") {
  return {
    id,
    messages: [{
      id: `message-${id}`,
      threadId: id,
      labelIds: ["SENT"],
      internalDate: String(Date.parse(sentAt)),
      payload: { headers: [
        { name: "From", value: ACCOUNT },
        { name: "To", value: `recipient-${id}@example.net` },
        { name: "Subject", value: `Subject ${id}` },
        { name: "Date", value: new Date(sentAt).toUTCString() },
        { name: "Message-ID", value: `<${id}@example.com>` },
      ] },
    }],
  };
}

beforeEach(() => {
  local.clear();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (key) => local.get(key) ?? null, setItem: (key, value) => local.set(key, String(value)) } });
  delete globalThis.chrome;
});

after(() => {
  if (savedStorage === undefined) delete globalThis.localStorage; else Object.defineProperty(globalThis, "localStorage", savedStorage);
});

test("paginates, deduplicates IDs, saves metadata-only conversations, and completes", async () => {
  const listCalls = [];
  const getCalls = [];
  const progress = [];
  const dependencies = {
    now: () => new Date(NOW),
    list: async (query, pageToken) => {
      listCalls.push({ query, pageToken });
      return pageToken ? { threads: [{ id: "thread-2" }], resultSizeEstimate: 3 }
        : { threads: [{ id: "thread-1" }, { id: "thread-1" }], nextPageToken: "page-2", resultSizeEstimate: 3 };
    },
    getThread: async (id) => { getCalls.push(id); return thread(id); },
  };
  const result = await scanSentConversations({ accountEmail: ACCOUNT, scanWindowDays: 30, dependencies, onProgress: (state) => progress.push(state) });
  assert.equal(result.status, "completed");
  assert.equal(result.threadsExamined, 2);
  assert.equal(result.pagesProcessed, 2);
  assert.equal(result.conversationsDiscovered, 2);
  assert.deepEqual(getCalls, ["thread-1", "thread-2"]);
  assert.deepEqual(listCalls.map((call) => call.pageToken), [undefined, "page-2"]);
  assert.ok(listCalls.every((call) => call.query === "in:sent after:1767225600"));
  assert.ok(progress.some((state) => state.conversationsDiscovered === 1));
  const saved = await getConversationsByAccount(ACCOUNT);
  assert.deepEqual(saved.map((item) => item.threadId).sort(), ["thread-1", "thread-2"]);
  assert.ok(saved.every((item) => item.status === "discovered" && item.replyState === "unknown"));
});

test("restarts once when a saved page token is invalid and deduplicates on replay", async () => {
  const initial = await createScanState(ACCOUNT, 7, NOW);
  await saveDiscoveryScanState({ ...initial, status: "paused", startedAt: NOW.toISOString(), nextPageToken: "expired-token", pagesProcessed: 1 });
  const listCalls = [];
  const result = await scanSentConversations({
    accountEmail: ACCOUNT,
    scanWindowDays: 7,
    resume: true,
    dependencies: {
      now: () => new Date(NOW),
      list: async (_query, pageToken) => {
        listCalls.push(pageToken);
        if (pageToken) throw new GmailApiError(400, "invalid_request");
        return { threads: [{ id: "thread-1" }] };
      },
      getThread: async (id) => thread(id, "2026-01-30T10:00:00.000Z"),
    },
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(listCalls, ["expired-token", undefined]);
  assert.equal(await getConversationsByAccount(ACCOUNT).then((records) => records.length), 1);
});

test("retries quota/rate errors with bounded exponential delays", async () => {
  let attempts = 0;
  const waits = [];
  const result = await scanSentConversations({
    accountEmail: ACCOUNT,
    scanWindowDays: 30,
    dependencies: {
      now: () => new Date(NOW),
      list: async () => {
        attempts++;
        if (attempts < 3) throw new GmailApiError(429, "rate_limited");
        return { threads: [] };
      },
      getThread: async () => thread("unused"),
      wait: async (ms) => waits.push(ms),
    },
  });
  assert.equal(result.status, "completed");
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [400, 800]);
});

test("bounds metadata request concurrency to three threads", async () => {
  let active = 0;
  let maximum = 0;
  const result = await scanSentConversations({
    accountEmail: ACCOUNT,
    scanWindowDays: 90,
    dependencies: {
      now: () => new Date(NOW),
      list: async () => ({ threads: [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id: `thread-${id}` })) }),
      getThread: async (id) => {
        active++;
        maximum = Math.max(maximum, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active--;
        return thread(id);
      },
    },
  });
  assert.equal(result.status, "completed");
  assert.ok(maximum <= 3);
  assert.equal(result.threadsExamined, 7);
});

test("cancels after a durable batch and safely resumes without duplicate records", async () => {
  const controller = new AbortController();
  const ids = ["thread-1", "thread-2", "thread-3", "thread-4"];
  const dependencies = {
    now: () => new Date(NOW),
    list: async () => ({ threads: ids.map((id) => ({ id })) }),
    getThread: async (id) => thread(id),
  };
  const cancelled = await scanSentConversations({
    accountEmail: ACCOUNT,
    scanWindowDays: 30,
    signal: controller.signal,
    dependencies,
    onProgress: (state) => { if (state.threadsExamined === 3) controller.abort(); },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(await getConversationsByAccount(ACCOUNT).then((records) => records.length), 3);
  const resumed = await scanSentConversations({ accountEmail: ACCOUNT, scanWindowDays: 30, resume: true, dependencies });
  assert.equal(resumed.status, "completed");
  assert.equal(await getConversationsByAccount(ACCOUNT).then((records) => records.length), 4);
});

test("persists failed checkpoints after bounded retries instead of looping", async () => {
  let attempts = 0;
  await assert.rejects(scanSentConversations({
    accountEmail: ACCOUNT,
    scanWindowDays: 30,
    dependencies: {
      now: () => new Date(NOW),
      list: async () => ({ threads: [{ id: "thread-1" }] }),
      getThread: async () => { attempts++; throw new GmailApiError(503, "unavailable"); },
      wait: async () => undefined,
    },
  }), /unavailable/);
  assert.equal(attempts, 3);
  assert.equal((await getDiscoveryScanState(ACCOUNT)).status, "failed");
});
