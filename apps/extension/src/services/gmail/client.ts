export interface GmailProfile {
  emailAddress: string;
  historyId?: string;
  messagesTotal?: number;
  threadsTotal?: number;
}

export interface GmailThreadListItem { id?: string; }
export interface GmailThreadListPage {
  threads?: GmailThreadListItem[];
  nextPageToken?: string;
  resultSizeEstimate?: number;
}

export interface GmailMetadataHeader { name?: string; value?: string; }
export interface GmailThreadMessageMetadata {
  id?: string;
  threadId?: string;
  labelIds?: string[];
  internalDate?: string;
  payload?: { headers?: GmailMetadataHeader[] };
}
export interface GmailThreadMetadata {
  id?: string;
  messages?: GmailThreadMessageMetadata[];
}

export interface GmailMimePart {
  mimeType?: string;
  filename?: string;
  headers?: GmailMetadataHeader[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailMimePart[];
}
export interface GmailFullMessage extends GmailThreadMessageMetadata { payload?: GmailMimePart; }
export interface GmailFullThread { id?: string; messages?: GmailFullMessage[]; }
export interface GmailDraftResponse { id?: string; message?: { id?: string; threadId?: string }; }

export type GmailApiErrorReason = "unauthorized" | "forbidden" | "rate_limited" | "quota" | "network" | "unavailable" | "not_found" | "invalid_request" | "invalid_response";

export class GmailApiError extends Error {
  public readonly status: number;
  public readonly reason: GmailApiErrorReason;
  public readonly apiReason?: string;
  constructor(status: number, reason: GmailApiErrorReason, apiReason?: string) {
    super(reason);
    this.status = status;
    this.reason = reason;
    this.apiReason = apiReason;
    this.name = "GmailApiError";
  }
}

const API_ROOT = "https://gmail.googleapis.com/gmail/v1/users/me";
export const THREAD_METADATA_HEADERS = [
  "From", "To", "Cc", "Bcc", "Subject", "Date", "Message-ID",
  "In-Reply-To", "References", "Auto-Submitted", "Precedence", "List-Id",
  "Return-Path", "Content-Type",
] as const;
const THREAD_METADATA_FIELDS = "id,messages(id,threadId,labelIds,internalDate,payload(headers))";

interface GoogleErrorBody { error?: { status?: unknown; errors?: Array<{ reason?: unknown }> } }

function classifyError(status: number, apiReason: string): GmailApiErrorReason {
  if (status === 401) return "unauthorized";
  if (status === 403 && /quota|dailylimit|resource_exhausted/.test(apiReason)) return "quota";
  if ((status === 403 || status === 429) && /rate.?limit|user.?rate.?limit|backenderror/.test(apiReason)) return "rate_limited";
  if (status === 403) return "forbidden";
  if (status === 429) return "rate_limited";
  if (status === 404) return "not_found";
  if (status === 400) return "invalid_request";
  if (status >= 500) return "unavailable";
  return "invalid_response";
}

async function throwApiError(response: Response): Promise<never> {
  let apiReason = "";
  try {
    const body = await response.json() as GoogleErrorBody;
    const error = body?.error;
    const values: string[] = [];
    if (typeof error?.status === "string") values.push(error.status.toLowerCase());
    if (Array.isArray(error?.errors)) {
      for (const detail of error.errors) if (typeof detail?.reason === "string") values.push(detail.reason.toLowerCase());
    }
    apiReason = values.join(" ").slice(0, 120);
  } catch { /* Use the status code when Google does not return JSON. */ }
  throw new GmailApiError(response.status, classifyError(response.status, apiReason), apiReason || undefined);
}

async function fetchJson<T>(token: string, url: string, fetcher: typeof fetch, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new GmailApiError(0, "network");
  }
  if (!response.ok) return throwApiError(response);
  try {
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_response");
    return value as T;
  } catch { throw new GmailApiError(response.status, "invalid_response"); }
}

