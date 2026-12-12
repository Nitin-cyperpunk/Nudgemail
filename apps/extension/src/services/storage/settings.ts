import { DEFAULT_PREFERENCES, INITIAL_SCAN_DAYS, REMINDER_AFTER_DAYS, isValidLocalTime, type LocalSettings, type UserPreferences, type ConnectedGmailAccount } from "../../types/settings.ts";
import { AI_MODEL_ID, GEMINI_SECRET_KEY, GEMINI_SESSION_SECRET_KEY, type GeminiConfiguration } from "../../types/ai.ts";

export type LocalStorageArea = { get: (keys: string[]) => Promise<Record<string, unknown>>; set: (items: Record<string, unknown>) => Promise<void>; remove?: (keys: string | string[]) => Promise<void>; setAccessLevel?: (options: { accessLevel: "TRUSTED_CONTEXTS" | "TRUSTED_AND_UNTRUSTED_CONTEXTS" }) => Promise<void> };
const STORAGE_KEY = "nudgemail.settings.v1";
const localMemory = new Map<string, unknown>();

export function getLocalStorageArea(): LocalStorageArea {
  if (typeof chrome !== "undefined" && chrome.storage?.local) return chrome.storage.local as LocalStorageArea;
  return {
    async get(keys) { return Object.fromEntries(keys.flatMap((key) => { try { const value = typeof localStorage === "undefined" ? localMemory.get(key) : JSON.parse(localStorage.getItem(key) ?? "null"); return value === null || value === undefined ? [] : [[key, value]]; } catch { return []; } })); },
    async set(items) { Object.entries(items).forEach(([key, value]) => { try { if (typeof localStorage === "undefined") localMemory.set(key, value); else localStorage.setItem(key, JSON.stringify(value)); } catch { localMemory.set(key, value); } }); },
    async remove(keys) { for (const key of typeof keys === "string" ? [keys] : keys) { localMemory.delete(key); try { localStorage.removeItem(key); } catch { /* no browser storage */ } } },
  };
}

const defaultGeminiConfiguration = (): GeminiConfiguration => ({ isConfigured: false, encrypted: false, savedAt: null, modelId: AI_MODEL_ID, adultBusinessUseConfirmed: false });
function validPreferences(value: unknown): UserPreferences {
  if (!value || typeof value !== "object") return { ...DEFAULT_PREFERENCES };
  const candidate = value as Partial<UserPreferences>;
  return {
    initialScanDays: INITIAL_SCAN_DAYS.includes(candidate.initialScanDays as 7 | 30 | 90) ? candidate.initialScanDays as UserPreferences["initialScanDays"] : DEFAULT_PREFERENCES.initialScanDays,
    reminderAfterDays: REMINDER_AFTER_DAYS.includes(candidate.reminderAfterDays as 1 | 3 | 5 | 7) ? candidate.reminderAfterDays as UserPreferences["reminderAfterDays"] : DEFAULT_PREFERENCES.reminderAfterDays,
    scanExistingSent: typeof candidate.scanExistingSent === "boolean" ? candidate.scanExistingSent : DEFAULT_PREFERENCES.scanExistingSent,
    notificationsEnabled: typeof candidate.notificationsEnabled === "boolean" ? candidate.notificationsEnabled : DEFAULT_PREFERENCES.notificationsEnabled,
    quietHoursEnabled: typeof candidate.quietHoursEnabled === "boolean" ? candidate.quietHoursEnabled : DEFAULT_PREFERENCES.quietHoursEnabled,
    quietHoursStart: isValidLocalTime(candidate.quietHoursStart) ? candidate.quietHoursStart : DEFAULT_PREFERENCES.quietHoursStart,
    quietHoursEnd: isValidLocalTime(candidate.quietHoursEnd) ? candidate.quietHoursEnd : DEFAULT_PREFERENCES.quietHoursEnd,
  };
}
function validAccount(value: unknown): Pick<LocalSettings, "account"> {
  if (!value || typeof value !== "object") return {};
  const account = value as ConnectedGmailAccount;
  if (typeof account.emailAddress !== "string" || typeof account.connectedAt !== "string" || typeof account.lastVerifiedAt !== "string" || (account.status !== "connected" && account.status !== "needs_reconnect")) return {};
  return { account };
}
function parse(value: unknown, configured = false): LocalSettings {
  const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const config = item.geminiConfiguration && typeof item.geminiConfiguration === "object" ? item.geminiConfiguration as Partial<GeminiConfiguration> : {};
  return {
    schemaVersion: 4,
    preferences: validPreferences(item.preferences),
    onboardingComplete: item.onboardingComplete === true,
    gmailDraftsEnabled: item.gmailDraftsEnabled === true,
    geminiConfiguration: {
      ...defaultGeminiConfiguration(),
      // Secret presence is authoritative: session-only keys disappear on
      // browser restart or extension reload, so persisted settings must not
      // leave a stale "configured" flag behind.
      isConfigured: configured,
      encrypted: false,
      savedAt: typeof config.savedAt === "string" ? config.savedAt : null,
      adultBusinessUseConfirmed: config.adultBusinessUseConfirmed === true,
    },
    ...validAccount(item.account),
  };
}

async function migrateLegacyKey(area: LocalStorageArea, item: Record<string, unknown>): Promise<boolean> {
  if (typeof item.geminiApiKey !== "string" || !item.geminiApiKey.trim() || !area.remove) return false;
  const isExtensionStorage = typeof chrome !== "undefined" && Boolean(chrome.storage?.local);
  try {
    if (isExtensionStorage) {
      await area.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
      await area.set({ [GEMINI_SECRET_KEY]: item.geminiApiKey.trim() });
    }
    const cleaned = { ...item }; delete cleaned.geminiApiKey;
    await area.set({ [STORAGE_KEY]: cleaned });
    return isExtensionStorage;
  } catch { return false; }
}

export async function readSettings(): Promise<LocalSettings> {
  try {
    const area = getLocalStorageArea();
    const values = await area.get([STORAGE_KEY, GEMINI_SECRET_KEY, GEMINI_SESSION_SECRET_KEY]);
    const raw = values[STORAGE_KEY] && typeof values[STORAGE_KEY] === "object" ? values[STORAGE_KEY] as Record<string, unknown> : {};
    const migrated = await migrateLegacyKey(area, raw);
    return parse(raw, migrated || typeof values[GEMINI_SECRET_KEY] === "string" || typeof values[GEMINI_SESSION_SECRET_KEY] === "string");
  } catch { return parse(undefined); }
}

export async function saveSettings(settings: LocalSettings): Promise<void> {
  const safe: LocalSettings = { ...settings, schemaVersion: 4, geminiConfiguration: { ...settings.geminiConfiguration, encrypted: false, modelId: AI_MODEL_ID } };
  await getLocalStorageArea().set({ [STORAGE_KEY]: safe });
}
export async function updateAccount(account: LocalSettings["account"]): Promise<LocalSettings> {
  const current = await readSettings(); const next: LocalSettings = { ...current };
  if (account) next.account = account; else delete next.account;
  await saveSettings(next); return next;
}
