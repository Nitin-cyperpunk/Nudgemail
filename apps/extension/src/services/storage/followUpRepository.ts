import { getLocalStorageArea } from "./settings.ts";
import { normalizeEmailAddress } from "../gmail/discovery/normalizer.ts";
import type { FollowUpBucket, RecipientFollowUp } from "../../types/followUp.ts";

const KEY_PREFIX = "nudgemail.followUps.v1";

function normalized(email: string): string {
  const value = normalizeEmailAddress(email);
  if (!value || !value.includes("@")) throw new Error("follow_up_account_invalid");
  return value;
}

export function followUpId(accountEmail: string, threadId: string, recipientEmail: string): string {
  const account = normalized(accountEmail);
  const recipient = normalizeEmailAddress(recipientEmail);
  if (!threadId || !recipient.includes("@")) throw new Error("follow_up_identifier_invalid");
  return [account, threadId, recipient].join("|");
}

function storageKey(accountEmail: string): string {
  return `${KEY_PREFIX}:${encodeURIComponent(normalized(accountEmail))}`;
}

function validRecord(value: unknown, accountEmail: string): value is RecipientFollowUp {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<RecipientFollowUp>;
  const statuses = ["scheduled", "due", "snoozed", "closed", "resolved", "paused"];
  const nullableString = (candidate: unknown) => candidate === null || typeof candidate === "string";
  if (r.schemaVersion !== 1 || typeof r.id !== "string" || r.accountEmail !== accountEmail
    || typeof r.threadId !== "string" || !r.threadId || typeof r.recipientEmail !== "string") return false;
  return r.id === followUpId(accountEmail, r.threadId, r.recipientEmail)
    && typeof r.status === "string" && statuses.includes(r.status)
    && Number.isInteger(r.intervalDays) && (r.intervalDays ?? 0) >= 1 && (r.intervalDays ?? 0) <= 365
    && typeof r.latestOutboundAt === "string" && Number.isFinite(Date.parse(r.latestOutboundAt))
    && nullableString(r.latestOutboundMessageId) && nullableString(r.dueAt) && nullableString(r.snoozedUntil)
    && nullableString(r.lastNotifiedAt) && nullableString(r.notificationKey) && nullableString(r.verificationRetryAt)
    && Number.isInteger(r.verificationFailures) && typeof r.createdAt === "string" && typeof r.updatedAt === "string";
}

async function readBucket(accountEmail: string): Promise<FollowUpBucket> {
  const account = normalized(accountEmail);
  const key = storageKey(account);
  const raw = (await getLocalStorageArea().get([key]))[key];
  if (raw === undefined) return { schemaVersion: 1, accountEmail: account, records: [] };
  if (!raw || typeof raw !== "object") throw new Error("follow_up_storage_invalid");
  const bucket = raw as Partial<FollowUpBucket>;
  if (bucket.schemaVersion !== 1 || bucket.accountEmail !== account || !Array.isArray(bucket.records)
    || !bucket.records.every((record) => validRecord(record, account))) throw new Error("follow_up_storage_invalid");
  const unique = new Map<string, RecipientFollowUp>();
  for (const record of bucket.records) unique.set(record.id, record);
  return { schemaVersion: 1, accountEmail: account, records: [...unique.values()] };
}

async function writeBucket(bucket: FollowUpBucket): Promise<void> {
  const accountEmail = normalized(bucket.accountEmail);
  const records = [...new Map(bucket.records.map((record) => [record.id, record])).values()];
  if (!records.every((record) => validRecord(record, accountEmail))) throw new Error("follow_up_record_invalid");
  await getLocalStorageArea().set({ [storageKey(accountEmail)]: { schemaVersion: 1, accountEmail, records } satisfies FollowUpBucket });
}

export async function getFollowUpsByAccount(accountEmail: string): Promise<RecipientFollowUp[]> {
  return (await readBucket(accountEmail)).records.sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""));
}

export async function getFollowUp(accountEmail: string, id: string): Promise<RecipientFollowUp | undefined> {
  return (await readBucket(accountEmail)).records.find((record) => record.id === id);
}

export async function upsertFollowUps(accountEmail: string, records: RecipientFollowUp[]): Promise<void> {
  const bucket = await readBucket(accountEmail);
  for (const record of records) {
    if (!validRecord(record, bucket.accountEmail)) throw new Error("follow_up_record_invalid");
    const index = bucket.records.findIndex((existing) => existing.id === record.id);
    if (index >= 0) bucket.records[index] = record;
    else bucket.records.push(record);
  }
  await writeBucket(bucket);
}

export async function updateFollowUp(accountEmail: string, id: string, update: (current: RecipientFollowUp) => RecipientFollowUp | undefined): Promise<RecipientFollowUp | undefined> {
  const bucket = await readBucket(accountEmail);
  const index = bucket.records.findIndex((record) => record.id === id);
  if (index < 0) return undefined;
  const next = update(bucket.records[index]);
  if (next === undefined) bucket.records.splice(index, 1);
  else bucket.records[index] = next;
  await writeBucket(bucket);
  return next;
}

export async function removeFollowUpsForConversation(accountEmail: string, threadId: string): Promise<void> {
  const bucket = await readBucket(accountEmail);
  bucket.records = bucket.records.filter((record) => record.threadId !== threadId);
  await writeBucket(bucket);
}

export async function markFollowUpsNotified(accountEmail: string, ids: string[], notifiedAt: string, notificationKey: string): Promise<void> {
  const idSet = new Set(ids);
  const bucket = await readBucket(accountEmail);
  bucket.records = bucket.records.map((record) => idSet.has(record.id) && record.status === "due"
    ? { ...record, lastNotifiedAt: notifiedAt, notificationKey, updatedAt: notifiedAt }
    : record);
  await writeBucket(bucket);
}
