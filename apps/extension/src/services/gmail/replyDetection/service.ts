import { withGmailToken } from "../../auth/google.ts";
import { getThreadMetadata, GmailApiError, type GmailThreadMetadata } from "../client.ts";
import { getConversationByThreadId, getConversationsByAccount, getReplyCheckState, saveReplyCheckState, updateReplyCheckResult } from "../../storage/conversationRepository.ts";
import { classifyThreadReplies } from "./classifier.ts";
import type { DiscoveredConversation, EmailReplyCheckState } from "../../../types/discovery.ts";

const MAX_ATTEMPTS = 3;
const BASE_DELAY_MS = 400;
const MAX_CONCURRENCY = 2;

function safeErrorCode(error: unknown): string {
  if (error instanceof GmailApiError) return error.reason;
  if (error instanceof Error && ["oauth_configuration_missing", "oauth_configuration_invalid", "authorization_required", "authorization_failed", "authorization_cancelled", "extension_context_unavailable"].includes(error.message)) return error.message;
  return "check_failed";
}

export function getReplyCheckErrorMessage(code?: string): string {
  switch (code) {
    case "authorization_required":
    case "authorization_failed":
    case "unauthorized": return "Gmail access needs to be reconnected before replies can be checked.";
    case "forbidden": return "Google did not grant the Gmail read access needed for this check.";
    case "rate_limited":
    case "quota": return "Google is limiting Gmail requests. You can try checking replies again later.";
    case "network": return "The network interrupted this reply check. Your last verified status is preserved.";
    case "unavailable": return "Gmail is temporarily unavailable. Your last verified status is preserved.";
    case "not_found": return "Gmail no longer has this thread available. Its last verified status is preserved.";
    case "oauth_configuration_missing": return "Gmail OAuth needs to be configured for this extension build.";
    case "extension_context_unavailable": return "The extension was reloaded. Reopen it and check replies again.";
    default: return "This reply check could not finish. Any previous verified status is preserved.";
  }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

async function getThreadWithRetry(threadId: string, signal?: AbortSignal, fetchThread = (id: string, abort?: AbortSignal) => withGmailToken((token) => getThreadMetadata(token, id, { signal: abort }))): Promise<GmailThreadMetadata> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try { return await fetchThread(threadId, signal); }
    catch (error) {
      if (signal?.aborted || !(error instanceof GmailApiError)
        || !["network", "rate_limited", "quota", "unavailable"].includes(error.reason)
        || attempt + 1 >= MAX_ATTEMPTS) throw error;
      await wait(BASE_DELAY_MS * 2 ** attempt, signal);
    }
  }
}

export async function checkTrackedConversation(accountEmail: string, threadId: string, options: {
  signal?: AbortSignal;
  now?: () => Date;
  fetchThread?: (threadId: string, signal?: AbortSignal) => Promise<GmailThreadMetadata>;
} = {}): Promise<DiscoveredConversation> {
  const conversation = await getConversationByThreadId(accountEmail, threadId);
  if (!conversation) throw new Error("tracked_conversation_missing");
  await updateReplyCheckResult(accountEmail, threadId, {
    replyState: conversation.replyState,
    recipientReplyRecords: conversation.recipientReplyRecords,
    lastReplyCheckAt: conversation.lastReplyCheckAt,
    replyCheckStatus: "running",
    classificationVersion: conversation.classificationVersion,
  });
  try {
    const thread = await getThreadWithRetry(threadId, options.signal, options.fetchThread);
    const checkedAt = (options.now ?? (() => new Date()))().toISOString();
    const classification = classifyThreadReplies({ thread, conversation, checkedAt });
    const updated = await updateReplyCheckResult(accountEmail, threadId, {
      ...classification, replyCheckStatus: "completed",
    });
    if (!updated) throw new Error("tracked_conversation_missing");
    return updated;
  } catch (error) {
    if (options.signal?.aborted) throw error;
    await updateReplyCheckResult(accountEmail, threadId, {
      replyState: conversation.replyState,
      recipientReplyRecords: conversation.recipientReplyRecords,
      lastReplyCheckAt: conversation.lastReplyCheckAt,
      replyCheckStatus: "failed",
      replyCheckErrorCode: safeErrorCode(error),
      classificationVersion: conversation.classificationVersion,
    });
    throw Object.assign(new Error(safeErrorCode(error)), { cause: undefined });
  }
}

