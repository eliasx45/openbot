import { type AgentTask, LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import {
  PLANNER_LIMITS,
  type PlannerApplyResult,
  type PlannerChangedEvent,
  type PlannerOp,
  type PlannerTask,
  type PlannerUndoInput,
} from "@openbot/contracts/planner";
import { onScopedAgentEvent } from "../../agent-event-hub";

const MAX_PAGES = 200;

export interface PlannerTasksHost {
  listAll(): Promise<PlannerTask[]>;
  byIds(ids: readonly string[]): Promise<PlannerTask[]>;
  apply(op: PlannerOp, groupId: string): Promise<PlannerApplyResult>;
  undo(input: PlannerUndoInput): Promise<PlannerApplyResult>;
  agentTasks(agentId: string): Promise<AgentTask[]>;
  onChanged(listener: (event: PlannerChangedEvent) => void): () => void;
}

export function desktopPlannerTasksHost(): PlannerTasksHost {
  const api = () => window.openbot.planner;
  return {
    async listAll() {
      const tasks: PlannerTask[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const result = await api().listTasks({
          includeDone: true,
          limit: PLANNER_LIMITS.page,
          ...(cursor === undefined ? {} : { cursor }),
        });
        tasks.push(...result.tasks);
        if (result.next === null) break;
        cursor = result.next;
      }
      return tasks;
    },
    async byIds(ids) {
      const tasks: PlannerTask[] = [];
      for (let start = 0; start < ids.length; start += PLANNER_LIMITS.page) {
        const slice = ids.slice(start, start + PLANNER_LIMITS.page);
        const result = await api().listTasks({ ids: slice, includeDone: true, limit: PLANNER_LIMITS.page });
        tasks.push(...result.tasks);
      }
      return tasks;
    },
    apply: (op, groupId) => api().apply({ op, groupId }),
    undo: (input) => api().undo(input),
    agentTasks: async (agentId) => (await window.openbot.agent.listTasks(agentId, LOCAL_SERVER_ID)).tasks,
    onChanged(listener) {
      return onScopedAgentEvent(window.openbot.agent, (scoped) => {
        if (scoped.serverId === LOCAL_SERVER_ID && scoped.event.type === "planner-changed") listener(scoped.event);
      });
    },
  };
}
