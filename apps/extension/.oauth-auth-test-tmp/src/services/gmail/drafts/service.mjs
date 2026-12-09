import { normalizeEmailAddress } from "../discovery/normalizer.mjs";
import { getConversationByThreadId } from "../../storage/conversationRepository.mjs";
import { getFollowUp } from "../../storage/followUpRepository.mjs";
import { readSettings, saveSettings } from "../../storage/settings.mjs";
import { beginGmailDraftOperation, getGmailDraftOperations, updateGmailDraftOperation } from "../../storage/gmailDraftRepository.mjs";
import { GmailApiError, createDraft, getThreadMetadata } from "../client.mjs";
import { withGmailComposeToken, withGmailToken } from "../../auth/google.mjs";
import { checkTrackedConversation } from "../replyDetection/service.mjs";
import { buildReplyMimeMessage } from "./mimeMessageBuilder.mjs";
const activeOperations = new Set();
const header = (message, name) => {
    const headers = message.payload?.headers ?? [];
    return headers.find((item) => item.name?.toLowerCase() === name.toLowerCase())?.value?.trim() ?? "";
};
function validMessageId(value) { return /^<?[^<>\s]+@[^<>\s]+>?$/.test(value) && !/[\r\n]/.test(value); }
async function hashOperation(parts) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parts.join("\n")));
    return [...new Uint8Array(bytes)].map((item) => item.toString(16).padStart(2, "0")).join("");
}
function errorCode(error) {
    if (error instanceof GmailApiError)
        return `gmail_${error.reason}`;
    if (error instanceof Error && /^draft_[a-z_]+$/.test(error.message))
        return error.message;
    if (error instanceof Error && ["oauth_configuration_missing", "oauth_configuration_invalid", "authorization_cancelled", "extension_context_unavailable", "gmail_compose_scope_not_requested"].includes(error.message))
        return error.message;
    return "draft_creation_failed";
}
async function eligible(accountEmail, threadId, recipientEmail, expectedOutboundMessageId) {
    const settings = await readSettings();
    if (!settings.account || settings.account.status !== "connected" || normalizeEmailAddress(settings.account.emailAddress) !== normalizeEmailAddress(accountEmail))
        throw new Error("draft_account_unavailable");
    if (!settings.gmailDraftsEnabled)
        throw new Error("draft_feature_disabled");
    let conversation = await getConversationByThreadId(accountEmail, threadId);
    if (!conversation || conversation.replyCheckStatus !== "completed")
        throw new Error("draft_reply_check_required");
    const normalizedRecipient = normalizeEmailAddress(recipientEmail);
    if (!normalizedRecipient || !normalizedRecipient.includes("@"))
        throw new Error("draft_recipient_invalid");
    const followUp = await getFollowUp(accountEmail, `${normalizeEmailAddress(accountEmail)}|${threadId}|${normalizedRecipient}`);
    if (!followUp || followUp.status !== "due")
        throw new Error("draft_follow_up_not_due");
    let thread;
    conversation = await checkTrackedConversation(accountEmail, threadId, {
        fetchThread: async (id, signal) => {
            thread = await withGmailComposeToken((token) => getThreadMetadata(token, id, { signal }), false);
            return thread;
        },
    });
    if (conversation.replyCheckStatus !== "completed")
        throw new Error("draft_reply_check_failed");
    const recipient = conversation.recipientReplyRecords.find((item) => normalizeEmailAddress(item.email) === normalizedRecipient);
    if (!recipient)
        throw new Error("draft_recipient_invalid");
    if (recipient.status !== "awaiting_reply")
        throw new Error("draft_recipient_replied");
    if (!recipient.latestOutboundMessageId || recipient.latestOutboundMessageId !== expectedOutboundMessageId)
        throw new Error("draft_conversation_changed");
    const parent = thread?.messages?.find((message) => message.id === recipient.latestOutboundMessageId);
    if (!parent || !parent.labelIds?.includes("SENT"))
        throw new Error("draft_threading_metadata_missing");
    const parentMessageId = header(parent, "Message-ID");
    const subject = header(parent, "Subject");
    if (!validMessageId(parentMessageId) || !subject || subject !== conversation.subject)
        throw new Error("draft_threading_metadata_missing");
    return { conversation, recipient, parent, parentMessageId, subject, thread };
}
export async function authorizeGmailDraftAccess(input) {
    const settings = await readSettings();
    if (!settings.account || settings.account.status !== "connected" || normalizeEmailAddress(settings.account.emailAddress) !== normalizeEmailAddress(input.accountEmail))
        throw new Error("draft_account_unavailable");
    if (input.threadId || input.recipientEmail || input.expectedOutboundMessageId) {
        if (!input.threadId || !input.recipientEmail || !input.expectedOutboundMessageId)
            throw new Error("draft_request_invalid");
        const conversation = await getConversationByThreadId(input.accountEmail, input.threadId);
        const recipient = conversation?.recipientReplyRecords.find((item) => normalizeEmailAddress(item.email) === normalizeEmailAddress(input.recipientEmail));
        const followUp = await getFollowUp(input.accountEmail, `${normalizeEmailAddress(input.accountEmail)}|${input.threadId}|${normalizeEmailAddress(input.recipientEmail)}`);
        if (!conversation || conversation.replyCheckStatus !== "completed" || !recipient || recipient.status !== "awaiting_reply" || recipient.latestOutboundMessageId !== input.expectedOutboundMessageId || !followUp || followUp.status !== "due")
            throw new Error("draft_follow_up_not_due");
        const refreshed = await checkTrackedConversation(input.accountEmail, input.threadId, {
            fetchThread: (id, signal) => withGmailToken((token) => getThreadMetadata(token, id, { signal })),
        });
        const freshRecipient = refreshed.recipientReplyRecords.find((item) => normalizeEmailAddress(item.email) === normalizeEmailAddress(input.recipientEmail));
        if (freshRecipient?.status !== "awaiting_reply")
            throw new Error("draft_recipient_replied");
        if (freshRecipient.latestOutboundMessageId !== input.expectedOutboundMessageId)
            throw new Error("draft_conversation_changed");
    }
    await withGmailComposeToken(async () => true, true);
    await saveSettings({ ...(await readSettings()), gmailDraftsEnabled: true });
}
export async function createGmailReplyDraft(input) {
    const accountEmail = normalizeEmailAddress(input.accountEmail);
    const recipientEmail = normalizeEmailAddress(input.recipientEmail);
    if (!input.body.trim() || input.body.length > 8000)
        throw new Error(input.body.trim() ? "draft_body_too_long" : "draft_body_empty");
    const operationKey = await hashOperation([accountEmail, input.threadId, recipientEmail, input.expectedOutboundMessageId, input.body]);
    if (activeOperations.has(operationKey))
        throw new Error("draft_operation_in_progress");
    activeOperations.add(operationKey);
    try {
        const details = await eligible(accountEmail, input.threadId, recipientEmail, input.expectedOutboundMessageId);
        const raw = buildReplyMimeMessage({
            to: recipientEmail,
            subject: details.subject,
            body: input.body,
            parentMessageId: details.parentMessageId,
            parentReferences: header(details.parent, "References"),
            parentInReplyTo: header(details.parent, "In-Reply-To"),
        });
        const earlierOperations = await getGmailDraftOperations(accountEmail);
        if (earlierOperations.some((item) => item.threadId === input.threadId && item.recipientEmail === recipientEmail && ["creating", "unknown"].includes(item.status)))
            throw new Error("draft_result_unknown");
        const now = new Date().toISOString();
        const started = await beginGmailDraftOperation({ accountEmail, threadId: input.threadId, recipientEmail, operationKey, updatedAt: now });
        if (!started.shouldCreate) {
            if (started.record.status === "created")
                return started.record;
            throw new Error(started.record.status === "unknown" || started.record.status === "creating" ? "draft_result_unknown" : "draft_operation_failed");
        }
        try {
            const result = await withGmailComposeToken((token) => createDraft(token, { threadId: input.threadId, raw }), false);
            if (!result.id || !result.message?.id || result.message.threadId !== input.threadId) {
                await updateGmailDraftOperation(accountEmail, operationKey, "unknown", { updatedAt: new Date().toISOString() });
                throw new Error("draft_result_unknown");
            }
            const createdAt = new Date().toISOString();
            const record = await updateGmailDraftOperation(accountEmail, operationKey, "created", {
                gmailDraftId: result.id, gmailMessageId: result.message.id, createdAt, updatedAt: createdAt,
            });
            if (!record)
                throw new Error("draft_result_unknown");
            return record;
        }
        catch (error) {
            if (error instanceof Error && error.message === "draft_result_unknown")
                throw error;
            const ambiguous = !(error instanceof GmailApiError) || error.reason === "network" || error.status >= 500;
            await updateGmailDraftOperation(accountEmail, operationKey, ambiguous ? "unknown" : "failed", { updatedAt: new Date().toISOString() }).catch(() => undefined);
            if (ambiguous)
                throw new Error("draft_result_unknown");
            throw new Error(errorCode(error));
        }
    }
    finally {
        activeOperations.delete(operationKey);
    }
}
export function openGmailDrafts() {
    if (typeof chrome === "undefined" || !chrome.tabs?.create)
        throw new Error("draft_open_unavailable");
    void chrome.tabs.create({ url: "https://mail.google.com/mail/u/0/#drafts" });
}
