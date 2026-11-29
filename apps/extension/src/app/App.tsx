import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Clock3, Eye, EyeOff, Inbox, KeyRound, LockKeyhole, Mail, MoreHorizontal, Settings2, Sparkles, X } from "lucide-react";
import { DEFAULT_PREFERENCES, INITIAL_SCAN_DAYS, REMINDER_AFTER_DAYS, type LocalSettings, type UserPreferences } from "../types/settings.ts";
import { readSettings, saveSettings } from "../services/storage/settings";
import { connectGmail, disconnectGmail, getConnectionMessage } from "../services/auth/google";
import type { ConnectedGmailAccount } from "../types/settings.ts";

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

  useEffect(() => { void readSettings().then((result) => { setSettings(result); setView(result.onboardingComplete ? "dashboard" : "welcome"); }); }, []);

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
      await connectGmail();
      setSettings(await readSettings());
      setPermissionConfirm(false);
    } catch (error) { setConnectionError(getConnectionMessage(error)); }
    finally { setConnectionBusy(false); }
  }

  async function disconnectAccount() {
    setConnectionBusy(true);
    try {
      await disconnectGmail();
      setSettings(await readSettings());
      setDisconnectConfirm(false);
      setConnectionError("");
    } catch (error) { setConnectionError(getConnectionMessage(error)); }
    finally { setConnectionBusy(false); }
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
        {permissionConfirm && <div className="scope-explanation"><b>Permission requested: Gmail read-only</b><span>This Google scope can read messages and settings across your Gmail account. This phase only checks the Gmail profile; it does not scan or download messages. The permission will be used for future sent-message and reply checks.</span></div>}
        {permissionConfirm ? <><button className="primary full" disabled={connectionBusy || !oauthConfigured} onClick={() => void authorizeGmail()}>{connectionBusy ? "Connecting…" : "Continue to Google"}<ArrowRight size={16}/></button><button className="skip-button" disabled={connectionBusy} onClick={() => setPermissionConfirm(false)}>Cancel</button>{!oauthConfigured && <p className="screen-note">Developer OAuth configuration is required. See docs/google-oauth-setup.md.</p>}</> : settings.account ? <><button className="primary full" onClick={goNext}>Continue onboarding <ArrowRight size={16}/></button><button className="secondary full" onClick={() => setPermissionConfirm(true)}>Reconnect Gmail</button><button className="secondary full" onClick={() => setView("settings")}>Account settings</button></> : !oauthConfigured ? <><button className="primary full" disabled>Connect Gmail</button><p className="screen-note">Developer OAuth configuration is required. See docs/google-oauth-setup.md.</p></> : <button className="primary full" onClick={() => setPermissionConfirm(true)}>Connect Gmail <ArrowRight size={16}/></button>}
        <div className="screen-note"><LockKeyhole size={13}/> No mailbox scan or email storage in this phase.</div>
      </section>}
      {view === "preferences" && <section className="screen"><button className="back-button" onClick={() => setView("connect")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 2 · YOUR RHYTHM</span><h1>Set a pace that <em>feels right.</em></h1><p>You can change these anytime. No conversations are scanned in this preview.</p><div className="form-block"><div className="field-heading"><span>LOOK BACK</span><small>How far back to include sent conversations</small></div><div className="segmented">{INITIAL_SCAN_DAYS.map((days) => <button key={days} className={settings.preferences.initialScanDays === days ? "selected" : ""} onClick={() => void updatePreferences({ ...settings.preferences, initialScanDays: days })}>{days} days{days === 30 && <small>POPULAR</small>}</button>)}</div></div><div className="form-block"><div className="field-heading"><span>REMIND ME AFTER</span><small>How long to wait for a reply</small></div><div className="segmented">{REMINDER_AFTER_DAYS.map((days) => <button key={days} className={settings.preferences.reminderAfterDays === days ? "selected" : ""} onClick={() => void updatePreferences({ ...settings.preferences, reminderAfterDays: days })}>{days} days{days === 5 && <small>DEFAULT</small>}</button>)}</div></div><button className={`toggle-row ${settings.preferences.scanExistingSent ? "toggle-on" : ""}`} onClick={() => void updatePreferences({ ...settings.preferences, scanExistingSent: !settings.preferences.scanExistingSent })} role="switch" aria-checked={settings.preferences.scanExistingSent}><span><b>Include existing sent conversations</b><small>When scanning becomes available</small></span><i/></button><button className="primary full" onClick={goNext}>Continue <ArrowRight size={16}/></button></section>}
      {view === "ai" && <section className="screen"><button className="back-button" onClick={() => setView("preferences")}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">STEP 3 · OPTIONAL</span><div className="large-icon spark"><Sparkles size={20}/></div><h1>Make a key feel <em>optional.</em></h1><p>If you want help drafting later, add your Gemini API key. It stays in local browser storage. You can skip this and add it any time.</p><label className="field-label" htmlFor="gemini-key">GEMINI API KEY <span>OPTIONAL</span></label><div className="key-field"><KeyRound size={15}/><input id="gemini-key" type={showKey ? "text" : "password"} autoComplete="off" spellCheck={false} value={keyDraft} onChange={(e) => { setKeyDraft(e.target.value); setSaved(false); }} placeholder="Paste your key when you're ready"/><button aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div><p className="key-disclaimer"><LockKeyhole size={12}/> Saved only on this device. Never sent to NudgeMail.</p>{saved && <p className="save-status"><Check size={13}/> Saved locally</p>}<button className="secondary full save-key" onClick={() => void saveKey()}>Save key</button><button className="primary full" onClick={goNext}>Continue <ArrowRight size={16}/></button><button className="skip-button" onClick={goNext}>Skip for now</button><div className="screen-note">AI drafting is not connected in this preview.</div></section>}
      {view === "complete" && <section className="screen complete-screen"><div className="complete-check"><Check size={24}/></div><span className="screen-kicker">YOUR STARTING POINT</span><h1>A little less to <em>keep in your head.</em></h1><p>Here’s the setup you chose. You can adjust any of this later.</p><div className="summary-list"><div><span>Looking back</span><b>{settings.preferences.initialScanDays} days</b></div><div><span>Reminder after</span><b>{settings.preferences.reminderAfterDays} days</b></div><div><span>Existing sent mail</span><b>{settings.preferences.scanExistingSent ? "Include" : "Skip"}</b></div><div><span>Gmail account</span><b className={settings.account?.status === "connected" ? "connected-pill" : "not-set"}>{settings.account?.status === "connected" ? settings.account.emailAddress : settings.account?.status === "needs_reconnect" ? "Reconnect needed" : "Not connected"}</b></div><div><span>AI drafting</span><b>{settings.geminiApiKey ? "Key saved locally" : "Not set up"}</b></div></div><p className="summary-note">{settings.account?.status === "connected" ? "Gmail profile verified only; no messages are scanned." : "Gmail is not connected."} Your preferences are saved on this device. AI is not active yet.</p><button className="primary full" onClick={() => void finishSetup()}>Open NudgeMail <ArrowRight size={16}/></button></section>}</main></>}
    {view === "dashboard" && <Dashboard account={settings.account} onSettings={() => { setKeyDraft(""); setView("settings"); }} onRestart={() => setView("welcome")}/>}
    {view === "settings" && <Settings settings={settings} keyDraft={keyDraft} setKeyDraft={setKeyDraft} showKey={showKey} setShowKey={setShowKey} onBack={() => setView(settings.onboardingComplete ? "dashboard" : "ai")} onPreferences={updatePreferences} onSaveKey={() => void saveKey()} onConnect={() => { setView("connect"); setPermissionConfirm(false); setConnectionError(""); }} onDisconnect={() => setDisconnectConfirm(true)} busy={connectionBusy} error={connectionError} disconnectConfirm={disconnectConfirm} setDisconnectConfirm={setDisconnectConfirm} onConfirmDisconnect={() => void disconnectAccount()}/>}
  </div>;
}

