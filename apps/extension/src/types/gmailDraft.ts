export type GmailDraftStatus = "creating" | "created" | "failed" | "unknown";

export interface GmailDraftRecord {
  accountEmail: string;
  threadId: string;
  recipientEmail: string;
  gmailDraftId: string | null;
  gmailMessageId: string | null;
  status: GmailDraftStatus;
  createdAt: string | null;
  updatedAt: string;
  operationKey: string;
}
