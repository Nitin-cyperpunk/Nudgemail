import { processDueFollowUps, refreshFollowUpAlarm, restoreFollowUpSchedule } from "./services/followUp/service.ts";
import { readSettings, saveSettings } from "./services/storage/settings.ts";
import type { AIBackgroundRequest, AIBackgroundResponse, PreparedGeminiContext } from "./types/ai.ts";
import { withGmailToken } from "./services/auth/google.ts";
import { getThreadFull } from "./services/gmail/client.ts";
import { getConversationByThreadId } from "./services/storage/conversationRepository.ts";
import { getFollowUpsByAccount } from "./services/storage/followUpRepository.ts";
import { prepareGeminiContext } from "./services/ai/context.ts";
import { buildFollowUpPrompt } from "./services/ai/prompt.ts";
import { requestGemini, safeGeminiError, testGeminiKey } from "./services/ai/provider.ts";
import { checkTrackedConversation } from "./services/gmail/replyDetection/service.ts";
import { authorizeGmailDraftAccess, createGmailReplyDraft, openGmailDrafts } from "./services/gmail/drafts/service.ts";
import type { GmailDraftBackgroundRequest } from "./types/ai.ts";

// Register MV3 listeners at module scope so Chrome can wake this worker for events.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "nudgemail-follow-up-check") void processDueFollowUps().catch(() => undefined);
});

chrome.runtime.onStartup.addListener(() => { void restoreFollowUpSchedule().catch(() => undefined); });
chrome.runtime.onInstalled.addListener(() => { void restoreFollowUpSchedule().catch(() => undefined); });

chrome.permissions.onRemoved.addListener((permissions) => {
  if (!permissions.permissions?.includes("notifications")) return;
  void (async () => {
    const settings = await readSettings();
    await saveSettings({ ...settings, preferences: { ...settings.preferences, notificationsEnabled: false } });
    await refreshFollowUpAlarm();
  })().catch(() => undefined);
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId !== "nudgemail-follow-up-reminder") return;
  void chrome.notifications.clear(notificationId);
  if (chrome.action.openPopup) void chrome.action.openPopup().catch(() => undefined);
});

