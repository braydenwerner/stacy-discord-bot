import type { EmbedBuilder } from "discord.js";

/**
 * Flatten a Discord embed into plain text so the model can read the same data
 * a card shows (title, description, fields, footer).
 */
export function embedToText(embed: EmbedBuilder): string {
  const data = embed.toJSON();
  const parts: string[] = [];
  if (data.title) parts.push(data.title);
  if (data.description) parts.push(data.description);
  for (const field of data.fields ?? []) {
    parts.push(`${field.name}:\n${field.value}`);
  }
  if (data.footer?.text) parts.push(`(${data.footer.text})`);
  return parts.join("\n\n");
}
