import { useState } from "react";
import { ArrowRight, Check, Clock3, Inbox, LockKeyhole, RotateCw, Settings2, X } from "lucide-react";
import type { ConversationReplyState, DiscoveredConversation, EmailDiscoveryScanState, EmailReplyCheckState, ScanWindowDays } from "../types/discovery.ts";
import type { ConnectedGmailAccount } from "../types/settings.ts";
import type { RecipientFollowUp, SnoozeChoice } from "../types/followUp.ts";
import { getDiscoveryErrorMessage } from "../services/gmail/discovery/scan.ts";
import { getReplyCheckErrorMessage } from "../services/gmail/replyDetection/service.ts";

interface Props {
  account?: ConnectedGmailAccount;
  scanWindowDays: ScanWindowDays;
  scanState?: EmailDiscoveryScanState;
  replyCheckState?: EmailReplyCheckState;
  replyCheckError?: string;
  conversations: DiscoveredConversation[];
  followUps: RecipientFollowUp[];
  followUpError?: string;
  error?: string;
  onSettings: () => void;
  onStart: () => void;
  onResume: () => void;
  onCancel: () => void;
  onRescan: () => void;
  onCheckReplies: () => void;
  onResumeReplyCheck: () => void;
  onCancelReplyCheck: () => void;
  onCheckConversation: (threadId: string) => void;
  onFollowUpAction: (action: "snooze" | "custom_snooze" | "close" | "reopen" | "resume" | "interval", id: string, value?: string) => void;
  onWriteFollowUp: (threadId: string, recipientEmail: string) => void;
}

type ReplyFilter = "all" | ConversationReplyState | "needs_attention" | "follow_up_due" | "snoozed" | "closed" | "paused";
const REPLY_FILTERS: Array<{ id: ReplyFilter; label: string }> = [
  { id: "all", label: "All conversations" }, { id: "awaiting_reply", label: "Awaiting reply" },
  { id: "partially_replied", label: "Partially replied" }, { id: "follow_up_due", label: "Follow-up due" },
  { id: "snoozed", label: "Snoozed" }, { id: "replied", label: "Replied" }, { id: "closed", label: "Closed" },
  { id: "bounced", label: "Bounced" }, { id: "paused", label: "Paused / automated" }, { id: "needs_attention", label: "Needs attention" },
];

function warningTotal(state?: EmailDiscoveryScanState): number {
  return Object.values(state?.warningCounts ?? {}).reduce((sum, count) => sum + (count ?? 0), 0);
}

