import { withGmailToken } from "../../auth/google.ts";
import { getThreadMetadata, GmailApiError, listThreads, type GmailThreadListPage, type GmailThreadMetadata } from "../client.ts";
import { normalizeThreadMetadata } from "./normalizer.ts";
import { countConversations, createScanState, getDiscoveryScanState, saveDiscoveryScanState, upsertConversations } from "../../storage/conversationRepository.ts";
import type { DiscoveryWarningCode, EmailDiscoveryScanState, ScanWindowDays } from "../../../types/discovery.ts";

const PAGE_SIZE = 50;
const THREAD_CONCURRENCY = 3;
const MAX_REQUEST_ATTEMPTS = 3;
const RETRY_BASE_MS = 400;

export function buildSentSearchQuery(cutoffAt: string): string {
  const cutoff = Date.parse(cutoffAt);
  if (!Number.isFinite(cutoff)) throw new Error("scan_cutoff_invalid");
  // Gmail accepts an epoch-seconds `after:` value, keeping resumed scans on the original time boundary.
  return `in:sent after:${Math.floor(cutoff / 1000)}`;
}

function isRetryable(error: unknown): boolean {
  if (!(error instanceof GmailApiError)) return false;
  return error.reason === "network" || error.reason === "rate_limited" || error.reason === "quota" || error.status >= 500;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); resolve(); }, ms);
    const abort = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

async function withRetries<T>(request: () => Promise<T>, signal?: AbortSignal, wait = delay): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try { return await request(); }
    catch (error) {
      if (signal?.aborted || attempt + 1 >= MAX_REQUEST_ATTEMPTS || !isRetryable(error)) throw error;
      await wait(RETRY_BASE_MS * 2 ** attempt, signal);
    }
  }
}

function safeErrorCode(error: unknown): string {
  if (error instanceof GmailApiError) return error.reason;
  if (error instanceof Error && ["oauth_configuration_missing", "oauth_configuration_invalid", "authorization_required", "authorization_failed", "authorization_cancelled", "extension_context_unavailable"].includes(error.message)) return error.message;
  return "scan_failed";
}

export function getDiscoveryErrorMessage(errorCode?: string): string {
  switch (errorCode) {
    case "authorization_required":
    case "authorization_failed":
    case "unauthorized": return "Gmail access needs to be reconnected. Reconnect the account, then resume the scan.";
    case "forbidden": return "Google did not grant the Gmail read access this scan needs. Check authorization and try again.";
    case "rate_limited":
    case "quota": return "Google is limiting Gmail requests. Your scan is saved; try resuming later.";
    case "network": return "The network connection interrupted the scan. Your progress is saved; try resuming.";
    case "unavailable": return "Gmail is temporarily unavailable. Your progress is saved; try resuming later.";
    case "oauth_configuration_missing": return "Gmail OAuth needs to be configured for this extension build.";
    case "extension_context_unavailable": return "The extension was reloaded. Reopen it and resume the scan.";
    default: return "The scan could not finish. Any saved conversations remain available; you can retry.";
  }
}

export interface DiscoveryDependencies {
  list: (query: string, pageToken: string | undefined, signal?: AbortSignal) => Promise<GmailThreadListPage>;
  getThread: (threadId: string, signal?: AbortSignal) => Promise<GmailThreadMetadata>;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => Date;
}

const defaultDependencies: DiscoveryDependencies = {
  list: (query, pageToken, signal) => withGmailToken((token) => listThreads(token, { query, pageToken, maxResults: PAGE_SIZE, signal })),
  getThread: (threadId, signal) => withGmailToken((token) => getThreadMetadata(token, threadId, { signal })),
};

export interface ScanSentConversationsOptions {
  accountEmail: string;
  scanWindowDays: ScanWindowDays;
  resume?: boolean;
  signal?: AbortSignal;
  onProgress?: (state: EmailDiscoveryScanState) => void;
  dependencies?: DiscoveryDependencies;
}

function emit(state: EmailDiscoveryScanState, callback?: (state: EmailDiscoveryScanState) => void): void {
  callback?.({ ...state, warningCounts: { ...state.warningCounts } });
}

function incrementWarnings(state: EmailDiscoveryScanState, warnings: DiscoveryWarningCode[]): void {
  for (const warning of new Set(warnings)) state.warningCounts[warning] = (state.warningCounts[warning] ?? 0) + 1;
}

