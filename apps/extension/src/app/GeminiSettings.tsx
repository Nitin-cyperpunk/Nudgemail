import { useState } from "react";
import { Eye, EyeOff, KeyRound, LockKeyhole, Sparkles } from "lucide-react";
import { sendAIRequest } from "../services/ai/messaging.ts";
import { getGeminiKeyAvailability, removeGeminiKey, saveGeminiKey } from "../services/ai/secretStore.ts";
import type { LocalSettings } from "../types/settings.ts";
import { saveSettings } from "../services/storage/settings.ts";

export default function GeminiSettings({ settings, onChange }: { settings: LocalSettings; onChange: (next: LocalSettings) => void }) {
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const [showKey, setShowKey] = useState(false);
  const [adult, setAdult] = useState(settings.geminiConfiguration.adultBusinessUseConfirmed);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function updateAdultUse(value: boolean) {
    setAdult(value);
    const next = { ...settings, geminiConfiguration: { ...settings.geminiConfiguration, adultBusinessUseConfirmed: value } };
    onChange(next);
    try { await saveSettings(next); }
    catch { setError("The Gemini usage eligibility setting could not be saved."); }
  }
  async function save() {
    setError(""); setMessage("");
    if (!adult) { setError("Gemini API access is limited by Google to adults (18+) for professional or business use."); return; }
    if (!key.trim()) { setError("Enter a Gemini API key first."); return; }
    if (/\s/.test(key.trim()) || key.trim().length > 512) { setError("The key format looks invalid. Remove spaces and try again."); return; }
    setBusy(true);
    try {
      await saveGeminiKey(key, remember);
      const availability = await getGeminiKeyAvailability();
      if (!availability.configured) throw new Error("ai_key_save_verification_failed");
      const next = { ...settings, geminiConfiguration: { ...settings.geminiConfiguration, isConfigured: true, savedAt: new Date().toISOString(), adultBusinessUseConfirmed: adult, encrypted: false as const } };
      await saveSettings(next); onChange(next); setKey(""); setShowKey(false); setMessage(remember ? "Key saved in this browser profile. The input cleared for safety; Gemini can use the saved key." : "Key saved for this browser session only. The input cleared for safety; Gemini can use the key until Chrome closes or the extension reloads.");
    } catch { setError("The key could not be saved in Chrome extension storage."); }
    finally { setBusy(false); }
  }
  async function testConnection() {
    setBusy(true); setError(""); setMessage("");
    try { await sendAIRequest({ type: "nudgemail.ai.test", requestId: crypto.randomUUID() }); setMessage("Gemini returned a successful response to the test request."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "The connection test failed."); }
    finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setError("");
    try {
      await removeGeminiKey();
      const next = { ...settings, geminiConfiguration: { ...settings.geminiConfiguration, isConfigured: false, savedAt: null, adultBusinessUseConfirmed: false, encrypted: false as const } };
      await saveSettings(next); onChange(next); setAdult(false); setMessage("Gemini key removed. Gmail and follow-up data are unchanged.");
    } catch { setError("The Gemini key could not be removed from extension storage."); }
    finally { setBusy(false); }
  }
  return <div className="settings-section ai-settings"><h2>Your AI. Your API key. <span className="optional-chip">OPTIONAL</span></h2>
    <p>Connect your own Gemini API key to create personalized follow-up drafts. Tracking and reminders keep working without AI.</p>
    <div className="ai-privacy-card"><Sparkles size={17}/><p>Your key stays in this browser and is sent directly to Google only for a test or approved generation request. NudgeMail has no server that receives it. Browser-profile storage is not encrypted and can be accessed by someone with access to this profile.</p></div>
    <div className="ai-privacy-card"><LockKeyhole size={17}/><p>Before the first Gemini request, review Google’s current <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">API terms</a> and <a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noreferrer">pricing and data-use details</a>. Google says API use is for people 18 or older and professional or business use. The unpaid tier may use submitted content to improve Google products; do not send sensitive, confidential, or personal information through it. Paid-tier terms differ.</p></div>
    <label className="ai-check"><input type="checkbox" checked={adult} onChange={(event) => void updateAdultUse(event.target.checked)}/><span>I am 18 or older and will use the Gemini API for professional or business purposes.</span></label>
    <label className="field-label" htmlFor="gemini-key">GEMINI API KEY</label><div className="key-field"><KeyRound size={16}/><input id="gemini-key" type={showKey ? "text" : "password"} autoComplete="off" spellCheck={false} value={key} onChange={(event) => setKey(event.target.value)} placeholder={settings.geminiConfiguration.isConfigured ? "Saved key ready · paste a new key to replace it" : "Paste your own API key"}/><button type="button" aria-label={showKey ? "Hide API key" : "Show API key"} onClick={() => setShowKey(!showKey)}>{showKey ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div>
    <label className="ai-check"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.target.checked)}/><span>Remember key in this browser profile. Leave unchecked to keep it only for this session.</span></label>
    <div className="ai-settings-actions"><button className="secondary" disabled={busy || !adult} onClick={() => void save()}>{busy ? "Saving…" : "Save key"}</button><button className="secondary" disabled={busy || !settings.geminiConfiguration.isConfigured || !adult} onClick={() => void testConnection()}>{busy ? "Testing…" : "Test connection"}</button>{settings.geminiConfiguration.isConfigured && <button className="text-action" disabled={busy} onClick={() => void remove()}>Remove key</button>}</div>
    <p className="ai-storage-state">{settings.geminiConfiguration.isConfigured ? `Configured · model ${settings.geminiConfiguration.modelId}` : "No key configured"}{settings.geminiConfiguration.savedAt && ` · saved ${new Date(settings.geminiConfiguration.savedAt).toLocaleDateString()}`}</p>
    {message && <div className="ai-result-message" role="status">{message}</div>}{error && <div className="connection-error" role="alert">{error}</div>}
  </div>;
}
