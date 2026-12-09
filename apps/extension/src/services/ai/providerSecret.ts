import { GEMINI_SECRET_KEY, GEMINI_SESSION_SECRET_KEY } from "../../types/ai.ts";

type SecretArea = { get(keys: string[]): Promise<Record<string, unknown>> };

// This module is imported only by the background provider, never by popup UI.
export async function getGeminiKeyForProvider(): Promise<string> {
  if (typeof chrome === "undefined" || !chrome.storage?.local || !chrome.storage?.session) throw new Error("ai_extension_storage_unavailable");
  const local = chrome.storage.local as SecretArea;
  const session = chrome.storage.session as SecretArea;
  const temporary = await session.get([GEMINI_SESSION_SECRET_KEY]);
  if (typeof temporary[GEMINI_SESSION_SECRET_KEY] === "string" && temporary[GEMINI_SESSION_SECRET_KEY]) return temporary[GEMINI_SESSION_SECRET_KEY] as string;
  const saved = await local.get([GEMINI_SECRET_KEY]);
  if (typeof saved[GEMINI_SECRET_KEY] === "string" && saved[GEMINI_SECRET_KEY]) return saved[GEMINI_SECRET_KEY] as string;
  throw new Error("ai_key_missing");
}
