export class GmailApiError extends Error {
    status;
    reason;
    apiReason;
    constructor(status, reason, apiReason) {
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
];
const THREAD_METADATA_FIELDS = "id,messages(id,threadId,labelIds,internalDate,payload(headers))";
function classifyError(status, apiReason) {
    if (status === 401)
        return "unauthorized";
    if (status === 403 && /quota|dailylimit|resource_exhausted/.test(apiReason))
        return "quota";
    if ((status === 403 || status === 429) && /rate.?limit|user.?rate.?limit|backenderror/.test(apiReason))
        return "rate_limited";
    if (status === 403)
        return "forbidden";
    if (status === 429)
        return "rate_limited";
    if (status === 404)
        return "not_found";
    if (status === 400)
        return "invalid_request";
    if (status >= 500)
        return "unavailable";
    return "invalid_response";
}
async function throwApiError(response) {
    let apiReason = "";
    try {
        const body = await response.json();
        const error = body?.error;
        const values = [];
        if (typeof error?.status === "string")
            values.push(error.status.toLowerCase());
        if (Array.isArray(error?.errors)) {
            for (const detail of error.errors)
                if (typeof detail?.reason === "string")
                    values.push(detail.reason.toLowerCase());
        }
        apiReason = values.join(" ").slice(0, 120);
    }
    catch { /* Use the status code when Google does not return JSON. */ }
    throw new GmailApiError(response.status, classifyError(response.status, apiReason), apiReason || undefined);
}
async function fetchJson(token, url, fetcher, signal) {
    let response;
    try {
        response = await fetcher(url, {
            method: "GET",
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
            ...(signal ? { signal } : {}),
        });
    }
    catch (error) {
        if (signal?.aborted)
            throw error;
        throw new GmailApiError(0, "network");
    }
    if (!response.ok)
        return throwApiError(response);
    try {
        const value = await response.json();
        if (!value || typeof value !== "object" || Array.isArray(value))
            throw new Error("invalid_response");
        return value;
    }
    catch {
        throw new GmailApiError(response.status, "invalid_response");
    }
}
export function getProfile(token, fetcher = fetch) {
    return fetchJson(token, `${API_ROOT}/profile`, fetcher).then((profile) => {
        if (typeof profile.emailAddress !== "string" || !profile.emailAddress || typeof profile.historyId !== "string")
            throw new GmailApiError(200, "invalid_response");
        return profile;
    });
}
export function listThreads(token, options) {
    const params = new URLSearchParams({ q: options.query, maxResults: String(Math.min(100, Math.max(1, options.maxResults ?? 50))), fields: "threads(id),nextPageToken,resultSizeEstimate" });
    if (options.pageToken)
        params.set("pageToken", options.pageToken);
    return fetchJson(token, `${API_ROOT}/threads?${params}`, options.fetcher ?? fetch, options.signal).then((page) => {
        if (page.threads !== undefined && !Array.isArray(page.threads))
            throw new GmailApiError(200, "invalid_response");
        if (page.threads?.some((thread) => !thread || typeof thread.id !== "string" || !thread.id))
            throw new GmailApiError(200, "invalid_response");
        if (page.nextPageToken !== undefined && typeof page.nextPageToken !== "string")
            throw new GmailApiError(200, "invalid_response");
        if (page.resultSizeEstimate !== undefined && (typeof page.resultSizeEstimate !== "number" || !Number.isFinite(page.resultSizeEstimate)))
            throw new GmailApiError(200, "invalid_response");
        return page;
    });
}
export function getThreadMetadata(token, threadId, options = {}) {
    const params = new URLSearchParams({ format: "metadata", fields: THREAD_METADATA_FIELDS });
    for (const header of THREAD_METADATA_HEADERS)
        params.append("metadataHeaders", header);
    const url = `${API_ROOT}/threads/${encodeURIComponent(threadId)}?${params}`;
    return fetchJson(token, url, options.fetcher ?? fetch, options.signal).then((thread) => {
        if (thread.messages !== undefined && !Array.isArray(thread.messages))
            throw new GmailApiError(200, "invalid_response");
        if (thread.messages?.some((message) => !message || typeof message.id !== "string" || !message.id || !Array.isArray(message.labelIds)))
            throw new GmailApiError(200, "invalid_response");
        return thread;
    });
}
const THREAD_FULL_FIELDS = "id,messages(id,threadId,labelIds,internalDate,payload)";
export function getThreadFull(token, threadId, options = {}) {
    const params = new URLSearchParams({ format: "full", fields: THREAD_FULL_FIELDS });
    const url = `${API_ROOT}/threads/${encodeURIComponent(threadId)}?${params}`;
    return fetchJson(token, url, options.fetcher ?? fetch, options.signal).then((thread) => {
        if (thread.messages !== undefined && !Array.isArray(thread.messages))
            throw new GmailApiError(200, "invalid_response");
        if (thread.messages?.some((message) => !message || typeof message.id !== "string" || !message.id || !Array.isArray(message.labelIds)))
            throw new GmailApiError(200, "invalid_response");
        return thread;
    });
}
export function createDraft(token, input, fetcher = fetch) {
    const url = `${API_ROOT}/drafts?fields=id,message(id,threadId)`;
    return fetcher(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ message: { threadId: input.threadId, raw: input.raw } }),
    }).then(async (response) => {
        if (!response.ok)
            return throwApiError(response);
        try {
            const value = await response.json();
            if (!value || typeof value !== "object" || Array.isArray(value))
                throw new Error("invalid_response");
            return value;
        }
        catch {
            throw new GmailApiError(response.status, "invalid_response");
        }
    }).catch((error) => {
        if (error instanceof GmailApiError)
            throw error;
        throw new GmailApiError(0, "network");
    });
}
