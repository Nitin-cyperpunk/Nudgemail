import type { GmailMetadataHeader, GmailThreadMessageMetadata, GmailThreadMetadata } from "../client.ts";
import { normalizeEmailAddress } from "../discovery/normalizer.ts";
import type { ConversationReplyState, ConversationRecipient, DiscoveredConversation, RecipientReplyRecord, RecipientReplyStatus, RecipientType } from "../../../types/discovery.ts";

function headerValues(headers: GmailMetadataHeader[] | undefined, name: string): string[] {
  return (headers ?? []).flatMap((header) => header?.name?.toLowerCase() === name.toLowerCase() && typeof header.value === "string" ? [header.value.trim()] : []);
}

function splitAddresses(value: string): string[] {
  const parts: string[] = [];
  let start = 0, angle = 0, quoted = false, escaped = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (escaped) { escaped = false; continue; }
    if (ch === "\\" && quoted) { escaped = true; continue; }
    if (ch === '"') { quoted = !quoted; continue; }
    if (!quoted && ch === "<") angle++;
    else if (!quoted && ch === ">" && angle) angle--;
    else if (!quoted && angle === 0 && (ch === "," || ch === ";")) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  parts.push(value.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

function mailbox(token: string): string | undefined {
  const left = token.lastIndexOf("<"), right = token.indexOf(">", left + 1);
  const candidate = normalizeEmailAddress(left >= 0 && right > left ? token.slice(left + 1, right) : token);
  return /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(candidate) ? candidate : undefined;
}

function parseAddressValues(headers: GmailMetadataHeader[] | undefined, names: Array<[string, RecipientType]>): { recipients: ConversationRecipient[]; malformed: boolean } {
  const out: ConversationRecipient[] = [];
  const seen = new Set<string>();
  let malformed = false;
  for (const [name, type] of names) for (const value of headerValues(headers, name)) for (const token of splitAddresses(value)) {
    const email = mailbox(token);
    if (!email) { malformed = true; continue; }
    if (!seen.has(email)) { seen.add(email); out.push({ email, type }); }
  }
  return { recipients: out, malformed };
}

function internalTime(message: GmailThreadMessageMetadata): number | undefined {
  if (typeof message.internalDate !== "string" || !/^\d+$/.test(message.internalDate)) return undefined;
  const time = Number(message.internalDate);
  return Number.isSafeInteger(time) && time > 0 ? time : undefined;
}

function hasAutomatedSignal(headers: GmailMetadataHeader[] | undefined, sender: string): boolean {
  const auto = headerValues(headers, "Auto-Submitted").join(" ").toLowerCase();
  const precedence = headerValues(headers, "Precedence").join(" ").toLowerCase();
  const returnPath = headerValues(headers, "Return-Path").join(" ").trim();
  const subject = headerValues(headers, "Subject").join(" ").toLowerCase();
  const local = sender.split("@")[0];
  return Boolean((auto && auto !== "no") || /\b(bulk|list|junk)\b/.test(precedence)
    || headerValues(headers, "List-Id").some(Boolean) || returnPath === "<>"
    || /\b(out of office|automatic reply|auto-reply|automatic response|vacation reply)\b/.test(subject)
    || /^(?:mailer-daemon|postmaster|no[-_.]?reply|noreply|do[-_.]?not[-_.]?reply)$/i.test(local));
}

function bounceSignal(headers: GmailMetadataHeader[] | undefined, sender: string): boolean {
  const contentType = headerValues(headers, "Content-Type").join(" ").toLowerCase();
  const subject = headerValues(headers, "Subject").join(" ").toLowerCase();
  const returnPath = headerValues(headers, "Return-Path").join(" ").trim();
  const daemon = /^(?:mailer-daemon|postmaster)(?:[+._-].*)?$/.test(sender.split("@")[0]);
  const dsn = /multipart\/report/.test(contentType) && /report-type\s*=\s*delivery-status/.test(contentType);
  const failureSubject = /\b(delivery status notification|delivery failure|undeliverable|address not found|mail delivery failed)\b/.test(subject);
  return dsn || ((daemon || returnPath === "<>") && failureSubject);
}

function referenceValues(headers: GmailMetadataHeader[] | undefined): string[] {
  return [...headerValues(headers, "In-Reply-To"), ...headerValues(headers, "References")]
    .flatMap((value) => value.match(/<[^<>\s]+>/g) ?? []);
}

interface TimelineMessage {
  id: string;
  time?: number;
  outbound: boolean;
  sender?: string;
  recipients: ConversationRecipient[];
  malformedRecipients: boolean;
  headers: GmailMetadataHeader[];
}

function compareTimeline(left: TimelineMessage, right: TimelineMessage): number {
  return (left.time ?? Number.NEGATIVE_INFINITY) - (right.time ?? Number.NEGATIVE_INFINITY) || left.id.localeCompare(right.id);
}

function overallState(states: RecipientReplyStatus[]): ConversationReplyState {
  if (!states.length || states.includes("unknown")) return "unknown";
  if (states.every((state) => state === "replied")) return "replied";
  if (states.every((state) => state === "awaiting_reply")) return "awaiting_reply";
  if (states.every((state) => state === "auto_reply")) return "auto_reply";
  if (states.every((state) => state === "bounced")) return "bounced";
  if (states.includes("replied")) return "partially_replied";
  return "unknown";
}

export interface ReplyClassification {
  replyState: ConversationReplyState;
  recipients: ConversationRecipient[];
  recipientReplyRecords: RecipientReplyRecord[];
  lastReplyCheckAt: string;
  classificationVersion: 1;
  firstSentAt: string;
  latestSentAt: string;
  latestSentMessageId: string;
  outboundMessages: DiscoveredConversation["outboundMessages"];
}

function safeReference(value: string | undefined): string | undefined {
  const clean = value?.replace(/[\r\n\0]/g, " ").trim();
  return clean ? clean.slice(0, 2000) : undefined;
}

export function classifyThreadReplies(input: {
  thread: GmailThreadMetadata;
  conversation: DiscoveredConversation;
  checkedAt?: string;
}): ReplyClassification {
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const self = normalizeEmailAddress(input.conversation.accountEmail);
  if (!Array.isArray(input.thread.messages) || input.thread.messages.length === 0 || (input.thread.id && input.thread.id !== input.conversation.threadId)) {
    return unknownResult(input.conversation, checkedAt, "metadata_incomplete");
  }
  const timeline: TimelineMessage[] = [];
  let ambiguousInbound = false;
  let malformedOutbound = false;
  for (const message of input.thread.messages) {
    if (!message || typeof message.id !== "string" || !message.id || !Array.isArray(message.labelIds)) {
      ambiguousInbound = true;
      malformedOutbound = true;
      continue;
    }
    const headers = message.payload?.headers ?? [];
    const sender = mailbox(headerValues(headers, "From")[0] ?? "");
    const outbound = message.labelIds.includes("SENT");
    if (!sender && !outbound) ambiguousInbound = true;
    const parsed = parseAddressValues(headers, [["To", "to"], ["Cc", "cc"], ["Bcc", "bcc"]]);
    if (outbound && (parsed.malformed || parsed.recipients.length === 0)) malformedOutbound = true;
    timeline.push({ id: message.id, time: internalTime(message), outbound, sender, recipients: parsed.recipients, malformedRecipients: parsed.malformed, headers });
  }
  timeline.sort(compareTimeline);
  if (!timeline.some((message) => message.outbound)) return unknownResult(input.conversation, checkedAt, "outbound_message_unverified");

  const recipientLatestSent = new Map<string, { recipient: ConversationRecipient; message: TimelineMessage; verified: boolean }>();
  for (const message of timeline.filter((item) => item.outbound)) {
    for (const recipient of message.recipients) {
      if (recipient.email === self) continue;
      const previous = recipientLatestSent.get(recipient.email);
      if (!previous || compareTimeline(previous.message, message) < 0) recipientLatestSent.set(recipient.email, { recipient, message, verified: true });
    }
  }
  for (const recipient of input.conversation.recipients) {
    if (recipient.email !== self && !recipientLatestSent.has(recipient.email)) {
      recipientLatestSent.set(recipient.email, { recipient, message: { id: input.conversation.latestSentMessageId, time: Date.parse(input.conversation.latestSentAt), outbound: true, recipients: [], malformedRecipients: false, sender: self, headers: [] }, verified: false });
    }
  }

  const recipients = [...recipientLatestSent.values()].map(({ recipient }) => recipient);
  const inbound = timeline.filter((message) => !message.outbound && message.sender && message.sender !== self);
  const bounces: Array<{ message: TimelineMessage; targets: Set<string>; ambiguousTargets: Set<string> }> = [];
  for (const message of inbound) {
    if (!message.sender || !bounceSignal(message.headers, message.sender)) continue;
    const refs = new Set(referenceValues(message.headers));
    const matchedOutbound = timeline.filter((candidate) => {
      if (!candidate.outbound) return false;
      const messageIdHeader = safeReference(headerValues(candidate.headers, "Message-ID")[0]);
      return (messageIdHeader !== undefined && refs.has(messageIdHeader))
        || input.conversation.outboundMessages.some((out) => out.gmailMessageId === candidate.id && out.messageIdHeader && refs.has(out.messageIdHeader));
    });
    const targets = new Set<string>();
    const ambiguousTargets = new Set<string>();
    for (const candidate of matchedOutbound) {
      const candidateRecipients = candidate.recipients.filter((recipient) => recipient.email !== self);
      if (candidateRecipients.length === 1) targets.add(candidateRecipients[0].email);
      else if (candidateRecipients.length > 1) candidateRecipients.forEach(({ email }) => ambiguousTargets.add(email));
    }
    const headerRecipients = parseAddressValues(message.headers, [["To", "to"], ["Cc", "cc"], ["Bcc", "bcc"]]).recipients;
    for (const recipient of headerRecipients) if (recipient.email !== self && recipientLatestSent.has(recipient.email)) targets.add(recipient.email);
    if (!targets.size && !ambiguousTargets.size && message.time !== undefined) {
      for (const [email, latestSent] of recipientLatestSent) if (latestSent.message.time !== undefined && message.time > latestSent.message.time) ambiguousTargets.add(email);
    }
    if (targets.size || ambiguousTargets.size) bounces.push({ message, targets, ambiguousTargets });
  }

  const recipientReplyRecords: RecipientReplyRecord[] = recipients.map((recipient) => {
    const latestOutbound = recipientLatestSent.get(recipient.email)!;
    const latest = latestOutbound.message;
    const base = input.conversation.recipientReplyRecords?.find((entry) => entry.email === recipient.email);
    const flags = new Set<string>();
    if (!latest.time || !Number.isFinite(latest.time)) flags.add("outbound_timestamp_missing");
    if (!latestOutbound.verified) flags.add("outbound_recipient_unverified");
    if (malformedOutbound) flags.add("outbound_metadata_incomplete");
    if (ambiguousInbound) flags.add("inbound_metadata_incomplete");
    const hits = inbound.filter((message) => message.sender === recipient.email);
    const missingTimestamp = hits.some((message) => !message.time);
    const qualifying = hits.filter((message) => latestOutbound.verified && message.time !== undefined && latest.time !== undefined && message.time > latest.time).sort(compareTimeline);
    const latestHistoricalInbound = hits.filter((message) => message.time !== undefined).sort(compareTimeline).at(-1);
    const relevantBounces = bounces.filter(({ targets, ambiguousTargets }) => targets.has(recipient.email) || ambiguousTargets.has(recipient.email))
      .filter(({ message }) => latestOutbound.verified && message.time !== undefined && latest.time !== undefined && message.time > latest.time).sort((a, b) => compareTimeline(a.message, b.message));
    if (missingTimestamp) flags.add("inbound_timestamp_missing");
    let status: RecipientReplyStatus = "awaiting_reply";
    let inboundMessage: TimelineMessage | undefined;
    let latestInboundAt: string | null = null;
    let latestInboundMessageId: string | null = null;
    const latestReply = qualifying.at(-1);
    const latestBounce = relevantBounces.at(-1);
    const bounceIsAmbiguous = latestBounce?.ambiguousTargets.has(recipient.email) && !latestBounce.targets.has(recipient.email);
    if (latestReply && (!latestBounce || compareTimeline(latestReply, latestBounce.message) >= 0)) {
      inboundMessage = latestReply;
      latestInboundAt = new Date(latestReply.time!).toISOString();
      latestInboundMessageId = latestReply.id;
      if (hasAutomatedSignal(latestReply.headers, latestReply.sender!)) {
        status = "auto_reply";
        flags.add(headerValues(latestReply.headers, "List-Id").length ? "mailing_list_response" : "automated_response");
      } else {
        status = "replied";
        flags.add("matched_external_sender_after_outbound");
      }
    } else if (latestBounce && !bounceIsAmbiguous) {
      status = "bounced";
      inboundMessage = latestBounce.message;
      latestInboundAt = new Date(latestBounce.message.time!).toISOString();
      latestInboundMessageId = latestBounce.message.id;
      flags.add("delivery_failure_metadata");
    } else if (bounceIsAmbiguous) {
      status = "unknown";
      flags.add("bounce_recipient_ambiguous");
    }
    if (ambiguousInbound || malformedOutbound || missingTimestamp || !latest.time || !latestOutbound.verified) status = "unknown";
    return {
      email: recipient.email, type: recipient.type, status,
      latestOutboundAt: latest.time && Number.isFinite(latest.time) ? new Date(latest.time).toISOString() : base?.latestOutboundAt ?? null,
      latestInboundAt: inboundMessage ? latestInboundAt : latestHistoricalInbound?.time ? new Date(latestHistoricalInbound.time).toISOString() : base?.latestInboundAt ?? null,
      latestOutboundMessageId: latest.id || base?.latestOutboundMessageId || null,
      latestInboundMessageId: inboundMessage ? latestInboundMessageId : latestHistoricalInbound?.id ?? base?.latestInboundMessageId ?? null,
      lastCheckedAt: checkedAt,
      evidenceFlags: [...flags].sort(),
    };
  });
  const outboundTimeline = timeline.filter((message) => message.outbound).sort(compareTimeline);
  const outboundMessages = new Map(input.conversation.outboundMessages.map((message) => [message.gmailMessageId, message]));
  for (const message of outboundTimeline) {
    if (!message.time) continue;
    const messageIdHeader = safeReference(headerValues(message.headers, "Message-ID")[0]);
    const inReplyTo = safeReference(headerValues(message.headers, "In-Reply-To")[0]);
    const references = safeReference(headerValues(message.headers, "References")[0]);
    outboundMessages.set(message.id, {
      gmailMessageId: message.id,
      ...(messageIdHeader ? { messageIdHeader } : {}),
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references ? { references } : {}),
      sentAt: new Date(message.time).toISOString(),
    });
  }
  const timedOutbound = outboundTimeline.filter((message) => message.time !== undefined);
  const latestOutbound = timedOutbound.at(-1);
  const firstOutbound = timedOutbound[0];
  const latestSentAt = latestOutbound?.time ? new Date(latestOutbound.time).toISOString() : input.conversation.latestSentAt;
  const firstSentAt = firstOutbound?.time ? new Date(firstOutbound.time).toISOString() : input.conversation.firstSentAt;
  return {
    replyState: overallState(recipientReplyRecords.map(({ status }) => status)), recipients, recipientReplyRecords,
    lastReplyCheckAt: checkedAt, classificationVersion: 1, firstSentAt, latestSentAt,
    latestSentMessageId: latestOutbound?.id ?? input.conversation.latestSentMessageId,
    outboundMessages: [...outboundMessages.values()].sort((a, b) => a.sentAt.localeCompare(b.sentAt)),
  };
}

function unknownResult(conversation: DiscoveredConversation, checkedAt: string, flag: string): ReplyClassification {
  const previous = new Map(conversation.recipientReplyRecords.map((recipient) => [recipient.email, recipient]));
  return {
    replyState: "unknown",
    recipients: conversation.recipients,
    recipientReplyRecords: conversation.recipients.map((recipient) => {
      const old = previous.get(recipient.email);
      return {
        ...recipient, status: "unknown", latestOutboundAt: old?.latestOutboundAt ?? null, latestInboundAt: old?.latestInboundAt ?? null,
        latestOutboundMessageId: old?.latestOutboundMessageId ?? null, latestInboundMessageId: old?.latestInboundMessageId ?? null,
        lastCheckedAt: checkedAt, evidenceFlags: [...new Set([...(old?.evidenceFlags ?? []), flag])],
      };
    }),
    lastReplyCheckAt: checkedAt,
    classificationVersion: 1,
    firstSentAt: conversation.firstSentAt,
    latestSentAt: conversation.latestSentAt,
    latestSentMessageId: conversation.latestSentMessageId,
    outboundMessages: conversation.outboundMessages,
  };
}
