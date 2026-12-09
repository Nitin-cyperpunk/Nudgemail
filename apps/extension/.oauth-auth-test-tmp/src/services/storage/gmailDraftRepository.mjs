import { normalizeEmailAddress } from "../gmail/discovery/normalizer.mjs";
import { getLocalStorageArea } from "./settings.mjs";
const PREFIX = "nudgemail.gmailDrafts.v1";
const email = (value) => {
    const normalized = normalizeEmailAddress(value);
    if (!normalized || !normalized.includes("@"))
        throw new Error("draft_account_invalid");
    return normalized;
};
const key = (accountEmail) => `${PREFIX}:${encodeURIComponent(email(accountEmail))}`;
function valid(value, accountEmail) {
    if (!value || typeof value !== "object")
        return false;
    const record = value;
    return record.accountEmail === accountEmail && typeof record.threadId === "string" && Boolean(record.threadId)
        && typeof record.recipientEmail === "string" && record.recipientEmail === email(record.recipientEmail)
        && (record.gmailDraftId === null || typeof record.gmailDraftId === "string")
        && (record.gmailMessageId === null || typeof record.gmailMessageId === "string")
        && ["creating", "created", "failed", "unknown"].includes(record.status)
        && (record.createdAt === null || typeof record.createdAt === "string") && typeof record.updatedAt === "string"
        && typeof record.operationKey === "string" && /^[a-f0-9]{64}$/.test(record.operationKey);
}
async function read(accountEmail) {
    const account = email(accountEmail);
    const k = key(account);
    const raw = (await getLocalStorageArea().get([k]))[k];
    if (raw === undefined)
        return { schemaVersion: 1, accountEmail: account, records: [] };
    const bucket = raw;
    if (!bucket || bucket.schemaVersion !== 1 || bucket.accountEmail !== account || !Array.isArray(bucket.records) || !bucket.records.every((item) => valid(item, account)))
        throw new Error("draft_storage_invalid");
    return { schemaVersion: 1, accountEmail: account, records: [...new Map(bucket.records.map((item) => [item.operationKey, item])).values()] };
}
async function write(bucket) {
    if (!bucket.records.every((item) => valid(item, bucket.accountEmail)))
        throw new Error("draft_record_invalid");
    await getLocalStorageArea().set({ [key(bucket.accountEmail)]: { ...bucket } });
}
export async function getGmailDraftOperations(accountEmail) { return (await read(accountEmail)).records; }
export async function beginGmailDraftOperation(record) {
    const bucket = await read(record.accountEmail);
    const existing = bucket.records.find((item) => item.operationKey === record.operationKey);
    if (existing) {
        if (existing.status === "creating") {
            const unknown = { ...existing, status: "unknown", updatedAt: record.updatedAt };
            bucket.records = bucket.records.map((item) => item.operationKey === record.operationKey ? unknown : item);
            await write(bucket);
            return { record: unknown, shouldCreate: false };
        }
        if (existing.status !== "failed")
            return { record: existing, shouldCreate: false };
        const retry = { ...record, status: "creating", gmailDraftId: null, gmailMessageId: null, createdAt: null };
        bucket.records = bucket.records.map((item) => item.operationKey === record.operationKey ? retry : item);
        await write(bucket);
        return { record: retry, shouldCreate: true };
    }
    const creating = { ...record, status: "creating", gmailDraftId: null, gmailMessageId: null, createdAt: null };
    bucket.records.push(creating);
    await write(bucket);
    return { record: creating, shouldCreate: true };
}
export async function updateGmailDraftOperation(accountEmail, operationKey, status, options) {
    const bucket = await read(accountEmail);
    const index = bucket.records.findIndex((item) => item.operationKey === operationKey);
    if (index < 0)
        return undefined;
    const current = bucket.records[index];
    const next = { ...current, status, updatedAt: options.updatedAt,
        ...(options.gmailDraftId !== undefined ? { gmailDraftId: options.gmailDraftId } : {}),
        ...(options.gmailMessageId !== undefined ? { gmailMessageId: options.gmailMessageId } : {}),
        ...(options.createdAt !== undefined ? { createdAt: options.createdAt } : {}) };
    bucket.records[index] = next;
    await write(bucket);
    return next;
}