function Dashboard({ account, onSettings, onRestart }: { account?: ConnectedGmailAccount; onSettings: () => void; onRestart: () => void }) { const [active, setActive] = useState("Awaiting reply"); return <main className="dashboard"><div className="dash-welcome"><span className="screen-kicker">YOUR SPACE</span><h1>A little more room<br/>for <em>what matters.</em></h1><p>{account?.emailAddress ?? "Your follow-up list is ready when Gmail connection is."}</p><span className={account?.status === "connected" ? "connected-pill" : "not-connected"}><i/> {account?.status === "connected" ? "Gmail connected" : account?.status === "needs_reconnect" ? "Reconnect Gmail" : "Gmail not connected"}</span></div><div className="dash-tabs">{[["Awaiting reply",Inbox],["Follow-up due",Clock3],["Replied",Check],["Closed",ArrowRight]].map(([label,Icon])=><button key={label as string} className={active === label ? "active" : ""} onClick={() => setActive(label as string)}>{typeof Icon !== "string" && <Icon size={14}/>} {label as string}<span>0</span></button>)}</div><section className="empty-state"><div className="empty-icon"><Inbox size={21}/></div><h2>{active === "Awaiting reply" ? "A clear inbox, for now." : `No ${active.toLowerCase()} conversations.`}</h2><p>{active === "Awaiting reply" ? account?.status === "connected" ? "Gmail profile verified. Sent conversation discovery will arrive in a later phase." : "Connect and verify Gmail before conversation discovery becomes available." : "Nothing is here yet. This phase does not retrieve messages."}</p><span className="empty-footnote"><LockKeyhole size={12}/> No email messages accessed in this phase</span></section><div className="dash-bottom"><span>Local preferences saved</span><span>Gmail profile verification only</span></div><button className="dash-settings" onClick={onSettings}><Settings2 size={14}/> Settings</button><button className="restart-link" onClick={onRestart}>View welcome screen</button></main>}

