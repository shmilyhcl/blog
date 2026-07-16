/**
 * Embedding model adapter for Google AI.
 * Handles text-to-vector conversion and LLM chat generation.
 */

import { GoogleGenAI } from "@google/genai";
import type { AppConfig } from "./config.js";

/**
 * Creates a configured Google AI client.
 * Throws if no API key is configured.
 */
function createClient(config: AppConfig): GoogleGenAI {
  if (!config.googleApiKey) {
    throw new Error(
      "GOOGLE_API_KEY is not set. Please set the environment variable."
    );
  }
  return new GoogleGenAI({ apiKey: config.googleApiKey });
}

/**
 * Generate an embedding vector for the given text.
 * Returns a Float32Array of the configured dimension.
 */
export async function embedText(
  config: AppConfig,
  text: string
): Promise<Float32Array> {
  const ai = createClient(config);

  const response = await ai.models.embedContent({
    model: config.embeddingModel,
    contents: text,
  });

  const embedding = response.embeddings?.[0]?.values;
  if (!embedding || embedding.length === 0) {
    throw new Error("Empty embedding returned from the API");
  }

  return new Float32Array(embedding);
}

/**
 * Generate a chat response using the configured LLM.
 * Accepts a system prompt and user message, returns the model's reply.
 */
export async function generateChat(
  config: AppConfig,
  systemPrompt: string,
  userMessage: string
): Promise<string> {
  const ai = createClient(config);

  const response = await ai.models.generateContent({
    model: config.chatModel,
    contents: [{ role: "user", parts: [{ text: userMessage }] }],
    config: {
      systemInstruction: systemPrompt,
    },
  });

  const text = response.text;
  if (!text) {
    throw new Error("Empty response from the chat model");
  }

  return text;
}
