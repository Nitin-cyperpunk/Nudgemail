import type { UserPreferences } from "./settings.ts";

export type ScanWindowDays = UserPreferences["initialScanDays"];
export type RecipientType = "to" | "cc" | "bcc";

export interface ConversationRecipient {
  email: string;
  type: RecipientType;
}

export interface OutboundMessageReference {
  gmailMessageId: string;
  messageIdHeader?: string;
  inReplyTo?: string;
  references?: string;
  sentAt: string;
}

export interface DiscoveredConversation {
  schemaVersion: 1;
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
  replyState: "unknown";
  status: "discovered";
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
