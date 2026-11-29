import type { UserPreferences } from "./settings.ts";

export type ScanWindowDays = UserPreferences["initialScanDays"];
export type RecipientType = "to" | "cc" | "bcc";

export interface ConversationRecipient {
  email: string;
  type: RecipientType;
}

export type RecipientReplyStatus = "awaiting_reply" | "replied" | "auto_reply" | "bounced" | "unknown";
export type ConversationReplyState = "awaiting_reply" | "partially_replied" | "replied" | "auto_reply" | "bounced" | "unknown";

export interface RecipientReplyRecord extends ConversationRecipient {
  status: RecipientReplyStatus;
  latestOutboundAt: string | null;
  latestInboundAt: string | null;
  latestOutboundMessageId: string | null;
  latestInboundMessageId: string | null;
  lastCheckedAt: string | null;
  evidenceFlags: string[];
}

export interface OutboundMessageReference {
  gmailMessageId: string;
  messageIdHeader?: string;
  inReplyTo?: string;
  references?: string;
  sentAt: string;
}

export interface DiscoveredConversation {
  schemaVersion: 2;
  threadId: string;
  accountEmail: string;
  senderEmail: string;
  subject: string;
  recipients: ConversationRecipient[];
  firstSentAt: string;
  latestSentAt: string;
  latestSentMessageId: string;
  outboundMessages: OutboundMessageReference[];
  discoveredAt: string;
  lastScannedAt: string;
  messageCountAtDiscovery: number;
  discoveryFlags: string[];
  replyState: ConversationReplyState;
  status: "discovered";
  recipientReplyRecords: RecipientReplyRecord[];
  lastReplyCheckAt: string | null;
  replyCheckStatus: "pending" | "running" | "completed" | "failed";
  replyCheckErrorCode?: string;
  classificationVersion: number;
}

export interface EmailReplyCheckState {
  schemaVersion: 1;
  accountEmail: string;
  status: "idle" | "running" | "paused" | "completed" | "cancelled";
  startedAt: string | null;
  updatedAt: string;
  pendingThreadIds: string[];
  threadsChecked: number;
  repliesDetected: number;
  partiallyReplied: number;
  failedChecks: number;
}

export type DiscoveryWarningCode =
  | "thread_unavailable"
  | "invalid_thread_metadata"
  | "missing_sender"
  | "recipient_parse_failed"
  | "missing_timestamp"
  | "invalid_timestamp"
  | "self_only_recipients"
  | "sent_message_without_external_recipient";

export type DiscoveryWarningCounts = Partial<Record<DiscoveryWarningCode, number>>;

export type ScanStatus = "idle" | "running" | "paused" | "completed" | "cancelled" | "failed";

export interface EmailDiscoveryScanState {
  schemaVersion: 1;
  accountEmail: string;
  scanWindowDays: ScanWindowDays;
  status: ScanStatus;
  startedAt: string | null;
  updatedAt: string;
  completedAt?: string;
  cutoffAt: string;
  nextPageToken?: string;
  resultSizeEstimate?: number;
  threadsExamined: number;
  conversationsDiscovered: number;
  pagesProcessed: number;
  warningCounts: DiscoveryWarningCounts;
  errorCode?: string;
}

export interface NormalizedThread {
  conversation?: DiscoveredConversation;
  warnings: DiscoveryWarningCode[];
}
