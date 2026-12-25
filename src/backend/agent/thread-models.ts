import type { AgentSummary } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { AgentSettingsRefused } from "./agent-settings-refused";
import { LaneModels, type LaneModelsOptions } from "./lane-models";

export class ThreadModels extends LaneModels {
  constructor(options: LaneModelsOptions) {
    super(options, {
      models: "agent_thread_models",
      lanes: "projection_agent_threads",
      key: "thread_id",
      openLanes: "lane.archived_at IS NULL",
      gone: () => sourceText("error.backend.threadNotFound"),
      error: AgentSettingsRefused,
    });
  }

  leavesAgent(threadId: string): boolean {
    return this.lastRanOwnModel(threadId) || this.choice(threadId) !== null;
  }

  override lastRunAgent(agent: AgentSummary, threadId: string, sessionThreadId: string | null): AgentSummary {
    return this.leavesAgent(threadId) ? super.lastRunAgent(agent, threadId, sessionThreadId) : agent;
  }
}
