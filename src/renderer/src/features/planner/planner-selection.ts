import { createRoot, createSignal } from "solid-js";

/**
 * Fork (docs/fork/FEATURES.md #150): the messages a user picked (message menu › Select for /task) as the context
 * of the next `/task` in that chat. Kept per chat: the agent and, for a side thread, its task id.
 */

export function plannerChatKey(agentId: string, agentTaskId: string | null | undefined): string {
  return `${agentId}\u0000${agentTaskId ?? ""}`;
}

const [selected, setSelected] = createRoot(() => createSignal<ReadonlyMap<string, readonly string[]>>(new Map()));

export function plannerSelection(key: string): readonly string[] {
  return selected().get(key) ?? [];
}

export function plannerSelected(key: string, messageId: string): boolean {
  return plannerSelection(key).includes(messageId);
}

export function togglePlannerSelection(key: string, messageId: string): void {
  setSelected((current) => {
    const next = new Map(current);
    const ids = next.get(key) ?? [];
    const changed = ids.includes(messageId) ? ids.filter((id) => id !== messageId) : [...ids, messageId].slice(-50);
    if (changed.length === 0) next.delete(key);
    else next.set(key, changed);
    return next;
  });
}

export function clearPlannerSelection(key: string): void {
  setSelected((current) => {
    if (!current.has(key)) return current;
    const next = new Map(current);
    next.delete(key);
    return next;
  });
}
