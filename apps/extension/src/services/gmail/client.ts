export interface GmailProfile {
  emailAddress: string;
  historyId?: string;
  messagesTotal?: number;
  threadsTotal?: number;
}

export class GmailApiError extends Error {
  public readonly status: number;
  public readonly reason: "unauthorized" | "forbidden" | "rate_limited" | "quota" | "network" | "unavailable" | "invalid_response";
  constructor(status: number, reason: "unauthorized" | "forbidden" | "rate_limited" | "quota" | "network" | "unavailable" | "invalid_response") {
    super(reason);
    this.status = status;
    this.reason = reason;
    this.name = "GmailApiError";
  }
}

export async function getProfile(token: string, fetcher: typeof fetch = fetch): Promise<GmailProfile> {
  let response: Response;
  try {
    response = await fetcher("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
  } catch {
    throw new GmailApiError(0, "network");
  }
  if (!response.ok) {
    const status = response.status;
    const reason = status === 401 ? "unauthorized" : status === 403 ? "forbidden" : status === 429 ? "rate_limited" : status >= 500 ? "unavailable" : "quota";
    throw new GmailApiError(status, reason);
  }
  let value: unknown;
  try { value = await response.json(); } catch { throw new GmailApiError(response.status, "invalid_response"); }
  if (!value || typeof value !== "object") throw new GmailApiError(response.status, "invalid_response");
  const profile = value as Record<string, unknown>;
  if (typeof profile.emailAddress !== "string" || typeof profile.historyId !== "string") throw new GmailApiError(response.status, "invalid_response");
  return {
    emailAddress: profile.emailAddress,
    historyId: profile.historyId,
    ...(typeof profile.messagesTotal === "number" ? { messagesTotal: profile.messagesTotal } : {}),
    ...(typeof profile.threadsTotal === "number" ? { threadsTotal: profile.threadsTotal } : {}),
  };
}
