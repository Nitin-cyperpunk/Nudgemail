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
function snapshotHash(context: Omit<PreparedGeminiContext, "snapshotHash">): Promise<string> {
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
      return { ok: true, value: { ...result.context, snapshotHash: result.hash } };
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
  if (!message || typeof message !== "object" || !("type" in message) || !String(message.type).startsWith("nudgemail.ai.")) return false;
  const request = message as AIBackgroundRequest;
  void handleAIRequest(request).then(sendResponse, (error) => sendResponse({ ok: false, error: aiResponseError(error) }));
  return true;
});

void restoreFollowUpSchedule().catch(() => undefined);
