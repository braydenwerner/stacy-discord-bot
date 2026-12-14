import { canManageServerDirectory } from "@/utils/equalityRole";
import { isStacyOwner } from "@/utils/stacyOwner";
import type { Message } from "discord.js";

/**
 * Permission tiers decide what Stacy may do and how much she may spend for a
 * caller. Independent of tone (nice/snarky list), which only changes persona.
 *  - owner:   the bot owner
 *  - trusted: Equality role, server admin, or Manage Server
 *  - member:  everyone else
 */
export type Tier = "member" | "trusted" | "owner";

const TIER_RANK: Record<Tier, number> = { member: 0, trusted: 1, owner: 2 };

export function tierAtLeast(tier: Tier, min: Tier): boolean {
  return TIER_RANK[tier] >= TIER_RANK[min];
}

export type TierLimits = {
  /** Model calls per message (each tool round trip is one more call). */
  modelCallsPerRun: number;
  /** Total tool calls per message. */
  toolCallsPerRun: number;
  /** Per-tool caps per message for the expensive / chatty tools. */
  perToolPerRun: Record<string, number>;
  /** Max output tokens per model call (includes reasoning tokens). */
  maxOutputTokens: number;
  /** Image attachments passed to the model per message. */
  maxImages: number;
  /** Input + output tokens per Pacific day. */
  dailyTokens: number;
  /** Minimum gap between messages Stacy will answer. */
  cooldownMs: number;
  /**
   * Hard cap on estimated OpenAI spend for one message (all model calls in
   * the run). Checked before every call against a worst-case estimate.
   */
  runCostCapUsd: number;
};

// Terra is ~$1 in / $5 out per 1M tokens, so a member's daily cap is roughly
// $0.10-0.20 worst case.
export const TIER_LIMITS: Record<Tier, TierLimits> = {
  member: {
    modelCallsPerRun: 4,
    toolCallsPerRun: 4,
    perToolPerRun: { webSearch: 2, fetchPage: 1, readChannelHistory: 1 },
    maxOutputTokens: 2_000,
    maxImages: 1,
    dailyTokens: 75_000,
    cooldownMs: 5_000,
    runCostCapUsd: 0.02,
  },
  trusted: {
    modelCallsPerRun: 8,
    toolCallsPerRun: 10,
    perToolPerRun: { webSearch: 4, fetchPage: 3, readChannelHistory: 2 },
    maxOutputTokens: 4_000,
    maxImages: 3,
    dailyTokens: 400_000,
    cooldownMs: 2_000,
    runCostCapUsd: 0.03,
  },
  owner: {
    modelCallsPerRun: 12,
    toolCallsPerRun: 20,
    perToolPerRun: { webSearch: 6, fetchPage: 5, readChannelHistory: 3 },
    maxOutputTokens: 8_000,
    maxImages: 4,
    dailyTokens: Number.POSITIVE_INFINITY,
    cooldownMs: 0,
    runCostCapUsd: 0.05,
  },
};

export async function resolveTier(message: Message): Promise<Tier> {
  if (isStacyOwner(message.author.id)) return "owner";
  if (await canManageServerDirectory(message.guild, message.author.id)) {
    return "trusted";
  }
  return "member";
}
