import { GmailApiError } from "../gmail/client.ts";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_COMPOSE_SCOPE = "https://www.googleapis.com/auth/gmail.compose";
export const GMAIL_DRAFT_SCOPES = [GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE] as const;
type TokenResult = chrome.identity.GetAuthTokenResult;
type IdentityApi = {
  getAuthToken(details: { interactive: boolean; scopes?: string[] }): Promise<TokenResult>;
  removeCachedAuthToken(details: { token: string }): Promise<void>;
};
function api(): IdentityApi {
  if (typeof chrome === "undefined" || !chrome.identity?.getAuthToken)
    throw new Error("extension_context_unavailable");
  return chrome.identity as IdentityApi;
}
function configured(): boolean {
  if (typeof chrome === "undefined" || !chrome.runtime?.getManifest)
    throw new Error("extension_context_unavailable");
  const oauth = chrome.runtime.getManifest().oauth2;
  return Boolean(
    oauth?.client_id?.endsWith(".apps.googleusercontent.com") &&
    oauth.scopes?.length === 1 &&
    oauth.scopes[0] === GMAIL_READONLY_SCOPE,
  );
}
async function acquire(interactive: boolean): Promise<string> {
  if (!configured()) throw new Error("oauth_configuration_missing");
  let result: TokenResult;
  try {
    result = await api().getAuthToken({ interactive, scopes: [...GMAIL_DRAFT_SCOPES] });
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (message.includes("cancel") || message.includes("closed") || message.includes("denied"))
      throw new Error("authorization_cancelled");
    if (message.includes("invalid") || message.includes("client"))
      throw new Error("oauth_configuration_invalid");
    if (message.includes("context invalidated")) throw new Error("extension_context_unavailable");
    throw new Error("compose_authorization_failed");
  }
  if (!result.token) throw new Error("compose_permission_required");
  if (!Array.isArray(result.grantedScopes)) throw new Error("compose_grants_unavailable");
  if (!GMAIL_DRAFT_SCOPES.every((scope) => result.grantedScopes!.includes(scope)))
    throw new Error("compose_permission_partial");
  return result.token;
}
export async function withIncrementalDraftToken<T>(
  request: (token: string) => Promise<T>,
  interactive: boolean,
): Promise<T> {
  const identity = api();
  let token = await acquire(interactive);
  try {
    return await request(token);
  } catch (error) {
    if (!(error instanceof GmailApiError) || error.status !== 401) throw error;
    await identity.removeCachedAuthToken({ token });
    token = await acquire(false);
    return request(token);
  }
}
export async function clearCachedIncrementalDraftToken(): Promise<void> {
  try {
    const identity = api(),
      result = await identity.getAuthToken({ interactive: false, scopes: [...GMAIL_DRAFT_SCOPES] });
    if (result.token) await identity.removeCachedAuthToken({ token: result.token });
  } catch {
    /* No compose token is cached before explicit authorization. */
  }
}
