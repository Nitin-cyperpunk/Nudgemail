export async function sendAIRequest(request) {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage)
        throw new Error("The extension worker is unavailable. Reopen NudgeMail and try again.");
    const response = await chrome.runtime.sendMessage(request);
    if (!response?.ok)
        throw new Error(response?.error ?? "The AI request could not be completed.");
    return response.value;
}
export async function sendGmailDraftRequest(request) {
    if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage)
        throw new Error("The extension worker is unavailable. Reopen NudgeMail and try again.");
    const response = await chrome.runtime.sendMessage(request);
    if (!response?.ok)
        throw new Error(response?.error ?? "The Gmail draft operation could not be completed.");
    return response.value;
}