export interface ReplyCheckDependencies {
  checkOne: (accountEmail: string, threadId: string, signal?: AbortSignal) => Promise<DiscoveredConversation>;
  now: () => Date;
}

const defaultDependencies: ReplyCheckDependencies = {
  checkOne: (accountEmail, threadId, signal) => checkTrackedConversation(accountEmail, threadId, { signal }),
  now: () => new Date(),
};

export async function runReplyChecks(options: {
  accountEmail: string;
  threadIds?: string[];
  resume?: boolean;
  signal?: AbortSignal;
  onProgress?: (state: EmailReplyCheckState) => void;
  dependencies?: ReplyCheckDependencies;
}): Promise<EmailReplyCheckState> {
  const dependencies = options.dependencies ?? defaultDependencies;
  const now = dependencies.now();
  const existing = await getReplyState(options.accountEmail);
  const canResume = Boolean(options.resume && existing && ["paused", "cancelled"].includes(existing.status));
  const ids = canResume && existing ? [...existing.pendingThreadIds] : options.threadIds ?? (await getConversationsByAccount(options.accountEmail)).map(({ threadId }) => threadId);
  let state: EmailReplyCheckState = canResume && existing ? { ...existing, status: "running", updatedAt: now.toISOString() } : {
    schemaVersion: 1, accountEmail: options.accountEmail, status: "running", startedAt: now.toISOString(), updatedAt: now.toISOString(),
    pendingThreadIds: [...new Set(ids)], threadsChecked: 0, repliesDetected: 0, partiallyReplied: 0, failedChecks: 0,
  };
  await saveReplyCheckState(state);
  options.onProgress?.({ ...state, pendingThreadIds: [...state.pendingThreadIds] });

  try {
    while (state.pendingThreadIds.length) {
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const batch = state.pendingThreadIds.slice(0, MAX_CONCURRENCY);
      const results = await Promise.all(batch.map(async (threadId) => {
        try { return { threadId, conversation: await dependencies.checkOne(options.accountEmail, threadId, options.signal) }; }
        catch (error) { if (options.signal?.aborted) throw error; return { threadId, error }; }
      }));
      for (const result of results) {
        state.pendingThreadIds = state.pendingThreadIds.filter((id) => id !== result.threadId);
        state.threadsChecked++;
        if ("error" in result) state.failedChecks++;
        else if (result.conversation.replyState === "replied") state.repliesDetected++;
        else if (result.conversation.replyState === "partially_replied") { state.repliesDetected++; state.partiallyReplied++; }
      }
      state.updatedAt = dependencies.now().toISOString();
      await saveReplyCheckState(state);
      options.onProgress?.({ ...state, pendingThreadIds: [...state.pendingThreadIds] });
    }
    state = { ...state, status: "completed", updatedAt: dependencies.now().toISOString() };
    await saveReplyCheckState(state);
    options.onProgress?.({ ...state, pendingThreadIds: [] });
    return state;
  } catch (error) {
    state = { ...state, status: options.signal?.aborted ? "cancelled" : "paused", updatedAt: dependencies.now().toISOString() };
    await saveReplyCheckState(state);
    options.onProgress?.({ ...state, pendingThreadIds: [...state.pendingThreadIds] });
    if (options.signal?.aborted) return state;
    throw error;
  }
}

export async function getReplyState(accountEmail: string): Promise<EmailReplyCheckState | undefined> {
  return getReplyCheckState(accountEmail);
}
