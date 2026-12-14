import { getToolMessage } from "@/utils/getToolMessage";
import { toolError } from "@/utils/toolResult";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";

const MAX_MESSAGES = 30;
const MAX_CHARS_PER_MESSAGE = 400;

export const readChannelTool = new DynamicStructuredTool({
  name: "readChannelHistory",
  description:
    "Read the most recent messages in the current Discord channel (oldest first). " +
    "Use when the user refers to the ongoing conversation you weren't directly part of, e.g. " +
    "'what did ben say above', 'summarize the last few messages', 'who's right here'.",
  schema: z.object({
    count: z
      .number()
      .int()
      .min(1)
      .max(MAX_MESSAGES)
      .describe(`How many recent messages to read (max ${MAX_MESSAGES}).`),
  }),
  func: async ({ count }, _runManager, config) => {
    const message = getToolMessage(config);
    try {
      const fetched = await message.channel.messages.fetch({
        limit: Math.min(count, MAX_MESSAGES),
        before: message.id,
      });
      const lines = [...fetched.values()]
        .reverse()
        .map((m) => {
          const name = m.member?.displayName ?? m.author.username;
          const text = m.content.slice(0, MAX_CHARS_PER_MESSAGE) || "(no text)";
          const extras = m.attachments.size > 0 ? ` [${m.attachments.size} attachment(s)]` : "";
          return `${name}${m.author.bot ? " (bot)" : ""}: ${text}${extras}`;
        });
      return lines.length > 0 ? lines.join("\n") : "No earlier messages in this channel.";
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return toolError(`Could not read channel history: ${reason}`);
    }
  },
});