function Settings({ settings, keyDraft, setKeyDraft, showKey, setShowKey, onBack, onPreferences, onSaveKey, onConnect, onDisconnect, busy, error, disconnectConfirm, setDisconnectConfirm, onConfirmDisconnect }: { settings: LocalSettings; keyDraft: string; setKeyDraft: (v: string) => void; showKey: boolean; setShowKey: (v: boolean) => void; onBack: () => void; onPreferences: (p: UserPreferences) => Promise<void>; onSaveKey: () => void; onConnect: () => void; onDisconnect: () => void; busy: boolean; error: string; disconnectConfirm: boolean; setDisconnectConfirm: (v: boolean) => void; onConfirmDisconnect: () => void }) {
  return <main className="settings-screen"><button className="back-button" onClick={onBack}><ArrowLeft size={14}/> Back</button><span className="screen-kicker">YOUR PREFERENCES</span><div className="settings-title"><h1>Settings</h1><MoreHorizontal size={18}/></div>
    <div className="settings-section connection-section"><h2>Gmail account</h2>{settings.account ? <><p className="account-email">{settings.account.emailAddress}</p><span className={settings.account.status === "connected" ? "connected-pill" : "not-connected"}><i/> {settings.account.status === "connected" ? "Profile verified" : "Reconnect needed"}</span><p>Connected {new Date(settings.account.connectedAt).toLocaleDateString()} · last verified {new Date(settings.account.lastVerifiedAt).toLocaleDateString()}</p><button className="secondary full" onClick={onConnect}>Reconnect Gmail</button><a className="google-revoke" href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Manage Google access ↗</a><p className="key-disclaimer">Disconnecting clears the local connection and Chrome’s cached token. It does not revoke Google’s grant; use the link above to remove access completely.</p><button className="disconnect-link" onClick={() => setDisconnectConfirm(true)}>Disconnect Gmail</button></> : <><p>No Gmail account is connected.</p><button className="primary full" onClick={onConnect}>Connect Gmail <ArrowRight size={14}/></button></>}{error && <div className="connection-error" role="alert">{error}</div>}{disconnectConfirm && <div className="disconnect-confirm"><b>Disconnect this Gmail account?</b><span>This clears local account details and the extension’s cached token. Google’s access grant remains until you remove it in Google Account settings.</span><div><button className="secondary" disabled={busy} onClick={() => setDisconnectConfirm(false)}>Keep connected</button><button className="danger-button" disabled={busy} onClick={onDisconnect}>{busy ? "Disconnecting…" : "Disconnect"}</button></div></div>}</div>
    <div className="settings-section"><h2>Tracking preferences</h2><p>Saved on this device. Message scanning is not part of this phase.</p><div className="setting-select"><label htmlFor="scan-select">Look back</label><div><select id="scan-select" value={settings.preferences.initialScanDays} onChange={(e) => void onPreferences({ ...settings.preferences, initialScanDays: Number(e.target.value) as UserPreferences["initialScanDays"] })}>{INITIAL_SCAN_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}</select><ChevronDown size={13}/></div></div><div className="setting-select"><label htmlFor="reminder-select">Remind me after</label><div><select id="reminder-select" value={settings.preferences.reminderAfterDays} onChange={(e) => void onPreferences({ ...settings.preferences, reminderAfterDays: Number(e.target.value) as UserPreferences["reminderAfterDays"] })}>{REMINDER_AFTER_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}</select><ChevronDown size={13}/></div></div><button className={`toggle-row ${settings.preferences.scanExistingSent ? "toggle-on" : ""}`} onClick={() => void onPreferences({ ...settings.preferences, scanExistingSent: !settings.preferences.scanExistingSent })} role="switch" aria-checked={settings.preferences.scanExistingSent}><span><b>Include existing sent conversations</b><small>When scanning becomes available</small></span><i/></button></div>
    <div className="settings-section"><h2>AI drafting <span className="optional-chip">OPTIONAL</span></h2><p>Add or update your Gemini key. Stored locally on this device.</p><div className="key-field"><KeyRound size={15}/><input type={showKey ? "text" : "password"} autoComplete="off" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder={settings.geminiApiKey ? "Key saved · enter to replace" : "Add a Gemini API key"}/><button aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={16}/> : <Eye size={16}/>}</button></div><button className="secondary save-key" onClick={onSaveKey}>Save key</button><p className="key-disclaimer"><LockKeyhole size={12}/> Gemini is not connected; no requests are made.</p></div><button className="restart-link" onClick={onBack}>Done</button>
  </main>;
}
