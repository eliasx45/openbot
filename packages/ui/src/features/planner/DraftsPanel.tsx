import type { AvatarColor, AvatarHue } from "@openbot/contracts/ipc";
import type { TaskDraft } from "@openbot/contracts/planner";
import { Button, Check, CircleCheck, LoaderCircle, SquareArrowOutUpRight, X } from "@openbot/ui";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { LineSkeleton } from "@openbot/ui/planner-motion/LineSkeleton";
import { createMemo, For, Show } from "solid-js";
import { useText } from "../../text";
import { draftActive } from "./task-card-format";

/**
 * Fork (docs/fork/FEATURES.md #150): the drafts of a task side by side (Elias's Q2: columns with Accept on
 * each). Each column is one bot's side thread: its state ring, summary, confidence and the result. Accept one,
 * and the others are discarded in the same step.
 */

export interface DraftsPanelAgent {
  id: string;
  name: string;
  avatarSeed: string;
  avatarHue: AvatarHue | null;
  avatarColor?: AvatarColor | null;
  avatarUrl: string | null;
}

const STATE_KEYS = {
  queued: "app.plannerTask.draftQueued",
  running: "app.plannerTask.draftRunning",
  ready: "app.plannerTask.draftReady",
  failed: "app.plannerTask.draftFailed",
  accepted: "app.plannerTask.draftAccepted",
  discarded: "app.plannerTask.draftDiscarded",
} as const satisfies Record<TaskDraft["state"], string>;

/** The draft's text without the summary line it starts with (a bot's plain answer is both). */
function draftBody(draft: TaskDraft): string | undefined {
  const content = draft.contentMd?.trim();
  const summary = draft.summary?.trim();
  if (!content) return undefined;
  if (!summary || !content.startsWith(summary)) return content;
  return content.slice(summary.length).trim() || undefined;
}

export function DraftsPanel(props: {
  drafts: readonly TaskDraft[];
  agents: readonly DraftsPanelAgent[];
  busy?: boolean | undefined;
  onAccept: (draftId: string) => void;
  onOpenRun?: ((draft: TaskDraft) => void) | undefined;
}) {
  const { t } = useText();
  const decided = createMemo(() => props.drafts.some((draft) => draft.state === "accepted"));
  return (
    <section class="planner-drafts" aria-label={t("app.plannerTask.drafts")}>
      <div class="planner-drafts-grid" style={{ "--planner-draft-columns": String(Math.min(props.drafts.length, 4)) }}>
        <For each={props.drafts}>
          {(draft) => {
            const agent = () => props.agents.find((entry) => entry.id === draft.agentId);
            return (
              <article class="planner-draft" data-state={draft.state}>
                <header class="planner-draft-head">
                  <Show when={agent()}>{(bot) => <AgentAvatar agent={bot()} class="planner-task-avatar" />}</Show>
                  <span class="planner-draft-name">{agent()?.name ?? draft.agentId}</span>
                  <span class="planner-draft-state" role="status">
                    <Show when={draftActive(draft)}>
                      <LoaderCircle class="planner-task-spin" aria-hidden="true" />
                    </Show>
                    <Show when={draft.state === "ready"}>
                      <CircleCheck aria-hidden="true" />
                    </Show>
                    <Show when={draft.state === "accepted"}>
                      <Check aria-hidden="true" />
                    </Show>
                    <Show when={draft.state === "failed" || draft.state === "discarded"}>
                      <X aria-hidden="true" />
                    </Show>
                    {t(STATE_KEYS[draft.state])}
                  </span>
                </header>
                <Show when={draftActive(draft)}>
                  <LineSkeleton pending pendingLabel={t(STATE_KEYS[draft.state])}>
                    {""}
                  </LineSkeleton>
                </Show>
                <Show when={draft.summary}>
                  <p class="planner-draft-summary">{draft.summary}</p>
                </Show>
                <Show when={draft.confidence !== undefined}>
                  <span class="planner-draft-confidence">
                    {t("app.plannerTask.confidence", { percent: Math.round((draft.confidence ?? 0) * 100) })}
                  </span>
                </Show>
                <Show when={draftBody(draft)}>{(content) => <div class="planner-draft-content">{content()}</div>}</Show>
                <Show when={draft.files?.length}>
                  <ul class="planner-draft-files">
                    <For each={draft.files}>{(file) => <li>{file}</li>}</For>
                  </ul>
                </Show>
                <footer class="planner-draft-actions">
                  <Show when={props.onOpenRun && draft.threadId}>
                    <Button variant="ghost" size="sm" type="button" onClick={() => props.onOpenRun?.(draft)}>
                      <SquareArrowOutUpRight aria-hidden="true" />
                      {t("app.plannerTask.openRun")}
                    </Button>
                  </Show>
                  <Show when={!decided() && draft.state === "ready"}>
                    <Button
                      variant="default"
                      size="sm"
                      type="button"
                      class="planner-draft-accept"
                      disabled={props.busy}
                      onClick={() => props.onAccept(draft.id)}
                    >
                      {t("app.plannerTask.accept")}
                    </Button>
                  </Show>
                </footer>
              </article>
            );
          }}
        </For>
      </div>
    </section>
  );
}
