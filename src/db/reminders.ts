import { getDb } from "@/db/database";

export const MAX_ACTIVE_REMINDERS_PER_USER = 10;

export type Reminder = {
  id: number;
  user_id: string;
  channel_id: string;
  text: string;
  due_at: number; // unix seconds
};

export function listPendingReminders(userId: string): Reminder[] {
  return getDb()
    .prepare(
      "SELECT id, user_id, channel_id, text, due_at FROM reminders WHERE user_id = ? AND delivered_at IS NULL ORDER BY due_at",
    )
    .all(userId) as Reminder[];
}

/** Returns the new reminder id, or null when the user is at the cap. */
export function addReminder(
  userId: string,
  channelId: string,
  text: string,
  dueAt: number,
): number | null {
  if (listPendingReminders(userId).length >= MAX_ACTIVE_REMINDERS_PER_USER) {
    return null;
  }
  const result = getDb()
    .prepare(
      "INSERT INTO reminders (user_id, channel_id, text, due_at) VALUES (?, ?, ?, ?)",
    )
    .run(userId, channelId, text, dueAt);
  return Number(result.lastInsertRowid);
}

export function cancelReminder(userId: string, id: number): boolean {
  const result = getDb()
    .prepare(
      "DELETE FROM reminders WHERE user_id = ? AND id = ? AND delivered_at IS NULL",
    )
    .run(userId, id);
  return result.changes > 0;
}

export function listDueReminders(nowSeconds: number): Reminder[] {
  return getDb()
    .prepare(
      "SELECT id, user_id, channel_id, text, due_at FROM reminders WHERE delivered_at IS NULL AND due_at <= ? ORDER BY due_at LIMIT 50",
    )
    .all(nowSeconds) as Reminder[];
}

export function markReminderDelivered(id: number, nowSeconds: number): void {
  getDb()
    .prepare("UPDATE reminders SET delivered_at = ? WHERE id = ?")
    .run(nowSeconds, id);
}
