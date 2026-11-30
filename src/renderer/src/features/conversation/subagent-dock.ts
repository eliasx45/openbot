import { type ConversationMessage, type ConversationSubagent, currentPlanStep } from "@openbot/contracts/ipc";
import type { AgentMessage } from "@openbot/ui/data";
import type { LiveWorkItem } from "@openbot/ui/features/conversation/LiveWork";
import type { VirtualItem } from "@tanstack/virtual-core";
import { createMemo } from "solid-js";
import { toAgentMessages } from "../../app-message-projection";
import { sameValue } from "./timeline-identity";

export interface SubagentDockDeps {
  rows: () => readonly AgentMessage[];
  drawnRows: () => readonly VirtualItem[];
  scrollElement: () => HTMLElement | undefined;
  hidden: () => boolean;
  /** Fork: what waits for the person now: a question or an approval. */
  waiting?: () => readonly LiveWorkItem[];
}

const working = (subagent: ConversationSubagent) => subagent.status === "running";

/**
 * Fork (docs/fork/FEATURES.md, thread-bugs B3): the live cards of a chat (subagents and plans that are
 * still being written), from its newest snapshot. The host's snapshot always holds them, but the chat
 * loads only a window of its rows: a long turn's card, written hours before the end of the turn, is
 * outside a latest page and outside a window around an older message, and the live-work pills went with it.
 */
export function liveWorkCards(messages: readonly ConversationMessage[], ownerAgentId?: string): AgentMessage[] {
  const live = messages.filter(
    (message) => message.status === "streaming" && ((message.subagents?.length ?? 0) > 0 || message.plan !== undefined),
  );
  return live.length === 0 ? [] : toAgentMessages(live, ownerAgentId);
}

/**
 * Fork (docs/fork/FEATURES.md, thread-bugs B1, vanish-2 V3): the subagent that a pill opens, from the
 * newest row that lists it, in the main chat first and then in each open thread (tab or side panel).
 */
export function findSubagent(
  chats: readonly (readonly { subagents?: readonly ConversationSubagent[] | undefined }[] | undefined)[],
  subagentId: string,
): ConversationSubagent | undefined {
  for (const rows of chats) {
    if (!rows) continue;
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      const found = rows[index]?.subagents?.find((subagent) => subagent.id === subagentId);
      if (found) return found;
    }
  }
  return undefined;
}

/** The rows the dock reads: the chat's rows, then the live cards that the chat has not loaded. */
export function withLiveWorkCards(
  rows: readonly AgentMessage[],
  cards: readonly AgentMessage[] | undefined,
): readonly AgentMessage[] {
  if (!cards?.length) return rows;
  const loaded = new Set(rows.map((row) => row.id));
  const missing = cards.filter((card) => !loaded.has(card.id));
  return missing.length === 0 ? rows : [...missing, ...rows];
}

export function createSubagentDock(deps: SubagentDockDeps) {
  const items = createMemo(
    (): LiveWorkItem[] => {
      const list: LiveWorkItem[] = [];
      const plans = new Map<string, LiveWorkItem>();
      for (const message of deps.rows()) {
        const agentId = message.author === "agent" ? message.senderAgentId : undefined;
        if (message.kind === "subagents")
          for (const subagent of message.subagents ?? [])
            if (working(subagent))
              list.push({
                kind: "subagent",
                key: `${message.id}:${subagent.id}`,
                cardId: message.id,
                agentId,
                subagent,
              });
        if (message.kind === "plan" && message.streaming && message.plan?.steps.length) {
          const steps = message.plan.steps;
          const current = currentPlanStep(message.plan) ?? steps.find((step) => step.status !== "completed");
          plans.set(agentId ?? "", {
            kind: "plan",
            key: message.id,
            cardId: message.id,
            agentId,
            plan: {
              title: message.plan.explanation ?? null,
              done: steps.filter((step) => step.status === "completed").length,
              total: steps.length,
              current: current ? (current.activeText ?? current.text) : null,
            },
          });
        }
      }
      return [...plans.values(), ...list];
    },
    { equals: (left, right) => sameValue(left, right) },
  );
  const combined = createMemo(
    (): readonly LiveWorkItem[] => (deps.hidden() ? [] : [...(deps.waiting?.() ?? []), ...items()]),
    { equals: (left, right) => sameValue(left, right) },
  );
  return {
    update: () => {},
    items: combined,
  };
}
