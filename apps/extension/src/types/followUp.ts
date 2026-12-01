export type FollowUpStatus = "scheduled" | "due" | "snoozed" | "closed" | "resolved" | "paused";
export type FollowUpPauseReason = "auto_reply" | "unknown_reply_state" | "account_disconnected";

export interface RecipientFollowUp {
  schemaVersion: 1;
  id: string;
  accountEmail: string;
  threadId: string;
  recipientEmail: string;
  status: FollowUpStatus;
  intervalDays: number;
  latestOutboundAt: string;
  latestOutboundMessageId: string | null;
  dueAt: string | null;
  snoozedUntil: string | null;
  lastNotifiedAt: string | null;
  notificationKey: string | null;
  verificationRetryAt: string | null;
  verificationFailures: number;
  manualOverride?: boolean;
  pauseReason?: FollowUpPauseReason;
  createdAt: string;
  updatedAt: string;
}

export interface FollowUpBucket {
  schemaVersion: 1;
  accountEmail: string;
  records: RecipientFollowUp[];
}

export type SnoozeChoice = "later_today" | "tomorrow" | "in_3_days" | "next_week";
