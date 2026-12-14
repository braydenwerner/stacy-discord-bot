import { getFirstTrackedDay, getUserSpendSince } from "@/db/userUsage";
import { buildTotalCostEmbed } from "@/utils/cost/costEmbeds";
import { getTotalCostReport } from "@/utils/cost/totalCostReport";
import { getAwsCredentialError } from "@/utils/aws/awsConfig";
import { embedToText } from "@/utils/embedToText";
import { requireEquality } from "@/utils/equalityRole";
import { getToolMessage } from "@/utils/getToolMessage";
import { estimateCostUsd } from "@/utils/tokenTracker";
import { toolData, toolError } from "@/utils/toolResult";
import { truncateMessage } from "@/utils/truncateMessage";
import { DynamicStructuredTool } from "@langchain/core/tools";
import type { Message } from "discord.js";
import { z } from "zod";

const MAX_USERS_LISTED = 10;

async function displayName(message: Message, userId: string): Promise<string> {
  try {
    const member = await message.guild?.members.fetch(userId);
    if (member) return `${member.displayName} (@${member.user.username})`;
  } catch {
    // left the server, or no guild
  }
  return `user ${userId}`;
}

/** Stacy's estimated OpenAI spend per person, from per-user token tracking. */
async function perUserSpendText(message: Message): Promise<string> {
  const since = getFirstTrackedDay();
  if (!since) return "Per-person Stacy spend: no per-person usage recorded yet.";
  const rows = getUserSpendSince(since).slice(0, MAX_USERS_LISTED);
  const lines = await Promise.all(
    rows.map(async (row) => {
      const usd = estimateCostUsd(row.input_tokens, row.output_tokens);
      const you = row.user_id === message.author.id ? " [the person asking]" : "";
      return `- ${await displayName(message, row.user_id)}${you}: ~$${usd.toFixed(4)} (${row.model_calls} model calls)`;
    }),
  );
  return `Per-person Stacy (OpenAI) spend since ${since}, when per-person tracking started:\n${lines.join("\n")}`;
}

export const totalCostTool = new DynamicStructuredTool({
  name: "totalCost",
  description:
    "Look up infrastructure spending: AWS Activate credits used by service and estimated credits remaining, " +
    "Stacy's OpenAI API spend (lifetime estimate from token counts), and Stacy's spend per person. " +
    "Returns the numbers so you can answer the question directly. " +
    "Set showCard to true ONLY when they ask to see a cost report/breakdown/card. Requires Equality role or admin.",
  schema: z.object({
    showCard: z
      .boolean()
      .optional()
      .describe("Also post the full cost breakdown card in Discord."),
  }),
  func: async ({ showCard }, _runManager, config) => {
    const message = getToolMessage(config);

    const denied = await requireEquality(message);
    if (denied) {
      await message.reply(truncateMessage(denied));
      return toolError(denied);
    }

    const configError = getAwsCredentialError();
    if (configError) return toolError(configError);

    try {
      const report = await getTotalCostReport();
      const embed = buildTotalCostEmbed(report);
      if (showCard) await message.reply({ embeds: [embed] });
      return toolData(
        [
          embedToText(embed),
          await perUserSpendText(message),
          "Not available to you: the OpenAI account's remaining credit balance or billing limit " +
            "(only Stacy's own estimated API spend is tracked).",
          showCard
            ? "The card was already posted; reply briefly without repeating all of it."
            : "No card was posted; answer their question from these numbers.",
        ].join("\n\n"),
      );
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return toolError(`Cost lookup failed. ${text}`);
    }
  },
});
