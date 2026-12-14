import { modelWithMaxTokens } from "@/agent/models";
import { TIER_LIMITS, tierAtLeast, type Tier } from "@/agent/tiers";
import { TOOLS_BY_NAME } from "@/agent/toolRegistry";
import { addUserUsage } from "@/db/userUsage";
import { estimateCostUsd, recordUsage } from "@/utils/tokenTracker";
import { toolResultNeedsFollowUp } from "@/utils/toolResult";
import {
  AIMessage,
  type BaseMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import { createMiddleware } from "langchain";
import { z } from "zod";

/** Mutable per-message counters; a fresh object is passed to every run. */
export type RunCounters = {
  modelCalls: number;
  toolCalls: number;
  perTool: Record<string, number>;
  /** An action tool ran successfully (it already replied in Discord). */
  didAction: boolean;
  /** Estimated OpenAI spend so far in this run (USD, from actual usage). */
  costUsd: number;
  /** The run-cost cap shortened or stopped the run. */
  hitCostCap: boolean;
};

export type StacyRunContext = {
  userId: string;
  tier: Tier;
  systemPrompt: string;
  counters: RunCounters;
};

export const newRunCounters = (): RunCounters => ({
  modelCalls: 0,
  toolCalls: 0,
  perTool: {},
  didAction: false,
  costUsd: 0,
  hitCostCap: false,
});

const FINAL_CALL_NOTE =
  "\n\nYou have used up your tool/spending budget for this message. Do not call tools; answer now with what you have.";

export const COST_CAP_REPLY =
  "That one would cost more than I'm allowed to spend on a single message. Try a narrower question.";

// --- Spend-cap sizing -------------------------------------------------------
// Tool JSON schemas ride along on every call that has tools; images are billed
// per image, not by their base64 length.
const TOOL_SCHEMA_TOKENS = 3_000;
const TOKENS_PER_IMAGE = 2_000;
/** Below this output allowance a reply risks being cut off mid-reasoning. */
const MIN_OUTPUT_TOKENS = 800;
const INPUT_USD_PER_TOKEN = estimateCostUsd(1, 0);
const OUTPUT_USD_PER_TOKEN = estimateCostUsd(0, 1);

/** Deliberately high estimate of input tokens (~4 chars/token, +25%). */
function estimateInputTokens(systemPrompt: string, messages: BaseMessage[]): number {
  let chars = systemPrompt.length;
  let images = 0;
  for (const message of messages) {
    if (typeof message.content === "string") {
      chars += message.content.length;
    } else {
      for (const block of message.content) {
        if (block.type === "image_url" || block.type === "image") images += 1;
        else if ("text" in block && typeof block.text === "string") chars += block.text.length;
      }
    }
    if (AIMessage.isInstance(message) && message.tool_calls?.length) {
      chars += JSON.stringify(message.tool_calls).length;
    }
  }
  return Math.ceil((chars / 4) * 1.25) + images * TOKENS_PER_IMAGE;
}

/** Largest output allowance that keeps this call within the remaining budget. */
function affordableOutputTokens(budgetLeftUsd: number, inputTokens: number): number {
  return Math.floor(
    (budgetLeftUsd - inputTokens * INPUT_USD_PER_TOKEN) / OUTPUT_USD_PER_TOKEN,
  );
}

const toolText = (message: ToolMessage): string =>
  typeof message.content === "string" ? message.content : message.text;

export const stacyMiddleware = createMiddleware({
  name: "StacyPermissionsAndBudget",
  contextSchema: z.object({
    userId: z.string(),
    tier: z.enum(["member", "trusted", "owner"]),
    systemPrompt: z.string(),
    counters: z.custom<RunCounters>(),
  }),

  // Action tools reply to Discord themselves. If the last round only ran
  // action tools and they all succeeded, end without another (chatty) model
  // call. Read tools, errors, and partial results go back to the model.
  beforeModel: {
    canJumpTo: ["end"],
    hook: (state) => {
      const trailing: ToolMessage[] = [];
      for (let i = state.messages.length - 1; i >= 0; i--) {
        const message = state.messages[i];
        if (!ToolMessage.isInstance(message)) break;
        trailing.push(message);
      }
      if (trailing.length === 0) return;
      const allQuietActions = trailing.every((message) => {
        const entry = message.name ? TOOLS_BY_NAME.get(message.name) : undefined;
        return entry?.kind === "action" && !toolResultNeedsFollowUp(toolText(message));
      });
      if (allQuietActions) return { jumpTo: "end" };
    },
  },

  wrapModelCall: async (request, handler) => {
    const ctx = request.runtime.context as StacyRunContext;
    const limits = TIER_LIMITS[ctx.tier];

    // Hard spend cap per message. Before each call, size its output allowance
    // so that (estimated input + full output allowance) fits what's left of
    // the cap. If a call with tools can't get a usable allowance, it becomes
    // the final tool-free answer; if even that can't, skip the model entirely.
    const budgetLeft = limits.runCostCapUsd - ctx.counters.costUsd;
    const baseInput = estimateInputTokens(ctx.systemPrompt, request.messages);
    const outputWithTools = affordableOutputTokens(budgetLeft, baseInput + TOOL_SCHEMA_TOKENS);
    const outputWithoutTools = affordableOutputTokens(budgetLeft, baseInput);
    if (outputWithoutTools < MIN_OUTPUT_TOKENS) {
      ctx.counters.hitCostCap = true;
      console.warn(
        `[limits] run cost cap user=${ctx.userId} tier=${ctx.tier} spent=$${ctx.counters.costUsd.toFixed(4)} cap=$${limits.runCostCapUsd}`,
      );
      return new AIMessage(COST_CAP_REPLY);
    }
    const toolsAffordable = outputWithTools >= MIN_OUTPUT_TOKENS;
    if (!toolsAffordable) ctx.counters.hitCostCap = true;

    ctx.counters.modelCalls += 1;

    // Only show tools this tier may use: saves tokens on every call and keeps
    // privileged tools out of reach of prompt tricks.
    const isFinalCall =
      ctx.counters.modelCalls >= limits.modelCallsPerRun || !toolsAffordable;
    const maxOutputTokens = Math.min(
      limits.maxOutputTokens,
      isFinalCall ? outputWithoutTools : outputWithTools,
    );
    const tools = isFinalCall
      ? []
      : request.tools.filter((tool) => {
          const entry = TOOLS_BY_NAME.get(String(tool.name));
          return entry != null && tierAtLeast(ctx.tier, entry.minTier);
        });

    const response = await handler({
      ...request,
      model: modelWithMaxTokens(maxOutputTokens),
      tools,
      systemMessage: new SystemMessage(
        ctx.systemPrompt + (isFinalCall && request.tools.length > 0 ? FINAL_CALL_NOTE : ""),
      ),
    });

    if (AIMessage.isInstance(response)) {
      const usage = response.usage_metadata;
      recordUsage(usage);
      addUserUsage(ctx.userId, usage?.input_tokens ?? 0, usage?.output_tokens ?? 0);
      ctx.counters.costUsd += estimateCostUsd(
        usage?.input_tokens ?? 0,
        usage?.output_tokens ?? 0,
      );
    }
    return response;
  },

  wrapToolCall: async (request, handler) => {
    const ctx = request.runtime.context as StacyRunContext;
    const limits = TIER_LIMITS[ctx.tier];
    const name = request.toolCall.name;
    const toolCallId = request.toolCall.id ?? name;
    const reply = (content: string) =>
      new ToolMessage({ content, tool_call_id: toolCallId, name });

    // Defense in depth: the model should never see these tools, but check anyway.
    const entry = TOOLS_BY_NAME.get(name);
    if (!entry || !tierAtLeast(ctx.tier, entry.minTier)) {
      console.warn(`[tool] denied ${name} user=${ctx.userId} tier=${ctx.tier}`);
      return reply(`ERROR: The ${name} tool is not available to this user.`);
    }

    ctx.counters.toolCalls += 1;
    ctx.counters.perTool[name] = (ctx.counters.perTool[name] ?? 0) + 1;
    const perToolCap = limits.perToolPerRun[name];
    if (
      ctx.counters.toolCalls > limits.toolCallsPerRun ||
      (perToolCap != null && ctx.counters.perTool[name]! > perToolCap)
    ) {
      console.warn(`[tool] limit ${name} user=${ctx.userId} tier=${ctx.tier}`);
      return reply(
        `ERROR: Tool limit reached for this message; do not call ${name} again. Answer with what you have.`,
      );
    }

    const start = Date.now();
    console.log(
      `[tool] call ${name} user=${ctx.userId} tier=${ctx.tier} args=${JSON.stringify(request.toolCall.args)}`,
    );
    try {
      const result = await handler(request);
      if (!ToolMessage.isInstance(result)) return result;
      const text = toolText(result);
      console.log(
        `[tool] success ${name} (${Date.now() - start}ms) result=${text.slice(0, 80)}`,
      );
      if (entry.kind === "action" && !toolResultNeedsFollowUp(text)) {
        ctx.counters.didAction = true;
      }
      // Action tools usually return "" after replying in Discord themselves;
      // tell the model so it doesn't repeat what was already posted.
      if (text.length === 0) {
        return reply("OK: Action completed; the result was already posted in Discord.");
      }
      return result;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.error(`[tool] error ${name} (${Date.now() - start}ms): ${reason}`);
      return reply(`ERROR: The ${name} tool failed: ${reason}`);
    }
  },
});
