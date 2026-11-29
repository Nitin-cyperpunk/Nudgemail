import { DEFAULT_PREFERENCES, INITIAL_SCAN_DAYS, REMINDER_AFTER_DAYS, type LocalSettings, type UserPreferences } from "../../types/settings.ts";

export type LocalStorageArea = { get: (keys: string[]) => Promise<Record<string, unknown>>; set: (items: Record<string, unknown>) => Promise<void> };
const STORAGE_KEY = "nudgemail.settings.v1";
const localMemory = new Map<string, unknown>();

export function getLocalStorageArea(): LocalStorageArea {
  if (typeof chrome !== "undefined" && chrome.storage?.local) return chrome.storage.local as LocalStorageArea;
  return {
    async get(keys) {
      return Object.fromEntries(keys.flatMap((key) => {
        try {
          const value = typeof localStorage === "undefined" ? localMemory.get(key) : JSON.parse(localStorage.getItem(key) ?? "null");
          return value === null || value === undefined ? [] : [[key, value]];
        } catch { return []; }
      }));
    },
    async set(items) {
      Object.entries(items).forEach(([key, value]) => {
        try { if (typeof localStorage === "undefined") localMemory.set(key, value); else localStorage.setItem(key, JSON.stringify(value)); }
        catch { localMemory.set(key, value); }
      });
    },
  };
}

function validPreferences(value: unknown): UserPreferences {
  if (!value || typeof value !== "object") return { ...DEFAULT_PREFERENCES };
  const candidate = value as Partial<UserPreferences>;
  return {
    initialScanDays: INITIAL_SCAN_DAYS.includes(candidate.initialScanDays as 7 | 30 | 90) ? candidate.initialScanDays as UserPreferences["initialScanDays"] : DEFAULT_PREFERENCES.initialScanDays,
    reminderAfterDays: REMINDER_AFTER_DAYS.includes(candidate.reminderAfterDays as 3 | 5 | 7) ? candidate.reminderAfterDays as UserPreferences["reminderAfterDays"] : DEFAULT_PREFERENCES.reminderAfterDays,
    scanExistingSent: typeof candidate.scanExistingSent === "boolean" ? candidate.scanExistingSent : DEFAULT_PREFERENCES.scanExistingSent,
  };
}

function parse(value: unknown): LocalSettings {
  if (!value || typeof value !== "object") return { schemaVersion: 1, preferences: { ...DEFAULT_PREFERENCES }, onboardingComplete: false };
  const item = value as Partial<LocalSettings>;
  return {
    schemaVersion: 1,
    preferences: validPreferences(item.preferences),
    onboardingComplete: item.onboardingComplete === true,
    ...(typeof item.geminiApiKey === "string" && item.geminiApiKey.length <= 512 ? { geminiApiKey: item.geminiApiKey } : {}),
    ...validAccount(item.account),
  };
}

function validAccount(value: unknown): Pick<LocalSettings, "account"> {
  if (!value || typeof value !== "object") return {};
  const account = value as LocalSettings["account"];
  if (!account || typeof account.emailAddress !== "string" || typeof account.connectedAt !== "string" || typeof account.lastVerifiedAt !== "string" || (account.status !== "connected" && account.status !== "needs_reconnect")) return {};
  return { account };
}

export async function readSettings(): Promise<LocalSettings> {
  try { return parse((await getLocalStorageArea().get([STORAGE_KEY]))[STORAGE_KEY]); }
  catch { return parse(undefined); }
}

export async function saveSettings(settings: LocalSettings): Promise<void> {
  await getLocalStorageArea().set({ [STORAGE_KEY]: parse(settings) });
}

export async function updateAccount(account: LocalSettings["account"]): Promise<LocalSettings> {
  const current = await readSettings();
  const next: LocalSettings = { ...current };
  if (account) next.account = account;
  else delete next.account;
  await saveSettings(next);
  return next;
}
