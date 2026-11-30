// Fork (docs/fork/FEATURES.md, WP-UNDO): undo steps in words, for the History popover and the undo toasts.
import type { UndoLabel, UndoNoun, UndoVerb } from "@openbot/contracts/app-undo";
import type { PlannerActor } from "@openbot/contracts/planner";
import type { AppTranslate } from "@openbot/i18n";
import type { PlannerTaskAgent } from "../planner/planner-tasks-model";

const VERBS = {
  create: "app.undo.verb.create",
  update: "app.undo.verb.update",
  complete: "app.undo.verb.complete",
  reopen: "app.undo.verb.reopen",
  move: "app.undo.verb.move",
  draft: "app.undo.verb.draft",
  trash: "app.undo.verb.trash",
  restore: "app.undo.verb.restore",
  delete: "app.undo.verb.delete",
  change: "app.undo.verb.change",
  editCell: "app.undo.verb.editCell",
  addRow: "app.undo.verb.addRow",
  removeRows: "app.undo.verb.removeRows",
  setProperty: "app.undo.verb.setProperty",
  addProperty: "app.undo.verb.addProperty",
  setLayout: "app.undo.verb.setLayout",
  setNote: "app.undo.verb.setNote",
  setIcon: "app.undo.verb.setIcon",
} as const satisfies Record<UndoVerb, string>;

const NOUNS = {
  task: "app.undo.noun.task",
  event: "app.undo.noun.event",
  note: "app.undo.noun.note",
  view: "app.undo.noun.view",
  item: "app.undo.noun.item",
  row: "app.undo.noun.row",
  cell: "app.undo.noun.cell",
  property: "app.undo.noun.property",
  collection: "app.undo.noun.collection",
} as const satisfies Record<UndoNoun, string>;

/** "Completed “Buy milk”", "Moved 3 tasks", "Edited “price” in Subscriptions". */
export function undoLabelText(t: AppTranslate, label: UndoLabel): string {
  const place = label.place;
  let what: string;
  if (label.verb === "setLayout" || label.verb === "setIcon" || label.verb === "setNote")
    what = place ? t("app.undo.quoted", { title: place }) : t(NOUNS[label.noun], { count: label.count });
  else {
    what = label.title ? t("app.undo.quoted", { title: label.title }) : t(NOUNS[label.noun], { count: label.count });
    if (place) what = t("app.undo.inPlace", { what, place });
  }
  return t(VERBS[label.verb], { what });
}

/** A sync source by name: "Apple Calendar", "Apple Reminders", "Google Calendar". */
export function undoSyncName(t: AppTranslate, source: string): string {
  if (source === "apple-calendar") return t("app.undo.sync.appleCalendar");
  if (source === "apple-reminders") return t("app.undo.sync.appleReminders");
  if (source.startsWith("google")) return t("app.undo.sync.google");
  return t("app.undo.sync.other");
}

/** Who made a change: "You", the bot's name, or the sync source. */
export function undoActorName(t: AppTranslate, actor: PlannerActor, agents: readonly PlannerTaskAgent[]): string {
  if (actor.kind === "user") return t("app.undo.you");
  if (actor.kind === "sync") return undoSyncName(t, actor.source);
  return agents.find((agent) => agent.id === actor.agentId)?.name ?? t("app.undo.someBot");
}
