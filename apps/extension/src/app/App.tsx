import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Clock3, LockKeyhole, Mail, MoreHorizontal, Settings2, Sparkles, X } from "lucide-react";
import { INITIAL_SCAN_DAYS, REMINDER_AFTER_DAYS, type LocalSettings, type UserPreferences } from "../types/settings.ts";
import { readSettings, saveSettings } from "../services/storage/settings";
import { connectGmail, disconnectGmail, getConnectionMessage, getOAuthDiagnosticReport, type OAuthDiagnosticReport } from "../services/auth/google";
import DiscoveryDashboard from "./DiscoveryDashboard";
import { getConversationsByAccount, getDiscoveryScanState, pauseInterruptedScan, recoverInterruptedReplyChecks } from "../services/storage/conversationRepository.ts";
import { getFollowUpsByAccount } from "../services/storage/followUpRepository.ts";
import { closeFollowUp, enableDesktopNotifications, getFollowUpErrorMessage, pauseAccountFollowUps, reconcileAccountFollowUps, reopenFollowUp, resumePausedFollowUp, setFollowUpInterval, snoozeFollowUp, updateQuietHours } from "../services/followUp/service.ts";
import { calculateSnoozeUntil, validateCustomSnooze } from "../services/followUp/engine.ts";
import { getDiscoveryErrorMessage, scanSentConversations } from "../services/gmail/discovery/scan.ts";
import { checkTrackedConversation, getReplyCheckErrorMessage, runReplyChecks } from "../services/gmail/replyDetection/service.ts";
import type { DiscoveredConversation, EmailDiscoveryScanState, EmailReplyCheckState } from "../types/discovery.ts";
import type { RecipientFollowUp, SnoozeChoice } from "../types/followUp.ts";
import GeminiSettings from "./GeminiSettings.tsx";
import FollowUpWriter from "./FollowUpWriter.tsx";
import { sendGmailDraftRequest } from "../services/ai/messaging.ts";

type View = "loading" | "welcome" | "connect" | "preferences" | "ai" | "complete" | "dashboard" | "settings" | "aiWriter";
const oauthConfigured = Boolean(import.meta.env.VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID?.endsWith(".apps.googleusercontent.com"));
const onboarding: View[] = ["welcome", "connect", "preferences", "ai", "complete"];

function Brand() { return <div className="brand"><span className="brand-icon" aria-hidden="true"/><span>NudgeMail</span></div>; }
function OAuthDiagnostics({ report }: { report: OAuthDiagnosticReport }) {
  if (!import.meta.env.DEV) return null;
  const rows: Array<[string, string]> = [
    ["OAuth client ID", report.oauthClientId],
    ["Gmail read-only scope", report.gmailScope],
    ["Token", report.token],
    ["Granted scopes", report.grantedScopes],
    ["Gmail profile request", report.gmailProfile],
  ];
  return <details className="oauth-diagnostics"><summary>Developer connection diagnostics</summary><dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}{report.errorCode && <div><dt>Error code</dt><dd>{report.errorCode}</dd></div>}{report.sanitizedReason && <div><dt>Sanitized reason</dt><dd>{report.sanitizedReason}</dd></div>}</dl><p>No access token or email address is included in this report.</p></details>;
}
function Progress({ view }: { view: View }) { const current = onboarding.indexOf(view); return <div className="progress" aria-label={`Step ${current + 1} of ${onboarding.length}`}>{onboarding.map((step, i) => <span key={step} className={i <= current ? "done" : ""}/>)}</div>; }

