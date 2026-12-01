import { ChatOpenAI } from "@langchain/openai";
import type { ResolvedModelConfig } from "../config/index.js";

/**
 * Builds a ChatOpenAI instance pointed at an OpenAI-compatible endpoint
 * (llama.cpp `llama-server`, vLLM, LM Studio, or the real OpenAI API).
 */
export function createChatModel(cfg: ResolvedModelConfig): ChatOpenAI {
  return new ChatOpenAI({
    model: cfg.model,
    temperature: cfg.temperature,
    apiKey: cfg.apiKey,
    configuration: {
      baseURL: cfg.baseURL,
    },
  });
}