export function getProfile(token: string, fetcher: typeof fetch = fetch): Promise<GmailProfile> {
  return fetchJson<GmailProfile>(token, `${API_ROOT}/profile`, fetcher).then((profile) => {
    if (typeof profile.emailAddress !== "string" || !profile.emailAddress || typeof profile.historyId !== "string") throw new GmailApiError(200, "invalid_response");
    return profile;
  });
}

export function listThreads(token: string, options: {
  query: string;
  maxResults?: number;
  pageToken?: string;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<GmailThreadListPage> {
  const params = new URLSearchParams({ q: options.query, maxResults: String(Math.min(100, Math.max(1, options.maxResults ?? 50))), fields: "threads(id),nextPageToken,resultSizeEstimate" });
  if (options.pageToken) params.set("pageToken", options.pageToken);
  return fetchJson<GmailThreadListPage>(token, `${API_ROOT}/threads?${params}`, options.fetcher ?? fetch, options.signal).then((page) => {
    if (page.threads !== undefined && !Array.isArray(page.threads)) throw new GmailApiError(200, "invalid_response");
    if (page.threads?.some((thread) => !thread || typeof thread.id !== "string" || !thread.id)) throw new GmailApiError(200, "invalid_response");
    if (page.nextPageToken !== undefined && typeof page.nextPageToken !== "string") throw new GmailApiError(200, "invalid_response");
    if (page.resultSizeEstimate !== undefined && (typeof page.resultSizeEstimate !== "number" || !Number.isFinite(page.resultSizeEstimate))) throw new GmailApiError(200, "invalid_response");
    return page;
  });
}

export function getThreadMetadata(token: string, threadId: string, options: { signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<GmailThreadMetadata> {
  const params = new URLSearchParams({ format: "metadata", fields: THREAD_METADATA_FIELDS });
  for (const header of THREAD_METADATA_HEADERS) params.append("metadataHeaders", header);
  const url = `${API_ROOT}/threads/${encodeURIComponent(threadId)}?${params}`;
  return fetchJson<GmailThreadMetadata>(token, url, options.fetcher ?? fetch, options.signal).then((thread) => {
    if (thread.messages !== undefined && !Array.isArray(thread.messages)) throw new GmailApiError(200, "invalid_response");
    if (thread.messages?.some((message) => !message || typeof message.id !== "string" || !message.id || !Array.isArray(message.labelIds))) throw new GmailApiError(200, "invalid_response");
    return thread;
  });
}

const THREAD_FULL_FIELDS = "id,messages(id,threadId,labelIds,internalDate,payload)";
export function getThreadFull(token: string, threadId: string, options: { signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<GmailFullThread> {
  const params = new URLSearchParams({ format: "full", fields: THREAD_FULL_FIELDS });
  const url = `${API_ROOT}/threads/${encodeURIComponent(threadId)}?${params}`;
  return fetchJson<GmailFullThread>(token, url, options.fetcher ?? fetch, options.signal).then((thread) => {
    if (thread.messages !== undefined && !Array.isArray(thread.messages)) throw new GmailApiError(200, "invalid_response");
    if (thread.messages?.some((message) => !message || typeof message.id !== "string" || !message.id || !Array.isArray(message.labelIds))) throw new GmailApiError(200, "invalid_response");
    return thread;
  });
}

export function createDraft(token: string, input: { threadId: string; raw: string }, fetcher: typeof fetch = fetch): Promise<GmailDraftResponse> {
  const url = `${API_ROOT}/drafts?fields=id,message(id,threadId)`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  return fetcher(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ message: { threadId: input.threadId, raw: input.raw } }),
    signal: controller.signal,
  }).then(async (response) => {
    if (!response.ok) return throwApiError(response);
    try {
      const value: unknown = await response.json();
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_response");
      return value as GmailDraftResponse;
    } catch { throw new GmailApiError(response.status, "invalid_response"); }
  }).catch((error: unknown) => {
    if (error instanceof GmailApiError) throw error;
    throw new GmailApiError(0, "network");
  }).finally(() => clearTimeout(timeout));
}
