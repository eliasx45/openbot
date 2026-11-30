// Fork (docs/fork/FEATURES.md, WP-UNDO "Undo everything"): the renderer side of the app-wide undo. One manager
// for the window: ⌘Z / ⇧⌘Z and Edit › Undo / Redo (undo-keys.ts), the undo toast "✓ <what> · Undo · Open"
// (WP-MOTION's FadeToast: fades in from 45 % in 133 ms), a toast when a bot's turn changed the planner, and the
// explanations when a step is refused (synced changes are never undone; newer changes on the same items).
import type { UndoOutcome, UndoSource, UndoStep } from "@openbot/contracts/app-undo";
import { isPlannerChangedEvent, type PlannerActor } from "@openbot/contracts/planner";
import { CircleCheck, Redo2, toast, Undo2 } from "@openbot/ui";
import type { PlannerTaskAgent } from "@openbot/ui/features/planner/planner-tasks-model";
import { undoActorName, undoLabelText, undoSyncName } from "@openbot/ui/features/undo/undo-text";
import { FadeToast, type FadeToastAction } from "@openbot/ui/planner-motion/FadeToast";
import { currentText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { actionToast, withFadeIn } from "../../action-toast";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { installUndoKeys } from "./undo-keys";
import { createUndoManager, type UndoDirection, type UndoPorts } from "./undo-manager";

const TOAST_MS = 6_000;
const BOT_TOAST_DELAY_MS = 250;

export interface AppUndoContext {
  agents: () => readonly PlannerTaskAgent[];
  enabled: () => boolean;
  open: (step: UndoStep) => void;
}

let context: AppUndoContext = { agents: () => [], enabled: () => false, open: () => undefined };

function ports(): UndoPorts {
  const api = typeof window === "undefined" ? undefined : window.openbot;
  if (!api?.planner) return {};
  return { planner: api.planner, ...(api.collections ? { collections: api.collections } : {}) };
}

const manager = createUndoManager(ports, (outcome, direction) => showUndoOutcome(outcome, direction));

/** The app's undo: ⌘Z, a toast's Undo, History. */
export const appUndo = {
  run: (direction: UndoDirection) => manager.run(direction),
  step: (source: UndoSource, id: string, direction: UndoDirection = "undo") => manager.step(source, id, direction),
};

const shownToasts = new Set<string | number>();
const REFUSED_TOAST = "app-undo-refused";
const stepToastId = (id: string) => `app-undo-step:${id}`;
let lastOutcome: string | null = null;
let outcomes = 0;

/** History opens where the toasts are: it clears them first. */
export function dismissUndoToasts(): void {
  for (const id of shownToasts) toast.dismiss(id);
  toast.dismiss(REFUSED_TOAST);
  shownToasts.clear();
}

function canOpen(step: UndoStep): boolean {
  return step.refs.length > 0 || step.table !== undefined;
}

function stepToast(
  id: string | number,
  step: UndoStep,
  options: { icon: JSX.Element; item: string; actions: FadeToastAction[] },
): string | number {
  const { t } = currentText();
  shownToasts.add(id);
  const actions = [...options.actions];
  if (canOpen(step)) actions.push({ label: t("app.undo.open"), onClick: () => context.open(step) });
  return toast.custom(
    (toastId) => (
      <FadeToast
        class="undo-toast"
        title={undoLabelText(t, step.label)}
        item={options.item}
        icon={options.icon}
        actions={actions.map((action) => ({
          label: action.label,
          onClick: () => {
            toast.dismiss(toastId);
            action.onClick();
          },
        }))}
      />
    ),
    withFadeIn({ id, duration: TOAST_MS }),
  );
}

function syncNames(sources: readonly string[]): string {
  const { t, format } = currentText();
  return format.list([...new Set(sources.map((source) => undoSyncName(t, source)))]);
}

function whoNames(actors: readonly PlannerActor[]): string {
  const { t, format } = currentText();
  return format.list([...new Set(actors.map((actor) => undoActorName(t, actor, context.agents())))]);
}

/** What happened after ⌘Z, ⇧⌘Z, a toast's Undo or a History click, in a toast. */
export function showUndoOutcome(outcome: UndoOutcome, direction: UndoDirection): void {
  const { t } = currentText();
  toast.dismiss(REFUSED_TOAST);
  if (outcome.status === "refused") {
    const sources = outcome.keptSync;
    switch (outcome.reason) {
      case "nothing":
        actionToast.warning(direction === "undo" ? t("app.undo.nothing") : t("app.undo.nothingRedo"), {
          id: REFUSED_TOAST,
        });
        return;
      case "sync": {
        const source = syncNames(
          sources.length > 0
            ? sources
            : (outcome.by ?? []).flatMap((actor) => (actor.kind === "sync" ? [actor.source] : [])),
        );
        const body = outcome.step
          ? outcome.step.undoable
            ? t("app.undo.syncChanged", { source })
            : t("app.undo.syncStep", { source })
          : t("app.undo.syncOnly", { source });
        actionToast.warning(t("app.undo.syncTitle"), { id: REFUSED_TOAST, description: body });
        return;
      }
      case "conflict": {
        const description =
          outcome.step?.source === "collections"
            ? t("app.undo.collectionConflict", { place: outcome.step.table ?? "" })
            : t("app.undo.conflictBody", { who: whoNames(outcome.by ?? [{ kind: "user" }]) });
        actionToast.warning(t("app.undo.conflictTitle"), { id: REFUSED_TOAST, description });
        return;
      }
      case "forbidden":
        actionToast.warning(t("app.undo.forbidden"), { id: REFUSED_TOAST });
        return;
      case "failed":
        actionToast.error(t("app.undo.failed"), { id: REFUSED_TOAST, description: outcome.message });
        return;
    }
  }
  const step = outcome.step;
  const undone = outcome.status === "undone";
  const actor = step.actor.kind === "user" ? null : undoActorName(t, step.actor, context.agents());
  const state = undone ? t("app.undo.undone") : t("app.undo.redone");
  const kept =
    undone && outcome.keptSync.length > 0 ? t("app.undo.keptSync", { source: syncNames(outcome.keptSync) }) : null;
  // A fresh toast in front (an updated one keeps its old place in the stack), and the step's own toast goes:
  // its Undo is spent.
  toast.dismiss(stepToastId(step.id));
  if (lastOutcome !== null) toast.dismiss(lastOutcome);
  lastOutcome = `app-undo:${++outcomes}`;
  stepToast(lastOutcome, step, {
    icon: undone ? <Undo2 /> : <Redo2 />,
    item: kept ?? (actor ? `${state} · ${actor}` : state),
    actions: [
      {
        label: undone ? t("app.undo.redo") : t("app.undo.undo"),
        onClick: () => void appUndo.step(step.source, step.id, undone ? "redo" : "undo"),
      },
    ],
  });
}

/** "✓ <what> · Undo · Open" for a step someone else made (a bot's turn, an applied approval card). */
function showStepToast(step: UndoStep): void {
  const { t } = currentText();
  const actor = undoActorName(t, step.actor, context.agents());
  stepToast(stepToastId(step.id), step, {
    icon: <CircleCheck />,
    item: step.approved ? `${actor} · ${t("app.undo.approvedBadge")}` : actor,
    actions: [{ label: t("app.undo.undo"), onClick: () => void appUndo.step(step.source, step.id, "undo") }],
  });
}

/** Steps that get their own toast: a bot's turn, and your own moves to the Trash. */
function toastWorthy(step: UndoStep): boolean {
  if (step.state !== "done" || !step.undoable) return false;
  if (step.actor.kind === "agent") return true;
  return step.actor.kind === "user" && (step.label.verb === "trash" || step.label.verb === "delete");
}

/**
 * Mounts the window's undo: the keys and menu, and toasts for bots' turns. Call once per window (WorkspaceShell).
 */
export function installAppUndo(next: AppUndoContext): () => void {
  context = next;
  const api = window.openbot;
  const stopKeys = installUndoKeys({
    // With the planner preview off, ⌘Z stays native except on a /task card in a chat (its Accept is undoable).
    enabled: (target) =>
      context.enabled() || (target instanceof Element && target.closest(".planner-task-card") !== null),
    run: (command) => void manager.run(command),
    ...(typeof api.onEditCommand === "function"
      ? { onMenuCommand: (listener: (command: "undo" | "redo") => void) => api.onEditCommand(listener) }
      : {}),
  });
  const groups = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    const wanted = new Set(groups);
    groups.clear();
    void api.planner
      .steps({ limit: 12 })
      .then((steps) => {
        for (const step of steps) if (wanted.has(step.id) && toastWorthy(step)) showStepToast(step);
      })
      .catch(() => undefined);
  };
  const stopEvents = onScopedAgentEvent(api.agent, (scoped) => {
    const event = scoped.event;
    if (!isPlannerChangedEvent(event) || event.changeId === null || event.groupId === null) return;
    if (!context.enabled() || event.groupId.startsWith("undo:") || event.groupId.startsWith("redo:")) return;
    groups.add(event.groupId);
    timer ??= setTimeout(flush, BOT_TOAST_DELAY_MS);
  });
  return () => {
    stopKeys();
    stopEvents();
    if (timer) clearTimeout(timer);
  };
}
