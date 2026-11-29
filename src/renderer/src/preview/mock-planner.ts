import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { DEFAULT_PLANNER_SETTINGS, type PlannerSettings } from "@openbot/contracts/planner";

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
      return { from, to: from, overdue: [], due: [], undated: 0, inbox: 0, events: [] };
    },
    search: async () => [],
    apply: refuse,
    undo: refuse,
    history: async () => [],
    proposals: async () => [],
    decide: refuse,
    settings: async () => settings,
    setSettings: async (next) => {
      settings = next;
      return settings;
    },
  };
}
