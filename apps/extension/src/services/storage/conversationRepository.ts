import { getLocalStorageArea } from "./settings.ts";
import { normalizeEmailAddress } from "../gmail/discovery/normalizer.ts";
import type { DiscoveredConversation, EmailDiscoveryScanState, ScanWindowDays } from "../../types/discovery.ts";

const CONVERSATION_KEY_PREFIX = "nudgemail.discovered.v1";
const SCAN_KEY_PREFIX = "nudgemail.discoveryScan.v1";
interface ConversationBucket { schemaVersion: 1; accountEmail: string; conversations: DiscoveredConversation[]; }

function normalizedAccount(email: string): string {
  const normalized = normalizeEmailAddress(email);
  if (!normalized || !normalized.includes("@")) throw new Error("discovery_account_invalid");
  return normalized;
}
function accountSuffix(email: string): string { return encodeURIComponent(normalizedAccount(email)); }
function conversationKey(email: string): string { return `${CONVERSATION_KEY_PREFIX}:${accountSuffix(email)}`; }
function scanKey(email: string): string { return `${SCAN_KEY_PREFIX}:${accountSuffix(email)}`; }

function isConversation(value: unknown, accountEmail: string): value is DiscoveredConversation {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<DiscoveredConversation>;
  return item.schemaVersion === 1 && typeof item.threadId === "string" && item.threadId.length > 0
    && typeof item.accountEmail === "string" && normalizeEmailAddress(item.accountEmail) === accountEmail
    && typeof item.senderEmail === "string" && typeof item.subject === "string"
    && Array.isArray(item.recipients) && Array.isArray(item.outboundMessages)
    && typeof item.firstSentAt === "string" && typeof item.latestSentAt === "string"
    && typeof item.latestSentMessageId === "string" && typeof item.discoveredAt === "string"
    && typeof item.lastScannedAt === "string" && typeof item.messageCountAtDiscovery === "number"
    && Array.isArray(item.discoveryFlags) && item.replyState === "unknown" && item.status === "discovered";
}

async function readBucket(email: string): Promise<ConversationBucket> {
  const accountEmail = normalizedAccount(email);
  const raw = (await getLocalStorageArea().get([conversationKey(accountEmail)]))[conversationKey(accountEmail)];
  if (raw === undefined) return { schemaVersion: 1, accountEmail, conversations: [] };
  if (!raw || typeof raw !== "object") throw new Error("discovery_storage_invalid");
  const bucket = raw as Partial<ConversationBucket>;
  if (bucket.schemaVersion !== 1 || bucket.accountEmail !== accountEmail || !Array.isArray(bucket.conversations) || !bucket.conversations.every((item) => isConversation(item, accountEmail))) {
    throw new Error("discovery_storage_invalid");
  }
  return bucket as ConversationBucket;
}

function isScanState(value: unknown, accountEmail: string): value is EmailDiscoveryScanState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<EmailDiscoveryScanState>;
  return state.schemaVersion === 1 && state.accountEmail === accountEmail
    && [7, 30, 90].includes(state.scanWindowDays as number)
    && ["idle", "running", "paused", "completed", "cancelled", "failed"].includes(state.status as string)
    && (state.startedAt === null || typeof state.startedAt === "string")
    && typeof state.updatedAt === "string" && typeof state.cutoffAt === "string"
    && (state.nextPageToken === undefined || typeof state.nextPageToken === "string")
    && typeof state.threadsExamined === "number" && typeof state.conversationsDiscovered === "number"
    && typeof state.pagesProcessed === "number" && !!state.warningCounts && typeof state.warningCounts === "object";
}

export async function getConversationsByAccount(accountEmail: string): Promise<DiscoveredConversation[]> {
  const bucket = await readBucket(accountEmail);
  return [...bucket.conversations].sort((a, b) => b.latestSentAt.localeCompare(a.latestSentAt));
}

export async function getConversationByThreadId(accountEmail: string, threadId: string): Promise<DiscoveredConversation | undefined> {
  const bucket = await readBucket(accountEmail);
  return bucket.conversations.find((conversation) => conversation.threadId === threadId);
}

export async function countConversations(accountEmail: string): Promise<number> {
  return (await readBucket(accountEmail)).conversations.length;
}

