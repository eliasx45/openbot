// Fork (docs/fork/FEATURES.md, WP-UNDO): the History popover's body. Recent changes with who made them (you, a
// bot, a sync), newest first; clicking one undoes it (or redoes an undone one). The Trash tab restores trashed
// tasks, events and notes. Rows change in one frame (REPORT §3a: no list animation); only the tab pill moves.
import type { PlannerTrashItem, UndoStep } from "@openbot/contracts/app-undo";
import type { JSX } from "@solidjs/web";
import { createSignal, For, Match, Show, Switch } from "solid-js";
import { Button, CalendarDays, CircleCheck, Redo2, RefreshCw, StickyNote, Undo2, UserRound } from "../..";
import { FusedTabs } from "../../planner-motion/FusedTabs";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import type { PlannerTaskAgent } from "../planner/planner-tasks-model";
import { undoActorName, undoLabelText } from "./undo-text";

export type UndoHistoryTab = "changes" | "trash";

export interface UndoHistoryPanelProps {
  steps: readonly UndoStep[];
  trash: readonly PlannerTrashItem[];
  agents: readonly PlannerTaskAgent[];
  /** The step or trashed item being undone or restored now. */
  busyId?: string | null | undefined;
  initialTab?: UndoHistoryTab | undefined;
  onStep: (step: UndoStep) => void;
  onRestore: (item: PlannerTrashItem) => void;
  /** Today, for times: "09:41" today, "28 Nov" before. */
  now?: Date | undefined;
}

function sameDay(left: Date, right: Date): boolean {
  return left.toDateString() === right.toDateString();
}

export function UndoActorAvatar(props: { step: Pick<UndoStep, "actor">; agents: readonly PlannerTaskAgent[] }) {
  const agent = () => {
    const actor = props.step.actor;
    return actor.kind === "agent" ? props.agents.find((entry) => entry.id === actor.agentId) : undefined;
  };
  return (
    <span class="undo-actor" data-actor={props.step.actor.kind} aria-hidden="true">
      <Switch>
        <Match when={props.step.actor.kind === "user"}>
          <UserRound />
        </Match>
        <Match when={props.step.actor.kind === "sync"}>
          <RefreshCw />
        </Match>
        <Match when={props.step.actor.kind === "agent"}>
          <AgentAvatar
            agent={agent()?.avatar}
            seed={agent()?.avatar ? undefined : props.step.actor.kind === "agent" ? props.step.actor.agentId : "agent"}
            motion="idle"
          />
        </Match>
      </Switch>
    </span>
  );
}

const TRASH_ICONS: Record<PlannerTrashItem["entity"], () => JSX.Element> = {
  task: () => <CircleCheck />,
  event: () => <CalendarDays />,
  note: () => <StickyNote />,
};

export function UndoHistoryPanel(props: UndoHistoryPanelProps): JSX.Element {
  const { t, format } = useText();
  const [tab, setTab] = createSignal<UndoHistoryTab>(props.initialTab ?? "changes");
  const time = (iso: string) => {
    const at = new Date(iso);
    return sameDay(at, props.now ?? new Date())
      ? format.date(at, { hour: "numeric", minute: "2-digit" })
      : format.date(at, { month: "short", day: "numeric" });
  };
  const stepRow = (step: UndoStep) => {
    const label = () => undoLabelText(t, step.label);
    const actor = () => undoActorName(t, step.actor, props.agents);
    const action = () => (step.state === "undone" ? t("app.undo.redoThis") : t("app.undo.undoThis"));
    return (
      <li class="undo-row" data-state={step.state} data-actor={step.actor.kind}>
        <Button
          variant="ghost"
          class="undo-row-button"
          aria-label={step.undoable ? `${action()}: ${label()}` : `${label()} · ${t("app.undo.syncBadge")}`}
          aria-busy={props.busyId === step.id ? "true" : undefined}
          onClick={() => props.onStep(step)}
        >
          <UndoActorAvatar step={step} agents={props.agents} />
          <span class="undo-row-text">
            <span class="undo-row-label">{label()}</span>
            <span class="undo-row-meta">
              {actor()} · {time(step.at)}
              <Show when={step.approved}>
                {" · "}
                {t("app.undo.approvedBadge")}
              </Show>
              <Show when={!step.undoable}>
                {" · "}
                {t("app.undo.syncBadge")}
              </Show>
              <Show when={step.undoable && step.state === "undone"}>
                {" · "}
                {t("app.undo.undoneBadge")}
              </Show>
            </span>
          </span>
          <Show when={step.undoable}>
            <span class="undo-row-action" aria-hidden="true">
              {step.state === "undone" ? <Redo2 /> : <Undo2 />}
            </span>
          </Show>
        </Button>
      </li>
    );
  };
  return (
    <div class="undo-history">
      <FusedTabs
        label={t("app.undo.history")}
        value={tab()}
        onChange={(id) => setTab(id === "trash" ? "trash" : "changes")}
        tabs={[
          { id: "changes", label: t("app.undo.changesTab") },
          { id: "trash", label: t("app.undo.trashTab") },
        ]}
      >
        <div class="undo-history-body">
          <Show
            when={tab() === "changes"}
            fallback={
              <Show when={props.trash.length > 0} fallback={<p class="undo-empty">{t("app.undo.trashEmpty")}</p>}>
                <ul class="undo-list" aria-label={t("app.undo.trashTab")}>
                  <For each={props.trash}>
                    {(item) => (
                      <li class="undo-row" data-entity={item.entity}>
                        <span class="undo-row-plain">
                          <span class="undo-actor" aria-hidden="true">
                            {TRASH_ICONS[item.entity]()}
                          </span>
                          <span class="undo-row-text">
                            <span class="undo-row-label">{item.title}</span>
                            <span class="undo-row-meta">{t("app.undo.trashedAt", { time: time(item.trashedAt) })}</span>
                          </span>
                          <Button
                            size="xs"
                            variant="secondary"
                            loading={props.busyId === item.id}
                            onClick={() => props.onRestore(item)}
                          >
                            {t("app.undo.restore")}
                          </Button>
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            }
          >
            <Show when={props.steps.length > 0} fallback={<p class="undo-empty">{t("app.undo.empty")}</p>}>
              <ul class="undo-list" aria-label={t("app.undo.changesTab")}>
                <For each={props.steps}>{(step) => stepRow(step)}</For>
              </ul>
            </Show>
          </Show>
        </div>
      </FusedTabs>
    </div>
  );
}