const aiControllers = new Map<string, AbortController>();
function aiErrorCode(error: unknown): string {
  if (error instanceof Error && ["ai_key_missing", "ai_extension_storage_unavailable", "ai_account_unavailable", "ai_not_eligible", "ai_reply_check_required", "ai_context_changed", "ai_no_selected_context", "ai_test_failed"].includes(error.message)) return error.message;
  return safeGeminiError(error);
}
function snapshotHash(context: Omit<PreparedGeminiContext, "snapshotHash" | "latestOutboundMessageId">): Promise<string> {
  const data = JSON.stringify({ threadId: context.threadId, recipient: context.recipientEmail, subject: context.subject, messages: context.messages.map(({ id, sender, date, direction, previewText }) => ({ id, sender, date, direction, previewText })) });
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)).then((digest) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""));
}
async function eligibleContext(threadId: string, recipientEmail: string, signal?: AbortSignal) {
  const settings = await readSettings();
  const account = settings.account;
  if (!account || account.status !== "connected") throw new Error("ai_account_unavailable");
  const conversation = await getConversationByThreadId(account.emailAddress, threadId);
  const recipient = conversation?.recipientReplyRecords.find((item) => item.email === recipientEmail.toLowerCase());
  const followUps = await getFollowUpsByAccount(account.emailAddress);
  const followUp = followUps.find((item) => item.threadId === threadId && item.recipientEmail.toLowerCase() === recipientEmail.toLowerCase());
  if (!conversation || conversation.replyCheckStatus !== "completed" || recipient?.status !== "awaiting_reply" || !followUp || !["scheduled", "due", "snoozed"].includes(followUp.status)) throw new Error("ai_not_eligible");
  const thread = await withGmailToken((token) => getThreadFull(token, threadId, { signal }));
  const context = prepareGeminiContext({ thread, recipientEmail, accountEmail: account.emailAddress });
  if (!context.messages.length || !context.messages.some((message) => message.direction === "sent")) throw new Error("ai_no_selected_context");
  return { settings, conversation, recipient, context, hash: await snapshotHash(context) };
}
function aiResponseError(error: unknown): string {
  if (error instanceof Error && error.message === "ai_key_missing") return "Add a Gemini API key in Settings first.";
  if (error instanceof Error && error.message === "ai_extension_storage_unavailable") return "Key storage is unavailable in this extension context. Reopen NudgeMail and try again.";
  if (error instanceof Error && error.message === "ai_account_unavailable") return "Reconnect Gmail before preparing conversation context.";
  if (error instanceof Error && error.message === "ai_not_eligible") return "This recipient is no longer eligible for a follow-up. Check replies and follow-up status again.";
  if (error instanceof Error && error.message === "ai_reply_check_required") return "Check replies for this conversation before drafting.";
  if (error instanceof Error && error.message === "ai_context_changed") return "The conversation changed after review. Prepare and review the updated context again.";
  if (error instanceof Error && error.message === "ai_no_selected_context") return "No verified sent-message context is available for this recipient.";
  if (error instanceof Error && error.message === "ai_test_failed") return "The key did not complete the small Gemini connection test.";
  if (error instanceof Error && error.message === "ai_age_gate_required") return "Gemini API use is limited by Google to adults (18+) for professional or business purposes.";
  if (error instanceof Error && error.message === "ai_empty_output") return "Gemini returned an empty draft. Try again with different context.";
  if (error instanceof Error && error.message === "ai_output_too_long") return "Gemini returned an unexpectedly long response. Try again.";
  if (error instanceof Error && error.message === "ai_provider_error" && typeof error.cause === "string") return error.cause;
  return "The AI request could not be completed. No email was sent or saved.";
}
async function handleAIRequest(request: AIBackgroundRequest): Promise<AIBackgroundResponse> {
  if (request.type === "nudgemail.ai.cancel") { aiControllers.get(request.requestId)?.abort(); return { ok: true, value: true }; }
  try {
    if (request.type === "nudgemail.ai.test") {
      const settings = await readSettings();
      if (!settings.geminiConfiguration.adultBusinessUseConfirmed) throw new Error("ai_age_gate_required");
      await testGeminiKey(); return { ok: true, value: true };
    }
    if (request.type === "nudgemail.ai.prepare") {
      const result = await eligibleContext(request.threadId, request.recipientEmail);
      if (!result.recipient.latestOutboundMessageId) throw new Error("ai_no_selected_context");
      return { ok: true, value: { ...result.context, snapshotHash: result.hash, latestOutboundMessageId: result.recipient.latestOutboundMessageId } };
    }
    const controller = new AbortController(); aiControllers.set(request.requestId, controller);
    try {
      const current = await readSettings();
      if (!current.geminiConfiguration.adultBusinessUseConfirmed) throw new Error("ai_age_gate_required");
      if (!current.account || current.account.status !== "connected") throw new Error("ai_account_unavailable");
      await checkTrackedConversation(current.account.emailAddress, request.threadId, { signal: controller.signal });
      const fresh = await eligibleContext(request.threadId, request.recipientEmail, controller.signal);
      if (fresh.hash !== request.snapshotHash) throw new Error("ai_context_changed");
      const selected = new Set(request.includedMessageIds);
      const messages = fresh.context.messages.filter((message) => selected.has(message.id));
      if (!messages.length || !messages.some((message) => message.direction === "sent")) throw new Error("ai_no_selected_context");
      const prompt = buildFollowUpPrompt({ recipient: fresh.recipient.email, subject: fresh.context.subject, messages, options: request });
      const draft = await requestGemini(prompt, { signal: controller.signal });
      return { ok: true, value: draft };
    } finally { aiControllers.delete(request.requestId); }
  } catch (error) { return { ok: false, error: aiResponseError(error) }; }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  if (!message || typeof message !== "object" || !("type" in message)) return false;
  if (String(message.type).startsWith("nudgemail.ai.")) {
    const request = message as AIBackgroundRequest;
    void handleAIRequest(request).then(sendResponse, (error) => sendResponse({ ok: false, error: aiResponseError(error) }));
    return true;
  }
  if (!String(message.type).startsWith("nudgemail.gmailDraft.")) return false;
  const request = message as GmailDraftBackgroundRequest;
  void handleGmailDraftRequest(request).then(sendResponse, (error) => sendResponse({ ok: false, error: gmailDraftError(error) }));
  return true;
});

