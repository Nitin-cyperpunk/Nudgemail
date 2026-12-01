import { GEMINI_SECRET_KEY, GEMINI_SESSION_SECRET_KEY } from "../../types/ai.ts";

type SecretArea = { get(keys: string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void>; remove(keys: string | string[]): Promise<void>; setAccessLevel?(options: { accessLevel: "TRUSTED_CONTEXTS" }): Promise<void> };
function areas(): { local: SecretArea; session: SecretArea } {
  if (typeof chrome === "undefined" || !chrome.storage?.local || !chrome.storage?.session) throw new Error("ai_extension_storage_unavailable");
  return { local: chrome.storage.local as SecretArea, session: chrome.storage.session as SecretArea };
}

export async function saveGeminiKey(key: string, remember: boolean): Promise<void> {
  const normalized = key.trim();
  if (!normalized || normalized.length > 512 || /\s/.test(normalized)) throw new Error("ai_key_malformed");
  const { local, session } = areas();
  await local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
  if (remember) { await local.set({ [GEMINI_SECRET_KEY]: normalized }); await session.remove(GEMINI_SESSION_SECRET_KEY); }
  else { await session.set({ [GEMINI_SESSION_SECRET_KEY]: normalized }); await local.remove(GEMINI_SECRET_KEY); }
}

export async function removeGeminiKey(): Promise<void> {
  const { local, session } = areas();
  await local.remove(GEMINI_SECRET_KEY); await session.remove(GEMINI_SESSION_SECRET_KEY);
}

export async function getGeminiKeyAvailability(): Promise<{ configured: boolean; remembered: boolean }> {
  const { local, session } = areas();
  const [saved, temporary] = await Promise.all([local.get([GEMINI_SECRET_KEY]), session.get([GEMINI_SESSION_SECRET_KEY])]);
  const remembered = typeof saved[GEMINI_SECRET_KEY] === "string" && !!saved[GEMINI_SECRET_KEY];
  const sessionOnly = typeof temporary[GEMINI_SESSION_SECRET_KEY] === "string" && !!temporary[GEMINI_SESSION_SECRET_KEY];
  return { configured: remembered || sessionOnly, remembered };
}

// Only the trusted background provider imports this function; keys never cross runtime messages.
export async function getGeminiKeyForProvider(): Promise<string> {
  const { local, session } = areas();
  const temporary = await session.get([GEMINI_SESSION_SECRET_KEY]);
  if (typeof temporary[GEMINI_SESSION_SECRET_KEY] === "string" && temporary[GEMINI_SESSION_SECRET_KEY]) return temporary[GEMINI_SESSION_SECRET_KEY] as string;
  const saved = await local.get([GEMINI_SECRET_KEY]);
  if (typeof saved[GEMINI_SECRET_KEY] === "string" && saved[GEMINI_SECRET_KEY]) return saved[GEMINI_SECRET_KEY] as string;
  throw new Error("ai_key_missing");
}
