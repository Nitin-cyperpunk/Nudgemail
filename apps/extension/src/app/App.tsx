import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Clock3, Eye, EyeOff, KeyRound, LockKeyhole, Mail, MoreHorizontal, Settings2, Sparkles, X } from "lucide-react";
import { DEFAULT_PREFERENCES, INITIAL_SCAN_DAYS, REMINDER_AFTER_DAYS, type LocalSettings, type UserPreferences } from "../types/settings.ts";
import { readSettings, saveSettings } from "../services/storage/settings";
import { connectGmail, disconnectGmail, getConnectionMessage } from "../services/auth/google";
import DiscoveryDashboard from "./DiscoveryDashboard";
import { getConversationsByAccount, getDiscoveryScanState, pauseInterruptedScan, recoverInterruptedReplyChecks } from "../services/storage/conversationRepository.ts";
import { getDiscoveryErrorMessage, scanSentConversations } from "../services/gmail/discovery/scan.ts";
import { checkTrackedConversation, getReplyCheckErrorMessage, runReplyChecks } from "../services/gmail/replyDetection/service.ts";
import type { DiscoveredConversation, EmailDiscoveryScanState, EmailReplyCheckState } from "../types/discovery.ts";

type View = "loading" | "welcome" | "connect" | "preferences" | "ai" | "complete" | "dashboard" | "settings";
const oauthConfigured = Boolean(import.meta.env.VITE_NUDGEMAIL_GOOGLE_OAUTH_CLIENT_ID?.endsWith(".apps.googleusercontent.com"));
const onboarding: View[] = ["welcome", "connect", "preferences", "ai", "complete"];

function Brand() { return <div className="brand"><span className="brand-icon" aria-hidden="true"/><span>NudgeMail</span></div>; }
function Progress({ view }: { view: View }) { const current = onboarding.indexOf(view); return <div className="progress" aria-label={`Step ${current + 1} of ${onboarding.length}`}>{onboarding.map((step, i) => <span key={step} className={i <= current ? "done" : ""}/>)}</div>; }

