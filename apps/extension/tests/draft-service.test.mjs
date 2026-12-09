import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import {
  authorizeGmailDraftAccess,
  createGmailReplyDraft,
} from "../src/services/gmail/drafts/service.ts";
import { upsertConversations } from "../src/services/storage/conversationRepository.ts";
import { followUpId, upsertFollowUps } from "../src/services/storage/followUpRepository.ts";
import { saveSettings } from "../src/services/storage/settings.ts";
const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

const accountEmail = "owner@example.com";
const threadId = "thread-1";
const recipientEmail = "person@example.net";
const storage = new Map();
const previousChrome = globalThis.chrome;
const previousFetch = globalThis.fetch;

const conversation = {
  schemaVersion: 2,
  threadId,
  accountEmail,
  senderEmail: accountEmail,
  subject: "Role update",
  recipients: [{ email: recipientEmail, type: "to" }],
  firstSentAt: "2026-11-20T10:00:00.000Z",
  latestSentAt: "2026-11-20T10:00:00.000Z",
  latestSentMessageId: "sent-1",
  outboundMessages: [{ gmailMessageId: "sent-1", sentAt: "2026-11-20T10:00:00.000Z" }],
  discoveredAt: "2026-11-21T00:00:00.000Z",
  lastScannedAt: "2026-11-21T00:00:00.000Z",
  messageCountAtDiscovery: 1,
  discoveryFlags: [],
  replyState: "awaiting_reply",
  status: "discovered",
  recipientReplyRecords: [
    {
      email: recipientEmail,
      type: "to",
      status: "awaiting_reply",
      latestOutboundAt: "2026-11-20T10:00:00.000Z",
      latestInboundAt: null,
      latestOutboundMessageId: "sent-1",
      latestInboundMessageId: null,
      lastCheckedAt: "2026-11-21T00:00:00.000Z",
      evidenceFlags: [],
    },
  ],
  lastReplyCheckAt: "2026-11-21T00:00:00.000Z",
  replyCheckStatus: "completed",
  classificationVersion: 1,
};
const followUp = {
  schemaVersion: 1,
  id: followUpId(accountEmail, threadId, recipientEmail),
  accountEmail,
  threadId,
  recipientEmail,
  status: "due",
  intervalDays: 5,
  latestOutboundAt: conversation.latestSentAt,
  latestOutboundMessageId: "sent-1",
  dueAt: "2026-11-25T10:00:00.000Z",
  snoozedUntil: null,
  lastNotifiedAt: null,
  notificationKey: null,
  verificationRetryAt: null,
  verificationFailures: 0,
  createdAt: "2026-11-20T10:00:00.000Z",
  updatedAt: "2026-11-25T10:00:00.000Z",
};

function threadResponse(replied = false) {
  const messages = [
    {
      id: "sent-1",
      threadId,
      labelIds: ["SENT"],
      internalDate: "1795168800000",
      payload: {
        headers: [
          { name: "From", value: accountEmail },
          { name: "To", value: recipientEmail },
          { name: "Subject", value: conversation.subject },
          { name: "Message-ID", value: "<sent-1@example.com>" },
        ],
      },
    },
  ];
  if (replied)
    messages.push({
      id: "in-1",
      threadId,
      labelIds: [],
      internalDate: "1795255200000",
      payload: {
        headers: [
          { name: "From", value: recipientEmail },
          { name: "To", value: accountEmail },
          { name: "Subject", value: conversation.subject },
          { name: "Message-ID", value: "<in-1@example.net>" },
          { name: "In-Reply-To", value: "<sent-1@example.com>" },
        ],
      },
    });
  return { id: threadId, messages };
}

beforeEach(async () => {
  storage.clear();
  globalThis.chrome = {
    identity: {
      getAuthToken: async ({ scopes }) => ({
        token: "oauth-draft-token",
        grantedScopes: scopes ?? [GMAIL_READONLY_SCOPE],
      }),
      removeCachedAuthToken: async () => {},
    },
    runtime: {
      getManifest: () => ({
        oauth2: { client_id: "dev.apps.googleusercontent.com", scopes: [GMAIL_READONLY_SCOPE] },
      }),
    },
    storage: {
      local: {
        get: async (keys) =>
          Object.fromEntries(
            keys.flatMap((key) => (storage.has(key) ? [[key, storage.get(key)]] : [])),
          ),
        set: async (items) =>
          Object.entries(items).forEach(([key, value]) => storage.set(key, value)),
        remove: async (keys) =>
          (Array.isArray(keys) ? keys : [keys]).forEach((key) => storage.delete(key)),
      },
    },
  };
  await saveSettings({
    schemaVersion: 4,
    preferences: {
      initialScanDays: 30,
      reminderAfterDays: 5,
      scanExistingSent: true,
      notificationsEnabled: false,
      quietHoursEnabled: false,
      quietHoursStart: "22:00",
      quietHoursEnd: "08:00",
    },
    onboardingComplete: true,
    gmailDraftsEnabled: true,
    geminiConfiguration: {
      isConfigured: false,
      encrypted: false,
      savedAt: null,
      modelId: "gemini-4-hydrogen",
      adultBusinessUseConfirmed: false,
    },
    account: {
      emailAddress: accountEmail,
      connectedAt: conversation.discoveredAt,
      lastVerifiedAt: conversation.discoveredAt,
      status: "connected",
    },
  });
  await upsertConversations(accountEmail, [conversation]);
  await upsertFollowUps(accountEmail, [followUp]);
});

