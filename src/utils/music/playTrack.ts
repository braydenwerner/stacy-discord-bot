import type { PlaylistTrack } from "@/db/playlists";
import { formatErrorForUser } from "@/utils/formatError";
import { truncateMessage } from "@/utils/truncateMessage";
import { QueryType, useMainPlayer } from "discord-player";
import {
  syncQueueRequestMetadata,
  tagTracksWithRequest,
} from "@/utils/music/requestChannel";
import type {
  GuildMember,
  Message,
  TextBasedChannel,
  User,
} from "discord.js";

export type PlayTarget = {
  url?: string | null;
  songName?: string | null;
  artist?: string | null;
};

export type PlayContext = {
  channel: TextBasedChannel;
  member: GuildMember | null;
  user: User;
  /** Original chat message when playback was requested via Stacy chat. */
  requestMessage?: Message;
  reply: (text: string) => Promise<unknown>;
};

export function playTargetFromPlaylistTrack(track: PlaylistTrack): PlayTarget {
  return {
    url: track.url,
    songName: track.title,
    artist: track.artist,
  };
}

export type PlayOutcome =
  | { ok: true; title: string }
  | { ok: false; notFound: true; query: string }
  | { ok: false; notFound?: false };

/** Search text for a title/artist pair. "by" hurts YouTube relevance, so it's omitted. */
export function buildSearchQuery(target: PlayTarget): string {
  return [target.songName?.trim(), target.artist?.trim()]
    .filter(Boolean)
    .join(" ");
}

/**
 * Searches and plays a track. With `replyOnNotFound: false` an empty search
 * result is returned to the caller instead of posting "Couldn't find that song."
 */
export async function playTrack(
  ctx: PlayContext,
  target: PlayTarget,
  { replyOnNotFound = true }: { replyOnNotFound?: boolean } = {},
): Promise<PlayOutcome> {
  const voiceChannel = ctx.member?.voice?.channel;
  if (!voiceChannel) {
    await ctx.reply("You need to be in a voice channel to play music!");
    return { ok: false };
  }

  const url = target.url?.trim() || undefined;
  const query = buildSearchQuery(target);

  if (!url && !query) {
    await ctx.reply("Nothing to play — provide a title or URL.");
    return { ok: false };
  }

  try {
    const player = useMainPlayer();
    const searchResult = await player.search(url || query, {
      searchEngine: url ? QueryType.AUTO : QueryType.YOUTUBE_SEARCH,
      fallbackSearchEngine: QueryType.YOUTUBE_SEARCH,
      requestedBy: ctx.user,
    });

    if (!searchResult?.tracks?.length) {
      if (replyOnNotFound) await ctx.reply("Couldn't find that song.");
      return { ok: false, notFound: true, query: url || query };
    }

    tagTracksWithRequest(searchResult.tracks, ctx);
    const existingQueue = player.nodes.get(voiceChannel.guild.id);
    if (existingQueue) {
      syncQueueRequestMetadata(existingQueue, ctx);
    }

    const { track, queue } = await player.play(voiceChannel, searchResult, {
      nodeOptions: {
        metadata: {
          channel: ctx.channel,
          member: ctx.member,
          requestMessage: ctx.requestMessage,
        },
      },
    });

    if (!track) {
      await ctx.reply("Failed to play song.");
      return { ok: false };
    }

    syncQueueRequestMetadata(queue, ctx);
    tagTracksWithRequest(searchResult.tracks, ctx);

    return { ok: true, title: `${track.title} by ${track.author}` };
  } catch (error) {
    console.error("[music] playTrack failed:", error);
    await ctx.reply(formatErrorForUser(error));
    return { ok: false };
  }
}

export function playContextFromMessage(message: Message): PlayContext {
  return {
    channel: message.channel,
    member: message.member,
    user: message.author,
    requestMessage: message,
    reply: (text) => message.reply(truncateMessage(text)),
  };
}