export default function App() {
  const [settings, setSettings] = useState<LocalSettings | null>(null);
  const [view, setView] = useState<View>("loading");
  const [keyDraft, setKeyDraft] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [saved, setSaved] = useState(false);
  const [notice, setNotice] = useState("");
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionError, setConnectionError] = useState("");
  const [permissionConfirm, setPermissionConfirm] = useState(false);
  const [disconnectConfirm, setDisconnectConfirm] = useState(false);
  const [discoveredConversations, setDiscoveredConversations] = useState<DiscoveredConversation[]>([]);
  const [discoveryScan, setDiscoveryScan] = useState<EmailDiscoveryScanState>();
  const [discoveryError, setDiscoveryError] = useState("");
  const [replyCheckState, setReplyCheckState] = useState<EmailReplyCheckState>();
  const [replyCheckError, setReplyCheckError] = useState("");
  const scanAbort = useRef<AbortController | null>(null);
  const replyAbort = useRef<AbortController | null>(null);

  async function loadDiscovery(accountEmail: string, isCurrent: () => boolean = () => true) {
    const savedReplyState = await recoverInterruptedReplyChecks(accountEmail);
    const [records, savedState] = await Promise.all([getConversationsByAccount(accountEmail), getDiscoveryScanState(accountEmail)]);
    const state = savedState?.status === "running" ? await pauseInterruptedScan(accountEmail) : savedState;
    if (isCurrent()) {
      setDiscoveredConversations(records);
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
        try { await loadDiscovery(result.account.emailAddress, () => active); }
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
  }

  async function saveKey() {
    if (!settings) return;
    const next = { ...settings, ...(keyDraft.trim() ? { geminiApiKey: keyDraft.trim() } : {}) };
    if (!keyDraft.trim()) delete next.geminiApiKey;
    setSettings(next);
    await saveSettings(next);
    setSaved(true);
    setNotice("Your key was saved on this device only. Gemini is not connected yet.");
    window.setTimeout(() => setNotice(""), 4200);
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
      await loadDiscovery(connected.emailAddress);
      setPermissionConfirm(false);
    } catch (error) { setConnectionError(getConnectionMessage(error)); }
    finally { setConnectionBusy(false); }
  }

  async function disconnectAccount() {
    setConnectionBusy(true);
    try {
      scanAbort.current?.abort();
      replyAbort.current?.abort();
      await disconnectGmail();
      setSettings(await readSettings());
      setDiscoveredConversations([]);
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
        try { await loadDiscovery(latest.account.emailAddress); }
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
        if (latest.account) await loadDiscovery(latest.account.emailAddress);
        else { setDiscoveredConversations([]); setDiscoveryScan(undefined); setReplyCheckState(undefined); }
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
        if (latest.account) await loadDiscovery(latest.account.emailAddress);
        else { setDiscoveredConversations([]); setDiscoveryScan(undefined); setReplyCheckState(undefined); }
      }
      catch { setReplyCheckError("Reply check finished, but local conversation data could not be refreshed."); }
    }
  }

  if (view === "loading" || !settings) return <div className="loading"><Brand/><span>Preparing your workspace…</span></div>;
  const goNext = () => setView(onboarding[Math.min(onboarding.indexOf(view) + 1, onboarding.length - 1)]);

  return <div className="shell min-h-[600px]"><header className="topbar"><Brand/><div className="header-right"><span className="local-pill"><LockKeyhole size={11}/> LOCAL BY DESIGN</span><button className="icon-button" aria-label="Settings" onClick={() => { setKeyDraft(""); setView("settings"); }}><Settings2 size={16}/></button></div></header>{notice && <div className="notice" role="status"><Check size={14}/>{notice}<button aria-label="Dismiss message" onClick={() => setNotice("")}><X size={13}/></button></div>}
    {onboarding.includes(view) && <><Progress view={view}/><main className="main-content">{view === "welcome" && <section className="screen welcome"><span className="screen-kicker">A LITTLE MORE THOUGHTFUL INBOX</span><div className="welcome-art"><div className="art-orbit art-one"/><div className="art-orbit art-two"/><div className="art-note"><Mail size={21}/><span>Sent</span></div><div className="art-dots">···</div><div className="art-reminder"><Clock3 size={17}/><div><b>Follow up?</b><span>When the time feels right.</span></div></div><span className="art-star">✳</span></div><h1>Never lose track of an <em>unanswered email.</em></h1><p>Keep important conversations close, get a gentle reminder, and decide what to say next — all on your terms.</p><button className="primary full" onClick={goNext}>Get started <ArrowRight size={16}/></button><div className="screen-note"><LockKeyhole size={13}/> No account to create. No emails sent without you.</div></section>}
      {view === "connect" && <section className="screen">
        <button className="back-button" onClick={() => setView("welcome")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 1 · YOUR INBOX</span><div className="large-icon"><Mail size={21}/></div><h1>Connect your Gmail account.</h1><p>Give NudgeMail permission to access Gmail information needed for future conversation tracking and reply detection.</p>
        <div className="permission-card"><div><LockKeyhole size={15}/></div><p><b>Google’s official authorization</b><span>Gmail stays the source of truth. No email content goes to NudgeMail servers. Connection details stay in your browser. You can disconnect here or remove NudgeMail from your Google Account.</span></p></div>
        {connectionError && <div className="connection-error" role="alert">{connectionError}</div>}
        {settings.account && <div className="connected-card"><Check size={16}/><div><b>{settings.account.emailAddress}</b><span>{settings.account.status === "connected" ? "Gmail profile verified" : "Reconnect needed"}</span></div></div>}
        {permissionConfirm && <div className="scope-explanation"><b>Permission requested: Gmail read-only</b><span>This Google scope can read messages and settings across your Gmail account. NudgeMail uses it to find sent conversation metadata; it does not save message bodies or scan your inbox. You can disconnect access in settings.</span></div>}
        {permissionConfirm ? <><button className="primary full" disabled={connectionBusy || !oauthConfigured} onClick={() => void authorizeGmail()}>{connectionBusy ? "Connecting…" : "Continue to Google"}<ArrowRight size={16}/></button><button className="skip-button" disabled={connectionBusy} onClick={() => setPermissionConfirm(false)}>Cancel</button>{!oauthConfigured && <p className="screen-note">Developer OAuth configuration is required. See docs/google-oauth-setup.md.</p>}</> : settings.account ? <><button className="primary full" onClick={goNext}>Continue onboarding <ArrowRight size={16}/></button><button className="secondary full" onClick={() => setPermissionConfirm(true)}>Reconnect Gmail</button><button className="secondary full" onClick={() => setView("settings")}>Account settings</button></> : !oauthConfigured ? <><button className="primary full" disabled>Connect Gmail</button><p className="screen-note">Developer OAuth configuration is required. See docs/google-oauth-setup.md.</p></> : <button className="primary full" onClick={() => setPermissionConfirm(true)}>Connect Gmail <ArrowRight size={16}/></button>}
        <div className="screen-note"><LockKeyhole size={13}/> Conversation metadata stays in this browser. Email bodies are not stored.</div>
      </section>}
      {view === "preferences" && <section className="screen"><button className="back-button" onClick={() => setView("connect")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 2 · YOUR RHYTHM</span><h1>Set a pace that <em>feels right.</em></h1><p>You can change these anytime. Sent conversations are scanned only when you choose Scan sent emails.</p><div className="form-block"><div className="field-heading"><span>LOOK BACK</span><small>How far back to include sent conversations</small></div><div className="segmented">{INITIAL_SCAN_DAYS.map((days) => <button key={days} className={settings.preferences.initialScanDays === days ? "selected" : ""} onClick={() => void updatePreferences({ ...settings.preferences, initialScanDays: days })}>{days} days{days === 30 && <small>POPULAR</small>}</button>)}</div></div><div className="form-block"><div className="field-heading"><span>REMIND ME AFTER</span><small>How long to wait for a reply</small></div><div className="segmented">{REMINDER_AFTER_DAYS.map((days) => <button key={days} className={settings.preferences.reminderAfterDays === days ? "selected" : ""} onClick={() => void updatePreferences({ ...settings.preferences, reminderAfterDays: days })}>{days} days{days === 5 && <small>DEFAULT</small>}</button>)}</div></div><button className={`toggle-row ${settings.preferences.scanExistingSent ? "toggle-on" : ""}`} onClick={() => void updatePreferences({ ...settings.preferences, scanExistingSent: !settings.preferences.scanExistingSent })} role="switch" aria-checked={settings.preferences.scanExistingSent}><span><b>Include existing sent conversations</b><small>Used by the selected scan period</small></span><i/></button><button className="primary full" onClick={goNext}>Continue <ArrowRight size={16}/></button></section>}
      {view === "ai" && <section className="screen"><button className="back-button" onClick={() => setView("preferences")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 3 · OPTIONAL</span><div className="large-icon spark"><Sparkles size={20}/></div><h1>Make a key feel <em>optional.</em></h1><p>If you want help drafting later, add your Gemini API key. It stays in local browser storage. You can skip this and add it any time.</p><label className="field-label" htmlFor="gemini-key">GEMINI API KEY <span>OPTIONAL</span></label><div className="key-field"><KeyRound size={15}/><input id="gemini-key" type={showKey ? "text" : "password"} autoComplete="off" spellCheck={false} value={keyDraft} onChange={(e) => { setKeyDraft(e.target.value); setSaved(false); }} placeholder="Paste your key when you're ready"/><button aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div><p className="key-disclaimer"><LockKeyhole size={12}/> Saved only on this device. Never sent to NudgeMail.</p>{saved && <p className="save-status"><Check size={13}/> Saved locally</p>}<button className="secondary full save-key" onClick={() => void saveKey()}>Save key</button><button className="primary full" onClick={goNext}>Continue <ArrowRight size={16}/></button><button className="skip-button" onClick={goNext}>Skip for now</button><div className="screen-note">AI drafting is not connected in this preview.</div></section>}
      {view === "complete" && <section className="screen complete-screen"><div className="complete-check"><Check size={24}/></div><span className="screen-kicker">YOUR STARTING POINT</span><h1>A little less to <em>keep in your head.</em></h1><p>Here’s the setup you chose. You can adjust any of this later.</p><div className="summary-list"><div><span>Looking back</span><b>{settings.preferences.initialScanDays} days</b></div><div><span>Reminder after</span><b>{settings.preferences.reminderAfterDays} days</b></div><div><span>Existing sent mail</span><b>{settings.preferences.scanExistingSent ? "Include" : "Skip"}</b></div><div><span>Gmail account</span><b className={settings.account?.status === "connected" ? "connected-pill" : "not-set"}>{settings.account?.status === "connected" ? settings.account.emailAddress : settings.account?.status === "needs_reconnect" ? "Reconnect needed" : "Not connected"}</b></div><div><span>AI drafting</span><b>{settings.geminiApiKey ? "Key saved locally" : "Not set up"}</b></div></div><p className="summary-note">{settings.account?.status === "connected" ? "Gmail is connected. Sent conversations are scanned only when you choose to start a scan." : "Gmail is not connected."} Your preferences are saved on this device. AI is not active yet.</p><button className="primary full" onClick={() => void finishSetup()}>Open NudgeMail <ArrowRight size={16}/></button></section>}</main></>}
    {view === "dashboard" && <DiscoveryDashboard account={settings.account} scanWindowDays={settings.preferences.initialScanDays} scanState={discoveryScan} replyCheckState={replyCheckState} replyCheckError={replyCheckError} conversations={discoveredConversations} error={discoveryError} onSettings={() => { setKeyDraft(""); setView("settings"); }} onStart={() => void runDiscoveryScan(false)} onResume={() => void runDiscoveryScan(true)} onCancel={() => scanAbort.current?.abort()} onRescan={() => void runDiscoveryScan(false)} onCheckReplies={() => void runReplyCheck()} onResumeReplyCheck={() => void runReplyCheck(undefined, true)} onCancelReplyCheck={() => replyAbort.current?.abort()} onCheckConversation={(id) => void runReplyCheck([id])}/>}
    {view === "settings" && <Settings settings={settings} keyDraft={keyDraft} setKeyDraft={setKeyDraft} showKey={showKey} setShowKey={setShowKey} onBack={() => setView(settings.onboardingComplete ? "dashboard" : "ai")} onPreferences={updatePreferences} onSaveKey={() => void saveKey()} onConnect={() => { setView("connect"); setPermissionConfirm(false); setConnectionError(""); }} onDisconnect={() => setDisconnectConfirm(true)} busy={connectionBusy} error={connectionError} disconnectConfirm={disconnectConfirm} setDisconnectConfirm={setDisconnectConfirm} onConfirmDisconnect={() => void disconnectAccount()}/>}
  </div>;
}

function Settings({ settings, keyDraft, setKeyDraft, showKey, setShowKey, onBack, onPreferences, onSaveKey, onConnect, onDisconnect, busy, error, disconnectConfirm, setDisconnectConfirm, onConfirmDisconnect }: { settings: LocalSettings; keyDraft: string; setKeyDraft: (v: string) => void; showKey: boolean; setShowKey: (v: boolean) => void; onBack: () => void; onPreferences: (p: UserPreferences) => Promise<void>; onSaveKey: () => void; onConnect: () => void; onDisconnect: () => void; busy: boolean; error: string; disconnectConfirm: boolean; setDisconnectConfirm: (v: boolean) => void; onConfirmDisconnect: () => void }) {
  return <main className="settings-screen"><button className="back-button" onClick={onBack}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">YOUR PREFERENCES</span><div className="settings-title"><h1>Settings</h1><MoreHorizontal size={18}/></div>
    <div className="settings-section connection-section"><h2>Gmail account</h2>{settings.account ? <><p className="account-email">{settings.account.emailAddress}</p><span className={settings.account.status === "connected" ? "connected-pill" : "not-connected"}><i/> {settings.account.status === "connected" ? "Profile verified" : "Reconnect needed"}</span><p>Connected {new Date(settings.account.connectedAt).toLocaleDateString()} · last verified {new Date(settings.account.lastVerifiedAt).toLocaleDateString()}</p><button className="secondary full" onClick={onConnect}>Reconnect Gmail</button><a className="google-revoke" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Manage Google access ↗</a><p className="key-disclaimer">Disconnecting clears the local connection and Chrome’s cached token. It does not revoke Google’s grant; use the link above to remove access completely.</p><button className="disconnect-link" onClick={() => setDisconnectConfirm(true)}>Disconnect Gmail</button></> : <><p>No Gmail account is connected.</p><button className="primary full" onClick={onConnect}>Connect Gmail <ArrowRight size={14}/></button></>}{error && <div className="connection-error" role="alert">{error}</div>}{disconnectConfirm && <div className="disconnect-confirm"><b>Disconnect this Gmail account?</b><span>This clears local account details and the extension’s cached token. Google’s access grant remains until you remove it in Google Account settings.</span><div><button className="secondary" disabled={busy} onClick={() => setDisconnectConfirm(false)}>Keep connected</button><button className="danger-button" disabled={busy} onClick={onDisconnect}>{busy ? "Disconnecting…" : "Disconnect"}</button></div></div>}</div>
    <div className="settings-section"><h2>Tracking preferences</h2><p>Saved on this device. Sent metadata is scanned only when you choose to start a scan.</p><div className="setting-select"><label htmlFor="scan-select">Look back</label><div><select id="scan-select" value={settings.preferences.initialScanDays} onChange={(e) => void onPreferences({ ...settings.preferences, initialScanDays: Number(e.target.value) as UserPreferences["initialScanDays"] })}>{INITIAL_SCAN_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}</select><ChevronDown size={13}/></div></div><div className="setting-select"><label htmlFor="reminder-select">Remind me after</label><div><select id="reminder-select" value={settings.preferences.reminderAfterDays} onChange={(e) => void onPreferences({ ...settings.preferences, reminderAfterDays: Number(e.target.value) as UserPreferences["reminderAfterDays"] })}>{REMINDER_AFTER_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}</select><ChevronDown size={13}/></div></div><button className={`toggle-row ${settings.preferences.scanExistingSent ? "toggle-on" : ""}`} onClick={() => void onPreferences({ ...settings.preferences, scanExistingSent: !settings.preferences.scanExistingSent })} role="switch" aria-checked={settings.preferences.scanExistingSent}><span><b>Include existing sent conversations</b><small>Used by the selected scan period</small></span><i/></button></div>
    <div className="settings-section"><h2>AI drafting <span className="optional-chip">OPTIONAL</span></h2><p>Add or update your Gemini key. Stored locally on this device.</p><div className="key-field"><KeyRound size={15}/><input type={showKey ? "text" : "password"} autoComplete="off" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder={settings.geminiApiKey ? "Key saved · enter to replace" : "Add a Gemini API key"}/><button aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div><button className="secondary save-key" onClick={onSaveKey}>Save key</button><p className="key-disclaimer"><LockKeyhole size={12}/> Gemini is not connected; no requests are made.</p></div><button className="restart-link" onClick={onBack}>Done</button>
  </main>;
}
