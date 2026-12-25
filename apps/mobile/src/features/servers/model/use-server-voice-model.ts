import {
  type HostVoiceLanguageInput,
  type HostVoiceModel,
  type HostVoiceModelChange,
  type LocalVoiceModelInfo,
  VOICE_MODELS,
} from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";

const DOWNLOAD_POLL_MS = 1_000;

export function serverVoiceModels(snapshot: HostVoiceModel): LocalVoiceModelInfo[] {
  return VOICE_MODELS.flatMap((model) => {
    if (model.kind !== "local") return [];
    const status = snapshot.models.find((entry) => entry.modelId === model.id);
    return status && (!model.retired || model.id === snapshot.modelId || status.phase !== "missing") ? [model] : [];
  });
}

export function useServerVoiceModel(serverId: string) {
  const available = useMobileWorkspaceSelector((workspace) => workspace.canManageServerVoiceModel(serverId));
  const { loadServerVoiceModel, changeServerVoiceModel, setServerVoiceLanguage } = useMobileWorkspaceActions();
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const queryKey = queryKeys.serverVoiceModel(queryScope, serverId);
  const query = useQuery({
    queryKey,
    enabled: available,
    retry: false,
    staleTime: 0,
    queryFn: () => loadServerVoiceModel(serverId),
    refetchInterval: (current) =>
      current.state.data?.models.some((model) => model.phase === "downloading") ? DOWNLOAD_POLL_MS : false,
  });
  const store = async (request: Promise<HostVoiceModel>): Promise<HostVoiceModel> => {
    const saved = await request;
    await queryClient.cancelQueries({ queryKey, exact: true });
    queryClient.setQueryData(queryKey, saved);
    return saved;
  };
  return {
    available,
    query,
    change: (change: HostVoiceModelChange) => store(changeServerVoiceModel(change, serverId)),
    setLanguage: (input: HostVoiceLanguageInput) => store(setServerVoiceLanguage(input, serverId)),
  };
}
