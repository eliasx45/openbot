import type { AgentProviderRef } from "./agent-providers";

const NARRATION_ITEM_ID = /:(?:narration:\d+|assistant(?::\d+)?|text:\d+)$/u;

const CODEX_MESSAGE_ITEM_ID = /^msg_[0-9a-f]+$/u;

export function isNarrationItemId(id: string | undefined, provider: AgentProviderRef | undefined): boolean {
  if (id === undefined) return false;
  if (NARRATION_ITEM_ID.test(id)) return true;
  return provider === "codex" && CODEX_MESSAGE_ITEM_ID.test(id);
}

// Fork (docs/fork/FEATURES.md #95): an ACP agent's replies in a long turn (Antigravity answers each steer, then
// runs its next tool step) stay in the chat as update bubbles. Upstream (#21390) moves the ACP text before a
// tool step (`<turn>:assistant:N`, and a non-Claude turn's first `<turn>:assistant`) into the collapsed steps;
// the fork shows every narration item, as before #21390.
export function isProgressBubbleItemId(id: string | undefined, provider: AgentProviderRef | undefined): boolean {
  return isNarrationItemId(id, provider);
}

const CONTENT_CHARACTER = /[\p{L}\p{N}]/gu;

export function narrationKey(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function showsNarration(text: string, shown: Set<string>): boolean {
  const key = narrationKey(text);
  if ((key.match(CONTENT_CHARACTER)?.length ?? 0) < 2 || shown.has(key)) return false;
  shown.add(key);
  return true;
}
