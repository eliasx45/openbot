// Fork (docs/fork/FEATURES.md #155, WP-NOTES): the notes editor's host on the desktop: the
// planner IPC (`window.openbot.planner`, actor = the user), planner-changed events, agents for `@`, and
// navigation to a mentioned agent or chat.
import type { PlannerChangedEvent, PlannerItem, PlannerItemRef } from "@openbot/contracts/planner";
import { PLANNER_ITEMS_FENCE_LIMIT } from "@openbot/contracts/planner-today";
import type { NoteMentionable, NotesHost } from "@openbot/ui/features/notes/notes-host";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { appPort } from "../../app-port";
import { playTaskCompletionSound } from "../../completion-sound";
import { appUndo } from "../undo/app-undo";

interface Agent {
  id: string;
  name: string;
  title?: string;
}

function localDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function desktopNotesHost(options: {
  agents: () => readonly Agent[];
  selectAgent: (agentId: string) => void;
}): NotesHost {
  const planner = () => window.openbot.planner;
  return {
    notes: (query) => planner().notes(query),
    note: (lookup) => planner().note(lookup),
    // `planner:items` (WP-TODAY) takes up to PLANNER_ITEMS_FENCE_LIMIT refs and answers null for a gone item.
    items: async (refs) => {
      const chunks: PlannerItemRef[][] = [];
      for (let start = 0; start < refs.length; start += PLANNER_ITEMS_FENCE_LIMIT)
        chunks.push(refs.slice(start, start + PLANNER_ITEMS_FENCE_LIMIT));
      const answers = await Promise.all(chunks.map((chunk) => planner().items(chunk)));
      return answers.flat().filter((item): item is PlannerItem => item !== null);
    },
    apply: (op, applyOptions) =>
      planner().apply({
        op,
        ...(applyOptions?.groupId ? { groupId: applyOptions.groupId } : {}),
        ...(applyOptions?.coalesce ? { coalesce: true } : {}),
      }),
    // Fork (WP-UNDO): the editor's history is used up, so ⌘Z goes on to the app's one undo (with its toast).
    undo: () => appUndo.run("undo"),
    search: (text, entities) => planner().search({ text, ...(entities ? { entities } : {}), limit: 12 }),
    listTasks: (query) => planner().listTasks(query),
    // WP-VIEWS wires its saved-view list and runner here when it lands; until then the View block offers the
    // built-in views and runs an embedded saved view's query itself (view-runner.ts).
    savedViews: async () => [],
    mentionables: async (text) => {
      const wanted = text.trim().toLowerCase();
      const found: NoteMentionable[] = [];
      for (const agent of options.agents()) {
        if (wanted && !agent.name.toLowerCase().includes(wanted)) continue;
        found.push({ kind: "agent", id: agent.id, label: agent.name, ...(agent.title ? { hint: agent.title } : {}) });
        if (found.length >= 6) break;
      }
      return found;
    },
    open: (target) => {
      if (target.kind === "agent" || target.kind === "chat") options.selectAgent(target.id.split("/")[0] ?? target.id);
    },
    openUrl: (url) => void appPort().openUrl(url),
    onChanged: (listener: (event: PlannerChangedEvent) => void) =>
      onScopedAgentEvent(window.openbot.agent, (scoped) => {
        if (scoped.event.type === "planner-changed") listener(scoped.event);
      }),
    completionSound: () => playTaskCompletionSound(),
    today: () => localDate(),
  };
}
