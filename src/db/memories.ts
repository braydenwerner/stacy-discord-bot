import { getDb } from "@/db/database";

export const MAX_MEMORIES_PER_USER = 25;
export const MAX_MEMORY_CHARS = 300;

export type Memory = { id: number; text: string };

export function listMemories(userId: string): Memory[] {
  return getDb()
    .prepare("SELECT id, text FROM user_memories WHERE user_id = ? ORDER BY id")
    .all(userId) as Memory[];
}

/** Returns the new memory id, or null when the user is at the cap. */
export function addMemory(userId: string, text: string): number | null {
  if (listMemories(userId).length >= MAX_MEMORIES_PER_USER) return null;
  const result = getDb()
    .prepare("INSERT INTO user_memories (user_id, text) VALUES (?, ?)")
    .run(userId, text.slice(0, MAX_MEMORY_CHARS));
  return Number(result.lastInsertRowid);
}

export function deleteMemory(userId: string, id: number): boolean {
  const result = getDb()
    .prepare("DELETE FROM user_memories WHERE user_id = ? AND id = ?")
    .run(userId, id);
  return result.changes > 0;
}

export function deleteAllMemories(userId: string): number {
  const result = getDb()
    .prepare("DELETE FROM user_memories WHERE user_id = ?")
    .run(userId);
  return Number(result.changes);
}
