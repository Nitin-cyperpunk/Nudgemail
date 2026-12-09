export const INITIAL_SCAN_DAYS = [7, 30, 90] as const;
export const REMINDER_AFTER_DAYS = [1, 3, 5, 7] as const;

export interface UserPreferences {
  initialScanDays: (typeof INITIAL_SCAN_DAYS)[number];
  reminderAfterDays: (typeof REMINDER_AFTER_DAYS)[number];
  scanExistingSent: boolean;
  notificationsEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  initialScanDays: 30,
  reminderAfterDays: 5,
  scanExistingSent: true,
  notificationsEnabled: false,
  quietHoursEnabled: false,
  quietHoursStart: "22:00",
  quietHoursEnd: "08:00",
};

export function isValidLocalTime(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export interface LocalSettings {
  schemaVersion: 4;
  preferences: UserPreferences;
  onboardingComplete: boolean;
  geminiConfiguration: import("./ai.ts").GeminiConfiguration;
  gmailDraftsEnabled: boolean;
  account?: ConnectedGmailAccount;
}

export interface ConnectedGmailAccount {
  emailAddress: string;
  connectedAt: string;
  lastVerifiedAt: string;
  status: "connected" | "needs_reconnect";
}
