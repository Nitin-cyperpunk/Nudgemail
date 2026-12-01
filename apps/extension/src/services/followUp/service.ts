import { getConversationByThreadId, getConversationsByAccount } from "../storage/conversationRepository.ts";
import { getFollowUpsByAccount, markFollowUpsNotified, upsertFollowUps, updateFollowUp } from "../storage/followUpRepository.ts";
import { readSettings, saveSettings } from "../storage/settings.ts";
import { checkTrackedConversation } from "../gmail/replyDetection/service.ts";
import { calculateDueAt, isQuietHours, nextFollowUpAlarm, quietHoursEnd, reconcileFollowUps } from "./engine.ts";
import type { DiscoveredConversation } from "../../types/discovery.ts";
import type { RecipientFollowUp } from "../../types/followUp.ts";
import type { UserPreferences } from "../../types/settings.ts";

export const FOLLOW_UP_ALARM = "nudgemail-follow-up-check";
export const FOLLOW_UP_NOTIFICATION = "nudgemail-follow-up-reminder";
const VERIFY_CONCURRENCY = 1;
const RETRY_DELAY_MS = 60 * 60 * 1000;
const MAX_RETRY_FAILURES = 24;

function extensionApis() {
  if (typeof chrome === "undefined" || !chrome.alarms || !chrome.permissions) throw new Error("follow_up_extension_api_unavailable");
  return chrome;
}

export async function reconcileAccountFollowUps(accountEmail: string, options: { now?: Date; accountConnected?: boolean; conversations?: DiscoveredConversation[] } = {}): Promise<RecipientFollowUp[]> {
  const settings = await readSettings();
  const [conversations, existing] = await Promise.all([
    options.conversations ? Promise.resolve(options.conversations) : getConversationsByAccount(accountEmail),
    getFollowUpsByAccount(accountEmail),
  ]);
  const reconciled = reconcileFollowUps({
    accountEmail, conversations, existing, intervalDays: settings.preferences.reminderAfterDays,
    now: options.now, accountConnected: options.accountConnected,
  });
  await upsertFollowUps(accountEmail, reconciled);
  await refreshFollowUpAlarm();
  return reconciled;
}

export async function pauseAccountFollowUps(accountEmail: string, now = new Date()): Promise<void> {
  const records = await getFollowUpsByAccount(accountEmail);
  const at = now.toISOString();
  await upsertFollowUps(accountEmail, records.map((record) => ["closed", "resolved"].includes(record.status) ? record : {
    ...record, status: "paused", pauseReason: "account_disconnected", updatedAt: at,
  }));
  await refreshFollowUpAlarm();
}

export async function snoozeFollowUp(accountEmail: string, id: string, until: string, now = new Date()): Promise<RecipientFollowUp | undefined> {
  const time = Date.parse(until);
  if (!Number.isFinite(time) || time <= now.getTime()) throw new Error("follow_up_snooze_time_invalid");
  const updated = await updateFollowUp(accountEmail, id, (record) => record.status === "closed" || record.status === "resolved" ? record : {
    ...record, status: "snoozed", dueAt: record.dueAt ?? calculateDueAt(record.latestOutboundAt, record.intervalDays),
    snoozedUntil: new Date(time).toISOString(), lastNotifiedAt: null, notificationKey: null,
    verificationRetryAt: null, verificationFailures: 0, updatedAt: now.toISOString(),
    ...(record.pauseReason === "auto_reply" ? { manualOverride: true } : {}), pauseReason: undefined,
  });
  await refreshFollowUpAlarm();
  return updated;
}

export async function closeFollowUp(accountEmail: string, id: string, now = new Date()): Promise<RecipientFollowUp | undefined> {
  const updated = await updateFollowUp(accountEmail, id, (record) => ({
    ...record, status: "closed", dueAt: null, snoozedUntil: null, verificationRetryAt: null, updatedAt: now.toISOString(), pauseReason: undefined,
  }));
  await refreshFollowUpAlarm();
  return updated;
}

