import { type AgentBackupModelChoice, isAgentBackupModelChoice } from "./ipc-agents";
import { isIdentifier } from "./ipc-bounded-values";
import { isDynamicRecord } from "./runtime-values";

export type ThreadModelChoice = AgentBackupModelChoice;

export interface SetThreadModelInput {
  agentId: string;
  taskId: string;
  model: ThreadModelChoice | null;
}

export function isNullableThreadModel(value: unknown): value is ThreadModelChoice | null {
  return value === null || isAgentBackupModelChoice(value);
}

export function isSetThreadModelInput(value: unknown): value is SetThreadModelInput {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.agentId) &&
    isIdentifier(value.taskId) &&
    isNullableThreadModel(value.model)
  );
}
