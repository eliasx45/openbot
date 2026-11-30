// Fork (docs/fork/FEATURES.md, WP-UNDO): the History button on planner pages. Its popover lists recent changes
// (you, bots, sync) from the planner journal and your Collections edits; a click undoes that change (or redoes
// an undone one), refused when newer changes touched the same items. Its Trash tab restores trashed tasks,
// events and notes.
import type { PlannerTrashItem, UndoStep } from "@openbot/contracts/app-undo";
import { isPlannerChangedEvent } from "@openbot/contracts/planner";
import { History, IconButton } from "@openbot/ui";
import type { AgentProfile } from "@openbot/ui/data";
import type { PlannerTaskAgent } from "@openbot/ui/features/planner/planner-tasks-model";
import { UndoHistoryPanel, type UndoHistoryTab } from "@openbot/ui/features/undo/UndoHistoryPanel";
import { AnchoredPopover } from "@openbot/ui/planner-motion/AnchoredPopover";
import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, onCleanup } from "solid-js";
import { actionToast } from "../../action-toast";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { appUndo, dismissUndoToasts, showUndoOutcome } from "./app-undo";

const LIMIT = 60;

export function UndoHistoryButton(props: { agents: readonly AgentProfile[]; initialTab?: UndoHistoryTab }) {
  const { t } = useText();
  const agents = createMemo((): PlannerTaskAgent[] =>
    props.agents.map((agent) => ({ id: agent.id, name: agent.name, avatar: agent })),
  );
  const [open, setOpen] = createSignal(false);
  const [steps, setSteps] = createSignal<UndoStep[]>([]);
  const [trash, setTrash] = createSignal<PlannerTrashItem[]>([]);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  let reads = 0;
  let stop: (() => void) | null = null;

  const load = async () => {
    const api = window.openbot;
    const current = ++reads;
    const [planner, collections, trashed] = await Promise.all([
      api.planner.steps({ limit: LIMIT }).catch(() => []),
      api.collections ? api.collections.steps({ limit: LIMIT }).catch(() => []) : Promise.resolve([]),
      api.planner.trash({ limit: LIMIT }).catch(() => []),
    ]);
    if (current !== reads) return;
    setSteps([...planner, ...collections].sort((left, right) => (left.at < right.at ? 1 : -1)).slice(0, LIMIT));
    setTrash(trashed);
  };

  const watch = () => {
    stop?.();
    const offPlanner = onScopedAgentEvent(window.openbot.agent, (scoped) => {
      const type = scoped.event.type;
      if (isPlannerChangedEvent(scoped.event) || type === "shared-tables-changed") void load();
    });
    stop = offPlanner;
  };

  const setShown = (next: boolean) => {
    setOpen(next);
    if (next) {
      dismissUndoToasts();
      void load();
      watch();
    } else {
      stop?.();
      stop = null;
    }
  };
  onCleanup(() => stop?.());

  const onStep = async (step: UndoStep) => {
    if (!step.undoable) {
      const source = step.actor.kind === "sync" ? step.actor.source : "";
      showUndoOutcome(
        {
          status: "refused",
          reason: "sync",
          message: "",
          step,
          keptSync: source ? [source] : [],
        },
        "undo",
      );
      return;
    }
    setBusy(step.id);
    try {
      await appUndo.step(step.source, step.id, step.state === "undone" ? "redo" : "undo");
    } finally {
      setBusy(null);
      void load();
    }
  };

  const onRestore = async (item: PlannerTrashItem) => {
    setBusy(item.id);
    try {
      const result = await window.openbot.planner.apply({
        op: { kind: "restore", entity: item.entity, ids: [item.id] },
        groupId: `history:${crypto.randomUUID()}`,
      });
      if (result.status === "applied") {
        const groupId = result.change.groupId;
        actionToast.success(t("app.undo.restored", { what: t("app.undo.quoted", { title: item.title }) }), {
          action: { label: t("app.undo.undo"), onClick: () => void appUndo.step("planner", groupId, "undo") },
        });
      }
    } catch (error) {
      actionToast.error(t("app.undo.failed"), { description: error instanceof Error ? error.message : undefined });
    } finally {
      setBusy(null);
      void load();
    }
  };

  return (
    <>
      <span class="undo-history-anchor" ref={setAnchor}>
        <IconButton
          variant="ghost"
          label={t("app.undo.history")}
          aria-expanded={open() ? "true" : "false"}
          onClick={() => setShown(!open())}
        >
          <History aria-hidden="true" />
        </IconButton>
      </span>
      <AnchoredPopover
        open={open()}
        onOpenChange={setShown}
        anchor={anchor()}
        placement="bottom-end"
        label={t("app.undo.historyLabel")}
        class="undo-history-popover"
      >
        <UndoHistoryPanel
          steps={steps()}
          trash={trash()}
          agents={agents()}
          busyId={busy()}
          initialTab={props.initialTab}
          onStep={(step) => void onStep(step)}
          onRestore={(item) => void onRestore(item)}
        />
      </AnchoredPopover>
    </>
  );
}
