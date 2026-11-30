/**
 * Fork (WP-NOTES): the same editor for a task's notes and a day's note (WP-TODAY embeds `DayNote`). The note
 * is made on the first edit, so opening a task or a day writes nothing.
 * - Task notes: the note's `parentId` is the task and `task.noteId` points back; its to-dos are subtasks.
 * - Day notes: the first note pinned to the day; its to-dos are due that day, its event lines are on it.
 */
import type { PlannerNote, PlannerOp, PlannerTask } from "@openbot/contracts/planner";
import { noteDayTitle, plainTextNoteMarkdown } from "@openbot/contracts/planner-note-markdown";
import type { AppTextKey } from "@openbot/i18n";
import { createSignal, onSettled, Show, untrack } from "solid-js";
import { currentText } from "../../text";
import { NoteEditor } from "./NoteEditor";
import type { NoteExtensionFactory } from "./note-extension";
import type { NoteLineDecorator } from "./note-line-decorations";
import type { NotesHost } from "./notes-host";

const TASK_NOTE_PLACEHOLDER: AppTextKey = "app.notes.taskNotePlaceholder";
const DAY_NOTE_PLACEHOLDER: AppTextKey = "app.notes.dayNotePlaceholder";

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function LazyNote(props: {
  host: NotesHost;
  find: () => Promise<PlannerNote | null>;
  create: (id: string) => PlannerOp;
  emptyBodyMd?: string | undefined;
  date?: string | undefined;
  taskId?: string | undefined;
  placeholder: AppTextKey;
  decorators?: readonly NoteLineDecorator[] | undefined;
  extension?: NoteExtensionFactory | undefined;
  onOpenTask?: ((id: string) => void) | undefined;
  class?: string | undefined;
}) {
  const [note, setNote] = createSignal<PlannerNote | null | undefined>(undefined);
  // WP-MAGIC: the calculator (and AI answers when the note or "everywhere" turns them on); no badge row here.
  const extension = untrack(() => props.extension)?.({ note: () => note() ?? null });
  const decorators = untrack(() => [...(props.decorators ?? []), ...(extension?.decorators ?? [])]);
  let alive = true;
  onSettled(() => {
    void props.find().then((found) => alive && setNote(found));
    return () => {
      alive = false;
    };
  });
  const ensure = async (): Promise<string> => {
    const existing = note() ?? (await props.find());
    if (existing) return existing.id;
    const id = newId();
    const result = await props.host.apply(props.create(id));
    if (result.status !== "applied") throw new Error(currentText().t("app.notes.noteNotMade"));
    return id;
  };
  return (
    <Show when={note() !== undefined}>
      {extension?.layer?.()}
      <NoteEditor
        host={props.host}
        noteId={note()?.id ?? null}
        bodyMd={note()?.bodyMd ?? props.emptyBodyMd ?? ""}
        tags={note()?.tags ?? []}
        date={props.date}
        taskId={props.taskId}
        ensureNote={ensure}
        placeholder={props.placeholder}
        decorators={decorators}
        onOpenTask={props.onOpenTask}
        class={`${props.class ?? ""} ${extension?.editorClass?.() ?? ""}`}
      />
    </Show>
  );
}

/** The notes area of a task (Woday: "every to-do you write is a subtask of that task"). */
export function TaskNote(props: {
  host: NotesHost;
  task: PlannerTask;
  decorators?: readonly NoteLineDecorator[] | undefined;
  extension?: NoteExtensionFactory | undefined;
  onOpenTask?: ((id: string) => void) | undefined;
}) {
  const find = async () => {
    if (props.task.noteId) return props.host.note({ id: props.task.noteId });
    const page = await props.host.notes({ parentId: props.task.id, limit: 1 });
    const first = page.notes[0];
    return first ? props.host.note({ id: first.id }) : null;
  };
  return (
    <LazyNote
      host={props.host}
      find={find}
      emptyBodyMd={props.task.notes ? plainTextNoteMarkdown(props.task.notes) : ""}
      taskId={props.task.id}
      placeholder={TASK_NOTE_PLACEHOLDER}
      decorators={props.decorators}
      extension={props.extension}
      onOpenTask={props.onOpenTask}
      class="note-editor-compact"
      create={(id) => ({
        kind: "batch",
        ops: [
          {
            kind: "create",
            entity: "note",
            item: {
              id,
              title: props.task.title,
              bodyMd: "",
              parentId: props.task.id,
              source: "note",
              links: [{ kind: "task", id: props.task.id }],
            },
          },
          {
            kind: "update",
            entity: "task",
            id: props.task.id,
            patch: props.task.notes ? { noteId: id, notes: null } : { noteId: id },
          },
        ],
      })}
    />
  );
}

/** A day's note (for the Today page, WP-TODAY): to-dos written here are due that day. */
export function DayNote(props: {
  host: NotesHost;
  date: string;
  decorators?: readonly NoteLineDecorator[] | undefined;
  extension?: NoteExtensionFactory | undefined;
  onOpenTask?: ((id: string) => void) | undefined;
}) {
  return (
    <LazyNote
      host={props.host}
      find={() => props.host.note({ date: props.date })}
      date={props.date}
      placeholder={DAY_NOTE_PLACEHOLDER}
      decorators={props.decorators}
      extension={props.extension}
      onOpenTask={props.onOpenTask}
      class="note-editor-compact"
      create={(id) => ({
        kind: "create",
        entity: "note",
        item: { id, title: noteDayTitle(props.date), bodyMd: "", date: props.date, source: "ui" },
      })}
    />
  );
}
