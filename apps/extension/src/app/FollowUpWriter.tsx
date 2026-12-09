import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, RotateCw, Sparkles, X, Mail } from "lucide-react";
import { sendAIRequest, sendGmailDraftRequest } from "../services/ai/messaging.ts";
import type { AIBackgroundRequest, GeminiDraftOptions, PreparedGeminiContext } from "../types/ai.ts";
import type { LocalSettings } from "../types/settings.ts";
import type { GmailDraftRecord } from "../types/gmailDraft.ts";

const REQUEST_PREFIX = "ai-";
export default function FollowUpWriter({ threadId, recipientEmail, settings, onBack }: { threadId: string; recipientEmail: string; settings: LocalSettings; onBack: () => void }) {
  const [context, setContext] = useState<PreparedGeminiContext>();
  const [included, setIncluded] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [tone, setTone] = useState<GeminiDraftOptions["tone"]>("professional");
  const [purpose, setPurpose] = useState<GeminiDraftOptions["purpose"]>("gentle_reminder");
  const [length, setLength] = useState<GeminiDraftOptions["length"]>("balanced");
  const [instruction, setInstruction] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [copyState, setCopyState] = useState(false);
  const [draftFlow, setDraftFlow] = useState<"idle" | "permission" | "confirm" | "creating" | "created">("idle");
  const [gmailDraft, setGmailDraft] = useState<GmailDraftRecord>();
  const activeRequest = useRef<string | undefined>(undefined);
  const hasSelectedOutbound = Boolean(context?.messages.some((message) => message.direction === "sent" && included.includes(message.id)));

  useEffect(() => {
    let active = true;
    setBusy(true); setError("");
    const requestId = `${REQUEST_PREFIX}${crypto.randomUUID()}`;
    void sendAIRequest<PreparedGeminiContext>({ type: "nudgemail.ai.prepare", requestId, threadId, recipientEmail })
      .then((value) => { if (active) { setContext(value); setIncluded(value.messages.map((message) => message.id)); } })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Conversation context could not be prepared."); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; if (activeRequest.current) void chrome.runtime.sendMessage({ type: "nudgemail.ai.cancel", requestId: activeRequest.current }).catch(() => undefined); };
  }, [threadId, recipientEmail]);

  async function generate() {
    if (!context || !consent || !included.length || busy) return;
    if (!settings.geminiConfiguration.isConfigured) { setError("Add and test a Gemini API key in Settings first."); return; }
    if (!settings.geminiConfiguration.adultBusinessUseConfirmed) { setError("Gemini API use is limited by Google to adults (18+) for professional or business purposes."); return; }
    const requestId = `${REQUEST_PREFIX}${crypto.randomUUID()}`;
    activeRequest.current = requestId;
    setBusy(true); setError(""); setStatus(""); setConsent(false);
    const request: AIBackgroundRequest = { type: "nudgemail.ai.generate", requestId, threadId, recipientEmail, snapshotHash: context.snapshotHash, tone, purpose, length, customInstruction: instruction, includedMessageIds: included };
    try { const result = await sendAIRequest<string>(request); setDraft(result); setStatus("Draft generated. Review and edit it before copying."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Draft generation failed."); }
    finally { activeRequest.current = undefined; setBusy(false); }
  }
  function cancel() { if (activeRequest.current) void chrome.runtime.sendMessage({ type: "nudgemail.ai.cancel", requestId: activeRequest.current }).catch(() => undefined); onBack(); }
  function startGmailDraft() {
    if (!draft.trim() || !context?.latestOutboundMessageId) { setError("A message and verified outbound thread reference are required."); return; }
    setError("");
    setDraftFlow("permission");
  }
  async function enableGmailDraftAccess() {
    if (!settings.account || !context?.latestOutboundMessageId) return;
    setBusy(true); setError("");
    try {
      await sendGmailDraftRequest<boolean>({
        type: "nudgemail.gmailDraft.authorize", requestId: `draft-${crypto.randomUUID()}`,
        accountEmail: settings.account.emailAddress, threadId, recipientEmail,
        expectedOutboundMessageId: context.latestOutboundMessageId,
      });
      setDraftFlow("confirm");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Gmail draft access could not be enabled."); }
    finally { setBusy(false); }
  }
  async function createGmailDraft() {
    if (!settings.account || !context?.latestOutboundMessageId || !draft.trim() || busy) return;
    setDraftFlow("creating"); setBusy(true); setError("");
    try {
      const record = await sendGmailDraftRequest<GmailDraftRecord>({
        type: "nudgemail.gmailDraft.create", requestId: `draft-${crypto.randomUUID()}`,
        accountEmail: settings.account.emailAddress, threadId, recipientEmail,
        expectedOutboundMessageId: context.latestOutboundMessageId, body: draft,
      });
      setGmailDraft(record); setDraftFlow("created");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Gmail draft creation could not be confirmed."); setDraftFlow("idle"); }
    finally { setBusy(false); }
  }
  if (busy && !context && !error) return <main className="ai-writer"><button className="back-button" onClick={cancel}><ArrowLeft size={16}/> Back</button><h1>Preparing selected context…</h1><p>Gmail content is being prepared locally for review. No content has been sent to Gemini.</p><div className="ai-progress" role="status">Loading message text from Gmail</div></main>;
  return <main className="ai-writer">
    <button className="back-button" onClick={cancel}><ArrowLeft size={16}/> Back to conversations</button>
    <div className="ai-writer-heading"><Sparkles size={20}/><div><span className="screen-kicker">AI FOLLOW-UP WRITER</span><h1>{draft ? "Review your draft" : "Prepare a follow-up"}</h1></div></div>
    {error && <div className="connection-error" role="alert">{error}</div>}
    {!draft && context && <>
      <section className="ai-review"><h2>Review what will be shared with Gemini.</h2><p><b>To:</b> {context.recipientEmail}<br/><b>Subject:</b> {context.subject || "No subject"}<br/><b>Selected messages:</b> {included.length} of {context.messages.length}</p>
        {context.warnings.map((warning) => <p className="ai-warning" key={warning}>{warning}</p>)}
        {context.truncated && <p className="ai-warning">Some text was truncated. Review the exact selected text below.</p>}
        {context.excludedMessages.length > 0 && <details><summary>Excluded messages ({context.excludedMessages.length})</summary>{context.excludedMessages.map((item, index) => <p key={`${item.date}:${index}`}>{item.sender} · {item.date} — {item.reason}</p>)}</details>}
        <div className="ai-message-list">{context.messages.map((message) => <article className="ai-message-preview" key={message.id}><label><input type="checkbox" checked={included.includes(message.id)} onChange={(event) => { setConsent(false); setIncluded((current) => event.target.checked ? [...current, message.id] : current.filter((id) => id !== message.id)); }}/><span>{message.direction === "sent" ? "Sent by you" : "From recipient"} · {message.sender} · {new Date(message.date).toLocaleString()}</span></label><pre>{message.previewText}</pre></article>)}</div>
      </section>
      <section className="ai-controls"><div className="ai-control-row"><label>Tone<select value={tone} onChange={(event) => { setConsent(false); setTone(event.target.value as typeof tone); }}>{[["professional","Professional"],["friendly","Friendly"],["warm","Warm"],["concise","Concise"],["confident","Confident"],["formal","Formal"]].map(([v,l]) => <option value={v} key={v}>{l}</option>)}</select></label><label>Length<select value={length} onChange={(event) => { setConsent(false); setLength(event.target.value as typeof length); }}>{[["short","Short"],["balanced","Balanced"],["detailed","Detailed"]].map(([v,l]) => <option value={v} key={v}>{l}</option>)}</select></label></div>
        <label>Follow-up purpose<select value={purpose} onChange={(event) => { setConsent(false); setPurpose(event.target.value as typeof purpose); }}>{[["gentle_reminder","Gentle reminder"],["application_status","Check application status"],["interview_follow_up","After an interview"],["request_update","Request an update"],["business_conversation","Continue a business conversation"],["custom","Custom instructions"]].map(([v,l]) => <option value={v} key={v}>{l}</option>)}</select></label>
        <label>Optional instruction<textarea maxLength={500} value={instruction} onChange={(event) => { setConsent(false); setInstruction(event.target.value); }} placeholder="Add a brief direction for the follow-up."/></label>
      </section>
      <p className="ai-disclaimer">The request also includes the selected recipient, subject, chosen tone, purpose, length, and any custom instruction shown above.</p>
      <div className="ai-google-notice"><b>Google’s data use</b><p>The selected conversation text will be sent directly to Google Gemini using your key. Google processes it under your account tier and current API terms. The unpaid tier may use content to improve Google products and says not to submit personal, sensitive, or confidential information. Read Google’s <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">API terms</a> and <a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noreferrer">pricing and data-use details</a>. `store:false` does not promise zero retention or product-improvement use.</p></div>
      <label className="ai-consent"><input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)}/><span>I reviewed this exact context and approve sending the selected text directly to Google Gemini now.</span></label>
      <div className="ai-writer-actions"><button className="primary" disabled={busy || !consent || !included.length || !hasSelectedOutbound || !settings.geminiConfiguration.isConfigured || !settings.geminiConfiguration.adultBusinessUseConfirmed} onClick={() => void generate()}>{busy ? "Generating…" : "Share with Gemini & Generate"}</button><button className="secondary" onClick={cancel}>{busy ? "Cancel generation" : "Cancel"}</button></div>
      <p className="ai-disclaimer">Only this button transmits the checked message text. NudgeMail does not store the email text. Generated drafts are not saved to Gmail and are never sent.</p>
    </>}
    {draft && <section className="ai-draft-editor"><label htmlFor="ai-draft">Editable email body</label><textarea id="ai-draft" value={draft} onChange={(event) => { setDraft(event.target.value); setDraftFlow("idle"); setGmailDraft(undefined); }} maxLength={8000}/><div className="ai-writer-actions"><button className="secondary" onClick={() => { if (window.confirm("Regenerate and replace the current unsaved draft?")) { setDraft(""); setStatus(""); setConsent(true); setDraftFlow("idle"); setGmailDraft(undefined); } }}>Regenerate</button><button className="secondary" onClick={() => { void navigator.clipboard.writeText(draft).then(() => { setCopyState(true); window.setTimeout(() => setCopyState(false), 2200); }).catch(() => setError("Clipboard access was not available. Select and copy the text manually.")); }}>{copyState ? <Check size={16}/> : <Copy size={16}/>} {copyState ? "Copied" : "Copy"}</button><button className="text-action" onClick={() => { setDraft(""); setContext(undefined); setStatus(""); setConsent(false); setDraftFlow("idle"); setGmailDraft(undefined); onBack(); }}><X size={16}/> Discard</button></div>{status && <p role="status" className="ai-result-message">{status}</p>}
      <div className="gmail-draft-notice"><b>Manual sending only</b><span>NudgeMail can save a draft. It will never send the email. Review and send it yourself in Gmail.</span></div>
      {draftFlow === "idle" && <button className="primary full" disabled={busy || !context?.latestOutboundMessageId} onClick={startGmailDraft}>Create Gmail Draft</button>}
      {draftFlow === "permission" && <div className="gmail-draft-panel"><h2>Allow NudgeMail to create drafts in your Gmail account.</h2><p>Google's Gmail compose permission allows draft management and sending access. NudgeMail uses it only to create drafts. It does not automatically send emails.</p><button className="primary full" disabled={busy} onClick={() => void enableGmailDraftAccess()}>{busy ? "Opening Google authorization…" : "Enable Gmail Draft Access"}</button><button className="secondary full" onClick={() => setDraftFlow("idle")}>Cancel</button></div>}
      {draftFlow === "confirm" && <div className="gmail-draft-panel"><h2>Create a draft in Gmail?</h2><div><b>To:</b> {recipientEmail}<br/><b>Subject:</b> {context?.subject || "(no subject)"}<br/><b>Conversation:</b> {threadId.slice(0, 12)}…</div><pre>{draft}</pre><p>The draft will be saved to the original Gmail conversation. NudgeMail will not send it.</p><button className="primary full" disabled={busy} onClick={() => void createGmailDraft()}>Create Gmail Draft</button><button className="secondary full" onClick={() => setDraftFlow("idle")}>Continue Editing</button></div>}
      {draftFlow === "creating" && <div className="gmail-draft-panel" role="status"><Mail size={18}/><b>Creating your Gmail draft…</b><span>Keep this window open while Gmail confirms it was saved.</span></div>}
      {draftFlow === "created" && gmailDraft && <div className="gmail-draft-success" role="status"><b><Check size={15}/> Draft created</b><span>Your draft has been saved in Gmail.</span><span>To: {gmailDraft.recipientEmail}</span><span>Subject: {context?.subject || "(no subject)"}</span><span>Saved {gmailDraft.createdAt ? new Date(gmailDraft.createdAt).toLocaleString() : "just now"}</span><button className="primary full" onClick={() => void sendGmailDraftRequest<boolean>({ type: "nudgemail.gmailDraft.open", requestId: `draft-${crypto.randomUUID()}` }).catch((reason) => setError(reason instanceof Error ? reason.message : "Gmail could not be opened."))}>Open Gmail Drafts</button></div>}
      <p className="ai-disclaimer">Review for accuracy and tone. Your email content is not saved in NudgeMail storage. Gmail draft creation requires explicit confirmation, and no email is sent.</p></section>}
  </main>;
}
