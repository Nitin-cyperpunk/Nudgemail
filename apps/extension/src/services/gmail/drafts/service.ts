import { withIncrementalDraftToken } from "../../auth/incrementalDraftOAuth.ts";
import { getThreadMetadata, createDraft, GmailApiError } from "../client.ts";
import { classifyThreadReplies } from "../replyDetection/classifier.ts";
import { buildReplyMimeMessage } from "./mimeMessageBuilder.ts";
import { normalizeEmailAddress } from "../discovery/normalizer.ts";
import {
  getConversationByThreadId,
  updateConversation,
} from "../../storage/conversationRepository.ts";
import {
  getFollowUpsByAccount,
  updateFollowUp,
  followUpId,
} from "../../storage/followUpRepository.ts";
import { readSettings } from "../../storage/settings.ts";
import {
  beginGmailDraftOperation,
  updateGmailDraftOperation,
} from "../../storage/gmailDraftRepository.ts";
import type { GmailDraftRecord } from "../../../types/gmailDraft.ts";

const activeOperations = new Set<string>();
const MAILBOX = /[A-Z0-9.!#$%&'*+\/=?^_{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}/gi;
function addresses(value: string): string[] {
  return [...value.matchAll(MAILBOX)].map((m) => normalizeEmailAddress(m[0]));
}
function headers(
  message: { payload?: { headers?: Array<{ name?: string; value?: string }> } },
  name: string,
): string[] {
  return (message.payload?.headers ?? [])
    .filter((h) => h.name?.toLowerCase() === name.toLowerCase())
    .map((h) => h.value?.trim() ?? "")
    .filter(Boolean);
}
function oneHeader(
  message: { payload?: { headers?: Array<{ name?: string; value?: string }> } },
  name: string,
): string | undefined {
  return headers(message, name)[0];
}
function safeId(value: string): string {
  if (!value || value.length > 500 || /[\r\n\0]/.test(value))
    throw new Error("draft_threading_metadata_missing");
  return value;
}
async function operationKey(input: {
  accountEmail: string;
  threadId: string;
  recipientEmail: string;
  outboundId: string;
}): Promise<string> {
  const data = JSON.stringify([
    normalizeEmailAddress(input.accountEmail),
    input.threadId,
    normalizeEmailAddress(input.recipientEmail),
    input.outboundId,
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function apiError(error: unknown): Error {
  if (error instanceof GmailApiError) {
    if (error.status === 401) return new Error("gmail_authorization_expired");
    if (error.status === 403) return new Error("gmail_compose_permission_or_verification_required");
    if (error.status === 404) return new Error("gmail_thread_not_found");
    if (error.status === 429 || error.reason === "quota" || error.reason === "rate_limited")
      return new Error("gmail_rate_limited");
    if (error.status >= 500 || error.status === 0 || error.reason === "network")
      return new Error("draft_outcome_unknown");
    return new Error("gmail_draft_invalid");
  }
  if (
    error instanceof Error &&
    [
      "compose_permission_required",
      "compose_permission_partial",
      "compose_grants_unavailable",
      "oauth_configuration_missing",
      "oauth_configuration_invalid",
      "authorization_cancelled",
      "extension_context_unavailable",
      "compose_authorization_failed",
      "gmail_account_unavailable",
    ].includes(error.message)
  )
    return new Error(error.message);
  return new Error("draft_outcome_unknown");
}

/** Called only from an explicit user draft-access action. */
export async function authorizeGmailDraftAccess(input: {
  accountEmail: string;
  threadId?: string;
  recipientEmail?: string;
  expectedOutboundMessageId?: string;
}): Promise<void> {
  const settings = await readSettings();
  if (
    !settings.account ||
    settings.account.status !== "connected" ||
    normalizeEmailAddress(settings.account.emailAddress) !==
      normalizeEmailAddress(input.accountEmail)
  )
    throw new Error("gmail_account_unavailable");
  if (!settings.gmailDraftsEnabled) throw new Error("gmail_drafts_disabled");
  await withIncrementalDraftToken(async () => undefined, true);
}

/** Creates one explicitly requested draft. There is deliberately no send operation. */
export async function createGmailReplyDraft(input: {
  accountEmail: string;
  threadId: string;
  recipientEmail: string;
  expectedOutboundMessageId: string;
  body: string;
}): Promise<GmailDraftRecord> {
  const accountEmail = normalizeEmailAddress(input.accountEmail),
    recipientEmail = normalizeEmailAddress(input.recipientEmail);
  const settings = await readSettings();
  if (
    !settings.account ||
    settings.account.status !== "connected" ||
    normalizeEmailAddress(settings.account.emailAddress) !== accountEmail
  )
    throw new Error("gmail_account_unavailable");
  if (!settings.gmailDraftsEnabled) throw new Error("gmail_drafts_disabled");
  if (
    !input.threadId ||
    !input.expectedOutboundMessageId ||
    !recipientEmail.includes("@") ||
    recipientEmail === accountEmail ||
    !input.body.trim() ||
    input.body.length > 8000
  )
    throw new Error("draft_input_invalid");
  const conversation = await getConversationByThreadId(accountEmail, input.threadId);
  const followUp = (await getFollowUpsByAccount(accountEmail)).find(
    (r) => r.id === followUpId(accountEmail, input.threadId, recipientEmail),
  );
  const recipient = conversation?.recipientReplyRecords.find(
    (r) => normalizeEmailAddress(r.email) === recipientEmail,
  );
  if (
    !conversation ||
    !followUp ||
    followUp.status !== "due" ||
    conversation.replyCheckStatus !== "completed" ||
    recipient?.status !== "awaiting_reply"
  )
    throw new Error("draft_recipient_not_eligible");

  // Fetch one fresh metadata snapshot, classify it, persist it, then build the MIME reply from that same snapshot.
  const thread = await withIncrementalDraftToken(
    (token) => getThreadMetadata(token, input.threadId),
    false,
  ).catch((e) => {
    throw apiError(e);
  });
  if (thread.id !== input.threadId || !Array.isArray(thread.messages))
    throw new Error("draft_threading_metadata_missing");
  const checkedAt = new Date().toISOString();
  const classification = classifyThreadReplies({ thread, conversation, checkedAt });
  const fresh = await updateConversation(accountEmail, input.threadId, {
    ...classification,
    replyCheckStatus: "completed",
  });
  const freshRecipient = fresh?.recipientReplyRecords.find(
    (r) => normalizeEmailAddress(r.email) === recipientEmail,
  );
  if (freshRecipient?.status === "replied") {
    await updateFollowUp(accountEmail, followUp.id, (current) => ({
      ...current,
      status: "resolved",
      dueAt: null,
      snoozedUntil: null,
      updatedAt: checkedAt,
    }));
    throw new Error("draft_recipient_replied");
  }
  if (!fresh || fresh.replyCheckStatus !== "completed" || !freshRecipient)
    throw new Error("draft_reply_status_unknown");
  if (freshRecipient.latestOutboundMessageId !== input.expectedOutboundMessageId) {
    const latestOutboundAt = freshRecipient.latestOutboundAt;
    if (latestOutboundAt)
      await updateFollowUp(accountEmail, followUp.id, (current) => ({
        ...current,
        status: "scheduled",
        latestOutboundAt,
        latestOutboundMessageId: freshRecipient.latestOutboundMessageId,
        dueAt: new Date(
          Date.parse(latestOutboundAt) + current.intervalDays * 86_400_000,
        ).toISOString(),
        snoozedUntil: null,
        lastNotifiedAt: null,
        notificationKey: null,
        updatedAt: checkedAt,
      }));
    throw new Error("draft_conversation_changed");
  }
  if (freshRecipient.status !== "awaiting_reply") {
    const pause = freshRecipient.status === "auto_reply" || freshRecipient.status === "unknown";
    await updateFollowUp(accountEmail, followUp.id, (current) => ({
      ...current,
      status: pause ? "paused" : "closed",
      pauseReason:
        freshRecipient.status === "auto_reply"
          ? "auto_reply"
          : freshRecipient.status === "unknown"
            ? "unknown_reply_state"
            : undefined,
      dueAt: null,
      snoozedUntil: null,
      updatedAt: checkedAt,
    }));
    throw new Error(
      freshRecipient.status === "auto_reply"
        ? "draft_recipient_auto_reply"
        : freshRecipient.status === "bounced"
          ? "draft_recipient_bounced"
          : "draft_reply_status_unknown",
    );
  }
  const parent = thread.messages
    .filter(
      (m) =>
        m.labelIds?.includes("SENT") &&
        typeof m.internalDate === "string" &&
        Number.isFinite(Number(m.internalDate)) &&
        addresses(["To", "Cc", "Bcc"].flatMap((h) => headers(m, h)).join(",")).includes(
          recipientEmail,
        ),
    )
    .sort((a, b) => Number(b.internalDate) - Number(a.internalDate))[0];
  if (!parent || parent.id !== input.expectedOutboundMessageId)
    throw new Error("draft_conversation_changed");
  const parentMessageId = oneHeader(parent, "Message-ID"),
    subject = oneHeader(parent, "Subject") ?? conversation.subject;
  if (!parentMessageId || !subject || subject === "(No subject)")
    throw new Error("draft_threading_metadata_missing");
  const raw = buildReplyMimeMessage({
    to: recipientEmail,
    subject,
    body: input.body,
    parentMessageId: safeId(parentMessageId),
    parentReferences: oneHeader(parent, "References"),
    parentInReplyTo: oneHeader(parent, "In-Reply-To"),
  });
  const opKey = await operationKey({
    accountEmail,
    threadId: input.threadId,
    recipientEmail,
    outboundId: input.expectedOutboundMessageId,
  });
  const now = new Date().toISOString();
  if (activeOperations.has(opKey)) throw new Error("draft_operation_in_progress");
  activeOperations.add(opKey);
  try {
    const begun = await beginGmailDraftOperation({
      accountEmail,
      threadId: input.threadId,
      recipientEmail,
      operationKey: opKey,
      updatedAt: now,
    });
    if (!begun.shouldCreate) {
      if (begun.record.status === "created") return begun.record;
      throw new Error(
        begun.record.status === "unknown" || begun.record.status === "creating"
          ? "draft_outcome_unknown"
          : "draft_operation_already_attempted",
      );
    }
    try {
      const response = await withIncrementalDraftToken(
        (token) => createDraft(token, { threadId: input.threadId, raw }),
        false,
      );
      if (!response.id || !response.message?.id || response.message.threadId !== input.threadId) {
        await updateGmailDraftOperation(accountEmail, opKey, "unknown", {
          updatedAt: new Date().toISOString(),
        });
        throw new Error("draft_outcome_unknown");
      }
      const createdAt = new Date().toISOString();
      const record = await updateGmailDraftOperation(accountEmail, opKey, "created", {
        gmailDraftId: response.id,
        gmailMessageId: response.message.id,
        createdAt,
        updatedAt: createdAt,
      });
      if (!record) throw new Error("draft_storage_write_failed");
      return record;
    } catch (error) {
      const normalized = apiError(error),
        state = normalized.message === "draft_outcome_unknown" ? "unknown" : "failed";
      await updateGmailDraftOperation(accountEmail, opKey, state, {
        updatedAt: new Date().toISOString(),
      }).catch(() => undefined);
      throw normalized;
    }
  } finally {
    activeOperations.delete(opKey);
  }
}

export function openGmailDrafts(): void {
  if (typeof chrome === "undefined" || !chrome.tabs?.create)
    throw new Error("draft_open_unavailable");
  void chrome.tabs.create({ url: "https://mail.google.com/mail/u/0/#drafts" });
}