function gmailDraftError(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  if (code === "authorization_cancelled") return "Google draft access was cancelled. No Gmail draft was created.";
  if (code === "oauth_configuration_missing" || code === "oauth_configuration_invalid") return "Gmail draft access needs a valid OAuth client configuration.";
  if (code === "compose_permission_required" || code === "compose_permission_partial" || code === "compose_grants_unavailable") return "Google did not grant all Gmail draft permissions. Check the consent screen and approve Gmail draft access.";
  if (code === "compose_authorization_failed") return "Google could not complete Gmail draft authorization. Try again from this action.";
  if (code === "gmail_drafts_disabled") return "Enable Gmail draft creation in Settings before creating a draft.";
  if (["gmail_account_unavailable", "authorization_required", "extension_context_unavailable"].includes(code)) return "Reconnect Gmail before creating a draft.";
  if (code === "draft_reply_status_unknown") return "The latest reply status could not be verified. Check replies and try again.";
  if (code === "draft_recipient_not_eligible") return "This recipient is not eligible for a draft. Check the follow-up and reply status.";
  if (code === "draft_recipient_replied") return "This recipient has replied. No draft was created; refresh the conversation first.";
  if (code === "draft_recipient_auto_reply") return "This recipient sent an automated reply. NudgeMail paused the follow-up; no draft was created.";
  if (code === "draft_recipient_bounced") return "Gmail reported a delivery failure for this recipient. No draft was created.";
  if (code === "draft_conversation_changed") return "A newer message was sent or the conversation changed. Refresh it and review your draft again.";
  if (code === "draft_follow_up_not_due") return "This recipient does not currently have a due follow-up.";
  if (code === "draft_threading_metadata_missing") return "NudgeMail could not confidently attach this draft to the original Gmail conversation.";
  if (code === "draft_outcome_unknown") return "Gmail may have created the draft, but NudgeMail could not confirm it. Check Gmail Drafts before trying again.";
  if (code === "draft_operation_in_progress") return "This Gmail draft is already being created.";
  if (code === "draft_operation_already_attempted") return "This draft attempt already finished. Review Gmail Drafts before starting another attempt.";
  if (code === "draft_storage_write_failed") return "Gmail may have saved the draft, but NudgeMail could not save its local reference. Check Gmail Drafts before retrying.";
  if (code === "gmail_authorization_expired") return "Gmail access expired. Reconnect Gmail, then review the draft action again.";
  if (code === "gmail_compose_permission_or_verification_required") return "Google did not allow draft creation. Check Gmail compose access, tester status, and Google app verification.";
  if (code === "gmail_thread_not_found") return "The original Gmail conversation could not be found. Refresh tracked conversations and try again.";
  if (code === "gmail_draft_invalid") return "Gmail rejected the message. Review the recipient and message, then try again.";
  if (code === "gmail_rate_limited") return "Google is limiting Gmail requests. Wait a little, then try again.";
  if (code === "gmail_network" || code === "gmail_unavailable") return "Gmail could not be reached. Check your connection. If the result is unknown, check Gmail Drafts before retrying.";
  if (code.startsWith("gmail_")) return "Gmail could not create the draft. Check your connection and Gmail access, then try again.";
  if (code.startsWith("draft_")) return "Check the recipient, subject, and message before creating the Gmail draft.";
  return "The Gmail draft operation could not be completed. No email was sent.";
}

async function handleGmailDraftRequest(request: GmailDraftBackgroundRequest) {
  try {
    if (request.type === "nudgemail.gmailDraft.authorize") {
      await authorizeGmailDraftAccess(request);
      return { ok: true, value: true };
    }
    if (request.type === "nudgemail.gmailDraft.open") {
      openGmailDrafts();
      return { ok: true, value: true };
    }
    const record = await createGmailReplyDraft(request);
    return { ok: true, value: record };
  } catch (error) { return { ok: false, error: gmailDraftError(error) }; }
}

void restoreFollowUpSchedule().catch(() => undefined);
