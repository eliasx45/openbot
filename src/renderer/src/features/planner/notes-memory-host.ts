// Fork (docs/fork/FEATURES.md #155): an in-memory planner behind the notes host, for stories and
// DOM tests. It applies the same op kinds the notes use (create, update, complete, trash, restore, batch) and
// keeps an undo stack of whole-state snapshots, so ⌘Z fall-through to "the planner's undo" can be shown.
import {
  isPlannerEvent,
  isPlannerItem,
  isPlannerNote,
  isPlannerTask,
  isPlannerView,
  type PlannerApplyResult,
  type PlannerChange,
  type PlannerChangedEvent,
  type PlannerEntity,
  type PlannerEventPatch,
  type PlannerItem,
  type PlannerItemRef,
  type PlannerNote,
  type PlannerNotePatch,
  type PlannerOp,
  type PlannerTask,
  type PlannerTaskPatch,
  type PlannerTaskQuery,
  type PlannerViewPatch,
} from "@openbot/contracts/planner";
import type { NotesHost } from "@openbot/ui/features/notes/notes-host";

type MemoryPatch =
  | PlannerTaskPatch
  | PlannerEventPatch
  | PlannerNotePatch
  | PlannerViewPatch
  | { trashedAt: string | null };

interface Store {
  task: Map<string, PlannerItem>;
  event: Map<string, PlannerItem>;
  note: Map<string, PlannerItem>;
  view: Map<string, PlannerItem>;
}

function clone(store: Store): Store {
  return {
    task: new Map([...store.task].map(([id, item]) => [id, { ...item }])),
    event: new Map([...store.event].map(([id, item]) => [id, { ...item }])),
    note: new Map([...store.note].map(([id, item]) => [id, { ...item }])),
    view: new Map([...store.view].map(([id, item]) => [id, { ...item }])),
  };
}

function memoryChange(op: PlannerOp, seq: number, refs: PlannerItemRef[]): PlannerChange {
  const at = new Date().toISOString();
  return {
    id: `c${seq}`,
    seq,
    at,
    actor: { kind: "user" },
    groupId: `change:${seq}`,
    op,
    inverse: op,
    summary: op.kind,
    refs,
    undoable: true,
  };
}

