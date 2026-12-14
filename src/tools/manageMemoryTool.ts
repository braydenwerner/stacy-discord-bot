import {
  addMemory,
  deleteAllMemories,
  deleteMemory,
  listMemories,
  MAX_MEMORIES_PER_USER,
  MAX_MEMORY_CHARS,
} from "@/db/memories";
import { getToolMessage } from "@/utils/getToolMessage";
import { toolError, toolOk } from "@/utils/toolResult";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";

// Memories are always scoped to the person talking to Stacy: nobody can read
// or edit someone else's.
export const manageMemoryTool = new DynamicStructuredTool({
  name: "manageMemory",
  description:
    "Long-term memory about the person you are talking to (persists across conversations, separate from chat history). " +
    "remember: ONLY when they explicitly ask you to remember something about them, or state a lasting preference/fact they clearly want kept (e.g. 'my exam is Thursday', 'call me Tim'). " +
    "forget: remove one memory by id. forget_all: wipe all of their memories. list: show what you remember. " +
    "Their saved memories are already shown in your instructions, so do not call list just to read them.",
  schema: z.object({
    action: z.enum(["remember", "forget", "forget_all", "list"]),
    text: z
      .string()
      .max(MAX_MEMORY_CHARS)
      .optional()
      .describe("For remember: the fact, written in third person, e.g. 'Has an anatomy exam on Thursday Dec 17'."),
    id: z.number().int().optional().describe("For forget: the memory id."),
  }),
  func: async ({ action, text, id }, _runManager, config) => {
    const userId = getToolMessage(config).author.id;
    switch (action) {
      case "remember": {
        if (!text?.trim()) return toolError("Nothing to remember was provided.");
        const newId = addMemory(userId, text.trim());
        if (newId == null) {
          return toolError(
            `They already have ${MAX_MEMORIES_PER_USER} memories saved; ask them which one to forget first.`,
          );
        }
        return toolOk(`Remembered (id ${newId}): ${text.trim()}`);
      }
      case "forget": {
        if (id == null) return toolError("Which memory id should be forgotten?");
        return deleteMemory(userId, id)
          ? toolOk(`Forgot memory ${id}.`)
          : toolError(`No memory with id ${id}.`);
      }
      case "forget_all":
        return toolOk(`Forgot ${deleteAllMemories(userId)} memories.`);
      case "list": {
        const memories = listMemories(userId);
        if (memories.length === 0) return toolOk("No memories saved for them.");
        return toolOk(memories.map((m) => `[${m.id}] ${m.text}`).join("\n"));
      }
    }
  },
});
