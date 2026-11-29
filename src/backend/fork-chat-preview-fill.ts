import type { ConversationMessage } from "@openbot/contracts/ipc";

/**
 * Fork (docs/fork/FEATURES.md, "Sidebar previews from the chat"): the text a chat preview shows when the
 * stored one is empty: the newest reply or request that is a plain message. Tool steps, markers and
 * system rows never stand in for it.
 */
export function latestPreviewText(messages: readonly ConversationMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.text.trim() === "") continue;
    if (message.author === "assistant" && (message.itemType ?? "agentMessage") === "agentMessage") return message.text;
    if (message.author === "user" && (message.source ?? "user") === "user") return message.text;
  }
  return null;
}
