import { ArrowRight, Check, Clock3, Inbox, LockKeyhole, RotateCw, Settings2, X } from "lucide-react";
import type { DiscoveredConversation, EmailDiscoveryScanState, ScanWindowDays } from "../types/discovery.ts";
import type { ConnectedGmailAccount } from "../types/settings.ts";
import { getDiscoveryErrorMessage } from "../services/gmail/discovery/scan.ts";

interface Props {
  account?: ConnectedGmailAccount;
  scanWindowDays: ScanWindowDays;
  scanState?: EmailDiscoveryScanState;
  conversations: DiscoveredConversation[];
  error?: string;
  onSettings: () => void;
  onStart: () => void;
  onResume: () => void;
  onCancel: () => void;
  onRescan: () => void;
}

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

export default function DiscoveryDashboard({ account, scanWindowDays, scanState, conversations, error, onSettings, onStart, onResume, onCancel, onRescan }: Props) {
  const running = scanState?.status === "running";
  const resumable = ["paused", "cancelled", "failed"].includes(scanState?.status ?? "") && scanState?.scanWindowDays === scanWindowDays;
  const hasScan = scanState?.status === "completed";
  const estimate = scanState?.resultSizeEstimate;
  const warningCount = warningTotal(scanState);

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

    {conversations.length > 0 && <section className="discovered-section" id="discovered-conversations"><div className="discovered-heading"><div><span className="screen-kicker">DISCOVERED CONVERSATIONS</span><h2>Reply check pending</h2></div>{hasScan && <button className="icon-button" aria-label="Rescan sent emails" onClick={onRescan}><RotateCw size={15}/></button>}</div><p className="pending-explanation">These conversations are not marked unanswered. Reply status has not been checked.</p><div className="conversation-list">{conversations.map((conversation) => {
      const signals = [...new Set(conversation.discoveryFlags.map(flagLabel).filter((label): label is string => Boolean(label)))];
      return <article className="discovered-card" key={`${conversation.accountEmail}:${conversation.threadId}`}><div className="discovered-card-top"><h3>{conversation.subject}</h3><span className="pending-pill"><Clock3 size={11}/> Reply check pending</span></div><p className="discovered-recipient">{conversation.recipients.map((recipient) => `${recipient.email}${recipient.type !== "to" ? ` (${recipient.type.toUpperCase()})` : ""}`).join(", ") || "Recipient unavailable"}</p><div className="discovered-meta"><span>Latest sent {scanDate(conversation.latestSentAt)}</span><span>Discovered {scanDate(conversation.discoveredAt)}</span></div>{conversation.senderEmail && <div className="discovered-sender">From {conversation.senderEmail}</div>}{signals.length > 0 && <div className="discovery-signals">{signals.map((signal) => <span key={signal}>{signal}</span>)}</div>}</article>;
    })}</div></section>}
    {!running && hasScan && conversations.length === 0 && <div className="discovery-empty-note"><Check size={13}/> No eligible sent conversations were found for this period.</div>}
    {scanState && scanState.status !== "running" && <div className="dash-bottom"><span>Local-only metadata</span><span>Reply state: unknown</span></div>}
    <span className="empty-footnote discovery-footnote"><LockKeyhole size={12}/> Gmail is the source of truth. No message bodies are stored.</span>
  </main>;
}
