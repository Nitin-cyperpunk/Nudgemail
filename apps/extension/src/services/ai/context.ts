import { AI_MAX_CONTEXT_CHARS, AI_MAX_MESSAGE_CHARS, type GeminiContextMessage, type PreparedGeminiContext } from "../../types/ai.ts";
import { normalizeEmailAddress } from "../gmail/discovery/normalizer.ts";
import type { GmailFullMessage, GmailFullThread, GmailMimePart } from "../gmail/client.ts";

function header(message: GmailFullMessage, name: string): string | undefined {
  return message.payload?.headers?.find((item) => item.name?.toLowerCase() === name.toLowerCase())?.value;
}
function addressList(raw: string): string[] {
  const found = raw.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?)+/gi) ?? [];
  return [...new Set(found.map(normalizeEmailAddress).filter(Boolean))];
}
function decodeBase64Url(value: string): string {
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "="));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch { return ""; }
}
function decodeEntities(value: string): string {
  const common: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity[0] === "#") { const number = entity[1]?.toLowerCase() === "x" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10); return Number.isFinite(number) ? String.fromCodePoint(Math.min(0x10ffff, number)) : ""; }
    return common[entity.toLowerCase()] ?? whole;
  });
}
function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|iframe|object|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ").replace(/<(br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n").replace(/<[^>]*>/g, " "));
}
function cleanQuotedHistory(text: string): { text: string; removed: boolean } {
  const lines = text.replace(/\r/g, "").split("\n");
  const marker = lines.findIndex((line) => /^\s*(On .{3,200}wrote:|[- ]*Original Message[- ]*|_{5,})\s*$/i.test(line));
  const body = marker >= 0 ? lines.slice(0, marker) : lines;
  let quote = false;
  const kept = body.filter((line) => {
    if (/^\s*>/.test(line)) { quote = true; return false; }
    if (quote && !line.trim()) return false;
    quote = false; return true;
  }).join("\n").trim();
  return { text: kept, removed: marker >= 0 || lines.some((line) => /^\s*>/.test(line)) };
}
function collectText(part: GmailMimePart, chunks: Array<{ mime: string; text: string }>): void {
  if (part.filename || /attachment/i.test(part.headers?.find((item) => item.name?.toLowerCase() === "content-disposition")?.value ?? "")) return;
  if (part.parts?.length) { for (const child of part.parts) collectText(child, chunks); return; }
  const mime = part.mimeType?.toLowerCase() ?? "";
  if ((mime === "text/plain" || mime === "text/html") && part.body?.data) chunks.push({ mime, text: mime === "text/html" ? htmlToText(decodeBase64Url(part.body.data)) : decodeBase64Url(part.body.data) });
}
function bodyText(message: GmailFullMessage): { text: string; quoteRemoved: boolean } {
  const chunks: Array<{ mime: string; text: string }> = [];
  if (message.payload) collectText(message.payload, chunks);
  const text = chunks.find((part) => part.mime === "text/plain")?.text ?? chunks.find((part) => part.mime === "text/html")?.text ?? "";
  const cleaned = cleanQuotedHistory(text);
  return { text: cleaned.text.replace(/[\t ]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim(), quoteRemoved: cleaned.removed };
}

export function prepareGeminiContext(input: { thread: GmailFullThread; recipientEmail: string; accountEmail: string }): Omit<PreparedGeminiContext, "snapshotHash"> {
  const recipient = normalizeEmailAddress(input.recipientEmail);
  const account = normalizeEmailAddress(input.accountEmail);
  const selected: GeminiContextMessage[] = [];
  const excluded: PreparedGeminiContext["excludedMessages"] = [];
  const warnings: string[] = [];
  let truncated = false;
  const messages = [...(input.thread.messages ?? [])].sort((a, b) => Number(a.internalDate ?? 0) - Number(b.internalDate ?? 0));
  let used = 0;
  for (const message of messages) {
    const senderRaw = header(message, "From");
    const sender = senderRaw ? addressList(senderRaw)[0] : undefined;
    const isSent = message.labelIds?.includes("SENT") === true;
    const recipients = ["To", "Cc", "Bcc"].flatMap((name) => addressList(header(message, name) ?? ""));
    const direction = isSent ? "sent" : "received";
    const dateNumber = Number(message.internalDate);
    const date = Number.isFinite(dateNumber) && dateNumber > 0 ? new Date(dateNumber).toISOString() : "Date unavailable";
    if (isSent && (!sender || (sender !== account && !addressList(senderRaw ?? "").includes(account)))) {
      excluded.push({ sender: sender ?? "Sender unavailable", date, reason: "Sent sender identity was ambiguous." }); warnings.push("One sent message had an ambiguous sender and was excluded."); continue;
    }
    const relevant = isSent ? recipients.includes(recipient) : sender === recipient;
    if (!relevant) {
      if (!sender) warnings.push("A message without a readable sender was excluded from the selected recipient context.");
      excluded.push({ sender: sender ?? "Sender unavailable", date, reason: isSent ? "Not addressed to the selected recipient." : "From a different or unverified sender." }); continue;
    }
    if (!Number.isFinite(dateNumber) || !message.id) { warnings.push("A relevant message was missing a reliable Gmail timestamp or message identifier and could not be included."); excluded.push({ sender: sender ?? "Sender unavailable", date, reason: "Missing message identity or Gmail timestamp." }); continue; }
    const body = bodyText(message);
    if (!body.text) { warnings.push("A relevant message had no readable text and was excluded."); excluded.push({ sender: sender ?? (isSent ? account : "Sender unavailable"), date, reason: "No readable plain text was available; attachments are never included." }); continue; }
    if (body.quoteRemoved) warnings.push("Quoted conversation history was removed where recognizable.");
    if (isSent && recipients.filter((email) => email !== account).length > 1) warnings.push("A selected outbound message also included other recipients, so its shared text cannot be isolated to this recipient.");
    const clipped = body.text.slice(0, AI_MAX_MESSAGE_CHARS);
    if (clipped.length < body.text.length) truncated = true;
    const remaining = AI_MAX_CONTEXT_CHARS - used;
    if (remaining <= 0) { truncated = true; excluded.push({ sender: sender ?? account, date, reason: "Excluded because the context size limit was reached." }); continue; }
    const previewText = clipped.slice(0, remaining);
    if (previewText.length < clipped.length) truncated = true;
    used += previewText.length;
    selected.push({ id: message.id, sender: sender ?? account, date, direction, previewText, includedByDefault: true });
  }
  if (!selected.some((message) => message.direction === "sent")) warnings.push("No selected outbound message to this recipient could be verified.");
  if (!selected.some((message) => message.direction === "received")) warnings.push("No inbound reply from this recipient is included; context is limited to your sent messages.");
  if (truncated) warnings.push("Some text was truncated to keep the shared context within the size limit.");
  return { threadId: input.thread.id ?? "", recipientEmail: recipient, subject: messages.map((message) => header(message, "Subject")).find(Boolean) ?? "", messages: selected, truncated, excludedMessages: excluded, warnings };
}