export async function reopenFollowUp(accountEmail: string, id: string, now = new Date()): Promise<RecipientFollowUp | undefined> {
  const record = (await getFollowUpsByAccount(accountEmail)).find((item) => item.id === id);
  if (!record) return undefined;
  const conversation = (await getConversationsByAccount(accountEmail)).find((item) => item.threadId === record.threadId);
  const recipient = conversation?.recipientReplyRecords.find((item) => item.email === record.recipientEmail);
  if (!conversation || conversation.replyCheckStatus !== "completed" || recipient?.status !== "awaiting_reply") throw new Error("follow_up_recipient_not_eligible");
  const updated = await updateFollowUp(accountEmail, id, (record) => {
    if (record.status !== "closed") return record;
    const dueAt = record.dueAt ?? calculateDueAt(record.latestOutboundAt, record.intervalDays);
    return { ...record, status: Date.parse(dueAt) <= now.getTime() ? "due" : "scheduled", dueAt, snoozedUntil: null,
      lastNotifiedAt: null, notificationKey: null, verificationRetryAt: null, updatedAt: now.toISOString(), pauseReason: undefined };
  });
  await refreshFollowUpAlarm();
  return updated;
}

export async function setFollowUpInterval(accountEmail: string, id: string, intervalDays: number, now = new Date()): Promise<RecipientFollowUp | undefined> {
  if (![1, 3, 5, 7].includes(intervalDays)) throw new Error("follow_up_interval_invalid");
  const updated = await updateFollowUp(accountEmail, id, (record) => {
    if (["closed", "resolved", "paused"].includes(record.status)) return record;
    const dueAt = calculateDueAt(record.latestOutboundAt, intervalDays);
    return { ...record, intervalDays, dueAt, status: "scheduled",
      snoozedUntil: null, lastNotifiedAt: null, notificationKey: null, verificationRetryAt: null,
      verificationFailures: 0, updatedAt: now.toISOString() };
  });
  await refreshFollowUpAlarm();
  return updated;
}

export async function resumePausedFollowUp(accountEmail: string, id: string, now = new Date()): Promise<RecipientFollowUp | undefined> {
  const record = (await getFollowUpsByAccount(accountEmail)).find((item) => item.id === id);
  if (!record) return undefined;
  if (record.pauseReason !== "auto_reply") throw new Error("follow_up_recipient_not_eligible");
  const conversation = await getConversationByThreadId(accountEmail, record.threadId);
  const recipient = conversation?.recipientReplyRecords.find((item) => item.email === record.recipientEmail);
  if (!conversation || conversation.replyCheckStatus !== "completed" || recipient?.status !== "auto_reply") throw new Error("follow_up_recipient_not_eligible");
  const updated = await updateFollowUp(accountEmail, id, (record) => {
    if (record.status !== "paused" || record.pauseReason !== "auto_reply") return record;
    const dueAt = record.dueAt ?? calculateDueAt(record.latestOutboundAt, record.intervalDays);
    return { ...record, status: Date.parse(dueAt) <= now.getTime() ? "due" : "scheduled", dueAt, pauseReason: undefined,
      manualOverride: true, lastNotifiedAt: null, notificationKey: null, verificationRetryAt: null, updatedAt: now.toISOString() };
  });
  await refreshFollowUpAlarm();
  return updated;
}

export async function enableDesktopNotifications(): Promise<boolean> {
  const api = extensionApis();
  const granted = await api.permissions.request({ permissions: ["notifications"] });
  const settings = await readSettings();
  await saveSettings({ ...settings, preferences: { ...settings.preferences, notificationsEnabled: granted } });
  if (granted) await refreshFollowUpAlarm();
  return granted;
}

export async function getNotificationPermission(): Promise<boolean> {
  const api = extensionApis();
  return api.permissions.contains({ permissions: ["notifications"] });
}

export async function updateQuietHours(preferences: UserPreferences): Promise<void> {
  const settings = await readSettings();
  await saveSettings({ ...settings, preferences });
  await refreshFollowUpAlarm();
}