export async function scanSentConversations(options: ScanSentConversationsOptions): Promise<EmailDiscoveryScanState> {
  const dependencies = options.dependencies ?? defaultDependencies;
  const clock = dependencies.now ?? (() => new Date());
  const now = clock();
  const previous = await getDiscoveryScanState(options.accountEmail);
  const resumable = options.resume && previous && previous.scanWindowDays === options.scanWindowDays
    && ["paused", "cancelled", "failed"].includes(previous.status);
  let state: EmailDiscoveryScanState;
  if (resumable) {
    state = { ...previous, status: "running", updatedAt: now.toISOString() };
    delete state.errorCode;
  } else {
    state = { ...await createScanState(options.accountEmail, options.scanWindowDays, now), status: "running", startedAt: now.toISOString() };
  }
  const scanStartedAt = state.startedAt ?? now.toISOString();
  let pageToken = resumable ? state.nextPageToken : undefined;
  let invalidPageRestarted = false;
  const seenThreadIds = new Set<string>();
  state.updatedAt = now.toISOString();
  await saveDiscoveryScanState(state);
  emit(state, options.onProgress);

  try {
    for (;;) {
      if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const query = buildSentSearchQuery(state.cutoffAt);
      let page: GmailThreadListPage;
      try {
        page = await withRetries(() => dependencies.list(query, pageToken, options.signal), options.signal, dependencies.wait);
      } catch (error) {
        if (pageToken && error instanceof GmailApiError && error.status === 400 && !invalidPageRestarted) {
          invalidPageRestarted = true;
          pageToken = undefined;
          state.nextPageToken = undefined;
          state.updatedAt = clock().toISOString();
          await saveDiscoveryScanState(state);
          continue;
        }
        throw error;
      }

      const ids = [...new Set((page.threads ?? []).flatMap((thread) => typeof thread.id === "string" && thread.id ? [thread.id] : []))]
        .filter((threadId) => !seenThreadIds.has(threadId));
      ids.forEach((threadId) => seenThreadIds.add(threadId));
      state.resultSizeEstimate = page.resultSizeEstimate;
      // Keep the cursor on the current page until all of its bounded batches are durable.
      state.nextPageToken = pageToken;
      for (let offset = 0; offset < ids.length; offset += THREAD_CONCURRENCY) {
        if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
        const batch = ids.slice(offset, offset + THREAD_CONCURRENCY);
        const results = await Promise.all(batch.map(async (threadId) => {
          try {
            const thread = await withRetries(() => dependencies.getThread(threadId, options.signal), options.signal, dependencies.wait);
            return { threadId, thread };
          } catch (error) {
            if (error instanceof GmailApiError && error.status === 404) return { threadId, unavailable: true as const };
            throw error;
          }
        }));
        const lastScannedAt = clock().toISOString();
        const records = [];
        for (const result of results) {
          if ("unavailable" in result) { incrementWarnings(state, ["thread_unavailable"]); continue; }
          const normalized = normalizeThreadMetadata({
            requestedThreadId: result.threadId,
            thread: result.thread,
            accountEmail: state.accountEmail,
            cutoffAt: state.cutoffAt,
            scanStartedAt,
            discoveredAt: scanStartedAt,
            lastScannedAt,
          });
          incrementWarnings(state, normalized.warnings);
          if (normalized.conversation) records.push(normalized.conversation);
        }
        const upsert = records.length ? await upsertConversations(state.accountEmail, records) : undefined;
        state.threadsExamined += batch.length;
        state.conversationsDiscovered = upsert?.total ?? await countConversations(state.accountEmail);
        state.updatedAt = clock().toISOString();
        await saveDiscoveryScanState(state);
        emit(state, options.onProgress);
      }

      state.pagesProcessed++;
      pageToken = page.nextPageToken || undefined;
      state.nextPageToken = pageToken;
      state.updatedAt = clock().toISOString();
      await saveDiscoveryScanState(state);
      emit(state, options.onProgress);
      if (!pageToken) break;
    }
    state = { ...state, status: "completed", completedAt: clock().toISOString(), updatedAt: clock().toISOString() };
    delete state.errorCode;
    state.conversationsDiscovered = await countConversations(state.accountEmail);
    await saveDiscoveryScanState(state);
    emit(state, options.onProgress);
    return state;
  } catch (error) {
    if (options.signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      state = { ...state, status: "cancelled", updatedAt: clock().toISOString() };
      delete state.errorCode;
      await saveDiscoveryScanState(state);
      emit(state, options.onProgress);
      return state;
    }
    state = { ...state, status: "failed", updatedAt: clock().toISOString(), errorCode: safeErrorCode(error) };
    try { await saveDiscoveryScanState(state); } catch { /* Preserve the original failure when local storage itself is unavailable. */ }
    emit(state, options.onProgress);
    throw Object.assign(new Error(state.errorCode), { scanState: state });
  }
}
