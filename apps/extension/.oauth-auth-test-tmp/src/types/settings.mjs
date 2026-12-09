export const INITIAL_SCAN_DAYS = [7, 30, 90];
export const REMINDER_AFTER_DAYS = [1, 3, 5, 7];
export const DEFAULT_PREFERENCES = {
    initialScanDays: 30,
    reminderAfterDays: 5,
    scanExistingSent: true,
    notificationsEnabled: false,
    quietHoursEnabled: false,
    quietHoursStart: "22:00",
    quietHoursEnd: "08:00",
};
export function isValidLocalTime(value) {
    return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}
