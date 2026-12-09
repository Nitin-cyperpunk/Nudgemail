import type { AIBackgroundRequest, AIBackgroundResponse, GmailDraftBackgroundRequest, GmailDraftBackgroundResponse } from "../../types/ai.ts";

export async function sendAIRequest<T>(request: AIBackgroundRequest): Promise<T> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) throw new Error("The extension worker is unavailable. Reopen NudgeMail and try again.");
  const response = await chrome.runtime.sendMessage(request) as AIBackgroundResponse<T>;
  if (!response?.ok) throw new Error(response?.error ?? "The AI request could not be completed.");
  return response.value;
}

export async function sendGmailDraftRequest<T>(request: GmailDraftBackgroundRequest): Promise<T> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) throw new Error("The extension worker is unavailable. Reopen NudgeMail and try again.");
  const response = await chrome.runtime.sendMessage(request) as GmailDraftBackgroundResponse<T>;
  if (!response?.ok) throw new Error(response?.error ?? "The Gmail draft operation could not be completed.");
  return response.value;
}
