import { normalizeEmailAddress } from "../gmail/discovery/normalizer.mjs";
import { followUpId } from "../storage/followUpRepository.mjs";
const DAY_MS = 24 * 60 * 60 * 1000;
export function calculateDueAt(latestOutboundAt, intervalDays) {
    const sentAt = Date.parse(latestOutboundAt);
    if (!Number.isFinite(sentAt) || !Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365)
        throw new Error("follow_up_deadline_invalid");
    return new Date(sentAt + intervalDays * DAY_MS).toISOString();
}
function isNewOutbound(previous, latestAt, latestMessageId) {
    const prev = Date.parse(previous.latestOutboundAt), next = Date.parse(latestAt);
    return Number.isFinite(next) && Number.isFinite(prev) && (next > prev || (next === prev && latestMessageId !== previous.latestOutboundMessageId));
}
function newRecord(accountEmail, conversation, recipientEmail, latestOutboundAt, latestOutboundMessageId, intervalDays, now, status, pauseReason) {
    const recipientEmailNormalized = normalizeEmailAddress(recipientEmail);
    return {
        schemaVersion: 1,
        id: followUpId(accountEmail, conversation.threadId, recipientEmailNormalized),
        accountEmail: normalizeEmailAddress(accountEmail),
        threadId: conversation.threadId,
        recipientEmail: recipientEmailNormalized,
        status,
        intervalDays,
        latestOutboundAt,
        latestOutboundMessageId,
        dueAt: status === "paused" ? null : calculateDueAt(latestOutboundAt, intervalDays),
        snoozedUntil: null,
        lastNotifiedAt: null,
        notificationKey: null,
        verificationRetryAt: null,
        verificationFailures: 0,
        ...(pauseReason ? { pauseReason } : {}),
        createdAt: now,
        updatedAt: now,
    };
}
export function reconcileFollowUps(input) {
    const nowDate = input.now ?? new Date();
    const now = nowDate.toISOString();
    const accountEmail = normalizeEmailAddress(input.accountEmail);
    const result = new Map(input.existing.filter((item) => item.accountEmail === accountEmail).map((item) => [item.id, item]));
    for (const conversation of input.conversations) {
        if (normalizeEmailAddress(conversation.accountEmail) !== accountEmail)
            continue;
        if (["failed", "running"].includes(conversation.replyCheckStatus))
            continue;
        for (const recipient of conversation.recipientReplyRecords) {
            const email = normalizeEmailAddress(recipient.email);
            if (!email || email === accountEmail)
                continue;
            const id = followUpId(accountEmail, conversation.threadId, email);
            const previous = result.get(id);
            const latestOutboundAt = recipient.latestOutboundAt;
            const latestOutboundMessageId = recipient.latestOutboundMessageId;
            if (!latestOutboundAt || !Number.isFinite(Date.parse(latestOutboundAt))) {
                if (previous && !["closed", "resolved"].includes(previous.status))
                    result.set(id, { ...previous, status: "paused", dueAt: null, snoozedUntil: null, pauseReason: "unknown_reply_state", updatedAt: now });
                continue;
            }
            if (recipient.status === "replied") {
                if (previous && previous.status !== "resolved")
                    result.set(id, { ...previous, status: "resolved", dueAt: null, snoozedUntil: null, pauseReason: undefined, manualOverride: false, verificationRetryAt: null, updatedAt: now });
                continue;
            }
            if (recipient.status === "bounced") {
                if (previous && !["closed", "resolved"].includes(previous.status))
                    result.set(id, { ...previous, status: "paused", dueAt: null, snoozedUntil: null, pauseReason: "unknown_reply_state", manualOverride: false, updatedAt: now });
                continue;
            }
            if (recipient.status === "auto_reply") {
                if (previous?.status === "closed")
                    continue;
                if (previous?.manualOverride && ["scheduled", "due", "snoozed"].includes(previous.status)) {
                    const resumed = { ...previous, pauseReason: undefined, updatedAt: now };
                    if (resumed.status === "snoozed" && resumed.snoozedUntil && Date.parse(resumed.snoozedUntil) <= nowDate.getTime()) {
                        resumed.status = "due";
                        resumed.snoozedUntil = null;
                    }
                    else if (resumed.status === "scheduled" && resumed.dueAt && Date.parse(resumed.dueAt) <= nowDate.getTime())
                        resumed.status = "due";
                    result.set(id, resumed);
                }
                else if (previous)
                    result.set(id, { ...previous, status: "paused", dueAt: previous.dueAt ?? calculateDueAt(previous.latestOutboundAt, previous.intervalDays), snoozedUntil: null, pauseReason: "auto_reply", manualOverride: false, updatedAt: now });
                else
                    result.set(id, newRecord(accountEmail, conversation, email, latestOutboundAt, latestOutboundMessageId, input.intervalDays, now, "paused", "auto_reply"));
                continue;
            }
            if (recipient.status !== "awaiting_reply" || conversation.replyCheckStatus !== "completed") {
                if (previous && !["closed", "resolved"].includes(previous.status) && previous.status !== "paused")
                    result.set(id, { ...previous, status: "paused", dueAt: previous.dueAt, snoozedUntil: null, pauseReason: "unknown_reply_state", manualOverride: false, updatedAt: now });
                continue;
            }
            if (!previous) {
                const created = newRecord(accountEmail, conversation, email, latestOutboundAt, latestOutboundMessageId, input.intervalDays, now, "scheduled");
                if (Date.parse(created.dueAt) <= nowDate.getTime())
                    created.status = "due";
                result.set(id, created);
                continue;
            }
            if (isNewOutbound(previous, latestOutboundAt, latestOutboundMessageId)) {
                result.set(id, {
                    ...previous, status: "scheduled", intervalDays: input.intervalDays, latestOutboundAt, latestOutboundMessageId,
                    dueAt: calculateDueAt(latestOutboundAt, input.intervalDays), snoozedUntil: null, lastNotifiedAt: null,
                    notificationKey: null, verificationRetryAt: null, verificationFailures: 0, pauseReason: undefined, manualOverride: false, updatedAt: now,
                });
                continue;
            }
            if (previous.status === "paused" && previous.pauseReason === "account_disconnected" && input.accountConnected !== false) {
                const dueAt = previous.dueAt ?? calculateDueAt(previous.latestOutboundAt, previous.intervalDays);
                result.set(id, { ...previous, status: "scheduled", dueAt, pauseReason: undefined, updatedAt: now });
            }
            else if (previous.status === "paused" && previous.pauseReason === "unknown_reply_state") {
                result.set(id, { ...previous, status: previous.dueAt && Date.parse(previous.dueAt) <= nowDate.getTime() ? "due" : "scheduled", dueAt: previous.dueAt ?? calculateDueAt(latestOutboundAt, previous.intervalDays), pauseReason: undefined, updatedAt: now });
            }
            else if (previous.status === "paused" && previous.pauseReason === "auto_reply") {
                result.set(id, { ...previous, status: previous.dueAt && Date.parse(previous.dueAt) <= nowDate.getTime() ? "due" : "scheduled", dueAt: previous.dueAt ?? calculateDueAt(latestOutboundAt, previous.intervalDays), pauseReason: undefined, updatedAt: now });
            }
            else if (previous.status === "scheduled" && previous.dueAt && Date.parse(previous.dueAt) <= nowDate.getTime()) {
                result.set(id, { ...previous, status: "due", updatedAt: now });
            }
            else if (previous.status === "snoozed" && previous.snoozedUntil && Date.parse(previous.snoozedUntil) <= nowDate.getTime()) {
                result.set(id, { ...previous, status: "due", snoozedUntil: null, updatedAt: now });
            }
            else if (["closed", "resolved"].includes(previous.status)) {
                result.set(id, previous);
            }
            else if (input.accountConnected === false) {
                result.set(id, { ...previous, status: "paused", pauseReason: "account_disconnected", updatedAt: now });
            }
            else if (previous.latestOutboundAt !== latestOutboundAt || previous.latestOutboundMessageId !== latestOutboundMessageId) {
                result.set(id, { ...previous, latestOutboundAt, latestOutboundMessageId, updatedAt: now });
            }
        }
    }
    if (input.accountConnected === false) {
        for (const [id, record] of result)
            if (!["closed", "resolved", "paused"].includes(record.status))
                result.set(id, { ...record, status: "paused", pauseReason: "account_disconnected", updatedAt: now });
    }
    return [...result.values()].sort((a, b) => (a.dueAt ?? "").localeCompare(b.dueAt ?? ""));
}
export function calculateSnoozeUntil(choice, now = new Date()) {
    const target = new Date(now);
    if (choice === "later_today") {
        target.setHours(17, 0, 0, 0);
        if (target.getTime() <= now.getTime())
            target.setTime(now.getTime() + DAY_MS);
    }
    else {
        const days = choice === "tomorrow" ? 1 : choice === "in_3_days" ? 3 : 7;
        target.setTime(now.getTime() + days * DAY_MS);
    }
    return target.toISOString();
}
export function validateCustomSnooze(value, now = new Date()) {
    const timestamp = new Date(value).getTime();
    if (!Number.isFinite(timestamp) || timestamp <= now.getTime())
        throw new Error("follow_up_snooze_time_invalid");
    return new Date(timestamp).toISOString();
}
function minutes(value) {
    const [hours, mins] = value.split(":").map(Number);
    return hours * 60 + mins;
}
export function isQuietHours(date, enabled, start, end) {
    if (!enabled || start === end)
        return false;
    const current = date.getHours() * 60 + date.getMinutes();
    const from = minutes(start), to = minutes(end);
    return from < to ? current >= from && current < to : current >= from || current < to;
}
export function quietHoursEnd(date, start, end) {
    const result = new Date(date);
    const endMinutes = minutes(end);
    const currentMinutes = date.getHours() * 60 + date.getMinutes();
    const startedBeforeMidnight = minutes(start) > endMinutes && currentMinutes >= minutes(start);
    result.setHours(Math.floor(endMinutes / 60), endMinutes % 60, 0, 0);
    if (startedBeforeMidnight)
        result.setDate(result.getDate() + 1);
    return result;
}
export function nextFollowUpAlarm(records, now = Date.now()) {
    const times = records.flatMap((record) => {
        if (record.status === "scheduled") {
            if (record.verificationFailures >= 24 && record.dueAt && Date.parse(record.dueAt) <= now)
                return [];
            if (record.verificationRetryAt)
                return [Date.parse(record.verificationRetryAt)];
            if (record.dueAt)
                return [Date.parse(record.dueAt)];
        }
        if (record.status === "snoozed" && record.snoozedUntil)
            return [Date.parse(record.snoozedUntil)];
        if (record.status === "due") {
            if (record.verificationFailures >= 24 && !record.verificationRetryAt)
                return [];
            if (record.verificationRetryAt)
                return [Date.parse(record.verificationRetryAt)];
        }
        return [];
    }).filter(Number.isFinite);
    return times.length ? Math.max(now + 30_000, Math.min(...times)) : undefined;
}
