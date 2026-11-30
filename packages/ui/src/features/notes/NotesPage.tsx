/**
 * Fork (docs/fork/FEATURES.md #155, WP-NOTES): the Notes page. A list on the left (search, tag
 * pills, today's day note, newest edit first) and the open note on the right; a task opened from a note shows
 * in a side pane with its own notes (the same editor). The list changes in one frame (§3a: no list animation).
 */

import type { PlannerNote, PlannerNoteSummary, PlannerTask } from "@openbot/contracts/planner";
import { noteDayTitle } from "@openbot/contracts/planner-note-markdown";
import { createSignal, For, onSettled, Show, untrack } from "solid-js";
import { Button } from "../../button";
import { Input } from "../../form";
import { CalendarDays, Plus, Search, StickyNote, X } from "../../icons";
import { CheckboxComplete } from "../../planner-motion/CheckboxComplete";
import { currentText } from "../../text";
import { TaskNote } from "./LazyNotes";
import { NotePage } from "./NotePage";
import type { NoteExtensionFactory } from "./note-extension";
import type { NoteLineDecorator } from "./note-line-decorations";
import type { NotesHost } from "./notes-host";

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Never shown: the pane is keyed on a present task; this keeps the accessor total. */
function missingTask(id: string): PlannerTask {
  return {
    id,
    title: "",
    status: "todo",
    priority: 0,
    tags: [],
    order: 0,
    assignees: [],
    drafts: [],
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: "",
    updatedAt: "",
  };
}

