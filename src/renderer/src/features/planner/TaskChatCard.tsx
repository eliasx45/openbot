import type { PlannerApplyResult, TaskDraft } from "@openbot/contracts/planner";
import type { AgentMessage, AgentProfile } from "@openbot/ui/data";
import { TaskCard } from "@openbot/ui/features/planner/TaskCard";
import { LineSkeleton } from "@openbot/ui/planner-motion/LineSkeleton";
import { currentText, useText } from "@openbot/ui/text";
import { createMemo, createSignal, Match, Switch } from "solid-js";
import { playTaskCompletionSound } from "../../completion-sound";
import { useConversationViewScope } from "../conversation/conversation-scope";
import { appUndo } from "../undo/app-undo";
import { plannerTask, refreshPlannerTask } from "./planner-live";

/**
 * Fork (docs/fork/FEATURES.md #150): the live task card in a chat. Reads the task from the planner (batched,
 * refreshed by `planner-changed`) and writes only through the planner IPC, as the user.
 */

function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function TaskChatCard(props: {
  taskId: string;
  agents: readonly AgentProfile[];
  onOpenRun?: ((draft: TaskDraft) => void) | undefined;
}) {
  const { t, locale } = useText();
  const task = plannerTask(props.taskId);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [acceptGroup, setAcceptGroup] = createSignal<string | null>(null);
  const agents = createMemo(() =>
    props.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      title: agent.title,
      avatarSeed: agent.avatarSeed,
      avatarHue: agent.avatarHue,
      avatarColor: agent.avatarColor ?? null,
      avatarUrl: agent.avatarUrl ?? null,
    })),
  );
  const run = async (work: () => Promise<PlannerApplyResult | null | undefined>) => {
    if (busy()) return null;
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (failure) {
      setError(currentText().errorMessage(failure, t("app.plannerTask.failed")));
      refreshPlannerTask(props.taskId);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const api = () => window.openbot;
  return (
    <Switch>
      <Match when={task() === undefined}>
        <div class="planner-task-card" aria-busy="true">
          <div class="planner-task-thinking">
            <LineSkeleton pending pendingLabel={t("app.plannerTask.loading")}>
              {""}
            </LineSkeleton>
            <span>{t("app.plannerTask.loading")}</span>
          </div>
        </div>
      </Match>
      <Match when={task() === null}>
        <div class="planner-task-card" data-done="">
          <div class="planner-task-title">{t("app.plannerTask.missing")}</div>
        </div>
      </Match>
      <Match when={task()}>
        {(current) => (
          <TaskCard
            task={current()}
            agents={agents()}
            today={localToday()}
            locale={locale()}
            busy={busy()}
            error={error()}
            onComplete={() => playTaskCompletionSound()}
            onToggleDone={(done) =>
              void run(() => api().planner.apply({ op: { kind: "complete", id: props.taskId, done } }))
            }
            onAssign={(agentId) => void run(() => api().plannerSlash.assign({ taskId: props.taskId, agentId }))}
            onDraft={(agentIds) =>
              void run(() => api().plannerSlash.requestDrafts({ taskId: props.taskId, agentIds, kind: "draft" }))
            }
            onAccept={(draftId) =>
              void run(async () => {
                const result = await api().plannerSlash.acceptDraft({ taskId: props.taskId, draftId });
                if (result.status === "applied") setAcceptGroup(result.change.groupId);
                return result;
              })
            }
            onUndo={
              acceptGroup()
                ? () => {
                    const groupId = acceptGroup();
                    if (!groupId) return;
                    // Fork (WP-UNDO): through the app's one undo manager, which shows what was undone.
                    void appUndo.step("planner", groupId, "undo").then((outcome) => {
                      if (outcome.status === "undone") setAcceptGroup(null);
                    });
                  }
                : undefined
            }
            onOpenRun={props.onOpenRun}
          />
        )}
      </Match>
    </Switch>
  );
}

/** The task card in a side thread or thread view (the `messageCard` chain), or undefined. */
export function useThreadPlannerTaskCard() {
  const { props, channel } = useConversationViewScope();
  return (message: AgentMessage) => {
    const marker = message.actionMarker;
    if (marker?.kind !== "planner-task" || channel) return undefined;
    return (
      <TaskChatCard
        taskId={marker.taskId}
        agents={props.agents}
        onOpenRun={(draft) => {
          if (draft.agentTaskId) props.threads?.side.onToSide(draft.agentTaskId);
        }}
      />
    );
  };
}
