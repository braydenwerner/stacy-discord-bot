import { TIER_LIMITS, tierAtLeast, type Tier } from "@/agent/tiers";
import { TOOLS_BY_NAME } from "@/agent/toolRegistry";
import { addUserUsage } from "@/db/userUsage";
import { recordUsage } from "@/utils/tokenTracker";
import { toolResultNeedsFollowUp } from "@/utils/toolResult";
import {
  AIMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { createMiddleware } from "langchain";
import { z } from "zod";

/** Mutable per-message counters; a fresh object is passed to every run. */
export type RunCounters = {
  modelCalls: number;
  toolCalls: number;
  perTool: Record<string, number>;
  /** An action tool ran successfully (it already replied in Discord). */
  didAction: boolean;
};

export type StacyRunContext = {
  userId: string;
  tier: Tier;
  systemPrompt: string;
  model: BaseChatModel;
  counters: RunCounters;
};

export const newRunCounters = (): RunCounters => ({
  modelCalls: 0,
  toolCalls: 0,
  perTool: {},
  didAction: false,
});

const FINAL_CALL_NOTE =
  "\n\nYou have used up your tool budget for this message. Do not call tools; answer now with what you have.";

const toolText = (message: ToolMessage): string =>
  typeof message.content === "string" ? message.content : message.text;

export const stacyMiddleware = createMiddleware({
  name: "StacyPermissionsAndBudget",
  contextSchema: z.object({
    userId: z.string(),
    tier: z.enum(["member", "trusted", "owner"]),
    systemPrompt: z.string(),
    model: z.custom<BaseChatModel>(),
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
    ctx.counters.modelCalls += 1;

    // Only show tools this tier may use: saves tokens on every call and keeps
    // privileged tools out of reach of prompt tricks.
    const isFinalCall = ctx.counters.modelCalls >= limits.modelCallsPerRun;
    const tools = isFinalCall
      ? []
      : request.tools.filter((tool) => {
          const entry = TOOLS_BY_NAME.get(String(tool.name));
          return entry != null && tierAtLeast(ctx.tier, entry.minTier);
        });

    const response = await handler({
      ...request,
      model: ctx.model,
      tools,
      systemMessage: new SystemMessage(
        ctx.systemPrompt + (isFinalCall && request.tools.length > 0 ? FINAL_CALL_NOTE : ""),
      ),
    });

    if (AIMessage.isInstance(response)) {
      const usage = response.usage_metadata;
      recordUsage(usage);
      addUserUsage(ctx.userId, usage?.input_tokens ?? 0, usage?.output_tokens ?? 0);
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
