import type { ConnectedGmailAccount, LocalSettings } from "../../types/settings.ts";
import { GmailApiError, getProfile, type GmailProfile } from "../gmail/client.ts";
import { readSettings, saveSettings, updateAccount } from "../storage/settings.ts";

type TokenResult = { token?: string };
type IdentityApi = {
  getAuthToken: (details: { interactive: boolean }) => Promise<TokenResult>;
  removeCachedAuthToken: (details: { token: string }) => Promise<void>;
};
type RuntimeApi = { getManifest: () => { oauth2?: { client_id?: string; scopes?: string[] } } };

function chromeApis(): { identity: IdentityApi; runtime: RuntimeApi } {
  if (typeof chrome === "undefined" || !chrome.identity?.getAuthToken) throw new Error("extension_context_unavailable");
  return { identity: chrome.identity as IdentityApi, runtime: chrome.runtime as RuntimeApi };
}

function oauthReady(runtime: RuntimeApi): boolean {
  const config = runtime.getManifest().oauth2;
  const readonlyScope = "https://www.googleapis.com/auth/gmail.readonly";
  return Boolean(config?.client_id && config.client_id.endsWith(".apps.googleusercontent.com") && config.scopes?.length === 1 && config.scopes[0] === readonlyScope);
}

async function acquire(interactive: boolean): Promise<string> {
  const { identity, runtime } = chromeApis();
  if (!oauthReady(runtime)) throw new Error("oauth_configuration_missing");
  let result: TokenResult;
  try { result = await identity.getAuthToken({ interactive }); }
  catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (message.includes("cancel") || message.includes("closed") || message.includes("denied")) throw new Error("authorization_cancelled");
    if (message.includes("invalid") || message.includes("client")) throw new Error("oauth_configuration_invalid");
    if (message.includes("context invalidated")) throw new Error("extension_context_unavailable");
    throw new Error("authorization_failed");
  }
  if (!result.token) throw new Error("authorization_required");
  return result.token;
}

function toAccount(profile: GmailProfile, previous?: ConnectedGmailAccount, now = new Date().toISOString()): ConnectedGmailAccount {
  return {
    emailAddress: profile.emailAddress,
    connectedAt: previous?.connectedAt ?? now,
    lastVerifiedAt: now,
    status: "connected",
  };
}

async function markAccountNeedsReconnect(): Promise<void> {
  const settings = await readSettings();
  if (settings.account) await updateAccount({ ...settings.account, status: "needs_reconnect" });
}

export async function withGmailToken<T>(request: (token: string) => Promise<T>, interactive = false): Promise<T> {
  const { identity } = chromeApis();
  let token = await acquire(interactive);
  try { return await request(token); }
  catch (error) {
    if (!(error instanceof GmailApiError) || error.status !== 401) throw error;
    await identity.removeCachedAuthToken({ token });
    token = await acquire(false);
    try { return await request(token); }
    catch (retryError) {
      if (retryError instanceof GmailApiError && retryError.status === 401) await markAccountNeedsReconnect();
      throw retryError;
    }
  }
}

export async function connectGmail(): Promise<ConnectedGmailAccount> {
  const profile = await withGmailToken((token) => getProfile(token), true);
  const previous = (await readSettings()).account;
  const account = toAccount(profile, previous);
  await updateAccount(account);
  return account;
}

export async function getCachedGmailProfile(): Promise<GmailProfile> {
  try {
    const profile = await withGmailToken((token) => getProfile(token));
    const previous = (await readSettings()).account;
    await updateAccount(toAccount(profile, previous));
    return profile;
  } catch (error) {
    if ((error instanceof Error && ["authorization_required", "authorization_failed"].includes(error.message)) || (error instanceof GmailApiError && error.status === 401)) {
      const settings = await readSettings();
      if (settings.account) await updateAccount({ ...settings.account, status: "needs_reconnect" });
    }
    throw error;
  }
}

export async function disconnectGmail(): Promise<void> {
  const { identity } = chromeApis();
  let settings: LocalSettings = await readSettings();
  try {
    const token = (await identity.getAuthToken({ interactive: false })).token;
    if (token) await identity.removeCachedAuthToken({ token });
  } catch { /* Clearing local state still succeeds if Chrome has no cached token. */ }
  settings = { ...settings };
  delete settings.account;
  await saveSettings(settings);
}

export function getConnectionMessage(error: unknown): string {
  if (!(error instanceof Error)) return "Gmail could not be verified. Try again.";
  switch (error.message) {
    case "oauth_configuration_missing": return "Gmail connection needs a Google OAuth client ID. See the setup guide.";
    case "oauth_configuration_invalid": return "The Google OAuth client configuration is invalid. Check the extension ID and client ID.";
    case "authorization_cancelled": return "Google authorization was cancelled. You can try again when ready.";
    case "authorization_required":
    case "authorization_failed": return "NudgeMail could not get Gmail access. Reconnect and try again.";
    case "extension_context_unavailable": return "The extension was reloaded. Close and reopen it, then try again.";
  }
  if (error instanceof GmailApiError) {
    if (error.reason === "forbidden") return "Google did not grant Gmail read access. Check the consent screen and try again.";
    if (error.reason === "rate_limited" || error.reason === "quota") return "Google is temporarily limiting Gmail requests. Try again later.";
    if (error.reason === "network") return "Could not reach Gmail. Check your connection and try again.";
    if (error.reason === "unavailable") return "Gmail is temporarily unavailable. Try again later.";
  }
  return "Gmail could not be verified. Try again.";
}
