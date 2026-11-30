import type { UndoOutcome, UndoState } from "@openbot/contracts/app-undo";
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { DEFAULT_PLANNER_SETTINGS, type PlannerSettings } from "@openbot/contracts/planner";

const EMPTY_UNDO: UndoState = { undo: null, undoAt: null, redo: null, redoAt: null, lastChangeAt: null, keptSync: [] };
const NOTHING: UndoOutcome = {
  status: "refused",
  reason: "nothing",
  message: "There is nothing to undo.",
  keptSync: [],
};

export function mockPlanner(): OpenBotDesktopApi["planner"] {
  let settings: PlannerSettings = DEFAULT_PLANNER_SETTINGS;
  const refuse = async (): Promise<never> => {
    throw new Error("The planner preview has no data to change.");
  };
  return {
    snapshot: async () => ({ revision: 0, pendingProposals: 0 }),
    listTasks: async () => ({ tasks: [], next: null }),
    listEvents: async () => [],
    agenda: async (query) => {
      const from = query.date ?? new Date().toISOString().slice(0, 10);
      const counts = { due: 0, tasks: 0, habits: 0, important: 0, overdue: 0, overdueImportant: 0, events: 0, done: 0 };
      return { from, to: from, overdue: [], due: [], undated: 0, inbox: 0, events: [], counts };
    },
    search: async () => [],
    apply: refuse,
    undo: refuse,
    history: async () => [],
    proposals: async () => [],
    decide: refuse,
    settings: async () => settings,
    calendar: async (query) => ({ from: query.from, to: query.to, events: [], tasks: [], truncated: false }),
    listViews: async () => [],
    runView: async (input) => ({
      viewId: input.id ?? null,
      missing: false,
      today: input.today ?? new Date().toISOString().slice(0, 10),
      total: 0,
      groups: [],
      rows: [],
      offset: 0,
      more: false,
    }),
    habits: async () => ({ today: new Date().toISOString().slice(0, 10), habits: [], dueToday: 0, doneToday: 0 }),
    habitHistory: async (query) => ({ ...query, entries: [] }),
    stats: refuse,
    setSettings: async (next) => {
      settings = next;
      return settings;
    },
    carryOver: refuse,
    notes: async () => ({ notes: [], next: null, tags: [] }),
    note: async () => null,
    undoState: async () => EMPTY_UNDO,
    undoStep: async () => NOTHING,
    redoStep: async () => NOTHING,
    steps: async () => [],
    trash: async () => [],
    items: async (refs) => refs.map(() => null),
    week: async ({ date }) => ({ from: date, to: date, tasks: [], more: 0 }),
    briefing: async ({ kind, date }) => {
      const day = date ?? new Date().toISOString().slice(0, 10);
      const counts = { due: 0, tasks: 0, habits: 0, important: 0, overdue: 0, overdueImportant: 0, events: 0, done: 0 };
      return { kind, date: day, counts, sections: [], message: "Nothing is planned." };
    },
  };
}

/** Fork (docs/fork/FEATURES.md #150): the preview has no planner, so `/task` reports that. */
export function mockPlannerSlash(): OpenBotDesktopApi["plannerSlash"] {
  const refuse = async (): Promise<never> => {
    throw new Error("The planner preview has no data to change.");
  };
  return {
    quickTask: refuse,
    tasks: async () => [],
    requestDrafts: refuse,
    acceptDraft: refuse,
    assign: refuse,
    runs: async () => [],
  };
}
