function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function encodeHeader(value: string, label: string): string {
  if (/[\r\n]/.test(value)) throw new Error("draft_header_invalid");
  if (/^[\x20-\x7e]*$/.test(value) && value.length <= 72) return value;
  const chunks: string[] = [];
  let chunk = "";
  for (const point of value) {
    if (new TextEncoder().encode(chunk + point).length > 42 && chunk) { chunks.push(chunk); chunk = ""; }
    chunk += point;
  }
  if (chunk) chunks.push(chunk);
  const words = chunks.map((part) => `=?UTF-8?B?${base64(new TextEncoder().encode(part))}?=`);
  const header = words.join("\r\n ");
  if (header.length > 8192) throw new Error(`${label}_too_long`);
  return header;
}

function validateEmail(email: string): string {
  const value = email.trim();
  if (/[\r\n]/.test(value) || value.length > 254 || !/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,}$/i.test(value)) {
    throw new Error("draft_recipient_invalid");
  }
  return value;
}

function formatRecipient(email: string, displayName?: string): string {
  const address = validateEmail(email);
  if (!displayName) return address;
  if (/[\r\n\0]/.test(displayName) || displayName.length > 200) throw new Error("draft_recipient_invalid");
  if (/^[\x20-\x7e]*$/.test(displayName)) return `"${displayName.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}" <${address}>`;
  return `${encodeHeader(displayName, "draft_recipient_invalid")} <${address}>`;
}

function normalizeMessageId(value: string): string {
  const match = value.trim().match(/^<?([^<>\s]+@[^<>\s]+)>?$/);
  if (!match || /[\r\n]/.test(value)) throw new Error("draft_threading_metadata_missing");
  return `<${match[1]}>`;
}

function messageIds(value: string): string[] {
  return [...value.matchAll(/<([^<>\s]+@[^<>\s]+)>/g)].map((match) => `<${match[1]}>`);
}

function foldReferences(value: string): string {
  const lines: string[] = [];
  let line = "";
  for (const id of value.split(" ")) {
    if (id.length > 900) throw new Error("draft_threading_metadata_missing");
    if (line && line.length + id.length + 1 > 76) { lines.push(line); line = id; }
    else line += `${line ? " " : ""}${id}`;
  }
  if (line) lines.push(line);
  return lines.join("\r\n ");
}

function foldBody(body: string): string {
  const normalized = body.replace(/\r\n|\r|\n/g, "\n");
  return base64(new TextEncoder().encode(normalized)).match(/.{1,76}/g)?.join("\r\n") ?? "";
}

export interface MimeReplyDraftInput {
  to: string;
  subject: string;
  body: string;
  toDisplayName?: string;
  parentMessageId: string;
  parentReferences?: string;
  parentInReplyTo?: string;
}

export function buildReplyMimeMessage(input: MimeReplyDraftInput): string {
  if (!input.body.trim()) throw new Error("draft_body_empty");
  if (input.body.length > 8000) throw new Error("draft_body_too_long");
  if (!input.subject.trim() || input.subject.length > 2000) throw new Error("draft_subject_invalid");
  const to = formatRecipient(input.to, input.toDisplayName);
  const parentId = normalizeMessageId(input.parentMessageId);
  const existingReferences = messageIds(input.parentReferences ?? "");
  const chain = [...(existingReferences.length ? existingReferences : messageIds(input.parentInReplyTo ?? "")), parentId];
  const references = [...new Set(chain)].join(" ");
  const subject = encodeHeader(input.subject, "draft_subject");
  const headers = [
    `To: ${to}`,
    `Subject: ${subject}`,
    `In-Reply-To: ${parentId}`,
    `References: ${foldReferences(references)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ];
  const mime = `${headers.join("\r\n")}\r\n\r\n${foldBody(input.body)}\r\n`;
  return base64(new TextEncoder().encode(mime)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
