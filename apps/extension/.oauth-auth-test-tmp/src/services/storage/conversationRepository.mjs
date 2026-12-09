import { getLocalStorageArea } from "./settings.mjs";
import { normalizeEmailAddress } from "../gmail/discovery/normalizer.mjs";
const CONVERSATION_KEY_PREFIX = "nudgemail.discovered.v1";
const SCAN_KEY_PREFIX = "nudgemail.discoveryScan.v1";
const REPLY_CHECK_KEY_PREFIX = "nudgemail.replyCheck.v1";
function normalizedAccount(email) {
    const normalized = normalizeEmailAddress(email);
    if (!normalized || !normalized.includes("@"))
        throw new Error("discovery_account_invalid");
    return normalized;
}
function accountSuffix(email) { return encodeURIComponent(normalizedAccount(email)); }
function conversationKey(email) { return `${CONVERSATION_KEY_PREFIX}:${accountSuffix(email)}`; }
function scanKey(email) { return `${SCAN_KEY_PREFIX}:${accountSuffix(email)}`; }
function replyCheckKey(email) { return `${REPLY_CHECK_KEY_PREFIX}:${accountSuffix(email)}`; }
function isLegacyConversation(value, accountEmail) {
    if (!value || typeof value !== "object")
        return false;
    const item = value;
    return item.schemaVersion === 1 && typeof item.threadId === "string" && item.threadId.length > 0
        && typeof item.accountEmail === "string" && normalizeEmailAddress(item.accountEmail) === accountEmail
        && typeof item.senderEmail === "string" && typeof item.subject === "string"
        && Array.isArray(item.recipients) && item.recipients.every((r) => !!r && typeof r.email === "string" && ["to", "cc", "bcc"].includes(r.type))
        && Array.isArray(item.outboundMessages) && typeof item.firstSentAt === "string" && typeof item.latestSentAt === "string"
        && typeof item.latestSentMessageId === "string" && typeof item.discoveredAt === "string"
        && typeof item.lastScannedAt === "string" && typeof item.messageCountAtDiscovery === "number"
        && Array.isArray(item.discoveryFlags) && item.replyState === "unknown" && item.status === "discovered";
}
function isConversation(value, accountEmail) {
    if (!value || typeof value !== "object")
        return false;
    const item = value;
    return item.schemaVersion === 2 && typeof item.threadId === "string" && item.threadId.length > 0
        && typeof item.accountEmail === "string" && normalizeEmailAddress(item.accountEmail) === accountEmail
        && typeof item.senderEmail === "string" && typeof item.subject === "string"
        && Array.isArray(item.recipients) && item.recipients.every((r) => !!r && typeof r.email === "string" && ["to", "cc", "bcc"].includes(r.type))
        && Array.isArray(item.outboundMessages) && typeof item.firstSentAt === "string" && typeof item.latestSentAt === "string"
        && typeof item.latestSentMessageId === "string" && typeof item.discoveredAt === "string"
        && typeof item.lastScannedAt === "string" && typeof item.messageCountAtDiscovery === "number"
        && Array.isArray(item.discoveryFlags) && ["awaiting_reply", "partially_replied", "replied", "auto_reply", "bounced", "unknown"].includes(item.replyState)
        && item.status === "discovered" && Array.isArray(item.recipientReplyRecords)
        && item.recipientReplyRecords.every((r) => !!r && typeof r.email === "string" && ["to", "cc", "bcc"].includes(r.type)
            && ["awaiting_reply", "replied", "auto_reply", "bounced", "unknown"].includes(r.status)
            && (r.latestOutboundAt === null || typeof r.latestOutboundAt === "string")
            && (r.latestInboundAt === null || typeof r.latestInboundAt === "string")
            && Array.isArray(r.evidenceFlags))
        && (item.lastReplyCheckAt === null || typeof item.lastReplyCheckAt === "string")
        && ["pending", "running", "completed", "failed"].includes(item.replyCheckStatus)
        && typeof item.classificationVersion === "number";
}
function migrateLegacyConversation(value, accountEmail) {
    if (!isLegacyConversation(value, accountEmail))
        return undefined;
    const legacy = value;
    const recipientReplyRecords = legacy.recipients.map(({ email, type }) => ({
        email, type, status: "unknown", latestOutboundAt: legacy.latestSentAt,
        latestInboundAt: null, latestOutboundMessageId: legacy.latestSentMessageId,
        latestInboundMessageId: null, lastCheckedAt: null, evidenceFlags: [],
    }));
    return {
        ...legacy, schemaVersion: 2, replyState: "unknown", recipientReplyRecords,
        lastReplyCheckAt: null, replyCheckStatus: "pending", classificationVersion: 1,
    };
}
async function readBucket(email) {
    const accountEmail = normalizedAccount(email);
    const raw = (await getLocalStorageArea().get([conversationKey(accountEmail)]))[conversationKey(accountEmail)];
    if (raw === undefined)
        return { schemaVersion: 2, accountEmail, conversations: [] };
    if (!raw || typeof raw !== "object")
        throw new Error("discovery_storage_invalid");
    const bucket = raw;
    if (![1, 2].includes(bucket.schemaVersion) || bucket.accountEmail !== accountEmail || !Array.isArray(bucket.conversations)) {
        throw new Error("discovery_storage_invalid");
    }
    const conversations = [];
    let migrated = bucket.schemaVersion !== 2;
    for (const item of bucket.conversations) {
        const current = isConversation(item, accountEmail) ? item : migrateLegacyConversation(item, accountEmail);
        if (!current)
            throw new Error("discovery_storage_invalid");
        if (current !== item)
            migrated = true;
        conversations.push(current);
    }
    const normalized = { schemaVersion: 2, accountEmail, conversations };
    if (migrated)
        await getLocalStorageArea().set({ [conversationKey(accountEmail)]: normalized });
    return normalized;
}
function isScanState(value, accountEmail) {
    if (!value || typeof value !== "object")
        return false;
    const state = value;
    return state.schemaVersion === 1 && state.accountEmail === accountEmail
        && [7, 30, 90].includes(state.scanWindowDays)
        && ["idle", "running", "paused", "completed", "cancelled", "failed"].includes(state.status)
        && (state.startedAt === null || typeof state.startedAt === "string")
        && typeof state.updatedAt === "string" && typeof state.cutoffAt === "string"
        && (state.nextPageToken === undefined || typeof state.nextPageToken === "string")
        && typeof state.threadsExamined === "number" && typeof state.conversationsDiscovered === "number"
        && typeof state.pagesProcessed === "number" && !!state.warningCounts && typeof state.warningCounts === "object";
}
export async function getConversationsByAccount(accountEmail) {
    const bucket = await readBucket(accountEmail);
    return [...bucket.conversations].sort((a, b) => b.latestSentAt.localeCompare(a.latestSentAt));
}
export async function getConversationByThreadId(accountEmail, threadId) {
    const bucket = await readBucket(accountEmail);
    return bucket.conversations.find((conversation) => conversation.threadId === threadId);
}
export async function countConversations(accountEmail) {
    return (await readBucket(accountEmail)).conversations.length;
}
export async function upsertConversations(accountEmail, records) {
    const normalized = normalizedAccount(accountEmail);
    const bucket = await readBucket(normalized);
    const byThreadId = new Map(bucket.conversations.map((conversation) => [conversation.threadId, conversation]));
    let inserted = 0;
    let updated = 0;
    for (const record of records) {
        if (!isConversation(record, normalized))
            throw new Error("discovery_record_invalid");
        const existing = byThreadId.get(record.threadId);
        if (existing) {
            const scannedReplyByEmail = new Map(record.recipientReplyRecords.map((item) => [item.email, item]));
            let outboundChanged = false;
            const recipientReplyRecords = new Map();
            for (const old of existing.recipientReplyRecords) {
                const scanned = scannedReplyByEmail.get(old.email);
                if (!scanned)
                    recipientReplyRecords.set(old.email, old);
                else if (old.latestOutboundMessageId !== scanned.latestOutboundMessageId) {
                    outboundChanged = true;
                    recipientReplyRecords.set(old.email, { ...scanned, status: "unknown", latestInboundAt: old.latestInboundAt, latestInboundMessageId: old.latestInboundMessageId, lastCheckedAt: old.lastCheckedAt, evidenceFlags: [...new Set([...old.evidenceFlags, "outbound_changed_recheck"])] });
                }
                else
                    recipientReplyRecords.set(old.email, { ...scanned, ...old, type: scanned.type, latestOutboundAt: scanned.latestOutboundAt, latestOutboundMessageId: scanned.latestOutboundMessageId });
            }
            for (const fresh of record.recipientReplyRecords)
                if (!recipientReplyRecords.has(fresh.email)) {
                    outboundChanged = true;
                    recipientReplyRecords.set(fresh.email, { ...fresh, evidenceFlags: [...new Set([...fresh.evidenceFlags, "recipient_added_recheck"])] });
                }
            const recipientsByEmail = new Map([...existing.recipients, ...record.recipients].map((recipient) => [recipient.email, recipient]));
            const outboundById = new Map([...existing.outboundMessages, ...record.outboundMessages].map((message) => [message.gmailMessageId, message]));
            const newIsLatest = Date.parse(record.latestSentAt) >= Date.parse(existing.latestSentAt);
            byThreadId.set(record.threadId, {
                ...record,
                senderEmail: newIsLatest ? record.senderEmail : existing.senderEmail,
                subject: newIsLatest ? record.subject : existing.subject,
                latestSentAt: newIsLatest ? record.latestSentAt : existing.latestSentAt,
                latestSentMessageId: newIsLatest ? record.latestSentMessageId : existing.latestSentMessageId,
                firstSentAt: Date.parse(record.firstSentAt) < Date.parse(existing.firstSentAt) ? record.firstSentAt : existing.firstSentAt,
                recipients: [...recipientsByEmail.values()],
                outboundMessages: [...outboundById.values()].sort((a, b) => a.sentAt.localeCompare(b.sentAt)),
                discoveredAt: existing.discoveredAt,
                replyState: outboundChanged ? "unknown" : existing.replyState,
                status: existing.status,
                recipientReplyRecords: [...recipientReplyRecords.values()],
                lastReplyCheckAt: existing.lastReplyCheckAt,
                replyCheckStatus: outboundChanged ? "pending" : existing.replyCheckStatus,
                ...(outboundChanged ? {} : existing.replyCheckErrorCode ? { replyCheckErrorCode: existing.replyCheckErrorCode } : {}),
                classificationVersion: existing.classificationVersion,
            });
            updated++;
        }
        else {
            byThreadId.set(record.threadId, record);
            inserted++;
        }
    }
    const conversations = [...byThreadId.values()];
    await getLocalStorageArea().set({ [conversationKey(normalized)]: { schemaVersion: 2, accountEmail: normalized, conversations } });
    return { total: conversations.length, inserted, updated };
}
export async function updateConversation(accountEmail, threadId, update) {
    const bucket = await readBucket(accountEmail);
    const index = bucket.conversations.findIndex((conversation) => conversation.threadId === threadId);
    if (index < 0)
        return undefined;
    const existing = bucket.conversations[index];
    const next = { ...existing, ...update, accountEmail: bucket.accountEmail, threadId, discoveredAt: existing.discoveredAt, status: "discovered" };
    if (update.replyCheckStatus === "completed")
        delete next.replyCheckErrorCode;
    if (!isConversation(next, bucket.accountEmail))
        throw new Error("discovery_record_invalid");
    bucket.conversations[index] = next;
    await getLocalStorageArea().set({ [conversationKey(bucket.accountEmail)]: bucket });
    return next;
}
export async function updateReplyCheckResult(accountEmail, threadId, update) {
    return updateConversation(accountEmail, threadId, update);
}
function isReplyCheckState(value, accountEmail) {
    if (!value || typeof value !== "object")
        return false;
    const state = value;
    return state.schemaVersion === 1 && state.accountEmail === accountEmail
        && ["idle", "running", "paused", "completed", "cancelled"].includes(state.status)
        && (state.startedAt === null || typeof state.startedAt === "string") && typeof state.updatedAt === "string"
        && Array.isArray(state.pendingThreadIds) && state.pendingThreadIds.every((id) => typeof id === "string")
        && typeof state.threadsChecked === "number" && typeof state.repliesDetected === "number"
        && typeof state.partiallyReplied === "number" && typeof state.failedChecks === "number";
}
export async function getReplyCheckState(accountEmail) {
    const normalized = normalizedAccount(accountEmail);
    const key = replyCheckKey(normalized);
    const raw = (await getLocalStorageArea().get([key]))[key];
    if (raw === undefined)
        return undefined;
    if (!isReplyCheckState(raw, normalized))
        throw new Error("reply_check_state_invalid");
    return raw;
}
export async function saveReplyCheckState(state) {
    const normalized = normalizedAccount(state.accountEmail);
    if (!isReplyCheckState(state, normalized))
        throw new Error("reply_check_state_invalid");
    await getLocalStorageArea().set({ [replyCheckKey(normalized)]: { ...state, accountEmail: normalized } });
}
export async function pauseInterruptedReplyCheck(accountEmail) {
    const state = await getReplyCheckState(accountEmail);
    if (!state || state.status !== "running")
        return state;
    const paused = { ...state, status: "paused", updatedAt: new Date().toISOString() };
    await saveReplyCheckState(paused);
    return paused;
}
export async function recoverInterruptedReplyChecks(accountEmail) {
    const state = await pauseInterruptedReplyCheck(accountEmail);
    const bucket = await readBucket(accountEmail);
    let changed = false;
    const conversations = bucket.conversations.map((conversation) => {
        if (conversation.replyCheckStatus !== "running")
            return conversation;
        changed = true;
        return { ...conversation, replyCheckStatus: "pending" };
    });
    if (changed)
        await getLocalStorageArea().set({ [conversationKey(bucket.accountEmail)]: { ...bucket, conversations } });
    return state;
}
export async function removeConversation(accountEmail, threadId) {
    const bucket = await readBucket(accountEmail);
    bucket.conversations = bucket.conversations.filter((conversation) => conversation.threadId !== threadId);
    await getLocalStorageArea().set({ [conversationKey(bucket.accountEmail)]: bucket });
}
export async function getDiscoveryScanState(accountEmail) {
    const normalized = normalizedAccount(accountEmail);
    const key = scanKey(normalized);
    const raw = (await getLocalStorageArea().get([key]))[key];
    if (raw === undefined)
        return undefined;
    if (!isScanState(raw, normalized))
        throw new Error("discovery_scan_state_invalid");
    return raw;
}
export async function saveDiscoveryScanState(state) {
    const normalized = normalizedAccount(state.accountEmail);
    if (!isScanState(state, normalized))
        throw new Error("discovery_scan_state_invalid");
    await getLocalStorageArea().set({ [scanKey(normalized)]: { ...state, accountEmail: normalized } });
}
export async function createScanState(accountEmail, scanWindowDays, now = new Date()) {
    const normalized = normalizedAccount(accountEmail);
    const startedAt = now.toISOString();
    const state = {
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
export async function pauseInterruptedScan(accountEmail) {
    const state = await getDiscoveryScanState(accountEmail);
    if (!state || state.status !== "running")
        return state;
    const paused = { ...state, status: "paused", updatedAt: new Date().toISOString() };
    await saveDiscoveryScanState(paused);
    return paused;
}