function nextAlarmAt(records: RecipientFollowUp[], preferences: UserPreferences, canNotify: boolean, now: Date): number | undefined {
  const active = nextFollowUpAlarm(records, now.getTime());
  const dueUnnotified = records.some((record) => record.status === "due" && record.verificationFailures < MAX_RETRY_FAILURES && !record.lastNotifiedAt
    && (!record.verificationRetryAt || Date.parse(record.verificationRetryAt) <= now.getTime()));
  if (dueUnnotified && canNotify && preferences.notificationsEnabled) {
    if (isQuietHours(now, preferences.quietHoursEnabled, preferences.quietHoursStart, preferences.quietHoursEnd)) {
      const end = quietHoursEnd(now, preferences.quietHoursStart, preferences.quietHoursEnd).getTime();
      return active ? Math.min(active, end) : end;
    }
    return Math.min(active ?? Number.POSITIVE_INFINITY, now.getTime() + 30_000);
  }
  return active;
}

export async function refreshFollowUpAlarm(now = new Date()): Promise<void> {
  const api = extensionApis();
  const settings = await readSettings();
  const account = settings.account;
  if (!account) { await api.alarms.clear(FOLLOW_UP_ALARM); return; }
  const records = await getFollowUpsByAccount(account.emailAddress);
  const permission = await api.permissions.contains({ permissions: ["notifications"] }).catch(() => false);
  const when = nextAlarmAt(records, settings.preferences, permission, now);
  if (!when) { await api.alarms.clear(FOLLOW_UP_ALARM); return; }
  await api.alarms.clear(FOLLOW_UP_ALARM);
  api.alarms.create(FOLLOW_UP_ALARM, { when: Math.max(now.getTime() + 30_000, when) });
}

function scheduleNeedsVerification(record: RecipientFollowUp, now: Date): boolean {
  if (["closed", "resolved", "paused"].includes(record.status)) return false;
  if (record.verificationFailures >= MAX_RETRY_FAILURES && !record.verificationRetryAt) return false;
  if (record.status === "due" && record.lastNotifiedAt && !record.verificationRetryAt) return false;
  if (record.verificationRetryAt && Date.parse(record.verificationRetryAt) > now.getTime()) return false;
  if (record.status === "snoozed") return Boolean(record.snoozedUntil && Date.parse(record.snoozedUntil) <= now.getTime());
  return Boolean(record.dueAt && Date.parse(record.dueAt) <= now.getTime());
}

async function verifyAndReconcile(accountEmail: string, threadId: string, now: Date): Promise<void> {
  await checkTrackedConversation(accountEmail, threadId, { now: () => now });
  const [settings, conversations, records] = await Promise.all([
    readSettings(), getConversationsByAccount(accountEmail), getFollowUpsByAccount(accountEmail),
  ]);
  const updated = reconcileFollowUps({ accountEmail, conversations, existing: records, intervalDays: settings.preferences.reminderAfterDays, now, accountConnected: settings.account?.status === "connected" });
  await upsertFollowUps(accountEmail, updated.map((record) => record.threadId === threadId
    ? { ...record, verificationFailures: 0, verificationRetryAt: null }
    : record));
}

async function markVerificationDeferred(accountEmail: string, ids: string[], now: Date): Promise<void> {
  const retryAt = new Date(now.getTime() + RETRY_DELAY_MS).toISOString();
  for (const id of ids) await updateFollowUp(accountEmail, id, (record) => ({
    ...record, verificationFailures: Math.min(MAX_RETRY_FAILURES, record.verificationFailures + 1),
    verificationRetryAt: record.verificationFailures + 1 >= MAX_RETRY_FAILURES ? null : retryAt,
    updatedAt: now.toISOString(),
  }));
}

async function sendGroupedNotification(records: RecipientFollowUp[], now: Date): Promise<void> {
  if (!records.length) return;
  const api = extensionApis();
  const allowed = await api.permissions.contains({ permissions: ["notifications"] }).catch(() => false);
  if (!allowed) return;
  const id = FOLLOW_UP_NOTIFICATION;
  const conversationCount = new Set(records.map((record) => record.threadId)).size;
  const message = conversationCount === 1 ? "You have a conversation ready for follow-up." : `You have ${conversationCount} conversations ready for follow-up.`;
  await new Promise<void>((resolve, reject) => {
    api.notifications.create(id, { type: "basic", iconUrl: api.runtime.getURL("icon-128.png"), title: "NudgeMail — Follow-up reminder", message, priority: 0 }, () => {
      const error = api.runtime.lastError;
      if (error) reject(new Error("notification_unavailable")); else resolve();
    });
  });
  await markFollowUpsNotified(records[0].accountEmail, records.map((record) => record.id), now.toISOString(), id);
}