export async function upsertConversations(accountEmail: string, records: DiscoveredConversation[]): Promise<{ total: number; inserted: number; updated: number }> {
  const normalized = normalizedAccount(accountEmail);
  const bucket = await readBucket(normalized);
  const byThreadId = new Map(bucket.conversations.map((conversation) => [conversation.threadId, conversation]));
  let inserted = 0;
  let updated = 0;
  for (const record of records) {
    if (!isConversation(record, normalized)) throw new Error("discovery_record_invalid");
    const existing = byThreadId.get(record.threadId);
    if (existing) {
      byThreadId.set(record.threadId, {
        ...record,
        discoveredAt: existing.discoveredAt,
        replyState: existing.replyState,
        status: existing.status,
      });
      updated++;
    } else {
      byThreadId.set(record.threadId, record);
      inserted++;
    }
  }
  const conversations = [...byThreadId.values()];
  await getLocalStorageArea().set({ [conversationKey(normalized)]: { schemaVersion: 1, accountEmail: normalized, conversations } satisfies ConversationBucket });
  return { total: conversations.length, inserted, updated };
}

export async function updateConversation(accountEmail: string, threadId: string, update: Partial<DiscoveredConversation>): Promise<DiscoveredConversation | undefined> {
  const bucket = await readBucket(accountEmail);
  const index = bucket.conversations.findIndex((conversation) => conversation.threadId === threadId);
  if (index < 0) return undefined;
  const existing = bucket.conversations[index];
  const next: DiscoveredConversation = { ...existing, ...update, accountEmail: bucket.accountEmail, threadId, discoveredAt: existing.discoveredAt, replyState: "unknown", status: "discovered" };
  if (!isConversation(next, bucket.accountEmail)) throw new Error("discovery_record_invalid");
  bucket.conversations[index] = next;
  await getLocalStorageArea().set({ [conversationKey(bucket.accountEmail)]: bucket });
  return next;
}

export async function removeConversation(accountEmail: string, threadId: string): Promise<void> {
  const bucket = await readBucket(accountEmail);
  bucket.conversations = bucket.conversations.filter((conversation) => conversation.threadId !== threadId);
  await getLocalStorageArea().set({ [conversationKey(bucket.accountEmail)]: bucket });
}

export async function getDiscoveryScanState(accountEmail: string): Promise<EmailDiscoveryScanState | undefined> {
  const normalized = normalizedAccount(accountEmail);
  const key = scanKey(normalized);
  const raw = (await getLocalStorageArea().get([key]))[key];
  if (raw === undefined) return undefined;
  if (!isScanState(raw, normalized)) throw new Error("discovery_scan_state_invalid");
  return raw;
}

export async function saveDiscoveryScanState(state: EmailDiscoveryScanState): Promise<void> {
  const normalized = normalizedAccount(state.accountEmail);
  if (!isScanState(state, normalized)) throw new Error("discovery_scan_state_invalid");
  await getLocalStorageArea().set({ [scanKey(normalized)]: { ...state, accountEmail: normalized } });
}

export async function createScanState(accountEmail: string, scanWindowDays: ScanWindowDays, now = new Date()): Promise<EmailDiscoveryScanState> {
  const normalized = normalizedAccount(accountEmail);
  const startedAt = now.toISOString();
  const state: EmailDiscoveryScanState = {
    schemaVersion: 1,
    accountEmail: normalized,
    scanWindowDays,
    status: "idle",
    startedAt: null,
    updatedAt: startedAt,
    cutoffAt: new Date(now.getTime() - scanWindowDays * 24 * 60 * 60 * 1000).toISOString(),
    threadsExamined: 0,
    conversationsDiscovered: await countConversations(normalized),
    pagesProcessed: 0,
    warningCounts: {},
  };
  return state;
}

export async function pauseInterruptedScan(accountEmail: string): Promise<EmailDiscoveryScanState | undefined> {
  const state = await getDiscoveryScanState(accountEmail);
  if (!state || state.status !== "running") return state;
  const paused = { ...state, status: "paused" as const, updatedAt: new Date().toISOString() };
  await saveDiscoveryScanState(paused);
  return paused;
}