export default function App() {
  const [settings, setSettings] = useState<LocalSettings | null>(null);
  const [view, setView] = useState<View>("loading");
  const [writerTarget, setWriterTarget] = useState<{ threadId: string; recipientEmail: string }>();
  const [notice, setNotice] = useState("");
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [oauthDiagnostics, setOauthDiagnostics] = useState<OAuthDiagnosticReport>();
  const [permissionConfirm, setPermissionConfirm] = useState(false);
  const [disconnectConfirm, setDisconnectConfirm] = useState(false);
  const [discoveredConversations, setDiscoveredConversations] = useState<DiscoveredConversation[]>([]);
  const [followUps, setFollowUps] = useState<RecipientFollowUp[]>([]);
  const [followUpError, setFollowUpError] = useState("");
  const [discoveryScan, setDiscoveryScan] = useState<EmailDiscoveryScanState>();
  const [discoveryError, setDiscoveryError] = useState("");
  const [replyCheckState, setReplyCheckState] = useState<EmailReplyCheckState>();
  const [replyCheckError, setReplyCheckError] = useState("");
  const scanAbort = useRef<AbortController | null>(null);
  const replyAbort = useRef<AbortController | null>(null);

  async function loadDiscovery(accountEmail: string, isCurrent: () => boolean = () => true, accountConnected = true) {
    const savedReplyState = await recoverInterruptedReplyChecks(accountEmail);
    const [records, savedState] = await Promise.all([getConversationsByAccount(accountEmail), getDiscoveryScanState(accountEmail)]);
    const state = savedState?.status === "running" ? await pauseInterruptedScan(accountEmail) : savedState;
    const schedules = await reconcileAccountFollowUps(accountEmail, { conversations: records, accountConnected });
    if (isCurrent()) {
      setDiscoveredConversations(records);
      setFollowUps(schedules);
      setDiscoveryScan(state);
      setReplyCheckState(savedReplyState);
    }
  }

  useEffect(() => {
    let active = true;
    void (async () => {
      const result = await readSettings();
      if (!active) return;
      setSettings(result);
      setView(result.onboardingComplete ? "dashboard" : "welcome");
      if (result.account) {
        try { await loadDiscovery(result.account.emailAddress, () => active, result.account.status === "connected"); }
        catch { if (active) setDiscoveryError("Local discovery data could not be loaded. Your Gmail messages are unchanged."); }
      }
    })();
    return () => { active = false; scanAbort.current?.abort(); replyAbort.current?.abort(); };
  }, []);

  async function updatePreferences(prefs: UserPreferences) {
    if (!settings) return;
    const next = { ...settings, preferences: prefs };
    setSettings(next);
    await saveSettings(next);
    await updateQuietHours(prefs);
  }

  async function finishSetup() {
    if (!settings) return;
    const next = { ...settings, onboardingComplete: true };
    setSettings(next);
    await saveSettings(next);
    setView("dashboard");
  }

  async function authorizeGmail() {
    setConnectionBusy(true);
    setConnectionError("");
    try {
      const connected = await connectGmail();
      const next = await readSettings();
      setSettings(next);
      setOauthDiagnostics(getOAuthDiagnosticReport());
      await loadDiscovery(connected.emailAddress, () => true, true);
      setPermissionConfirm(false);
    } catch (error) { setConnectionError(getConnectionMessage(error)); setOauthDiagnostics(getOAuthDiagnosticReport()); }
    finally { setConnectionBusy(false); }
  }

  async function disconnectAccount() {
    setConnectionBusy(true);
    try {
      scanAbort.current?.abort();
      replyAbort.current?.abort();
      if (settings?.account) await pauseAccountFollowUps(settings.account.emailAddress);
      await disconnectGmail();
      setSettings(await readSettings());
      setDiscoveredConversations([]);
      setFollowUps([]);
      setDiscoveryScan(undefined);
      setDisconnectConfirm(false);
      setConnectionError("");
    } catch (error) { setConnectionError(getConnectionMessage(error)); }
    finally { setConnectionBusy(false); }
  }

  async function runDiscoveryScan(resume = false) {
    const currentSettings = settings;
    if (!currentSettings?.account || scanAbort.current) return;
    const controller = new AbortController();
    scanAbort.current = controller;
    setDiscoveryError("");
    try {
      const state = await scanSentConversations({
        accountEmail: currentSettings.account.emailAddress,
        scanWindowDays: currentSettings.preferences.initialScanDays,
        resume,
        signal: controller.signal,
        onProgress: setDiscoveryScan,
      });
      setDiscoveryScan(state);
    } catch (error) {
      const candidate = error as Error & { scanState?: EmailDiscoveryScanState };
      if (candidate.scanState) setDiscoveryScan(candidate.scanState);
      setDiscoveryError(getDiscoveryErrorMessage(candidate.message));
    } finally {
      if (scanAbort.current === controller) scanAbort.current = null;
      const latest = await readSettings();
      setSettings(latest);
      if (latest.account) {
        try { await loadDiscovery(latest.account.emailAddress, () => true, latest.account.status === "connected"); }
        catch { setDiscoveryError("Local discovery data could not be loaded. Your saved conversations have not been deleted."); }
      }
    }
  }

  async function runReplyCheck(threadIds?: string[], resume = false) {
    const currentSettings = settings;
    if (!currentSettings?.account || currentSettings.account.status !== "connected" || replyAbort.current) return;
    const controller = new AbortController();
    replyAbort.current = controller;
    setReplyCheckError("");
    try {
      const state = await runReplyChecks({
        accountEmail: currentSettings.account.emailAddress,
        ...(threadIds ? { threadIds } : {}),
        resume,
        signal: controller.signal,
        onProgress: (state) => {
          setReplyCheckState(state);
          void getConversationsByAccount(currentSettings.account!.emailAddress).then(setDiscoveredConversations).catch(() => setReplyCheckError("Reply progress could not be refreshed locally."));
        },
      });
      setReplyCheckState(state);
    } catch (error) {
      const code = error instanceof Error ? error.message : "check_failed";
      setReplyCheckError(getReplyCheckErrorMessage(code));
    } finally {
      if (replyAbort.current === controller) replyAbort.current = null;
      try {
        const latest = await readSettings();
        setSettings(latest);
        if (latest.account) await loadDiscovery(latest.account.emailAddress, () => true, latest.account.status === "connected");
        else { setDiscoveredConversations([]); setFollowUps([]); setDiscoveryScan(undefined); setReplyCheckState(undefined); }
      }
      catch { setReplyCheckError("Reply check finished, but local conversation data could not be refreshed."); }
    }
  }

  async function checkOneConversation(threadId: string) {
    const currentSettings = settings;
    if (!currentSettings?.account || currentSettings.account.status !== "connected" || replyAbort.current) return;
    const controller = new AbortController();
    replyAbort.current = controller;
    setReplyCheckError("");
    setDiscoveredConversations((current) => current.map((conversation) => conversation.threadId === threadId ? { ...conversation, replyCheckStatus: "running" } : conversation));
    try {
      await checkTrackedConversation(currentSettings.account.emailAddress, threadId, { signal: controller.signal });
    } catch (error) {
      if (!controller.signal.aborted) setReplyCheckError(getReplyCheckErrorMessage(error instanceof Error ? error.message : undefined));
    } finally {
      if (replyAbort.current === controller) replyAbort.current = null;
      try {
        const latest = await readSettings();
        setSettings(latest);
        if (latest.account) await loadDiscovery(latest.account.emailAddress, () => true, latest.account.status === "connected");
        else { setDiscoveredConversations([]); setFollowUps([]); setDiscoveryScan(undefined); setReplyCheckState(undefined); }
      }
      catch { setReplyCheckError("Reply check finished, but local conversation data could not be refreshed."); }
    }
  }

  async function applyFollowUpAction(action: "snooze" | "custom_snooze" | "close" | "reopen" | "resume" | "interval", id: string, value?: string) {
    const accountEmail = settings?.account?.emailAddress;
    if (!accountEmail) return;
    setFollowUpError("");
    try {
      if (action === "snooze" && value) await snoozeFollowUp(accountEmail, id, calculateSnoozeUntil(value as SnoozeChoice));
      else if (action === "custom_snooze" && value) await snoozeFollowUp(accountEmail, id, validateCustomSnooze(value));
      else if (action === "close") await closeFollowUp(accountEmail, id);
      else if (action === "reopen") await reopenFollowUp(accountEmail, id);
      else if (action === "resume") await resumePausedFollowUp(accountEmail, id);
      else if (action === "interval" && value) await setFollowUpInterval(accountEmail, id, Number(value));
      const [records, schedules] = await Promise.all([getConversationsByAccount(accountEmail), getFollowUpsByAccount(accountEmail)]);
      setDiscoveredConversations(records);
      setFollowUps(schedules);
    } catch (error) {
      setFollowUpError(getFollowUpErrorMessage(error instanceof Error ? error.message : undefined));
    }
  }

  async function requestDesktopNotifications() {
    try {
      const granted = await enableDesktopNotifications();
      setSettings(await readSettings());
      setNotice(granted ? "Desktop reminders are enabled." : "Notifications were not enabled. Follow-ups will still appear in NudgeMail.");
      window.setTimeout(() => setNotice(""), 4500);
    } catch {
      setFollowUpError("Chrome could not enable notifications. Your follow-up schedules are still saved locally.");
    }
  }

  if (view === "loading" || !settings) return <div className="loading"><Brand/><span>Preparing your workspace...</span></div>;
  const goNext = () => setView(onboarding[Math.min(onboarding.indexOf(view) + 1, onboarding.length - 1)]);

  return <div className="shell min-h-[600px]"><header className="topbar"><Brand/><div className="header-right"><span className="local-pill"><LockKeyhole size={11}/> LOCAL BY DESIGN</span><button className="icon-button" aria-label="Settings" onClick={() => setView("settings")}><Settings2 size={16}/></button></div></header>{notice && <div className="notice" role="status"><Check size={14}/>{notice}<button aria-label="Dismiss message" onClick={() => setNotice("")}><X size={13}/></button></div>}
    {onboarding.includes(view) && <><Progress view={view}/><main className="main-content">{view === "welcome" && <section className="screen welcome"><span className="screen-kicker">A LITTLE MORE THOUGHTFUL INBOX</span><div className="welcome-art"><div className="art-orbit art-one"/><div className="art-orbit art-two"/><div className="art-note"><Mail size={21}/><span>Sent</span></div><div className="art-dots">···</div><div className="art-reminder"><Clock3 size={17}/><div><b>Follow up?</b><span>When the time feels right.</span></div></div><span className="art-star">✳</span></div><h1>Never lose track of an <em>unanswered email.</em></h1><p>Keep important conversations close, get a gentle reminder, and decide what to say next  -  all on your terms.</p><button className="primary full" onClick={goNext}>Get started <ArrowRight size={16}/></button><div className="screen-note"><LockKeyhole size={13}/> No account to create. No emails sent without you.</div></section>}
      {view === "connect" && <section className="screen">
        <button className="back-button" onClick={() => setView("welcome")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 1 · YOUR INBOX</span><div className="large-icon"><Mail size={21}/></div><h1>Connect your Gmail account.</h1><p>Give NudgeMail permission to access Gmail information needed for future conversation tracking and reply detection.</p>
        <div className="permission-card"><div><LockKeyhole size={15}/></div><p><b>Google's official authorization</b><span>Gmail stays the source of truth. No email content goes to NudgeMail servers. Connection details stay in your browser. You can disconnect here or remove NudgeMail from your Google Account.</span></p></div>
        {connectionError && <div className="connection-error" role="alert">{connectionError}</div>}
        {oauthDiagnostics && <OAuthDiagnostics report={oauthDiagnostics}/>}
        {settings.account && <div className="connected-card"><Check size={16}/><div><b>{settings.account.emailAddress}</b><span>{settings.account.status === "connected" ? "Gmail profile verified" : "Reconnect needed"}</span></div></div>}
        {permissionConfirm && <div className="scope-explanation"><b>Permission requested: Gmail read-only</b><span>This Google scope can read messages and settings across your Gmail account. NudgeMail uses it to find sent conversation metadata; it does not save message bodies or scan your inbox. You can disconnect access in settings.</span></div>}
        {permissionConfirm ? <><button className="primary full" disabled={connectionBusy || !oauthConfigured} onClick={() => void authorizeGmail()}>{connectionBusy ? "Connecting..." : "Continue to Google"}<ArrowRight size={16}/></button><button className="skip-button" disabled={connectionBusy} onClick={() => setPermissionConfirm(false)}>Cancel</button>{!oauthConfigured && <p className="screen-note">Developer OAuth configuration is required. See docs/google-oauth-setup.md.</p>}</> : settings.account ? <><button className="primary full" onClick={goNext}>Continue onboarding <ArrowRight size={16}/></button><button className="secondary full" onClick={() => setPermissionConfirm(true)}>Reconnect Gmail</button><button className="secondary full" onClick={() => setView("settings")}>Account settings</button></> : !oauthConfigured ? <><button className="primary full" disabled>Connect Gmail</button><p className="screen-note">Developer OAuth configuration is required. See docs/google-oauth-setup.md.</p></> : <button className="primary full" onClick={() => setPermissionConfirm(true)}>Connect Gmail <ArrowRight size={16}/></button>}
        <div className="screen-note"><LockKeyhole size={13}/> Conversation metadata stays in this browser. Email bodies are not stored.</div>
      </section>}
      {view === "preferences" && <section className="screen"><button className="back-button" onClick={() => setView("connect")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 2 · YOUR RHYTHM</span><h1>Set a pace that <em>feels right.</em></h1><p>You can change these anytime. Sent conversations are scanned only when you choose Scan sent emails.</p><div className="form-block"><div className="field-heading"><span>LOOK BACK</span><small>How far back to include sent conversations</small></div><div className="segmented">{INITIAL_SCAN_DAYS.map((days) => <button key={days} className={settings.preferences.initialScanDays === days ? "selected" : ""} onClick={() => void updatePreferences({ ...settings.preferences, initialScanDays: days })}>{days} days{days === 30 && <small>POPULAR</small>}</button>)}</div></div><div className="form-block"><div className="field-heading"><span>REMIND ME AFTER</span><small>How long to wait for a reply</small></div><div className="segmented">{REMINDER_AFTER_DAYS.map((days) => <button key={days} className={settings.preferences.reminderAfterDays === days ? "selected" : ""} onClick={() => void updatePreferences({ ...settings.preferences, reminderAfterDays: days })}>{days} days{days === 5 && <small>DEFAULT</small>}</button>)}</div></div><button className={`toggle-row ${settings.preferences.scanExistingSent ? "toggle-on" : ""}`} onClick={() => void updatePreferences({ ...settings.preferences, scanExistingSent: !settings.preferences.scanExistingSent })} role="switch" aria-checked={settings.preferences.scanExistingSent}><span><b>Include existing sent conversations</b><small>Used by the selected scan period</small></span><i/></button><button className="primary full" onClick={goNext}>Continue <ArrowRight size={16}/></button></section>}
      {view === "ai" && <section className="screen"><button className="back-button" onClick={() => setView("preferences")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 3 · OPTIONAL</span><div className="large-icon spark"><Sparkles size={20}/></div><h1>AI is <em>your choice.</em></h1><p>Tracking and reminders work without AI. You can configure your own Gemini API key later in Settings. Any email context is reviewed and approved before it is shared with Google.</p><button className="primary full" onClick={goNext}>Continue <ArrowRight size={16}/></button><button className="skip-button" onClick={goNext}>Skip for now</button></section>}
      {view === "complete" && <section className="screen complete-screen"><div className="complete-check"><Check size={24}/></div><span className="screen-kicker">YOUR STARTING POINT</span><h1>A little less to <em>keep in your head.</em></h1><p>Here's the setup you chose. You can adjust any of this later.</p><div className="summary-list"><div><span>Looking back</span><b>{settings.preferences.initialScanDays} days</b></div><div><span>Reminder after</span><b>{settings.preferences.reminderAfterDays} days</b></div><div><span>Existing sent mail</span><b>{settings.preferences.scanExistingSent ? "Include" : "Skip"}</b></div><div><span>Gmail account</span><b className={settings.account?.status === "connected" ? "connected-pill" : "not-set"}>{settings.account?.status === "connected" ? settings.account.emailAddress : settings.account?.status === "needs_reconnect" ? "Reconnect needed" : "Not connected"}</b></div><div><span>AI drafting</span><b>{settings.geminiConfiguration.isConfigured ? "Key configured" : "Not set up"}</b></div></div><p className="summary-note">{settings.account?.status === "connected" ? "Gmail is connected. Sent conversations are scanned only when you choose to start a scan." : "Gmail is not connected."} Your preferences are saved on this device. AI is not active yet.</p><button className="primary full" onClick={() => void finishSetup()}>Open NudgeMail <ArrowRight size={16}/></button></section>}</main></>}
    {view === "dashboard" && <DiscoveryDashboard account={settings.account} scanWindowDays={settings.preferences.initialScanDays} scanState={discoveryScan} replyCheckState={replyCheckState} replyCheckError={replyCheckError} conversations={discoveredConversations} followUps={followUps} followUpError={followUpError} error={discoveryError} onSettings={() => setView("settings")} onStart={() => void runDiscoveryScan(false)} onResume={() => void runDiscoveryScan(true)} onCancel={() => scanAbort.current?.abort()} onRescan={() => void runDiscoveryScan(false)} onCheckReplies={() => void runReplyCheck()} onResumeReplyCheck={() => void runReplyCheck(undefined, true)} onCancelReplyCheck={() => replyAbort.current?.abort()} onCheckConversation={(id) => void runReplyCheck([id])} onFollowUpAction={(action, id, value) => void applyFollowUpAction(action, id, value)} onWriteFollowUp={(threadId, recipientEmail) => { setWriterTarget({ threadId, recipientEmail }); setView("aiWriter"); }}/>}
    {view === "aiWriter" && writerTarget && <FollowUpWriter threadId={writerTarget.threadId} recipientEmail={writerTarget.recipientEmail} settings={settings} onBack={() => setView("dashboard")}/> }
    {view === "settings" && <Settings settings={settings} onSettingsChange={setSettings} onBack={() => setView(settings.onboardingComplete ? "dashboard" : "ai")} onPreferences={updatePreferences} onEnableNotifications={() => void requestDesktopNotifications()} onConnect={() => { setView("connect"); setPermissionConfirm(false); setConnectionError(""); }} onDisconnect={() => setDisconnectConfirm(true)} busy={connectionBusy} error={connectionError} followUpError={followUpError} disconnectConfirm={disconnectConfirm} setDisconnectConfirm={setDisconnectConfirm} onConfirmDisconnect={() => void disconnectAccount()}/>}
  </div>;
}

function Settings({ settings, onSettingsChange, onBack, onPreferences, onEnableNotifications, onConnect, onDisconnect, busy, error, followUpError, disconnectConfirm, setDisconnectConfirm, onConfirmDisconnect }: { settings: LocalSettings; onSettingsChange: (next: LocalSettings) => void; onBack: () => void; onPreferences: (p: UserPreferences) => Promise<void>; onEnableNotifications: () => void; onConnect: () => void; onDisconnect: () => void; busy: boolean; error: string; followUpError: string; disconnectConfirm: boolean; setDisconnectConfirm: (v: boolean) => void; onConfirmDisconnect: () => void }) {
  const preferences = settings.preferences;
  const [draftPermissionBusy, setDraftPermissionBusy] = useState(false);
  const [draftPermissionStatus, setDraftPermissionStatus] = useState("");
  async function authorizeDraftAccess() {
    if (!settings.account) return;
    setDraftPermissionBusy(true); setDraftPermissionStatus("");
    try {
      await sendGmailDraftRequest<boolean>({ type: "nudgemail.gmailDraft.authorize", requestId: `settings-${crypto.randomUUID()}`, accountEmail: settings.account.emailAddress });
      onSettingsChange(await readSettings());
      setDraftPermissionStatus("Google confirmed Gmail draft access.");
    } catch (reason) { setDraftPermissionStatus(reason instanceof Error ? reason.message : "Gmail draft access could not be confirmed."); }
    finally { setDraftPermissionBusy(false); }
  }
  return <main className="settings-screen"><button className="back-button" onClick={onBack}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">YOUR PREFERENCES</span><div className="settings-title"><h1>Settings</h1><MoreHorizontal size={18}/></div>
    <div className="settings-section connection-section"><h2>Gmail account</h2>{settings.account ? <><p className="account-email">{settings.account.emailAddress}</p><span className={settings.account.status === "connected" ? "connected-pill" : "not-connected"}><i/> {settings.account.status === "connected" ? "Profile verified" : "Reconnect needed"}</span><p>Connected {new Date(settings.account.connectedAt).toLocaleDateString()} · last verified {new Date(settings.account.lastVerifiedAt).toLocaleDateString()}</p><button className="secondary full" onClick={onConnect}>Reconnect Gmail</button><a className="google-revoke" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Manage Google access ↗</a><p className="key-disclaimer">Disconnecting clears the local connection and Chrome's cached token. It does not revoke Google's grant; use the link above to remove access completely.</p><button className="disconnect-link" onClick={() => setDisconnectConfirm(true)}>Disconnect Gmail</button></> : <><p>No Gmail account is connected.</p><button className="primary full" onClick={onConnect}>Connect Gmail <ArrowRight size={14}/></button></>}{error && <div className="connection-error" role="alert">{error}</div>}{disconnectConfirm && <div className="disconnect-confirm"><b>Disconnect this Gmail account?</b><span>This clears local account details and the extension's cached token. Google's access grant remains until you remove it in Google Account settings.</span><div><button className="secondary" disabled={busy} onClick={() => setDisconnectConfirm(false)}>Keep connected</button><button className="danger-button" disabled={busy} onClick={onConfirmDisconnect}>{busy ? "Disconnecting..." : "Disconnect"}</button></div></div>}</div>
    <div className="settings-section"><h2>Gmail draft creation</h2><p>Gmail read access: {settings.account?.status === "connected" ? "connected and profile verified" : "not connected"}. Compose access is validated again when a draft is created. Google compose permission allows draft management and sending; NudgeMail uses it only for drafts and never calls an email-sending API.</p><button className={`toggle-row ${settings.gmailDraftsEnabled ? "toggle-on" : ""}`} role="switch" aria-checked={settings.gmailDraftsEnabled} disabled={!settings.account || settings.account.status !== "connected"} onClick={() => void saveSettings({ ...settings, gmailDraftsEnabled: !settings.gmailDraftsEnabled }).then(readSettings).then(onSettingsChange)}><span><b>{settings.gmailDraftsEnabled ? "Draft creation enabled" : "Draft creation disabled"}</b><small>This controls NudgeMail's feature. It does not grant or revoke Google's access.</small></span><i/></button><button className="secondary full" disabled={!settings.account || settings.account.status !== "connected" || draftPermissionBusy} onClick={() => void authorizeDraftAccess()}>{draftPermissionBusy ? "Checking with Google…" : "Enable or reauthorize Gmail draft access"}</button>{draftPermissionStatus && <p role="status" className="key-disclaimer">{draftPermissionStatus}</p>}<a className="google-revoke" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Review or revoke Google access</a><p className="key-disclaimer">Turning this off does not remove existing Gmail drafts or revoke Google's OAuth grant.</p></div>
    <div className="settings-section"><h2>Tracking preferences</h2><p>Saved on this device. Sent metadata is scanned only when you choose to start a scan.</p><div className="setting-select"><label htmlFor="scan-select">Look back</label><div><select id="scan-select" value={preferences.initialScanDays} onChange={(e) => void onPreferences({ ...preferences, initialScanDays: Number(e.target.value) as UserPreferences["initialScanDays"] })}>{INITIAL_SCAN_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}</select><ChevronDown size={13}/></div></div><button className={`toggle-row ${preferences.scanExistingSent ? "toggle-on" : ""}`} onClick={() => void onPreferences({ ...preferences, scanExistingSent: !preferences.scanExistingSent })} role="switch" aria-checked={preferences.scanExistingSent}><span><b>Include existing sent conversations</b><small>Used by the selected scan period</small></span><i/></button></div>
    <div className="settings-section"><h2>Follow-up reminders</h2><p>Each reminder is based on a verified sent message and managed separately for each recipient.</p><div className="setting-select"><label htmlFor="reminder-select">Default interval</label><div><select id="reminder-select" value={preferences.reminderAfterDays} onChange={(e) => void onPreferences({ ...preferences, reminderAfterDays: Number(e.target.value) as UserPreferences["reminderAfterDays"] })}>{REMINDER_AFTER_DAYS.map((days) => <option key={days} value={days}>{days} {days === 1 ? "day" : "days"}</option>)}</select><ChevronDown size={13}/></div></div>
      <div className="notification-explanation"><b>Desktop reminders</b><span>NudgeMail checks Gmail again before notifying. Notifications use generic text and never show subjects or addresses.</span></div>
      {!preferences.notificationsEnabled ? <button className="primary full notification-enable" onClick={onEnableNotifications}>Enable desktop reminders</button> : <button className="toggle-row toggle-on" role="switch" aria-checked="true" onClick={() => void onPreferences({ ...preferences, notificationsEnabled: false })}><span><b>Desktop notifications enabled</b><small>Follow-ups still appear here if Chrome blocks a notification.</small></span><i/></button>}
      <p className="key-disclaimer">Reminders remain available in the dashboard if notification access is declined.</p>
      <button className={`toggle-row ${preferences.quietHoursEnabled ? "toggle-on" : ""}`} role="switch" aria-checked={preferences.quietHoursEnabled} onClick={() => void onPreferences({ ...preferences, quietHoursEnabled: !preferences.quietHoursEnabled })}><span><b>Quiet hours</b><small>Defer desktop notifications during this time</small></span><i/></button>
      {preferences.quietHoursEnabled && <div className="quiet-hours-fields"><label>From<input type="time" value={preferences.quietHoursStart} onChange={(e) => void onPreferences({ ...preferences, quietHoursStart: e.target.value })}/></label><label>Until<input type="time" value={preferences.quietHoursEnd} onChange={(e) => void onPreferences({ ...preferences, quietHoursEnd: e.target.value })}/></label></div>}
      {followUpError && <div className="connection-error" role="alert">{followUpError}</div>}
    </div>
    <GeminiSettings settings={settings} onChange={onSettingsChange}/><button className="secondary full settings-done" onClick={onBack}>Done</button>
  </main>;
}
