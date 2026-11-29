export const INITIAL_SCAN_DAYS = [7, 30, 90] as const;
export const REMINDER_AFTER_DAYS = [3, 5, 7] as const;

export interface UserPreferences {
  initialScanDays: (typeof INITIAL_SCAN_DAYS)[number];
  reminderAfterDays: (typeof REMINDER_AFTER_DAYS)[number];
  scanExistingSent: boolean;
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  initialScanDays: 30,
  reminderAfterDays: 5,
  scanExistingSent: true,
};

export interface LocalSettings {
  schemaVersion: 1;
  preferences: UserPreferences;
  onboardingComplete: boolean;
  geminiApiKey?: string;
  account?: ConnectedGmailAccount;
}

export interface ConnectedGmailAccount {
  emailAddress: string;
  connectedAt: string;
  lastVerifiedAt: string;
  status: "connected" | "needs_reconnect";
}