function scanDate(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

function flagLabel(flag: string): string | undefined {
  if (flag === "auto_submitted" || flag === "no_reply_sender" || flag === "no_reply_recipient") return "Automated signal";
  if (flag === "mailing_list" || flag === "precedence_list") return "Mailing list";
  if (flag === "precedence_bulk") return "Bulk";
  if (flag === "precedence_junk") return "Junk signal";
  if (flag === "missing_subject" || flag === "date_header_missing" || flag === "date_header_fallback" || flag === "recipient_parse_failed" || flag === "sender_parse_failed") return "Metadata note";
  return undefined;
}

function statusLabel(state: ConversationReplyState): string {
  return ({ awaiting_reply: "Awaiting reply", partially_replied: "Partially replied", replied: "Replied", auto_reply: "Automated reply", bounced: "Delivery issue", unknown: "Needs attention" })[state];
}

function displayTime(value: string | null): string {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleString();
}

function evidenceLabel(flag: string): string {
  const labels: Record<string, string> = {
    matched_external_sender_after_outbound: "Sender matched a tracked recipient after the latest message",
    automated_response: "Automated reply header detected",
    mailing_list_response: "Mailing-list header detected",
    delivery_failure_metadata: "Delivery-failure metadata matched this message",
    bounce_recipient_ambiguous: "Delivery notice did not identify the recipient",
    inbound_timestamp_missing: "A matching message had no Gmail timestamp",
    outbound_timestamp_missing: "The latest sent message had no Gmail timestamp",
    outbound_recipient_unverified: "The latest sent recipient could not be verified",
    outbound_metadata_incomplete: "Sent-message recipient metadata was incomplete",
    inbound_metadata_incomplete: "Inbound sender metadata was incomplete",
    outbound_changed_recheck: "A newer sent message needs a fresh check",
    recipient_added_recheck: "This recipient needs an initial reply check",
  };
  return labels[flag] ?? "Metadata needs review";
}

function followUpLabel(record: RecipientFollowUp): string {
  if (record.status === "scheduled" && record.dueAt && Date.parse(record.dueAt) <= Date.now()) return "Awaiting Gmail check";
  return ({ scheduled: "Scheduled", due: "Follow-up due", snoozed: "Snoozed", closed: "Closed", resolved: "Resolved", paused: "Paused" })[record.status];
}

function matchesFilter(conversation: DiscoveredConversation, records: RecipientFollowUp[], filter: ReplyFilter): boolean {
  const related = records.filter((record) => record.threadId === conversation.threadId && record.accountEmail === conversation.accountEmail);
  if (filter === "all") return true;
  if (filter === "follow_up_due") return related.some((record) => record.status === "due");
  if (filter === "snoozed") return related.some((record) => record.status === "snoozed");
  if (filter === "closed") return related.some((record) => record.status === "closed");
  if (filter === "paused") return related.some((record) => record.status === "paused") || conversation.replyState === "auto_reply";
  if (filter === "awaiting_reply") return conversation.recipientReplyRecords.some((record) => record.status === "awaiting_reply");
  if (filter === "bounced") return conversation.recipientReplyRecords.some((record) => record.status === "bounced");
  return filter === "needs_attention"
    ? conversation.replyState === "unknown" || conversation.replyCheckStatus === "failed"
    : conversation.replyState === filter;
}

function FollowUpRows({ conversation, records, onAction, onWrite, account }: { conversation: DiscoveredConversation; records: RecipientFollowUp[]; onAction: Props["onFollowUpAction"]; onWrite: Props["onWriteFollowUp"]; account?: ConnectedGmailAccount }) {
  const byEmail = new Map(conversation.recipientReplyRecords.map((recipient) => [recipient.email, recipient]));
  const active = records.filter((record) => record.accountEmail === conversation.accountEmail && record.threadId === conversation.threadId);
  const unanswered = conversation.recipientReplyRecords.filter((recipient) => recipient.status === "awaiting_reply").length;
  if (!active.length && conversation.replyState !== "partially_replied") return null;
  return <div className="follow-up-list">
    {conversation.replyState === "partially_replied" && <p className="partial-reply-summary">{unanswered} of {conversation.recipientReplyRecords.length} recipients are still awaiting a reply.</p>}
    {active.map((record) => {
      const recipient = byEmail.get(record.recipientEmail);
      const replyLabel = recipient?.status === "replied" ? "Replied" : recipient?.status === "bounced" ? "Bounced" : recipient?.status === "auto_reply" ? "Automated reply" : recipient?.status === "unknown" ? "Needs reply check" : followUpLabel(record);
      const overdueDays = record.status === "due" && record.dueAt ? Math.max(1, Math.floor((Date.now() - Date.parse(record.dueAt)) / 86_400_000)) : 0;
      const closedCanReopen = record.status === "closed" && recipient?.status === "awaiting_reply" && conversation.replyCheckStatus === "completed";
      const canSnooze = ["scheduled", "due", "snoozed"].includes(record.status);
      const canSetManualReminder = record.status === "paused" && record.pauseReason === "auto_reply" && recipient?.status === "auto_reply";
      return <div className="follow-up-row" key={record.id}>
        <div className="follow-up-recipient"><b>{record.recipientEmail}</b><span className={`follow-up-status follow-up-${record.status}`}>{replyLabel}</span></div>
        <div className="follow-up-metadata"><span>Sent {scanDate(record.latestOutboundAt)}</span>{record.dueAt && <span>{record.status === "due" ? `${overdueDays} ${overdueDays === 1 ? "day" : "days"} overdue` : `Due ${displayTime(record.dueAt)}`}</span>}<span>Reply checked {scanDate(recipient?.lastCheckedAt ?? undefined)}</span>{record.snoozedUntil && <span>Snoozed until {displayTime(record.snoozedUntil)}</span>}</div>
        {!["resolved"].includes(record.status) && recipient?.status !== "bounced" && recipient?.status !== "replied" && recipient?.status !== "unknown" && <div className="follow-up-actions">
          {canSnooze && <select aria-label={`Snooze follow-up for ${record.recipientEmail}`} defaultValue="" onChange={(event) => { const value = event.target.value as SnoozeChoice; if (value) onAction("snooze", record.id, value); event.target.value = ""; }}><option value="">Snooze…</option><option value="later_today">Later today</option><option value="tomorrow">Tomorrow</option><option value="in_3_days">In 3 days</option><option value="next_week">Next week</option></select>}
          {(canSnooze || canSetManualReminder) && <input aria-label={`Set reminder date for ${record.recipientEmail}`} type="datetime-local" onChange={(event) => { if (event.target.value) onAction("custom_snooze", record.id, event.target.value); }}/ >}
          {canSnooze && <select aria-label={`Reminder interval for ${record.recipientEmail}`} value={record.intervalDays} onChange={(event) => onAction("interval", record.id, event.target.value)}>{[1, 3, 5, 7].map((days) => <option key={days} value={days}>{days}d</option>)}</select>}
          {record.status === "closed" ? <button className="text-action" disabled={!closedCanReopen} onClick={() => onAction("reopen", record.id)}>Reopen</button>
            : record.status === "paused" && recipient?.status === "auto_reply" ? <button className="text-action" onClick={() => onAction("resume", record.id)}>Resume tracking</button>
              : record.status !== "paused" && <button className="text-action" onClick={() => onAction("close", record.id)}>Close</button>}
          {recipient?.status === "awaiting_reply" && conversation.replyCheckStatus === "completed" && conversation.accountEmail === account?.emailAddress && <button className="primary ai-open-button" onClick={() => onWrite(conversation.threadId, record.recipientEmail)}>Write follow-up</button>}
        </div>}
      </div>;
    })}
  </div>;
}

export default function DiscoveryDashboard({ account, scanWindowDays, scanState, replyCheckState, replyCheckError, conversations, followUps, followUpError, error, onSettings, onStart, onResume, onCancel, onRescan, onCheckReplies, onResumeReplyCheck, onCancelReplyCheck, onCheckConversation, onFollowUpAction, onWriteFollowUp }: Props) {
  const [replyFilter, setReplyFilter] = useState<ReplyFilter>("all");
  const [selectedThread, setSelectedThread] = useState<string>();
  const running = scanState?.status === "running";
  const resumable = ["paused", "cancelled", "failed"].includes(scanState?.status ?? "") && scanState?.scanWindowDays === scanWindowDays;
  const hasScan = scanState?.status === "completed";
  const estimate = scanState?.resultSizeEstimate;
  const warningCount = warningTotal(scanState);
  const visibleConversations = conversations.filter((conversation) => matchesFilter(conversation, followUps, replyFilter));

  return <main className="dashboard discovery-dashboard">
    <div className="dash-welcome"><span className="screen-kicker">YOUR SPACE</span><h1>A little more room<br/>for <em>what matters.</em></h1><p>{account?.emailAddress ?? "Connect Gmail to find sent conversations."}</p><span className={account?.status === "connected" ? "connected-pill" : "not-connected"}><i/> {account?.status === "connected" ? "Gmail connected" : account?.status === "needs_reconnect" ? "Reconnect Gmail" : "Gmail not connected"}</span></div>

    {!account ? <section className="discovery-panel"><div className="empty-icon"><Inbox size={21}/></div><h2>Connect Gmail to get started.</h2><p>Your follow-up preferences stay on this device. Gmail access starts only after you authorize it.</p><button className="primary full" onClick={onSettings}>Gmail settings <Settings2 size={15}/></button></section>
      : account.status === "needs_reconnect" ? <section className="discovery-panel"><span className="screen-kicker">GMAIL ACCESS</span><h2>Reconnect to continue.</h2><p>Stored conversations remain on this device. NudgeMail will verify Gmail access before another scan.</p><button className="primary full" onClick={onSettings}>Reconnect Gmail <ArrowRight size={15}/></button></section>
      : running ? <section className="discovery-panel scan-progress-panel"><span className="screen-kicker">SENT EMAIL DISCOVERY</span><h2>Scanning sent conversations.</h2><p>Looking back {scanState.scanWindowDays} days. Message bodies are not requested or stored.</p>{typeof estimate === "number" && estimate > 0 && <progress className="discovery-progress" value={Math.min(scanState.threadsExamined, estimate)} max={estimate} aria-label="Approximate Gmail thread scan progress"/>}<div className="scan-counts"><span><b>{scanState.threadsExamined}</b> threads examined</span><span><b>{scanState.conversationsDiscovered}</b> conversations saved</span>{typeof estimate === "number" && estimate > 0 && <span>about {estimate} matching threads</span>}</div><button className="secondary full" onClick={onCancel}><X size={14}/> Cancel scan</button></section>
      : resumable ? <section className="discovery-panel"><span className="screen-kicker">SENT EMAIL DISCOVERY · {scanState?.scanWindowDays ?? scanWindowDays} DAYS</span><h2>{scanState?.status === "paused" ? "Scan paused." : scanState?.status === "cancelled" ? "Scan cancelled." : "Scan needs a retry."}</h2><p>{scanState?.threadsExamined ?? 0} threads examined so far. Saved conversations stay available while you resume.</p><button className="primary full" onClick={onResume}>Resume scan <ArrowRight size={15}/></button><button className="secondary full" onClick={onSettings}>Change scan settings</button></section>
      : !hasScan ? <section className="discovery-panel"><span className="screen-kicker">SENT EMAIL DISCOVERY</span><h2>Let's find the conversations worth following up on.</h2><p>NudgeMail will look through your sent conversations and organize the ones you may want to track.</p><div className="scan-window-note"><Clock3 size={14}/> Initial scan: last {scanWindowDays} days</div><button className="primary full" onClick={onStart}>Scan sent emails <ArrowRight size={15}/></button><button className="secondary full" onClick={onSettings}>Change scan settings</button></section>
      : <section className="discovery-panel scan-complete-panel"><span className="screen-kicker">SCAN COMPLETE · LAST {scanState.scanWindowDays} DAYS</span><h2>{conversations.length === 0 ? "No sent conversations found." : `${conversations.length} ${conversations.length === 1 ? "conversation" : "conversations"} discovered.`}</h2><p>These conversations have been discovered. NudgeMail still needs to check whether recipients have replied.</p><div className="scan-counts"><span><b>{scanState.threadsExamined}</b> threads examined</span><span>Completed {scanDate(scanState.completedAt)}</span>{warningCount > 0 && <span><b>{warningCount}</b> metadata items need review</span>}</div><div className="scan-actions"><a className="primary full" href="#discovered-conversations">View conversations <ArrowRight size={15}/></a><button className="secondary full" onClick={onRescan}><RotateCw size={14}/> Rescan sent emails</button><button className="text-action" onClick={onSettings}>Change scan settings</button></div></section>}

    {error && <div className="connection-error discovery-error" role="alert">{error}</div>}
    {!error && scanState?.status === "failed" && <div className="connection-error discovery-error" role="alert">{getDiscoveryErrorMessage(scanState.errorCode)}</div>}

    <section className="discovered-section" id="discovered-conversations"><div className="discovered-heading"><div><span className="screen-kicker">TRACKED CONVERSATIONS</span><h2>{conversations.length ? `${conversations.length} conversations` : "No tracked conversations yet."}</h2></div>{hasScan && <button className="icon-button" aria-label="Rescan sent emails" onClick={onRescan}><RotateCw size={15}/></button>}</div>
      {conversations.length === 0 ? <div className="discovery-empty-note"><Inbox size={15}/> Scan sent emails in the section above to add real Gmail conversations here.</div> : <>
        <div className="reply-check-toolbar"><div><b>Reply detection</b><span>{replyCheckState?.status === "completed" ? `Last check finished ${scanDate(replyCheckState.updatedAt)}.` : "Check Gmail when you want an updated status."}</span></div>
          {replyCheckState?.status === "running" ? <button className="secondary" onClick={onCancelReplyCheck}><X size={14}/> Cancel check</button>
            : replyCheckState && ["paused", "cancelled"].includes(replyCheckState.status) && replyCheckState.pendingThreadIds.length > 0
              ? <button className="primary" onClick={onResumeReplyCheck}>Resume check <ArrowRight size={14}/></button>
              : <button className="primary" disabled={account?.status !== "connected"} onClick={onCheckReplies}>Check Replies <RotateCw size={14}/></button>}
        </div>
        {replyCheckState?.status === "running" && <div className="reply-progress" role="status"><span>Checking {replyCheckState.threadsChecked} of {replyCheckState.threadsChecked + replyCheckState.pendingThreadIds.length} conversations</span><span>{replyCheckState.repliesDetected} with replies · {replyCheckState.partiallyReplied} partial · {replyCheckState.failedChecks} failed</span></div>}
        {replyCheckState?.status === "completed" && <div className="reply-progress" role="status"><span>{replyCheckState.threadsChecked} conversations checked</span><span>{replyCheckState.repliesDetected} with replies · {replyCheckState.partiallyReplied} partial · {replyCheckState.failedChecks} failed</span></div>}
        {replyCheckError && <div className="connection-error discovery-error" role="alert">{replyCheckError}</div>}
        {followUpError && <div className="connection-error discovery-error" role="alert">{followUpError}</div>}
        <div className="reply-filters" role="group" aria-label="Filter conversations by reply status">{REPLY_FILTERS.map(({ id, label }) => <button key={id} className={replyFilter === id ? "selected" : ""} onClick={() => setReplyFilter(id)}>{label}</button>)}</div>
        <div className="conversation-list">{visibleConversations.map((conversation) => {
          const signals = [...new Set(conversation.discoveryFlags.map(flagLabel).filter((label): label is string => Boolean(label)))];
          const selected = selectedThread === conversation.threadId;
          return <article className="discovered-card" key={`${conversation.accountEmail}:${conversation.threadId}`}><div className="discovered-card-top"><button className="conversation-subject" onClick={() => setSelectedThread(selected ? undefined : conversation.threadId)} aria-expanded={selected}>{conversation.subject}</button><span className={`reply-status-pill reply-${conversation.replyState}`}>{conversation.replyCheckStatus === "running" ? "Checking…" : conversation.replyCheckStatus === "failed" ? "Check failed" : statusLabel(conversation.replyState)}</span></div>
            <p className="discovered-recipient">{conversation.recipients.map(({ email, type }) => `${email}${type !== "to" ? ` (${type.toUpperCase()})` : ""}`).join(", ") || "Recipient unavailable"}</p>
            <div className="discovered-meta"><span>Latest sent {scanDate(conversation.latestSentAt)}</span><span>Last checked {scanDate(conversation.lastReplyCheckAt ?? undefined)}</span></div>
            <FollowUpRows conversation={conversation} records={followUps} onAction={onFollowUpAction} onWrite={onWriteFollowUp} account={account}/>
            <div className="reply-card-actions"><button className="text-action" onClick={() => setSelectedThread(selected ? undefined : conversation.threadId)}>{selected ? "Hide details" : "View details"}</button><button className="text-action" disabled={account?.status !== "connected" || replyCheckState?.status === "running" || conversation.replyCheckStatus === "running"} onClick={() => onCheckConversation(conversation.threadId)}>Check this conversation</button></div>
            {selected && <div className="reply-details"><h3>Recipient response status</h3>{conversation.replyCheckStatus === "failed" && <p role="alert">{getReplyCheckErrorMessage(conversation.replyCheckErrorCode)}</p>}{conversation.recipientReplyRecords.map((recipient) => <div className="recipient-reply-row" key={recipient.email}><b>{recipient.email}</b><span>{statusLabel(recipient.status === "unknown" ? "unknown" : recipient.status)}</span><small>Latest sent {displayTime(recipient.latestOutboundAt)} · latest response {displayTime(recipient.latestInboundAt)}</small>{recipient.evidenceFlags.length > 0 && <small>Evidence: {recipient.evidenceFlags.map(evidenceLabel).join("; ")}</small>}</div>)}<p>Last checked {displayTime(conversation.lastReplyCheckAt)}. Only matching external messages after that recipient’s latest sent message count as a reply. Message bodies are not shown.</p></div>}
            {conversation.senderEmail && <div className="discovered-sender">From {conversation.senderEmail}</div>}{signals.length > 0 && <div className="discovery-signals">{signals.map((signal) => <span key={signal}>{signal}</span>)}</div>}
          </article>;
        })}</div>
        {visibleConversations.length === 0 && <div className="discovery-empty-note">No conversations match this status.</div>}
      </>}
    </section>
    {scanState && scanState.status !== "running" && <div className="dash-bottom"><span>Local-only metadata</span><span>Reply detection uses Gmail headers and internal timestamps</span></div>}
    <span className="empty-footnote discovery-footnote"><LockKeyhole size={12}/> Gmail is the source of truth. No message bodies are stored.</span>
  </main>;
}
