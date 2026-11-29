import type { GmailThreadMetadata, GmailThreadMessageMetadata } from "../client.ts";
import type { DiscoveredConversation, DiscoveryWarningCode, NormalizedThread, RecipientType } from "../../../types/discovery.ts";

const MAX_SUBJECT_LENGTH = 500;
const MAX_REFERENCE_LENGTH = 2000;
const EMAIL = /^(?:[a-z0-9.!#$%&'*+/=?^_`{|}~-]+|"[^"\r\n]+")@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/i;

type Headers = NonNullable<NonNullable<GmailThreadMessageMetadata["payload"]>["headers"]>;

function valuesFor(headers: Headers | undefined, name: string): string[] {
  return (headers ?? []).flatMap((header) => header?.name?.toLowerCase() === name.toLowerCase() && typeof header.value === "string" ? [header.value.trim()] : []);
}

function splitAddressHeader(value: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  let angleDepth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (escaped) { escaped = false; continue; }
    if (char === "\\" && quoted) { escaped = true; continue; }
    if (char === '"') { quoted = !quoted; continue; }
    if (!quoted && char === "<") angleDepth++;
    if (!quoted && char === ">" && angleDepth > 0) angleDepth--;
    if (!quoted && angleDepth === 0 && (char === "," || char === ";")) {
      const token = value.slice(start, i).trim();
      if (token) tokens.push(token);
      start = i + 1;
    }
  }
  const tail = value.slice(start).trim();
  if (tail) tokens.push(tail);
  return tokens;
}

function parseMailbox(token: string): string | undefined {
  let candidate = token.trim();
  const left = candidate.lastIndexOf("<");
  const right = candidate.indexOf(">", left + 1);
  if (left >= 0 || right >= 0) {
    if (left < 0 || right < left) return undefined;
    candidate = candidate.slice(left + 1, right).trim();
  } else if (candidate.includes(":")) {
    const colon = candidate.indexOf(":");
    if (!candidate.slice(0, colon).includes("@")) candidate = candidate.slice(colon + 1).trim();
  }
  candidate = candidate.replace(/^<|>$/g, "").trim().toLowerCase();
  return EMAIL.test(candidate) ? candidate : undefined;
}

function parseRecipientHeaders(headers: Headers | undefined): { recipients: DiscoveredConversation["recipients"]; malformed: boolean } {
  const recipients: DiscoveredConversation["recipients"] = [];
  const seen = new Set<string>();
  let malformed = false;
  const fields: Array<[string, RecipientType]> = [["to", "to"], ["cc", "cc"], ["bcc", "bcc"]];
  for (const [headerName, type] of fields) {
    for (const value of valuesFor(headers, headerName)) {
      for (const token of splitAddressHeader(value)) {
        const email = parseMailbox(token);
        if (!email) { malformed = true; continue; }
        if (seen.has(email)) continue;
        seen.add(email);
        recipients.push({ email, type });
      }
    }
  }
  return { recipients, malformed };
}

function timestampFor(message: GmailThreadMessageMetadata, headers: Headers | undefined): { time?: number; usedDateHeader: boolean; dateHeaderPresent: boolean } {
  const rawInternal = message.internalDate;
  if (typeof rawInternal === "string" && rawInternal.trim()) {
    const time = Number(rawInternal);
    if (Number.isFinite(time) && time > 0) return { time, usedDateHeader: false, dateHeaderPresent: valuesFor(headers, "date").length > 0 };
  }
  const dateHeader = valuesFor(headers, "date")[0];
  if (!dateHeader) return { usedDateHeader: false, dateHeaderPresent: false };
  const time = Date.parse(dateHeader);
  return Number.isFinite(time) ? { time, usedDateHeader: true, dateHeaderPresent: true } : { usedDateHeader: true, dateHeaderPresent: true };
}

function headerFlags(headers: Headers | undefined, senderEmail: string): string[] {
  const flags: string[] = [];
  const autoSubmitted = valuesFor(headers, "auto-submitted").join(" ").toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") flags.push("auto_submitted");
  for (const precedence of valuesFor(headers, "precedence")) {
    const safe = precedence.toLowerCase().match(/[a-z0-9_-]+/)?.[0];
    if (safe && ["bulk", "list", "junk"].includes(safe)) flags.push(`precedence_${safe}`);
  }
  if (valuesFor(headers, "list-id").some(Boolean)) flags.push("mailing_list");
  const localPart = senderEmail.split("@")[0];
  if (/^(?:no[-_.]?reply|noreply|do[-_.]?not[-_.]?reply)$/i.test(localPart)) flags.push("no_reply_sender");
  return flags;
}

function safeHeaderValue(value: string | undefined, maxLength = MAX_REFERENCE_LENGTH): string | undefined {
  const clean = value?.replace(/[\r\n\0]/g, " ").trim();
  return clean ? clean.slice(0, maxLength) : undefined;
}

export function normalizeThreadMetadata(input: {
  requestedThreadId: string;
  thread: GmailThreadMetadata;
  accountEmail: string;
  cutoffAt: string;
  scanStartedAt: string;
  discoveredAt: string;
  lastScannedAt: string;
}): NormalizedThread {
  const warnings = new Set<DiscoveryWarningCode>();
  if (input.thread.id && input.thread.id !== input.requestedThreadId) {
    return { warnings: ["invalid_thread_metadata"] };
  }
  const messages = input.thread.messages;
  if (!Array.isArray(messages)) return { warnings: ["invalid_thread_metadata"] };

  const accountEmail = input.accountEmail.trim().toLowerCase();
  const cutoff = Date.parse(input.cutoffAt);
  const scanStarted = Date.parse(input.scanStartedAt);
  const candidates: Array<{
    messageId: string;
    senderEmail: string;
    subject: string;
    recipients: DiscoveredConversation["recipients"];
    sentAt: string;
    messageIdHeader?: string;
    inReplyTo?: string;
    references?: string;
    flags: string[];
  }> = [];

  let sentMessageCount = 0;
  for (const message of messages) {
    if (!message || !Array.isArray(message.labelIds)) { warnings.add("invalid_thread_metadata"); continue; }
    if (!message.labelIds.includes("SENT")) continue;
    sentMessageCount++;
    if (typeof message.id !== "string" || !message.id) { warnings.add("invalid_thread_metadata"); continue; }
    const headers = message.payload?.headers;
    const fromHeader = valuesFor(headers, "from")[0];
    const senderEmail = fromHeader ? parseMailbox(fromHeader) : undefined;
    if (!senderEmail) warnings.add("missing_sender");

    const parsedRecipients = parseRecipientHeaders(headers);
    if (parsedRecipients.malformed) warnings.add("recipient_parse_failed");
    const recipients = parsedRecipients.recipients.filter(({ email }) => email !== accountEmail);
    if (recipients.length === 0) {
      if (parsedRecipients.recipients.some(({ email }) => email === accountEmail)) warnings.add("self_only_recipients");
      else if (!parsedRecipients.malformed) warnings.add("sent_message_without_external_recipient");
      continue;
    }

    const timestamp = timestampFor(message, headers);
    if (!timestamp.time) warnings.add(timestamp.dateHeaderPresent ? "invalid_timestamp" : "missing_timestamp");
    if (!timestamp.time || !Number.isFinite(cutoff) || !Number.isFinite(scanStarted) || timestamp.time < cutoff || timestamp.time > scanStarted) continue;

    const subjectHeader = valuesFor(headers, "subject").find(Boolean);
    const flags = headerFlags(headers, senderEmail ?? "");
    if (recipients.some(({ email }) => /^(?:no[-_.]?reply|noreply|do[-_.]?not[-_.]?reply)$/i.test(email.split("@")[0]))) flags.push("no_reply_recipient");
    if (!subjectHeader) flags.push("missing_subject");
    if (!timestamp.dateHeaderPresent) flags.push("date_header_missing");
    else if (timestamp.usedDateHeader) flags.push("date_header_fallback");
    if (parsedRecipients.malformed) flags.push("recipient_parse_failed");
    if (!senderEmail) flags.push("sender_parse_failed");
    candidates.push({
      messageId: message.id,
      senderEmail: senderEmail ?? "",
      subject: safeHeaderValue(subjectHeader, MAX_SUBJECT_LENGTH) ?? "(No subject)",
      recipients,
      sentAt: new Date(timestamp.time).toISOString(),
      messageIdHeader: safeHeaderValue(valuesFor(headers, "message-id")[0]),
      inReplyTo: safeHeaderValue(valuesFor(headers, "in-reply-to")[0]),
      references: safeHeaderValue(valuesFor(headers, "references")[0]),
      flags,
    });
  }

  if (sentMessageCount === 0) warnings.add("invalid_thread_metadata");
  if (!candidates.length) return { warnings: [...warnings] };
  candidates.sort((left, right) => Date.parse(left.sentAt) - Date.parse(right.sentAt));
  const first = candidates[0];
  const latest = candidates[candidates.length - 1];
  const flags = [...new Set(candidates.flatMap(({ flags: messageFlags }) => messageFlags))].sort();
  const outboundRecipients = new Map<string, { email: string; type: RecipientType; sentAt: string; messageId: string }>();
  for (const candidate of candidates) {
    for (const recipient of candidate.recipients) {
      outboundRecipients.set(recipient.email, { ...recipient, sentAt: candidate.sentAt, messageId: candidate.messageId });
    }
  }
  const allRecipients = [...outboundRecipients.values()];
  const checkedAt: null = null;
  const conversation: DiscoveredConversation = {
    schemaVersion: 2,
    threadId: input.requestedThreadId,
    accountEmail,
    senderEmail: latest.senderEmail,
    subject: latest.subject || first.subject,
    recipients: allRecipients.map(({ email, type }) => ({ email, type })),
    firstSentAt: first.sentAt,
    latestSentAt: latest.sentAt,
    latestSentMessageId: latest.messageId,
    outboundMessages: candidates.map(({ messageId, messageIdHeader, inReplyTo, references, sentAt }) => ({
      gmailMessageId: messageId,
      ...(messageIdHeader ? { messageIdHeader } : {}),
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references ? { references } : {}),
      sentAt,
    })),
    discoveredAt: input.discoveredAt,
    lastScannedAt: input.lastScannedAt,
    messageCountAtDiscovery: messages.length,
    discoveryFlags: flags,
    replyState: "unknown",
    status: "discovered",
    recipientReplyRecords: allRecipients.map(({ email, type, sentAt, messageId }) => ({
      email, type, status: "unknown", latestOutboundAt: sentAt, latestInboundAt: null,
      latestOutboundMessageId: messageId, latestInboundMessageId: null, lastCheckedAt: checkedAt, evidenceFlags: [],
    })),
    lastReplyCheckAt: null,
    replyCheckStatus: "pending",
    classificationVersion: 1,
  };
  return { conversation, warnings: [...warnings] };
}

export function normalizeEmailAddress(value: string): string {
  return value.trim().toLowerCase();
}