let counter = 0;
const id = () => `mem${(++counter).toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export interface MemoryNotesHost extends NotesHost {
  store: Store;
  applied: PlannerOp[];
  undos: number;
}

export function memoryNotesHost(options: { today?: string; latencyMs?: number } = {}): MemoryNotesHost {
  const today = options.today ?? "2026-11-29";
  let store: Store = { task: new Map(), event: new Map(), note: new Map(), view: new Map() };
  const history: { groupId: string | undefined; before: Store }[] = [];
  const listeners = new Set<(event: PlannerChangedEvent) => void>();
  let revision = 0;
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, options.latencyMs ?? 0));
  const at = () => new Date().toISOString();
  const base = (input: { id?: string | undefined }) => ({
    id: input.id ?? id(),
    owner: { kind: "user" as const },
    links: [],
    source: "ui" as const,
    createdBy: { kind: "user" as const },
    createdAt: at(),
    updatedAt: at(),
  });
  const refs: PlannerItemRef[] = [];
  const getItem = (entity: PlannerEntity, itemId: string): PlannerItem | undefined => store[entity].get(itemId);
  const putItem = (item: PlannerItem): void => {
    if (isPlannerTask(item)) store.task.set(item.id, item);
    else if (isPlannerEvent(item)) store.event.set(item.id, item);
    else if (isPlannerNote(item)) store.note.set(item.id, item);
    else if (isPlannerView(item)) store.view.set(item.id, item);
    else throw new Error("Not a planner item.");
  };
  /** A copy of `item` with `patch` laid over it; `null` removes a field. */
  const merged = (item: PlannerItem, patch: MemoryPatch): PlannerItem => {
    const fields = new Map<string, unknown>(Object.entries(item));
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) fields.delete(key);
      else if (value !== undefined) fields.set(key, value);
    }
    fields.set("updatedAt", at());
    const next = Object.fromEntries(fields);
    if (!isPlannerItem(next)) throw new Error("The change does not leave a planner item.");
    return next;
  };
  const run = (op: PlannerOp): void => {
    switch (op.kind) {
      case "batch":
        for (const inner of op.ops) run(inner);
        return;
      case "create": {
        const defaults =
          op.entity === "task"
            ? { priority: 0, tags: [], assignees: [], drafts: [], order: store.task.size, status: "inbox" }
            : op.entity === "event"
              ? { allDay: false, attendees: [] }
              : op.entity === "note"
                ? { bodyMd: "", tags: [] }
                : { scope: "global", layout: "list", query: {}, order: 0 };
        const item = {
          ...defaults,
          ...op.item,
          ...base(op.item),
          links: op.item.links ?? [],
          source: op.item.source ?? "ui",
        };
        if (!isPlannerItem(item)) throw new Error("The memory planner could not make this item.");
        putItem(item);
        refs.push({ entity: op.entity, id: item.id });
        return;
      }
      case "update": {
        const item = getItem(op.entity, op.id);
        if (!item) throw new Error(`No ${op.entity} ${op.id}.`);
        putItem(merged(item, op.patch));
        refs.push({ entity: op.entity, id: op.id });
        return;
      }
      case "complete": {
        const task = store.task.get(op.id);
        if (!task || !isPlannerTask(task)) throw new Error(`No task ${op.id}.`);
        store.task.set(op.id, { ...task, status: op.done ? "done" : "todo", updatedAt: at() });
        refs.push({ entity: "task", id: op.id });
        return;
      }
      case "trash":
      case "restore":
        for (const itemId of op.ids) {
          const item = getItem(op.entity, itemId);
          if (!item) continue;
          putItem(merged(item, { trashedAt: op.kind === "trash" ? at() : null }));
          refs.push({ entity: op.entity, id: itemId });
        }
        return;
      default:
        throw new Error(`The memory planner does not do ${op.kind}.`);
    }
  };
  const emit = (event: Omit<PlannerChangedEvent, "type" | "revision" | "changeId" | "proposalId">) => {
    revision += 1;
    const full: PlannerChangedEvent = {
      type: "planner-changed",
      revision,
      changeId: `c${revision}`,
      proposalId: null,
      ...event,
    };
    for (const listener of listeners) listener(full);
  };
  const host: MemoryNotesHost = {
    get store() {
      return store;
    },
    applied: [],
    undos: 0,
    async notes(query) {
      await wait();
      const text = query.text?.toLowerCase() ?? "";
      const notes = [...store.note.values()]
        .filter(isPlannerNote)
        .filter((note) => !note.trashedAt)
        .filter((note) => (query.parentId === undefined ? !note.parentId : note.parentId === query.parentId))
        .filter((note) => !query.date || note.date === query.date)
        .filter((note) => !query.tag || note.tags.includes(query.tag))
        .filter((note) => !text || note.title.toLowerCase().includes(text) || note.bodyMd.toLowerCase().includes(text))
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      const counts = new Map<string, number>();
      for (const note of [...store.note.values()].filter(isPlannerNote))
        if (!note.trashedAt && !note.parentId) for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      return {
        notes: notes.slice(0, query.limit ?? 100).map((note) => ({
          id: note.id,
          title: note.title,
          ...(note.icon ? { icon: note.icon } : {}),
          ...(note.date ? { date: note.date } : {}),
          tags: note.tags,
          snippet: note.bodyMd
            .slice(0, 120)
            .replace(/[#*>`[\]-]/gu, "")
            .trim(),
          createdAt: note.createdAt,
          updatedAt: note.updatedAt,
        })),
        next: null,
        tags: [...counts].map(([tag, count]) => ({ tag, count })),
      };
    },
    async note(lookup) {
      await wait();
      if (lookup.id) {
        const found = store.note.get(lookup.id);
        return found && isPlannerNote(found) ? found : null;
      }
      return (
        [...store.note.values()]
          .filter(isPlannerNote)
          .find((note) => note.date === lookup.date && !note.parentId && !note.trashedAt) ?? null
      );
    },
    async items(list) {
      await wait();
      return list.flatMap((ref) => {
        const item = store[ref.entity].get(ref.id);
        return item ? [item] : [];
      });
    },
    async apply(op, applyOptions) {
      await wait();
      host.applied.push(op);
      const before = clone(store);
      refs.length = 0;
      run(op);
      const last = history.at(-1);
      if (!(applyOptions?.coalesce && last && last.groupId === applyOptions.groupId))
        history.push({ groupId: applyOptions?.groupId, before });
      emit({ groupId: applyOptions?.groupId ?? null, refs: [...refs] });
      const result: PlannerApplyResult = {
        status: "applied",
        change: memoryChange(op, revision, [...refs]),
        refs: [...refs],
      };
      return result;
    },
    async undo() {
      await wait();
      const last = history.pop();
      if (!last) return null;
      host.undos += 1;
      const changed: PlannerItemRef[] = [];
      for (const entity of ["task", "event", "note", "view"] as const)
        for (const itemId of new Set([...store[entity].keys(), ...last.before[entity].keys()]))
          changed.push({ entity, id: itemId });
      store = last.before;
      emit({ groupId: `undo:${last.groupId ?? ""}`, refs: changed.slice(0, 200) });
      return null;
    },
    async search(text, entities) {
      await wait();
      const wanted = text.toLowerCase();
      const kinds = entities ?? ["task", "note", "event"];
      return kinds.flatMap((entity) =>
        [...store[entity].values()]
          .filter((item) => !item.trashedAt && ("title" in item ? item.title : "").toLowerCase().includes(wanted))
          .slice(0, 8)
          .map((item) => ({ entity, id: item.id, title: "title" in item ? item.title : "", snippet: "" })),
      );
    },
    async listTasks(query: PlannerTaskQuery) {
      await wait();
      const done = new Set(["done", "cancelled"]);
      const tasks = [...store.task.values()]
        .filter(isPlannerTask)
        .filter((task) => !task.trashedAt)
        .filter((task) =>
          query.status?.length ? query.status.includes(task.status) : query.includeDone || !done.has(task.status),
        )
        .filter((task) => !query.dueTo || (task.due?.date !== undefined && task.due.date <= query.dueTo))
        .filter((task) => !query.dueFrom || (task.due?.date !== undefined && task.due.date >= query.dueFrom))
        .filter((task) => !query.overdueOn || (task.due?.date !== undefined && task.due.date < query.overdueOn))
        .filter((task) => !query.tag || task.tags.includes(query.tag));
      const limit = query.limit ?? 50;
      return { tasks: tasks.slice(0, limit), next: tasks.length > limit ? String(limit) : null };
    },
    async savedViews() {
      return [...store.view.values()].filter(isPlannerView).filter((view) => !view.trashedAt);
    },
    async mentionables(text) {
      const agents = [
        { kind: "agent" as const, id: "ada", label: "Ada", hint: "Research" },
        { kind: "agent" as const, id: "bo", label: "Bo", hint: "Writer" },
      ];
      return agents.filter((agent) => agent.label.toLowerCase().includes(text.toLowerCase()));
    },
    open: () => undefined,
    openUrl: () => undefined,
    onChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    today: () => today,
  };
  return host;
}

