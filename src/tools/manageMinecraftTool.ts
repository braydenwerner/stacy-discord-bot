import {
  buildMinecraftBackupsEmbed,
  buildMinecraftStartEmbed,
  buildMinecraftStatusEmbed,
  buildMinecraftStopEmbed,
} from "@/utils/minecraft/minecraftEmbeds";
import { isMinecraftBackupConfigured } from "@/utils/minecraft/minecraftBackups";
import {
  getMinecraftBackupReport,
  getMinecraftHealth,
} from "@/utils/minecraft/minecraftObservability";
import { getMinecraftObserveEmbed } from "@/utils/minecraft/runMinecraftObserve";
import { getMinecraftConfigError } from "@/utils/minecraft/minecraftConfig";
import {
  getMinecraftServerState,
  startMinecraftServer,
  stopMinecraftServer,
} from "@/utils/minecraft/minecraftClient";
import { requireEquality } from "@/utils/equalityRole";
import { getToolMessage } from "@/utils/getToolMessage";
import { formatError, formatErrorForUser } from "@/utils/formatError";
import { embedToText } from "@/utils/embedToText";
import { toolData, toolError } from "@/utils/toolResult";
import type { EmbedBuilder, Message } from "discord.js";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";

/** Lookups hand the data back to the model; the card is posted only on request. */
async function lookupResult(
  message: Message,
  embed: EmbedBuilder,
  showCard: boolean | undefined,
): Promise<string> {
  if (showCard) await message.reply({ embeds: [embed] });
  return toolData(
    embedToText(embed) +
      (showCard
        ? "\n\nThe card was already posted; reply briefly without repeating all of it."
        : "\n\nNo card was posted; answer their question from this data."),
  );
}

/** start/stop always post their card, but still hand the data to the model. */
function actionResult(embed: EmbedBuilder): string {
  return toolData(
    embedToText(embed) +
      "\n\nThis card was already posted. If they also asked something else in the same message " +
      "(e.g. the version or who is online), answer that from this data; otherwise reply with one short line.",
  );
}

export const manageMinecraftTool = new DynamicStructuredTool({
  name: "manageMinecraft",
  description:
    "Control or inspect the AWS Minecraft server. " +
    "Use start/wake/boot, stop/shut down, status (EC2 + port + service + players + Minecraft/Paper version), " +
    "logs (recent Paper/system logs), backups (S3 archive list), or metrics (CPU, EBS IOPS/throughput, network, load/mem/disk). " +
    "Anyone can start or inspect; stop requires Equality role, server admin, or bot owner. " +
    "Server console commands (whitelist, op, etc.) are only via /minecraft command — not this tool. " +
    "status/logs/backups/metrics return the data so you can answer directly; set showCard only when they ask to see the card/report.",
  schema: z.object({
    action: z
      .enum(["start", "stop", "status", "logs", "backups", "metrics"])
      .describe(
        "start/stop/status = EC2 control; logs/backups/metrics = observability",
      ),
    logLines: z
      .number()
      .int()
      .min(5)
      .max(60)
      .optional()
      .describe("For logs: number of lines per section (default 25)"),
    showCard: z
      .boolean()
      .optional()
      .describe("For status/logs/backups/metrics: also post the full card in Discord."),
  }),
  func: async ({ action, logLines, showCard }, _runManager, config) => {
    const message = getToolMessage(config);

    const configError = getMinecraftConfigError();
    if (configError) {
      await message.reply(configError);
      return toolError(configError);
    }

    try {
      if (action === "status") {
        const health = await getMinecraftHealth();
        return lookupResult(message, buildMinecraftStatusEmbed(health), showCard);
      }

      if (action === "start") {
        const before = await getMinecraftServerState();
        const after = await startMinecraftServer();
        const health = await getMinecraftHealth();
        const embed = buildMinecraftStartEmbed(before, after, health);
        await message.reply({ embeds: [embed] });
        return actionResult(embed);
      }

      if (action === "logs" || action === "metrics") {
        const embed = await getMinecraftObserveEmbed(action, { logLines });
        return lookupResult(message, embed, showCard);
      }

      if (action === "backups") {
        if (!isMinecraftBackupConfigured()) {
          const text = "MINECRAFT_BACKUP_BUCKET is not set.";
          await message.reply(text);
          return toolError(text);
        }
        const { bucket, backups } = await getMinecraftBackupReport(8);
        return lookupResult(message, buildMinecraftBackupsEmbed(bucket, backups), showCard);
      }

      const denied = await requireEquality(message);
      if (denied) {
        await message.reply(denied);
        return toolError(denied);
      }

      const before = await getMinecraftServerState();
      const after = await stopMinecraftServer();
      const health = await getMinecraftHealth();
      const embed = buildMinecraftStopEmbed(before, after, health);
      await message.reply({ embeds: [embed] });
      return actionResult(embed);
    } catch (error) {
      console.error("[manageMinecraft]", formatError(error));
      const text = formatErrorForUser(error);
      await message.reply(`Minecraft command failed. ${text}`);
      return toolError(text);
    }
  },
});
