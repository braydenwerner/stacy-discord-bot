import { getDb } from "@/db/database";

/** Budgets reset at midnight Pacific, matching how the server reads time. */
export function pacificDay(date = new Date()): string {
  return date.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

export function addUserUsage(
  userId: string,
  inputTokens: number,
  outputTokens: number,
): void {
  getDb()
    .prepare(
      `INSERT INTO user_daily_usage (user_id, day, input_tokens, output_tokens, model_calls)
       VALUES (?, ?, ?, ?, 1)
       ON CONFLICT (user_id, day) DO UPDATE SET
         input_tokens = input_tokens + excluded.input_tokens,
         output_tokens = output_tokens + excluded.output_tokens,
         model_calls = model_calls + 1`,
    )
    .run(userId, pacificDay(), inputTokens, outputTokens);
}

/** Total (input + output) tokens the user has spent today. */
export function getUserTokensToday(userId: string): number {
  const row = getDb()
    .prepare(
      "SELECT input_tokens + output_tokens AS total FROM user_daily_usage WHERE user_id = ? AND day = ?",
    )
    .get(userId, pacificDay()) as { total: number } | undefined;
  return row?.total ?? 0;
}
