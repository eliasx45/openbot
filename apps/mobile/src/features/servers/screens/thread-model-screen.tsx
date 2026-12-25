import type { AgentTask, AgentTasksSnapshot, ThreadModelChoice } from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { OwnModelSection } from "@/features/agents/components/own-model-section";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { DRAFT_THREAD_ID } from "@/features/chat/components/chat-thread-menu";
import { useDraftThreadModel, useDraftThreadModels } from "@/features/servers/model/draft-thread-model";
import { SettingsContent, SettingsNote } from "@/features/settings/components/settings-content";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { showsOnline } from "@/features/workspace/model/server-status";
import { useText } from "@/shared/lib/text";

function withThreadModel(task: AgentTask, model: ThreadModelChoice | null): AgentTask {
  const { model: _previous, ...rest } = task;
  return model ? { ...rest, model } : rest;
}

export function ThreadModelScreen() {
  const { t, errorMessage } = useText();
  const { serverId, agentId, taskId } = useLocalSearchParams<{ serverId: string; agentId: string; taskId: string }>();
  const isDraft = taskId === DRAFT_THREAD_ID;
  const queryScope = useQueryScope();
  const queryClient = useQueryClient();
  const { loadAgentTasks, setThreadModel } = useMobileWorkspaceActions();
  const online = useMobileWorkspaceSelector((workspace) =>
    workspace.servers.some((server) => server.id === serverId && showsOnline(server)),
  );
  const supported = useMobileWorkspaceSelector((workspace) => workspace.canUseThreadModels(serverId));
  const draftModel = useDraftThreadModel(serverId, agentId);
  const chooseDraft = useDraftThreadModels((state) => state.choose);
  const [pending, setPending] = useState(false);
  const queryKey = queryKeys.agentTasks(queryScope, serverId, agentId);
  const list = useQuery({
    queryKey,
    enabled: online && !isDraft,
    retry: false,
    queryFn: () => loadAgentTasks(agentId, serverId),
  });
  const task = list.data?.tasks.find((item) => item.id === taskId);

  function save(model: ThreadModelChoice | null) {
    if (isDraft) {
      chooseDraft(serverId, agentId, model);
      return;
    }
    setPending(true);
    setThreadModel({ agentId, taskId, model }, serverId)
      .then((saved) =>
        queryClient.setQueryData<AgentTasksSnapshot>(queryKey, (stored) =>
          stored
            ? {
                ...stored,
                tasks: stored.tasks.map((entry) => (entry.id === taskId ? withThreadModel(entry, saved) : entry)),
              }
            : stored,
        ),
      )
      .catch((cause: unknown) => {
        const title = t("mobile.agent.host.failed");
        showFailureAlert(cause, "team", title, errorMessage(cause, title));
      })
      .finally(() => setPending(false));
  }

  return (
    <SettingsContent>
      {!online ? (
        <SettingsNote>{t("mobile.server.threads.offline")}</SettingsNote>
      ) : !supported ? (
        <SettingsNote>{t("mobile.server.threads.unsupported")}</SettingsNote>
      ) : isDraft || task ? (
        <OwnModelSection
          agentId={agentId}
          serverId={serverId}
          title={t("mobile.chat.threads.modelScope")}
          own={isDraft ? draftModel : (task?.model ?? null)}
          disabled={pending}
          onSave={save}
          onOpenPicker={() => router.push("/thread-model/model-picker")}
        />
      ) : list.isPending ? null : (
        <SettingsNote>{t("mobile.server.threads.notFound")}</SettingsNote>
      )}
    </SettingsContent>
  );
}
