import { type AgentContextState, contextWindowAssumed } from "../ipc-agent-runtime";

export const CONTEXT_ESTIMATE_CAPABILITY = "context-estimate-v1";

export function contextStatesWithoutEstimates(states: readonly AgentContextState[]): AgentContextState[] {
  return states.map((state) => (state.usage && contextWindowAssumed(state.usage) ? { ...state, usage: null } : state));
}