after(() => {
  if (previousChrome === undefined) delete globalThis.chrome;
  else globalThis.chrome = previousChrome;
  if (previousFetch === undefined) delete globalThis.fetch;
  else globalThis.fetch = previousFetch;
});

test("requests compose permission explicitly and creates a confirmed reply draft in the original thread", async () => {
  const scopeCalls = [];
  globalThis.chrome.identity.getAuthToken = async (details) => {
    if (details.scopes) scopeCalls.push(details);
    return { token: "oauth-draft-token", grantedScopes: details.scopes ?? [GMAIL_READONLY_SCOPE] };
  };
  let createRequest;
  let createCount = 0;
  globalThis.fetch = async (url, init = {}) => {
    if (init.method === "POST") {
      createCount++;
      createRequest = { url, init };
      return new Response(
        JSON.stringify({ id: "draft-1", message: { id: "draft-message-1", threadId } }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify(threadResponse()), { status: 200 });
  };
  await authorizeGmailDraftAccess({ accountEmail });
  const body = "Hello, I wanted to follow up.";
  const input = {
    accountEmail,
    threadId,
    recipientEmail,
    expectedOutboundMessageId: "sent-1",
    body,
  };
  const result = await createGmailReplyDraft(input);
  const repeated = await createGmailReplyDraft({ ...input, body: "Edited after creation" });
  assert.equal(repeated.gmailDraftId, "draft-1");
  assert.equal(createCount, 1);
  assert.deepEqual(scopeCalls[0], {
    interactive: true,
    scopes: [
      "https://www.googleapis.com/auth/gmail.readonly",
      "https://www.googleapis.com/auth/gmail.compose",
    ],
  });
  assert.equal(result.status, "created");
  assert.equal(result.gmailDraftId, "draft-1");
  assert.match(createRequest.url, /\/drafts\?/);
  assert.equal(JSON.parse(createRequest.init.body).message.threadId, threadId);
  const raw = JSON.parse(createRequest.init.body).message.raw;
  const decoded = atob(
    raw.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (raw.length % 4)) % 4),
  );
  assert.match(decoded, /In-Reply-To: <sent-1@example.com>/);
  assert.match(decoded, /Subject: Role update/);
  assert.match(decoded, /To: person@example.net/);
  assert.equal(JSON.stringify([...storage.values()]).includes(body), false);
});

test("marks a timed-out create as unknown and never retries it automatically", async () => {
  let posts = 0;
  globalThis.fetch = async (_url, init = {}) => {
    if (init.method === "POST") {
      posts++;
      throw new TypeError("network timeout");
    }
    return new Response(JSON.stringify(threadResponse()), { status: 200 });
  };
  const input = {
    accountEmail,
    threadId,
    recipientEmail,
    expectedOutboundMessageId: "sent-1",
    body: "Maybe saved",
  };
  await assert.rejects(createGmailReplyDraft(input), /draft_outcome_unknown/);
  await assert.rejects(
    createGmailReplyDraft({ ...input, body: "Changed text" }),
    /draft_outcome_unknown/,
  );
  assert.equal(posts, 1);
  assert.equal(JSON.stringify([...storage.values()]).includes(input.body), false);
});

test("does not create a draft after the recipient replies", async () => {
  let posts = 0;
  globalThis.fetch = async (_url, init = {}) => {
    if (init.method === "POST") posts++;
    return new Response(JSON.stringify(threadResponse(true)), { status: 200 });
  };
  await assert.rejects(
    createGmailReplyDraft({
      accountEmail,
      threadId,
      recipientEmail,
      expectedOutboundMessageId: "sent-1",
      body: "Follow up",
    }),
    /draft_recipient_replied/,
  );
  assert.equal(posts, 0);
});
