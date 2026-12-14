import { listDueReminders, markReminderDelivered } from "@/db/reminders";
import { truncateMessage } from "@/utils/truncateMessage";
import type { Client } from "discord.js";

const POLL_MS = 30_000;
let timer: NodeJS.Timeout | null = null;

async function deliverDueReminders(client: Client): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  for (const reminder of listDueReminders(now)) {
    // Mark first so a send failure never turns into a reminder spam loop.
    markReminderDelivered(reminder.id, now);
    try {
      const channel = await client.channels.fetch(reminder.channel_id);
      if (!channel?.isSendable()) {
        console.warn(`[reminders] channel ${reminder.channel_id} not sendable; dropped #${reminder.id}`);
        continue;
      }
      await channel.send(
        truncateMessage(`<@${reminder.user_id}> ⏰ Reminder: ${reminder.text}`),
      );
      console.log(`[reminders] delivered #${reminder.id} to user=${reminder.user_id}`);
    } catch (error) {
      console.error(`[reminders] failed to deliver #${reminder.id}:`, error);
    }
  }
}

/** Polls SQLite for due reminders; reminders missed while the bot was down fire on startup. */
export function startReminderWatcher(client: Client): void {
  if (timer) return;
  const tick = () =>
    deliverDueReminders(client).catch((error) =>
      console.error("[reminders] watcher error:", error),
    );
  void tick();
  timer = setInterval(tick, POLL_MS);
  timer.unref?.();
  console.log(`[reminders] watcher started (every ${POLL_MS / 1000}s)`);
}