function relative(iso: string): string {
  const then = new Date(iso).getTime();
  const minutes = Math.round((Date.now() - then) / 60_000);
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (Math.abs(minutes) < 60) return format.format(-minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return format.format(-hours, "hour");
  return format.format(-Math.round(hours / 24), "day");
}

export function NotesPage(props: {
  host: NotesHost;
  /** Open this note first (a link from elsewhere). */
  initialNoteId?: string | undefined;
  decorators?: readonly NoteLineDecorator[] | undefined;
  /** WP-MAGIC: Magic Lines (and other per-note features), for each open note and task note. */
  extension?: NoteExtensionFactory | undefined;
  title?: string | undefined;
}) {
  const t = currentText().t;
  const [notes, setNotes] = createSignal<PlannerNoteSummary[]>([]);
  const [tags, setTags] = createSignal<{ tag: string; count: number }[]>([]);
  const [more, setMore] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal("");
  const [tag, setTag] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal<{ note: PlannerNote; fresh: boolean } | null>(null);
  const [task, setTask] = createSignal<PlannerTask | null>(null);
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const load = async () => {
    const page = await props.host
      .notes({
        ...(query().trim() ? { text: query().trim() } : {}),
        ...(tag() ? { tag: tag() ?? "" } : {}),
        limit: 100,
      })
      .catch(() => null);
    if (!alive || !page) return;
    setNotes(page.notes);
    setTags(page.tags);
    setMore(page.next);
  };
  const loadMore = async () => {
    const cursor = more();
    if (!cursor) return;
    const page = await props.host.notes({ cursor, limit: 100, ...(tag() ? { tag: tag() ?? "" } : {}) });
    if (!alive) return;
    setNotes([...notes(), ...page.notes]);
    setMore(page.next);
  };
  const select = async (id: string, fresh = false) => {
    const note = await props.host.note({ id });
    if (alive && note) setOpen({ note, fresh });
  };
  const openTask = async (id: string) => {
    const [item] = await props.host.items([{ entity: "task", id }]);
    if (alive && item && "drafts" in item) setTask(item);
  };
  // The host is a fixed service object for the page's life.
  const pageHost: NotesHost = {
    ...untrack(() => props.host),
    open: (target) => {
      if (target.kind === "note") void select(target.id);
      else if (target.kind === "task") void openTask(target.id);
      else props.host.open(target);
    },
  };
  const create = async () => {
    const id = newId();
    const result = await props.host.apply({
      kind: "create",
      entity: "note",
      item: { id, title: "", bodyMd: "", source: "ui" },
    });
    if (result.status === "applied") await select(id, true);
  };
  const today = async () => {
    const date = props.host.today();
    const existing = await props.host.note({ date });
    if (existing) return setOpen({ note: existing, fresh: false });
    const id = newId();
    const result = await props.host.apply({
      kind: "create",
      entity: "note",
      item: { id, title: noteDayTitle(date), bodyMd: "", date, source: "ui" },
    });
    if (result.status === "applied") await select(id);
  };
  onSettled(() => {
    void load().then(() => {
      const first = props.initialNoteId ?? notes()[0]?.id;
      if (first) void select(first);
    });
    const stop = props.host.onChanged((event) => {
      if (event.refs.length > 0 && !event.refs.some((ref) => ref.entity === "note")) {
        const current = task();
        if (current && event.refs.some((ref) => ref.id === current.id)) void openTask(current.id);
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 200);
    });
    return () => {
      alive = false;
      stop();
      clearTimeout(timer);
    };
  });
  const knownTags = () => tags().map((entry) => entry.tag);
  return (
    <div class="notes-page" data-task-open={task() ? "true" : "false"}>
      <aside class="notes-list" aria-label={t("app.notes.list")}>
        <div class="notes-list-head">
          <h2 class="notes-list-title">{props.title ?? t("app.rail.notes")}</h2>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-icon-button"
            aria-label={t("app.notes.todayNote")}
            onClick={() => void today()}
          >
            <CalendarDays aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-icon-button"
            aria-label={t("app.notes.newNote")}
            onClick={() => void create()}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
        <label class="notes-search">
          <Search aria-hidden="true" />
          <Input
            value={query()}
            placeholder={t("app.notes.search")}
            aria-label={t("app.notes.search")}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              clearTimeout(timer);
              timer = setTimeout(() => void load(), 150);
            }}
          />
        </label>
        <Show when={tags().length > 0}>
          <div class="notes-tags" role="toolbar" aria-label={t("app.notes.tags")}>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="notes-tag"
              aria-pressed={tag() === null ? "true" : "false"}
              onClick={() => {
                setTag(null);
                void load();
              }}
            >
              {t("app.notes.allNotes")}
            </Button>
            <For each={tags().slice(0, 20)}>
              {(entry) => (
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  class="notes-tag"
                  aria-pressed={tag() === entry.tag ? "true" : "false"}
                  onClick={() => {
                    setTag(tag() === entry.tag ? null : entry.tag);
                    void load();
                  }}
                >
                  #{entry.tag}
                </Button>
              )}
            </For>
          </div>
        </Show>
        <div class="notes-rows">
          <ul class="notes-row-list">
            <For each={notes()} fallback={<li class="notes-empty">{t("app.notes.noNotes")}</li>}>
              {(note) => (
                <li>
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    class="notes-row"
                    aria-current={open()?.note.id === note.id ? "true" : undefined}
                    onClick={() => void select(note.id)}
                  >
                    <span class="notes-row-icon">
                      <Show when={note.icon} fallback={<StickyNote aria-hidden="true" />}>
                        {(icon) => <>{icon()}</>}
                      </Show>
                    </span>
                    <span class="notes-row-text">
                      <span class="notes-row-title">{note.title || t("app.notes.untitled")}</span>
                      <Show when={note.snippet}>
                        <span class="notes-row-snippet">{note.snippet}</span>
                      </Show>
                      <span class="notes-row-meta">
                        {relative(note.updatedAt)}
                        <Show when={note.date}>{(date) => <span class="nb-chip">{date()}</span>}</Show>
                        <For each={note.tags.slice(0, 3)}>{(entry) => <span class="nb-chip">#{entry}</span>}</For>
                      </span>
                    </span>
                  </Button>
                </li>
              )}
            </For>
          </ul>
          <Show when={more()}>
            <Button variant="ghost" size="xs" type="button" class="nb-view-more" onClick={() => void loadMore()}>
              {t("app.notes.loadMore")}
            </Button>
          </Show>
        </div>
      </aside>
      <main class="notes-main">
        <Show
          when={open()}
          keyed
          fallback={
            <div class="notes-blank">
              <StickyNote aria-hidden="true" />
              <p>{t("app.notes.pickOrCreate")}</p>
            </div>
          }
        >
          {(current) => (
            <NotePage
              host={pageHost}
              note={current.note}
              knownTags={knownTags}
              decorators={props.decorators}
              extension={props.extension}
              onOpenTask={(id) => void openTask(id)}
              autofocusTitle={current.fresh}
            />
          )}
        </Show>
      </main>
      <Show when={task()?.id} keyed>
        {(taskId) => {
          const current = (): PlannerTask => task() ?? missingTask(taskId);
          return (
            <aside class="notes-task-pane" aria-label={t("app.notes.taskPane")} data-task={taskId}>
              <div class="notes-task-head">
                <CheckboxComplete
                  checked={current().status === "done"}
                  onChange={(done) => {
                    setTask({ ...current(), status: done ? "done" : "todo" });
                    void props.host.apply({ kind: "complete", id: current().id, done });
                  }}
                  onComplete={() => props.host.completionSound?.()}
                  label={<span class="notes-task-title">{current().title}</span>}
                  class="notes-task-check"
                />
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  class="nb-icon-button"
                  aria-label={t("app.notes.closePane")}
                  onClick={() => setTask(null)}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <Show when={current().due?.date}>
                {(date) => (
                  <div class="note-badges">
                    <span class="nb-badge">
                      <CalendarDays aria-hidden="true" />
                      {date()}
                    </span>
                  </div>
                )}
              </Show>
              <TaskNote
                host={pageHost}
                task={current()}
                decorators={props.decorators}
                extension={props.extension}
                onOpenTask={(id) => void openTask(id)}
              />
            </aside>
          );
        }}
      </Show>
    </div>
  );
}
