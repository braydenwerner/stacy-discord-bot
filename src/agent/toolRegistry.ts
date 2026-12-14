import type { Tier } from "@/agent/tiers";
import { createGroupTool } from "@/tools/createGroupTool";
import { fetchPageTool } from "@/tools/fetchPageTool";
import { listContactsTool } from "@/tools/listContactsTool";
import { listUserGroupsTool } from "@/tools/listUserGroupsTool";
import { manageContactTool } from "@/tools/manageContactTool";
import { manageMemoryTool } from "@/tools/manageMemoryTool";
import { manageMinecraftTool } from "@/tools/manageMinecraftTool";
import { managePlaylistsTool } from "@/tools/managePlaylistsTool";
import { manageRemindersTool } from "@/tools/manageRemindersTool";
import { manageToneListTool } from "@/tools/manageToneListTool";
import { manageUserGroupTool } from "@/tools/manageUserGroupTool";
import {
  lyricsTool,
  pauseOrResumeSongTool,
  playSongTool,
  skipSongTool,
  viewSongQueueTool,
} from "@/tools/musicPlayerTools";
import { openPullRequestTool } from "@/tools/openPullRequestTool";
import { pingGroupTool } from "@/tools/pingGroupTool";
import { readChannelTool } from "@/tools/readChannelTool";
import { sendMessageTool } from "@/tools/sendMessageTool";
import { totalCostTool } from "@/tools/totalCostTool";
import { webSearchTool } from "@/tools/webSearchTool";
import type { DynamicStructuredTool } from "@langchain/core/tools";

/**
 * - action: does something and replies to Discord itself; once only action
 *   tools have run (and succeeded) the agent stops without another model call.
 * - read:   returns text the model needs to write its answer.
 */
export type ToolKind = "action" | "read";

export type RegisteredTool = {
  tool: DynamicStructuredTool;
  kind: ToolKind;
  /** Lowest tier that can see/use the tool. Tools keep their own checks too. */
  minTier: Tier;
};

export const TOOL_REGISTRY: RegisteredTool[] = [
  // Everyone
  { tool: playSongTool, kind: "action", minTier: "member" },
  { tool: pauseOrResumeSongTool, kind: "action", minTier: "member" },
  { tool: skipSongTool, kind: "action", minTier: "member" },
  { tool: viewSongQueueTool, kind: "action", minTier: "member" },
  { tool: lyricsTool, kind: "action", minTier: "member" },
  { tool: managePlaylistsTool, kind: "action", minTier: "member" },
  { tool: sendMessageTool, kind: "action", minTier: "member" },
  // start/status for anyone; stop is checked inside the tool.
  { tool: manageMinecraftTool, kind: "action", minTier: "member" },
  { tool: webSearchTool, kind: "read", minTier: "member" },
  { tool: fetchPageTool, kind: "read", minTier: "member" },
  { tool: readChannelTool, kind: "read", minTier: "member" },
  { tool: manageMemoryTool, kind: "read", minTier: "member" },
  { tool: manageRemindersTool, kind: "read", minTier: "member" },

  // Equality role / server admins
  { tool: listContactsTool, kind: "action", minTier: "trusted" },
  { tool: manageContactTool, kind: "action", minTier: "trusted" },
  { tool: createGroupTool, kind: "action", minTier: "trusted" },
  { tool: manageUserGroupTool, kind: "action", minTier: "trusted" },
  { tool: listUserGroupsTool, kind: "action", minTier: "trusted" },
  { tool: pingGroupTool, kind: "action", minTier: "trusted" },
  { tool: totalCostTool, kind: "action", minTier: "trusted" },

  // Bot owner
  { tool: manageToneListTool, kind: "action", minTier: "owner" },
  { tool: openPullRequestTool, kind: "action", minTier: "owner" },
];

export const TOOLS_BY_NAME = new Map(
  TOOL_REGISTRY.map((entry) => [entry.tool.name, entry]),
);
