import type { ThreadModelChoice } from "@openbot/contracts/ipc";
import { create } from "zustand";

const draftKey = (serverId: string, agentId: string) => JSON.stringify([serverId, agentId]);

export const useDraftThreadModels = create<{
  models: ReadonlyMap<string, ThreadModelChoice>;
  choose: (serverId: string, agentId: string, model: ThreadModelChoice | null) => void;
}>((set) => ({
  models: new Map(),
  choose: (serverId, agentId, model) =>
    set(({ models }) => {
      const key = draftKey(serverId, agentId);
      if (!model && !models.has(key)) return { models };
      const next = new Map(models);
      if (model) next.set(key, model);
      else next.delete(key);
      return { models: next };
    }),
}));

export function useDraftThreadModel(serverId: string, agentId: string): ThreadModelChoice | null {
  return useDraftThreadModels((state) => state.models.get(draftKey(serverId, agentId)) ?? null);
}
