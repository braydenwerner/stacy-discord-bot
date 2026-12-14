import {
  addReminder,
  cancelReminder,
  listPendingReminders,
  MAX_ACTIVE_REMINDERS_PER_USER,
} from "@/db/reminders";
import { formatPacificDateTime } from "@/utils/formatPacificTime";
import { getToolMessage } from "@/utils/getToolMessage";
import { toolError, toolOk } from "@/utils/toolResult";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";

const MAX_DAYS_AHEAD = 60;

export const manageRemindersTool = new DynamicStructuredTool({
  name: "manageReminders",
  description:
    "Reminders for the person you are talking to; delivered later as a ping in this channel. " +
    "set: when they ask to be reminded. Give EITHER delayMinutes (for 'in 20 minutes', 'in 2 hours') " +
    "OR at as an ISO 8601 time WITH offset (for 'tomorrow at 9am'; use the current Pacific time in your instructions). " +
    "list: their pending reminders. cancel: remove one by id.",
  schema: z.object({
    action: z.enum(["set", "list", "cancel"]),
    text: z.string().max(500).optional().describe("For set: what to remind them about."),
    delayMinutes: z.number().positive().optional(),
    at: z
      .string()
      .optional()
      .describe("ISO 8601 with offset, e.g. 2026-12-15T09:00:00-08:00"),
    id: z.number().int().optional().describe("For cancel: the reminder id."),
  }),
  func: async ({ action, text, delayMinutes, at, id }, _runManager, config) => {
    const message = getToolMessage(config);
    const userId = message.author.id;
    const nowMs = Date.now();

    if (action === "list") {
      const pending = listPendingReminders(userId);
      if (pending.length === 0) return toolOk("They have no pending reminders.");
      return toolOk(
        pending
          .map((r) => `[${r.id}] ${formatPacificDateTime(new Date(r.due_at * 1000))}: ${r.text}`)
          .join("\n"),
      );
    }

    if (action === "cancel") {
      if (id == null) return toolError("Which reminder id should be cancelled?");
      return cancelReminder(userId, id)
        ? toolOk(`Cancelled reminder ${id}.`)
        : toolError(`No pending reminder with id ${id}.`);
    }

    if (!text?.trim()) return toolError("What should the reminder say?");
    let dueMs: number;
    if (delayMinutes != null) {
      dueMs = nowMs + delayMinutes * 60_000;
    } else if (at) {
      dueMs = Date.parse(at);
      if (Number.isNaN(dueMs)) return toolError(`Could not parse time "${at}".`);
    } else {
      return toolError("Need either delayMinutes or at.");
    }
    if (dueMs <= nowMs) return toolError("That time is in the past.");
    if (dueMs > nowMs + MAX_DAYS_AHEAD * 86_400_000) {
      return toolError(`Reminders can be at most ${MAX_DAYS_AHEAD} days ahead.`);
    }

    const newId = addReminder(
      userId,
      message.channelId,
      text.trim(),
      Math.round(dueMs / 1000),
    );
    if (newId == null) {
      return toolError(
        `They already have ${MAX_ACTIVE_REMINDERS_PER_USER} pending reminders; cancel one first.`,
      );
    }
    return toolOk(
      `Reminder ${newId} set for ${formatPacificDateTime(new Date(dueMs))}: ${text.trim()}`,
    );
  },
});
