import { GoogleGenAI } from "@google/genai";
import { AI_GENERATION_TIMEOUT_MS, AI_MODEL_ID } from "../../types/ai.ts";
import { getGeminiKeyForProvider } from "./providerSecret.ts";

export type GeminiClient = Pick<GoogleGenAI, "interactions">;
export type GeminiClientFactory = (apiKey: string) => GeminiClient;
const defaultFactory: GeminiClientFactory = (apiKey) => new GoogleGenAI({ apiKey, httpOptions: { timeout: AI_GENERATION_TIMEOUT_MS } });

export function safeGeminiError(error: unknown): string {
  const status = typeof error === "object" && error !== null && "status" in error ? Number((error as { status?: unknown }).status) : NaN;
  if (status === 400) return "Gemini could not accept this request. Review the selected context and try again.";
  if (status === 401) return "This Gemini API key was rejected. Check the key or replace it in Settings.";
  if (status === 403) return "This key does not have access to the configured Gemini model. No other model was selected.";
  if (status === 404) return "The configured Gemini model is unavailable for this key.";
  if (status === 429) return "Gemini is rate limiting this key or its quota is unavailable. Try again later.";
  if (error instanceof DOMException && error.name === "AbortError") return "Generation was cancelled. Google may still process a request that had already started.";
  if (error instanceof Error && /timeout/i.test(error.name + error.message)) return "Gemini did not respond before the request timed out.";
  if (error instanceof Error && /safety|blocked/i.test(error.message)) return "Gemini did not return a draft for this content.";
  return "Could not reach Gemini. Check the network and API key settings, then try again.";
}

export async function requestGemini(input: string, options: { signal?: AbortSignal; clientFactory?: GeminiClientFactory } = {}): Promise<string> {
  const apiKey = await getGeminiKeyForProvider();
  const client = (options.clientFactory ?? defaultFactory)(apiKey);
  try {
    const response = await client.interactions.create({
      model: AI_MODEL_ID,
      input,
      store: false,
      generation_config: { temperature: 0.35, max_output_tokens: 700 },
    }, { fetch_options: options.signal ? { signal: options.signal } : undefined });
    const output = response.output_text?.trim();
    if (!output) throw new Error("ai_empty_output");
    if (output.length > 8_000) throw new Error("ai_output_too_long");
    return output;
  } catch (error) {
    if (error instanceof Error && error.message === "ai_empty_output") throw error;
    if (error instanceof Error && error.message === "ai_output_too_long") throw error;
    throw Object.assign(new Error("ai_provider_error"), { cause: safeGeminiError(error) });
  }
}

export async function testGeminiKey(clientFactory?: GeminiClientFactory): Promise<void> {
  const result = await requestGemini("Reply with the single word OK.", { clientFactory });
  if (!/^OK[.!]?$/i.test(result)) throw new Error("ai_test_failed");
}
