import { OPENAI_MODEL } from "@/utils/tokenTracker";
import { ChatOpenAI } from "@langchain/openai";

// gpt-6.x models are reasoning models: temperature is fixed at the default, and
// function tools only work through the Responses API (not Chat Completions).
// Low effort keeps Discord replies snappy.
const OUTPUT_TOKEN_STEP = 250;
const cache = new Map<number, ChatOpenAI>();

/**
 * A model whose output (incl. reasoning) is capped at roughly `maxTokens`,
 * rounded down to a 250-token step so only a handful of instances exist.
 */
export function modelWithMaxTokens(maxTokens: number): ChatOpenAI {
  const rounded = Math.max(
    OUTPUT_TOKEN_STEP,
    Math.floor(maxTokens / OUTPUT_TOKEN_STEP) * OUTPUT_TOKEN_STEP,
  );
  let model = cache.get(rounded);
  if (!model) {
    model = new ChatOpenAI({
      model: OPENAI_MODEL,
      useResponsesApi: true,
      reasoning: { effort: "low" },
      maxTokens: rounded,
    });
    cache.set(rounded, model);
  }
  return model;
}
