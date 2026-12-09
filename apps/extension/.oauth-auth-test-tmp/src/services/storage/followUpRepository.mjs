import { getLocalStorageArea } from "./settings.mjs";
import { normalizeEmailAddress } from "../gmail/discovery/normalizer.mjs";
const KEY_PREFIX = "nudgemail.followUps.v1";
function normalized(email) {
    const value = normalizeEmailAddress(email);
    if (!value || !value.includes("@"))
        throw new Error("follow_up_account_invalid");
    return value;
}
export function followUpId(accountEmail, threadId, recipientEmail) {
    const account = normalized(accountEmail);
    const recipient = normalizeEmailAddress(recipientEmail);
    if (!threadId || !recipient.includes("@"))
        throw new Error("follow_up_identifier_invalid");
    return [account, threadId, recipient].join("|");
}
function storageKey(accountEmail) {
    return `${KEY_PREFIX}:${encodeURIComponent(normalized(accountEmail))}`;
}
function validRecord(value, accountEmail) {
    if (!value || typeof value !== "object")
        return false;
    const r = value;
    const statuses = ["scheduled", "due", "snoozed", "closed", "resolved", "paused"];
    const nullableString = (candidate) => candidate === null || typeof candidate === "string";
    if (r.schemaVersion !== 1 || typeof r.id !== "string" || r.accountEmail !== accountEmail
        || typeof r.threadId !== "string" || !r.threadId || typeof r.recipientEmail !== "string")
        return false;
    return r.id === followUpId(accountEmail, r.threadId, r.recipientEmail)
        && typeof r.status === "string" && statuses.includes(r.status)
        && Number.isInteger(r.intervalDays) && (r.intervalDays ?? 0) >= 1 && (r.intervalDays ?? 0) <= 365
        && typeof r.latestOutboundAt === "string" && Number.isFinite(Date.parse(r.latestOutboundAt))
        && nullableString(r.latestOutboundMessageId) && nullableString(r.dueAt) && nullableString(r.snoozedUntil)
        && nullableString(r.lastNotifiedAt) && nullableString(r.notificationKey) && nullableString(r.verificationRetryAt)
        && Number.isInteger(r.verificationFailures) && typeof r.createdAt === "string" && typeof r.updatedAt === "string";
}
async function readBucket(accountEmail) {
    const account = normalized(accountEmail);
    const key = storageKey(account);
    const raw = (await getLocalStorageArea().get([key]))[key];
    if (raw === undefined)
        return { schemaVersion: 1, accountEmail: account, records: [] };
    if (!raw || typeof raw !== "object")
        throw new Error("follow_up_storage_invalid");
    const bucket = raw;
    if (bucket.schemaVersion !== 1 || bucket.accountEmail !== account || !Array.isArray(bucket.records)
        || !bucket.records.every((record) => validRecord(record, account)))
        throw new Error("follow_up_storage_invalid");
    const unique = new Map();
    for (const record of bucket.records)
        unique.set(record.id, record);
    return { schemaVersion: 1, accountEmail: account, records: [...unique.values()] };
}
async function writeBucket(bucket) {
    const accountEmail = normalized(bucket.accountEmail);
    const records = [...new Map(bucket.records.map((record) => [record.id, record])).values()];
    if (!records.every((record) => validRecord(record, accountEmail)))
        throw new Error("follow_up_record_invalid");
    await getLocalStorageArea().set({ [storageKey(accountEmail)]: { schemaVersion: 1, accountEmail, records } });
}
export async function getFollowUpsByAccount(accountEmail) {
    return (await readBucket(accountEmail)).records.sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""));
}
export async function getFollowUp(accountEmail, id) {
    return (await readBucket(accountEmail)).records.find((record) => record.id === id);
}
export async function upsertFollowUps(accountEmail, records) {
    const bucket = await readBucket(accountEmail);
    for (const record of records) {
        if (!validRecord(record, bucket.accountEmail))
            throw new Error("follow_up_record_invalid");
        const index = bucket.records.findIndex((existing) => existing.id === record.id);
        if (index >= 0)
            bucket.records[index] = record;
        else
            bucket.records.push(record);
    }
    await writeBucket(bucket);
}
export async function updateFollowUp(accountEmail, id, update) {
    const bucket = await readBucket(accountEmail);
    const index = bucket.records.findIndex((record) => record.id === id);
    if (index < 0)
        return undefined;
    const next = update(bucket.records[index]);
    if (next === undefined)
        bucket.records.splice(index, 1);
    else
        bucket.records[index] = next;
    await writeBucket(bucket);
    return next;
}
export async function removeFollowUpsForConversation(accountEmail, threadId) {
    const bucket = await readBucket(accountEmail);
    bucket.records = bucket.records.filter((record) => record.threadId !== threadId);
    await writeBucket(bucket);
}
export async function markFollowUpsNotified(accountEmail, ids, notifiedAt, notificationKey) {
    const idSet = new Set(ids);
    const bucket = await readBucket(accountEmail);
    bucket.records = bucket.records.map((record) => idSet.has(record.id) && record.status === "due"
        ? { ...record, lastNotifiedAt: notifiedAt, notificationKey, updatedAt: notifiedAt }
        : record);
    await writeBucket(bucket);
}
