import {
  newRunCounters,
  stacyMiddleware,
  type StacyRunContext,
} from "@/agent/stacyMiddleware";
import { TIER_LIMITS, type Tier } from "@/agent/tiers";
import { TOOL_REGISTRY } from "@/agent/toolRegistry";
import { listMemories } from "@/db/memories";
import { formatPacificDateTime } from "@/utils/formatPacificTime";
import { OPENAI_MODEL } from "@/utils/tokenTracker";
import {
  AIMessage,
  type BaseMessage,
  HumanMessage,
} from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import type { Message } from "discord.js";
import { createAgent } from "langchain";

// gpt-6.x models are reasoning models: temperature is fixed at the default, and
// function tools only work through the Responses API (not Chat Completions).
// Low effort keeps Discord replies snappy. One instance per tier so each tier
// gets its own output-token cap.
const makeModel = (maxTokens: number) =>
  new ChatOpenAI({
    model: OPENAI_MODEL,
    useResponsesApi: true,
    reasoning: { effort: "low" },
    maxTokens,
  });

const MODELS: Record<Tier, ChatOpenAI> = {
  member: makeModel(TIER_LIMITS.member.maxOutputTokens),
  trusted: makeModel(TIER_LIMITS.trusted.maxOutputTokens),
  owner: makeModel(TIER_LIMITS.owner.maxOutputTokens),
};

// The agent is built once with every tool; the middleware narrows tools,
// model, prompt, and limits per message from the run context.
const agent = createAgent({
  model: MODELS.member,
  tools: TOOL_REGISTRY.map((entry) => entry.tool),
  middleware: [stacyMiddleware],
});

const MAX_REPLY_CONTEXT_CHARS = 600;

function buildSystemPrompt(persona: string, message: Message): string {
  const speaker = message.member?.displayName ?? message.author.username;
  const memories = listMemories(message.author.id);
  const memoryBlock =
    memories.length > 0
      ? `\nThings you remember about ${speaker} (memory id in brackets):\n` +
        memories.map((m) => `- [${m.id}] ${m.text}`).join("\n")
      : `\nYou have no saved memories about ${speaker}.`;
  return (
    persona +
    `\n\nCurrent time: ${formatPacificDateTime(new Date())} (Pacific).` +
    `\nYou are talking to ${speaker} in #${"name" in message.channel ? message.channel.name : "dm"}.` +
    memoryBlock
  );
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * Download an image and inline it as a data URL. OpenAI fetching Discord CDN
 * links itself is unreliable (signed URLs expire, some hosts block it).
 */
async function toDataUrl(url: string, contentType: string): Promise<string | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`too large (${bytes.length} bytes)`);
    return `data:${contentType};base64,${bytes.toString("base64")}`;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[agent] skipped image ${url}: ${reason}`);
    return null;
  }
}

/** The user's message as model input: text, what they replied to, and images. */
async function buildHumanMessage(
  message: Message,
  repliedTo: Message | null,
  maxImages: number,
): Promise<HumanMessage> {
  let text = message.content;
  if (repliedTo && repliedTo.content) {
    const author = repliedTo.member?.displayName ?? repliedTo.author.username;
    text =
      `(Replying to ${author}: "${repliedTo.content.slice(0, MAX_REPLY_CONTEXT_CHARS)}")\n` +
      text;
  }

  const attachments = [...message.attachments.values()]
    .filter(
      (attachment) =>
        attachment.contentType?.startsWith("image/") &&
        (attachment.size ?? 0) <= MAX_IMAGE_BYTES,
    )
    .slice(0, maxImages);
  const images = (
    await Promise.all(
      attachments.map((attachment) => toDataUrl(attachment.url, attachment.contentType!)),
    )
  ).filter((url): url is string => url != null);
  if (images.length === 0) return new HumanMessage(text);

  return new HumanMessage({
    content: [
      { type: "text", text },
      ...images.map((url) => ({ type: "image_url" as const, image_url: { url } })),
    ],
  });
}

export type StacyRunResult = {
  /** Text to reply with, or "" when an action tool already replied. */
  text: string;
  didAction: boolean;
};

export async function runStacy(options: {
  message: Message;
  repliedTo: Message | null;
  tier: Tier;
  persona: string;
  history: BaseMessage[];
}): Promise<StacyRunResult> {
  const { message, repliedTo, tier, persona, history } = options;
  const context: StacyRunContext = {
    userId: message.author.id,
    tier,
    systemPrompt: buildSystemPrompt(persona, message),
    model: MODELS[tier],
    counters: newRunCounters(),
  };

  const result = await agent.invoke(
    {
      messages: [
        ...history,
        await buildHumanMessage(message, repliedTo, TIER_LIMITS[tier].maxImages),
      ],
    },
    // Tools read the Discord message from configurable (see getToolMessage).
    { context, configurable: { message } },
  );

  const last = result.messages.at(-1);
  const text =
    AIMessage.isInstance(last) && (last.tool_calls?.length ?? 0) === 0
      ? last.text
      : "";
  console.log(
    `[agent] user=${message.author.id} tier=${tier} modelCalls=${context.counters.modelCalls} toolCalls=${context.counters.toolCalls}`,
  );
  return { text, didAction: context.counters.didAction };
}
