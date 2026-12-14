import { runStacy } from "@/agent/stacyAgent";
import { resolveTier, TIER_LIMITS } from "@/agent/tiers";
import { getUserTokensToday } from "@/db/userUsage";
import type { CustomClient } from "@/index";
import {
  isClearContextMessage,
  replyClearContext,
} from "@/utils/clearContext";
import { isFavoredUser } from "@/utils/favoredUsers";
import { formatErrorForUser } from "@/utils/formatError";
import { truncateMessage } from "@/utils/truncateMessage";
import {
  NICE_SYSTEM_PROMPT,
  SNARKY_SYSTEM_PROMPT,
  getHistory,
  recordTurn,
} from "@/utils/useMessageHistory";
import { type Message } from "discord.js";

const COOLDOWN_REACTION = "⏳"; // hourglass

// Last time Stacy started answering each user (in-memory; resets on restart).
const lastAnsweredAt = new Map<string, number>();

export default async function messageCreate(
  client: CustomClient,
  message: Message,
) {
  try {
    await handleMessageCreate(client, message);
  } catch (error) {
    console.error("[messageCreate]", error);
    try {
      await message.reply(truncateMessage(formatErrorForUser(error)));
    } catch (replyError) {
      console.error("[messageCreate] failed to reply:", replyError);
    }
  }
}

async function handleMessageCreate(client: CustomClient, message: Message) {
  if (message.author.bot) return;

  let repliedTo: Message | null = null;
  if (message.reference?.messageId != null) {
    try {
      repliedTo = await message.channel.messages.fetch(
        message.reference.messageId,
      );
    } catch {
      repliedTo = null; // deleted or inaccessible
    }
  }
  const isReplyToStacy = repliedTo?.author.id === client.user?.id;

  if (!message.content.toUpperCase().includes("STACY") && !isReplyToStacy) {
    return;
  }

  if (isClearContextMessage(message.content)) {
    await replyClearContext(message);
    return;
  }

  const userId = message.author.id;
  const tier = await resolveTier(message);
  const limits = TIER_LIMITS[tier];

  // Cooldown: ignore rapid-fire messages instead of paying for each one.
  const now = Date.now();
  const last = lastAnsweredAt.get(userId) ?? 0;
  if (now - last < limits.cooldownMs) {
    console.log(`[limits] cooldown user=${userId} tier=${tier}`);
    await message.react(COOLDOWN_REACTION).catch(() => undefined);
    return;
  }

  // Daily token budget: refuse without calling the model at all.
  const usedToday = getUserTokensToday(userId);
  if (usedToday >= limits.dailyTokens) {
    console.log(`[limits] daily budget user=${userId} tier=${tier} used=${usedToday}`);
    await message.reply(
      "You've used up your Stacy budget for today. It resets at midnight Pacific.",
    );
    return;
  }
  lastAnsweredAt.set(userId, now);

  const userIsFavored = isFavoredUser(userId);
  console.log(
    `[tone] user=${message.author.tag} (${userId}) tier=${tier} tone=${
      userIsFavored ? "nice" : "snarky"
    } message="${message.content}"`,
  );

  if (message.channel.isSendable()) {
    await message.channel.sendTyping().catch(() => undefined);
  }

  const { text, didAction } = await runStacy({
    message,
    repliedTo,
    tier,
    persona: userIsFavored ? NICE_SYSTEM_PROMPT : SNARKY_SYSTEM_PROMPT,
    history: getHistory(userId),
  });

  // History stays clean text turns (no tool calls), so a stored assistant
  // turn never lacks its tool results.
  const imageNote = message.attachments.some((a) =>
    a.contentType?.startsWith("image/"),
  )
    ? " [sent an image]"
    : "";
  if (text) {
    await message.reply(truncateMessage(text));
    recordTurn(userId, message.content + imageNote, text);
  } else {
    recordTurn(
      userId,
      message.content + imageNote,
      didAction ? "(handled the requested action)" : "",
    );
  }
}
