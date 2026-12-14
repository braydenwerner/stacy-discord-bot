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

export type UserSpendRow = {
  user_id: string;
  input_tokens: number;
  output_tokens: number;
  model_calls: number;
};

/** Per-user token totals from `sinceDay` (Pacific yyyy-mm-dd) onward, biggest first. */
export function getUserSpendSince(sinceDay: string): UserSpendRow[] {
  return getDb()
    .prepare(
      `SELECT user_id,
              SUM(input_tokens) AS input_tokens,
              SUM(output_tokens) AS output_tokens,
              SUM(model_calls) AS model_calls
       FROM user_daily_usage
       WHERE day >= ?
       GROUP BY user_id
       ORDER BY SUM(input_tokens) + SUM(output_tokens) * 5 DESC`,
    )
    .all(sinceDay) as UserSpendRow[];
}

/** Earliest day with per-user tracking, or null if nothing is recorded yet. */
export function getFirstTrackedDay(): string | null {
  const row = getDb()
    .prepare("SELECT MIN(day) AS day FROM user_daily_usage")
    .get() as { day: string | null } | undefined;
  return row?.day ?? null;
}