/** A fake dataset: `tasks` planner tasks (due dates spread around today) and one note of `blocks` blocks. */
export function seedNotesHost(
  host: MemoryNotesHost,
  options: { tasks?: number; blocks?: number } = {},
): { noteId: string } {
  const tasks = options.tasks ?? 5_000;
  const day = (offset: number) => {
    const value = new Date(`${host.today()}T12:00:00Z`);
    value.setUTCDate(value.getUTCDate() + offset);
    return value.toISOString().slice(0, 10);
  };
  for (let index = 0; index < tasks; index++) {
    const item: PlannerTask = {
      id: `seed-task-${index}`,
      title: `Seeded task ${index}`,
      status: index % 9 === 0 ? "done" : "todo",
      priority: 0,
      tags: index % 4 === 0 ? ["work"] : [],
      assignees: [],
      drafts: [],
      order: index,
      ...(index % 3 === 0 ? { due: { date: day((index % 21) - 10) } } : {}),
      owner: { kind: "user" },
      links: [],
      source: "ui",
      createdBy: { kind: "user" },
      createdAt: "2026-11-01T09:00:00.000Z",
      updatedAt: "2026-11-01T09:00:00.000Z",
    };
    host.store.task.set(item.id, item);
  }
  const lines: string[] = ["# A long note", ""];
  const blocks = options.blocks ?? 2_000;
  for (let index = 0; index < blocks - 1; index++) {
    if (index % 10 === 0)
      lines.push(`- [${index % 20 === 0 ? "x" : " "}] Seeded task ${index} @task:seed-task-${index}`);
    else lines.push(`Paragraph ${index}: the quick brown fox jumps over the lazy dog, with **bold** and \`code\`.`, "");
  }
  const noteId = "seed-note-long";
  const note: PlannerNote = {
    id: noteId,
    title: "A long note",
    bodyMd: lines.join("\n").replace(/\n+$/u, ""),
    tags: ["demo"],
    icon: "📚",
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: "2026-11-20T09:00:00.000Z",
    updatedAt: "2026-11-28T09:00:00.000Z",
  };
  host.store.note.set(noteId, note);
  const welcome: PlannerNote = {
    ...note,
    id: "seed-note-welcome",
    title: "Next tasks",
    icon: "🦕",
    cover: "gradient:forest",
    tags: ["ideas"],
    updatedAt: "2026-11-29T09:00:00.000Z",
    bodyMd: [
      "Plans for the week #ideas",
      "",
      "- [ ] Buy milk @task:seed-task-1",
      "  - [ ] Oat milk @task:seed-task-2",
      "- [x] Call Anna @task:seed-task-9",
      "",
      "> Write things down, then do them.",
      "",
      "@view:builtin:today Today",
    ].join("\n"),
  };
  host.store.note.set(welcome.id, welcome);
  return { noteId };
}