export interface DueProcessingDependencies {
  now: () => Date;
  verify: (accountEmail: string, threadId: string, now: Date) => Promise<void>;
}

const defaultDueDependencies: DueProcessingDependencies = { now: () => new Date(), verify: verifyAndReconcile };

export async function processDueFollowUps(dependencies = defaultDueDependencies): Promise<void> {
  const now = dependencies.now();
  const settings = await readSettings();
  const account = settings.account;
  if (!account || account.status !== "connected") {
    if (account) await pauseAccountFollowUps(account.emailAddress, now);
    else await refreshFollowUpAlarm(now);
    return;
  }
  const records = await getFollowUpsByAccount(account.emailAddress);
  const candidates = records.filter((record) => scheduleNeedsVerification(record, now));
  const threadIds = [...new Set(candidates.map((record) => record.threadId))];
  for (let index = 0; index < threadIds.length; index += VERIFY_CONCURRENCY) {
    const batch = threadIds.slice(index, index + VERIFY_CONCURRENCY);
    const results = await Promise.all(batch.map(async (threadId) => {
      try { await dependencies.verify(account.emailAddress, threadId, now); return { threadId, ok: true }; }
      catch { return { threadId, ok: false }; }
    }));
    const failed = results.filter((result) => !result.ok).map(({ threadId }) => threadId);
    if (failed.length) await markVerificationDeferred(account.emailAddress, candidates.filter((record) => failed.includes(record.threadId)).map((record) => record.id), now);
  }

  const latestSettings = await readSettings();
  if (!latestSettings.account || latestSettings.account.status !== "connected") {
    await pauseAccountFollowUps(account.emailAddress, now);
    return;
  }
  const latestRecords = await getFollowUpsByAccount(account.emailAddress);
  const allowed = latestSettings.preferences.notificationsEnabled && await getNotificationPermission().catch(() => false);
  const dueWithoutNotification = latestRecords.filter((record) => record.status === "due" && record.verificationFailures < MAX_RETRY_FAILURES && !record.lastNotifiedAt && !record.verificationRetryAt);
  if (dueWithoutNotification.length && allowed && !isQuietHours(now, latestSettings.preferences.quietHoursEnabled, latestSettings.preferences.quietHoursStart, latestSettings.preferences.quietHoursEnd)) {
    try { await sendGroupedNotification(dueWithoutNotification, now); }
    catch { /* Local due items remain visible if Chrome could not show a notification. */ }
  }
  await refreshFollowUpAlarm(now);
}

export function getFollowUpErrorMessage(code?: string): string {
  switch (code) {
    case "follow_up_snooze_time_invalid": return "Choose a snooze time in the future.";
    case "follow_up_interval_invalid": return "Choose a reminder interval of 1, 3, 5, or 7 days.";
    case "follow_up_recipient_not_eligible": return "Check this recipient's Gmail status before reopening or resuming a follow-up.";
    default: return "This follow-up could not be updated. Your saved conversation data is still available.";
  }
}

export async function restoreFollowUpSchedule(): Promise<void> {
  const settings = await readSettings();
  if (settings.account?.status === "connected") {
    const records = await getFollowUpsByAccount(settings.account.emailAddress);
    await upsertFollowUps(settings.account.emailAddress, reconcileFollowUps({ accountEmail: settings.account.emailAddress,
      conversations: await getConversationsByAccount(settings.account.emailAddress), existing: records,
      intervalDays: settings.preferences.reminderAfterDays, accountConnected: true }));
  } else if (settings.account) await pauseAccountFollowUps(settings.account.emailAddress);
  await refreshFollowUpAlarm();
}
