import { GmailApiError, getProfile } from "../gmail/client.mjs";
import { readSettings, saveSettings, updateAccount } from "../storage/settings.mjs";
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_COMPOSE_SCOPE = "https://www.googleapis.com/auth/gmail.compose";
export const GMAIL_DRAFT_SCOPES = [GMAIL_READONLY_SCOPE, GMAIL_COMPOSE_SCOPE];
let diagnostic = {
    oauthClientId: "missing", gmailScope: "missing", token: "missing",
    grantedScopes: "not_checked", gmailProfile: "not_requested",
};
export function getOAuthDiagnosticReport() {
    return { ...diagnostic };
}
function safeReason(value) {
    const known = ["accessnotconfigured", "servicedisabled", "insufficientpermissions", "insufficientscope", "domainpolicy", "permissiondenied", "invalidcredentials", "invalid_client", "access_denied"];
    const match = known.find((item) => value.toLowerCase().includes(item));
    return match;
}
function setDiagnosticError(error) {
    if (error instanceof GmailApiError) {
        diagnostic = { ...diagnostic, gmailProfile: "failed", errorCode: error.status ? `gmail_http_${error.status}` : "network_error", sanitizedReason: safeReason(error.apiReason ?? "") ?? error.reason };
        return;
    }
    const rawCode = error instanceof Error ? error.message : "";
    const knownCodes = ["oauth_configuration_missing", "oauth_configuration_invalid", "authorization_cancelled", "authorization_required", "authorization_failed", "extension_context_unavailable", "gmail_scope_not_granted"];
    const code = knownCodes.includes(rawCode) ? rawCode : "authorization_failed";
    diagnostic = { ...diagnostic, errorCode: code, sanitizedReason: safeReason(code) };
}
function chromeApis() {
    if (typeof chrome === "undefined" || !chrome.identity?.getAuthToken)
        throw new Error("extension_context_unavailable");
    return { identity: chrome.identity, runtime: chrome.runtime };
}
function oauthConfiguration(runtime) {
    const config = runtime.getManifest().oauth2;
    const clientConfigured = Boolean(config?.client_id && /^[\w-]+\.apps\.googleusercontent\.com$/.test(config.client_id));
    const scopeConfigured = Array.isArray(config?.scopes) && config.scopes.length === 1 && config.scopes[0] === GMAIL_READONLY_SCOPE;
    return { clientConfigured, scopeConfigured };
}
async function acquire(interactive) {
    const { identity, runtime } = chromeApis();
    const config = oauthConfiguration(runtime);
    diagnostic = {
        oauthClientId: config.clientConfigured ? "configured" : "missing",
        gmailScope: config.scopeConfigured ? "configured" : "missing",
        token: "missing", grantedScopes: "not_checked", gmailProfile: "not_requested",
    };
    if (!config.clientConfigured || !config.scopeConfigured) {
        const error = new Error("oauth_configuration_missing");
        setDiagnosticError(error);
        throw error;
    }
    let result;
    try {
        result = await identity.getAuthToken({ interactive });
    }
    catch (error) {
        const message = error instanceof Error ? error.message.toLowerCase() : "";
        if (message.includes("cancel") || message.includes("closed") || message.includes("denied")) {
            const failure = new Error("authorization_cancelled");
            setDiagnosticError(failure);
            throw failure;
        }
        if (message.includes("invalid") || message.includes("client")) {
            const failure = new Error("oauth_configuration_invalid");
            setDiagnosticError(failure);
            throw failure;
        }
        if (message.includes("context invalidated")) {
            const failure = new Error("extension_context_unavailable");
            setDiagnosticError(failure);
            throw failure;
        }
        const failure = new Error("authorization_failed");
        setDiagnosticError(failure);
        throw failure;
    }
    if (!result.token) {
        const error = new Error("authorization_required");
        setDiagnosticError(error);
        throw error;
    }
    diagnostic = { ...diagnostic, token: "received", grantedScopes: result.grantedScopes === undefined ? "unavailable" : "available" };
    if (result.grantedScopes !== undefined && !result.grantedScopes.includes(GMAIL_READONLY_SCOPE)) {
        diagnostic = { ...diagnostic, grantedScopes: "missing_required_scope", errorCode: "gmail_scope_not_granted", sanitizedReason: "insufficient_scope" };
        throw new Error("gmail_scope_not_granted");
    }
    return result.token;
}
function toAccount(profile, previous, now = new Date().toISOString()) {
    return {
        emailAddress: profile.emailAddress,
        connectedAt: previous?.connectedAt ?? now,
        lastVerifiedAt: now,
        status: "connected",
    };
}
async function markAccountNeedsReconnect() {
    const settings = await readSettings();
    if (settings.account)
        await updateAccount({ ...settings.account, status: "needs_reconnect" });
}
export async function withGmailToken(request, interactive = false, isProfileRequest = false) {
    const { identity } = chromeApis();
    let token = await acquire(interactive);
    try {
        const result = await request(token);
        diagnostic = { ...diagnostic, gmailProfile: isProfileRequest ? "success" : diagnostic.gmailProfile, errorCode: undefined, sanitizedReason: undefined };
        return result;
    }
    catch (error) {
        if (isProfileRequest)
            setDiagnosticError(error);
        if (!(error instanceof GmailApiError) || error.status !== 401)
            throw error;
        await identity.removeCachedAuthToken({ token });
        try {
            token = await acquire(false);
        }
        catch (refreshError) {
            if (isProfileRequest) {
                await markAccountNeedsReconnect();
                setDiagnosticError(error);
            }
            throw refreshError;
        }
        try {
            const result = await request(token);
            diagnostic = { ...diagnostic, gmailProfile: isProfileRequest ? "success" : diagnostic.gmailProfile, errorCode: undefined, sanitizedReason: undefined };
            return result;
        }
        catch (retryError) {
            if (isProfileRequest)
                setDiagnosticError(retryError);
            if (retryError instanceof GmailApiError && retryError.status === 401)
                await markAccountNeedsReconnect();
            throw retryError;
        }
    }
}
async function acquireComposeToken(interactive) {
    const { identity, runtime } = chromeApis();
    const config = oauthConfiguration(runtime);
    if (!config.clientConfigured || !config.scopeConfigured)
        throw new Error("oauth_configuration_missing");
    let result;
    try {
        result = await identity.getAuthToken({ interactive, scopes: [...GMAIL_DRAFT_SCOPES] });
    }
    catch (error) {
        const message = error instanceof Error ? error.message.toLowerCase() : "";
        if (message.includes("cancel") || message.includes("closed") || message.includes("denied"))
            throw new Error("authorization_cancelled");
        if (message.includes("invalid") || message.includes("client"))
            throw new Error("oauth_configuration_invalid");
        if (message.includes("context invalidated"))
            throw new Error("extension_context_unavailable");
        throw new Error("compose_authorization_failed");
    }
    if (!result.token)
        throw new Error("compose_permission_required");
    if (!result.grantedScopes)
        throw new Error("compose_grants_unavailable");
    if (!GMAIL_DRAFT_SCOPES.every((scope) => result.grantedScopes?.includes(scope)))
        throw new Error("compose_permission_partial");
    return result.token;
}
export async function withGmailComposeToken(request, interactive) {
    const { identity } = chromeApis();
    let token = await acquireComposeToken(interactive);
    try {
        return await request(token);
    }
    catch (error) {
        if (!(error instanceof GmailApiError) || error.status !== 401)
            throw error;
        await identity.removeCachedAuthToken({ token });
        token = await acquireComposeToken(false);
        return request(token);
    }
}
export async function connectGmail() {
    let profile;
    try {
        profile = await withGmailToken((token) => getProfile(token), true, true);
    }
    catch (error) {
        if ((error instanceof GmailApiError && [401, 403].includes(error.status)) || (error instanceof Error && error.message === "gmail_scope_not_granted"))
            await markAccountNeedsReconnect();
        throw error;
    }
    const previous = (await readSettings()).account;
    const account = toAccount(profile, previous);
    await updateAccount(account);
    return account;
}
export async function getCachedGmailProfile() {
    try {
        const profile = await withGmailToken((token) => getProfile(token), false, true);
        const previous = (await readSettings()).account;
        await updateAccount(toAccount(profile, previous));
        return profile;
    }
    catch (error) {
        if ((error instanceof Error && ["authorization_required", "authorization_failed", "gmail_scope_not_granted"].includes(error.message)) || (error instanceof GmailApiError && [401, 403].includes(error.status))) {
            const settings = await readSettings();
            if (settings.account)
                await updateAccount({ ...settings.account, status: "needs_reconnect" });
        }
        throw error;
    }
}
export async function disconnectGmail() {
    const { identity } = chromeApis();
    let settings = await readSettings();
    for (const scopes of [undefined, [...GMAIL_DRAFT_SCOPES]]) {
        try {
            const token = (await identity.getAuthToken({ interactive: false, ...(scopes ? { scopes } : {}) })).token;
            if (token)
                await identity.removeCachedAuthToken({ token });
        }
        catch { /* Clearing local state still succeeds if Chrome has no matching cached token. */ }
    }
    settings = { ...settings };
    delete settings.account;
    await saveSettings(settings);
}
export function getConnectionMessage(error) {
    if (!(error instanceof Error))
        return "Gmail could not be verified. Try again.";
    switch (error.message) {
        case "oauth_configuration_missing": return "Gmail connection needs a Google OAuth client ID. See the setup guide.";
        case "oauth_configuration_invalid": return "The Google OAuth client configuration is invalid. Check the extension ID and client ID.";
        case "authorization_cancelled": return "Google authorization was cancelled. You can try again when ready.";
        case "authorization_required":
        case "authorization_failed": return "NudgeMail could not get Gmail access. Reconnect and try again.";
        case "gmail_scope_not_granted": return "Google authorization did not include Gmail read access. Remove NudgeMail from your Google Account connections, then reconnect and approve Gmail read-only.";
        case "gmail_compose_scope_not_requested": return "Creating Gmail drafts is not enabled in this build; no draft permissions were requested.";
        case "extension_context_unavailable": return "The extension was reloaded. Close and reopen it, then try again.";
    }
    if (error instanceof GmailApiError) {
        if (error.status === 401)
            return "Google rejected the Gmail access token. Reconnect Gmail and approve access again.";
        if (error.reason === "forbidden") {
            const apiReason = error.apiReason ?? "";
            if (/domain.?policy/i.test(apiReason)) {
                return "Your Google Workspace administrator is blocking NudgeMail's Gmail access. Ask them to allow this app, or try an account where the administrator permits it.";
            }
            if (/accessnotconfigured|service.?disabled/i.test(apiReason)) {
                return "The Gmail API is not enabled for the Google Cloud project used by this OAuth client. Enable Gmail API in that same project, wait for the change to apply, then reconnect.";
            }
            if (/insufficient.?permissions|insufficient.?scope/i.test(apiReason)) {
                return "Google did not grant the Gmail read permission NudgeMail needs. Check that gmail.readonly is listed on the consent screen, remove NudgeMail's existing access in your Google Account, then reconnect and approve it.";
            }
            const safeReason = /^[a-z0-9_ ]{1,120}$/i.test(apiReason) ? apiReason : "";
            return `Google denied Gmail API access${safeReason ? ` (reason: ${safeReason})` : ""}. Check that Gmail API is enabled in the OAuth client's Google Cloud project and that the account is allowed as a tester.`;
        }
        if (error.reason === "rate_limited" || error.reason === "quota")
            return "Google is temporarily limiting Gmail requests. Try again later.";
        if (error.reason === "network")
            return "Could not reach Gmail. Check your connection and try again.";
        if (error.status === 404)
            return "Google could not find the Gmail profile endpoint. Confirm Gmail API is enabled for this Google Cloud project.";
        if (error.reason === "unavailable")
            return "Gmail is temporarily unavailable. Try again later.";
    }
    return "Gmail could not be verified. Try again.";
}
