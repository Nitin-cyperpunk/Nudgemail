/**
 * Draft operations are intentionally unavailable while this extension requests
 * Gmail read-only access. Keep this compatibility boundary so callers fail
 * clearly without prompting for broader OAuth permissions.
 */
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export async function withGmailDraftToken<T>(_request: (token: string) => Promise<T>, _interactive: boolean): Promise<T> {
  throw new Error("gmail_compose_scope_not_requested");
}

export const withIncrementalDraftToken = withGmailDraftToken;

export async function removeCachedGmailDraftToken(): Promise<void> {
  // No draft token is acquired or cached by this read-only build.
}
