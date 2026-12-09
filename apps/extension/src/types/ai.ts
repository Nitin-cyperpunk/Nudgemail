export const AI_MODEL_ID = "gemini-4-hydrogen";
export const AI_MAX_CONTEXT_CHARS = 18_000;
export const AI_MAX_MESSAGE_CHARS = 7_000;
export const AI_MAX_CUSTOM_INSTRUCTION_CHARS = 500;
export const AI_GENERATION_TIMEOUT_MS = 45_000;

export const GEMINI_SECRET_KEY = "nudgemail.ai.geminiKey.v1";
export const GEMINI_SESSION_SECRET_KEY = "nudgemail.ai.geminiSessionKey.v1";

export interface GeminiConfiguration {
  isConfigured: boolean;
  encrypted: false;
  savedAt: string | null;
  modelId: string;
  adultBusinessUseConfirmed: boolean;
}

export type DraftTone = "professional" | "friendly" | "warm" | "concise" | "confident" | "formal";
export type DraftPurpose = "gentle_reminder" | "application_status" | "interview_follow_up" | "request_update" | "business_conversation" | "custom";
export type DraftLength = "short" | "balanced" | "detailed";

export interface GeminiContextMessage {
  id: string;
  sender: string;
  date: string;
  direction: "sent" | "received";
  previewText: string;
  includedByDefault: boolean;
}

export interface PreparedGeminiContext {
  threadId: string;
  recipientEmail: string;
  subject: string;
  messages: GeminiContextMessage[];
  snapshotHash: string;
  latestOutboundMessageId?: string;
  truncated: boolean;
  excludedMessages: Array<{ sender: string; date: string; reason: string }>;
  warnings: string[];
}

export interface GeminiDraftOptions {
  tone: DraftTone;
  purpose: DraftPurpose;
  length: DraftLength;
  customInstruction: string;
  includedMessageIds: string[];
}

export type AIBackgroundRequest =
  | { type: "nudgemail.ai.test"; requestId: string }
  | { type: "nudgemail.ai.prepare"; requestId: string; threadId: string; recipientEmail: string }
  | ({ type: "nudgemail.ai.generate"; requestId: string; threadId: string; recipientEmail: string; snapshotHash: string } & GeminiDraftOptions)
  | { type: "nudgemail.ai.cancel"; requestId: string };

export type AIBackgroundResponse<T = unknown> = { ok: true; value: T } | { ok: false; error: string };

export type GmailDraftBackgroundRequest =
  | { type: "nudgemail.gmailDraft.authorize"; requestId: string; accountEmail: string; threadId?: string; recipientEmail?: string; expectedOutboundMessageId?: string }
  | { type: "nudgemail.gmailDraft.create"; requestId: string; accountEmail: string; threadId: string; recipientEmail: string; expectedOutboundMessageId: string; body: string }
  | { type: "nudgemail.gmailDraft.open"; requestId: string };

export type GmailDraftBackgroundResponse<T = unknown> = { ok: true; value: T } | { ok: false; error: string };
