/**
 * Fork (docs/fork/FEATURES.md #155, WP-NOTES): what the notes editor needs from the app. The
 * desktop wires it to `window.openbot.planner` (src/renderer/src/features/planner/notes-port.ts); stories use
 * an in-memory planner. Every write is a planner op, so it lands in the planner's undo journal.
 */
import type {
  PlannerApplyResult,
  PlannerChangedEvent,
  PlannerItem,
  PlannerItemRef,
  PlannerNote,
  PlannerNoteLookup,
  PlannerNotePage,
  PlannerNoteQuery,
  PlannerOp,
  PlannerSearchHit,
  PlannerTaskPage,
  PlannerTaskQuery,
  PlannerView,
} from "@openbot/contracts/planner";
import type { NoteMentionKind } from "@openbot/contracts/planner-note-markdown";
import type { PlannerViewEntry } from "@openbot/contracts/planner-views";
import type { PlannerTaskAgent } from "../planner/planner-tasks-model";
import type { PlannerViewsHost } from "../planner/planner-views-model";

export interface NoteApplyOptions {
  groupId?: string | undefined;
  /** Fold into the newest journal entry of the same typing session (see `PlannerApplyOptions.coalesce`). */
  coalesce?: boolean | undefined;
}

/** Something `@` can point at beyond planner items: an agent or a chat. */
export interface NoteMentionable {
  kind: NoteMentionKind;
  id: string;
  label: string;
  hint?: string | undefined;
}

export interface NotesViewsHost {
  host: PlannerViewsHost;
  agents: () => PlannerTaskAgent[];
  /** ↗: the view's own page. */
  openView: (id: string) => void;
  /** An event or a note in the view (tasks open as the note's tasks do). */
  openItem: (entry: PlannerViewEntry) => void;
}

export interface NotesHost {
  notes(query: PlannerNoteQuery): Promise<PlannerNotePage>;
  note(lookup: PlannerNoteLookup): Promise<PlannerNote | null>;
  items(refs: PlannerItemRef[]): Promise<PlannerItem[]>;
  apply(op: PlannerOp, options?: NoteApplyOptions): Promise<PlannerApplyResult>;
  /** The planner's own undo (after the editor's typing history is used up). */
  undo(): Promise<unknown>;
  search(text: string, entities?: PlannerItemRef["entity"][]): Promise<PlannerSearchHit[]>;
  listTasks(query: PlannerTaskQuery): Promise<PlannerTaskPage>;
  /** Saved views, when the views package is in (WP-VIEWS); `[]` otherwise. */
  savedViews(): Promise<PlannerView[]>;
  /** The items a saved view shows, when WP-VIEWS provides a runner; `null` makes the block run it itself. */
  runView?(viewId: string, limit: number): Promise<PlannerItem[] | null>;
  /** Fork (WP-VIEWS): a saved view renders the views package's block (its layout, Save, live runs). */
  views?: NotesViewsHost | undefined;
  mentionables(text: string): Promise<NoteMentionable[]>;
  open(target: { kind: NoteMentionKind; id: string }): void;
  openUrl(url: string): void;
  onChanged(listener: (event: PlannerChangedEvent) => void): () => void;
  /** The chosen task-completion sound (Settings); a checkbox that completes a task plays it. */
  completionSound?: (() => void) | undefined;
  /** Today in the user's time zone, `YYYY-MM-DD`. */
  today(): string;
}
