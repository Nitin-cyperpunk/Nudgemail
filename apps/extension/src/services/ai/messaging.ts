import type { AIBackgroundRequest, AIBackgroundResponse } from "../../types/ai.ts";

export async function sendAIRequest<T>(request: AIBackgroundRequest): Promise<T> {
  if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) throw new Error("The extension worker is unavailable. Reopen NudgeMail and try again.");
  const response = await chrome.runtime.sendMessage(request) as AIBackgroundResponse<T>;
  if (!response?.ok) throw new Error(response?.error ?? "The AI request could not be completed.");
  return response.value;
}
