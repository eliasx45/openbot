import type { RoutineModelChoice } from "@openbot/contracts/ipc";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { showFailureAlert } from "@/features/analytics/failure-reports";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import { useMobileWorkspaceActions } from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";
import { RetryLine } from "@/shared/components/states/state-views";
import { useText } from "@/shared/lib/text";
import { OwnModelSection } from "./own-model-section";

export function RoutineModelSection({
  agentId,
  serverId,
  routineId,
  disabled,
}: {
  agentId: string;
  serverId: string;
  routineId: string;
  disabled: boolean;
}) {
  const { t, errorMessage } = useText();
  const workspace = useMobileWorkspaceActions();
  const client = useQueryClient();
  const queryScope = useQueryScope();
  const [pending, setPending] = useState(false);
  const queryKey = queryKeys.agentRoutineModels(queryScope, serverId, agentId);
  const saved = useQuery({
    retry: false,
    queryKey,
    queryFn: () => workspace.loadRoutineModels(agentId, serverId),
  });

  if (saved.isError)
    return (
      <View className="px-4">
        <RetryLine
          message={t("mobile.agent.runtime.modelsFailed")}
          retrying={saved.isFetching}
          onRetry={() => void saved.refetch()}
        />
      </View>
    );
  if (!saved.data) return null;

  function save(model: RoutineModelChoice | null) {
    setPending(true);
    workspace
      .setRoutineModel({ agentId, routineId, model }, serverId)
      .then(() => client.invalidateQueries({ queryKey }))
      .catch((cause: unknown) => {
        const title = t("mobile.agent.record.changeFailedTitle");
        showFailureAlert(cause, "routine", title, errorMessage(cause, title));
      })
      .finally(() => setPending(false));
  }

  return (
    <OwnModelSection
      agentId={agentId}
      serverId={serverId}
      title={t("mobile.agent.runtime.model")}
      own={saved.data.find((entry) => entry.routineId === routineId)?.model ?? null}
      disabled={disabled || pending}
      onSave={save}
      onOpenPicker={() =>
        router.push({ pathname: "/agent-info/[agentId]/model-picker", params: { agentId, serverId } })
      }
    />
  );
}
