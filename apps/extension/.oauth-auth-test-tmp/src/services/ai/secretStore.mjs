import { GEMINI_SECRET_KEY, GEMINI_SESSION_SECRET_KEY } from "../../types/ai.mjs";
function areas() {
    if (typeof chrome === "undefined" || !chrome.storage?.local || !chrome.storage?.session)
        throw new Error("ai_extension_storage_unavailable");
    return { local: chrome.storage.local, session: chrome.storage.session };
}
export async function saveGeminiKey(key, remember) {
    const normalized = key.trim();
    if (!normalized || normalized.length > 512 || /\s/.test(normalized))
        throw new Error("ai_key_malformed");
    const { local, session } = areas();
    await local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" });
    if (remember) {
        await local.set({ [GEMINI_SECRET_KEY]: normalized });
        await session.remove(GEMINI_SESSION_SECRET_KEY);
    }
    else {
        await session.set({ [GEMINI_SESSION_SECRET_KEY]: normalized });
        await local.remove(GEMINI_SECRET_KEY);
    }
}
export async function removeGeminiKey() {
    const { local, session } = areas();
    await local.remove(GEMINI_SECRET_KEY);
    await session.remove(GEMINI_SESSION_SECRET_KEY);
}
export async function getGeminiKeyAvailability() {
    const { local, session } = areas();
    const [saved, temporary] = await Promise.all([local.get([GEMINI_SECRET_KEY]), session.get([GEMINI_SESSION_SECRET_KEY])]);
    const remembered = typeof saved[GEMINI_SECRET_KEY] === "string" && !!saved[GEMINI_SECRET_KEY];
    const sessionOnly = typeof temporary[GEMINI_SESSION_SECRET_KEY] === "string" && !!temporary[GEMINI_SESSION_SECRET_KEY];
    return { configured: remembered || sessionOnly, remembered };
}
