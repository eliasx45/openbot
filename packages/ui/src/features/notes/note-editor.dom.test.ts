import type { PlannerApplyResult, PlannerChangedEvent, PlannerItem, PlannerOp } from "@openbot/contracts/planner";
import { history, undo } from "prosemirror-history";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { insertBlockBelow, noteInputRules, turnInto } from "./note-commands";
import { docToMarkdown, markdownToDoc } from "./note-doc";
import { NoteItems } from "./note-items";
import { noteSchema } from "./note-schema";
import { NoteSync } from "./note-sync";
import type { NotesHost } from "./notes-host";

const CANONICAL = `# Trip

Packing **light**, *fast* and \`code\` with [a link](https://e.com) and @[Anna](agent:anna) #travel

- [ ] Buy milk @task:t1
  - [x] Oat milk @task:t2
- [ ] New to-do
@event:e1 Dinner
@note:n1 Ideas

1. one
2. two
  1. two a

> quote

---

\`\`\`ts
const a = 1;
\`\`\`

| a | b |
| --- | --- |
| 1 | **2** |

![pic](https://img/p.png)

!video[Talk](https://youtu.be/x)

!link[Site](https://e.com)

!file[a.pdf](file:///a.pdf)

@view:builtin:today Today


\\# literal`;

function fakeHost(): NotesHost & { ops: PlannerOp[]; emit: (event: PlannerChangedEvent) => void } {
  const listeners = new Set<(event: PlannerChangedEvent) => void>();
  const ops: PlannerOp[] = [];
  return {
    ops,
    emit: (event) => {
      for (const listener of listeners) listener(event);
    },
    notes: async () => ({ notes: [], next: null, tags: [] }),
    note: async () => null,
    items: async (): Promise<PlannerItem[]> => [],
    apply: async (op): Promise<PlannerApplyResult> => {
      ops.push(op);
      return {
        status: "applied",
        change: {
          id: "c",
          seq: 1,
          at: "",
          actor: { kind: "user" },
          groupId: "g",
          op,
          inverse: op,
          summary: "",
          refs: [],
          undoable: true,
        },
        refs: [],
      };
    },
    undo: async () => null,
    search: async () => [],
    listTasks: async () => ({ tasks: [], next: null }),
    savedViews: async () => [],
    mentionables: async () => [],
    open: () => undefined,
    openUrl: () => undefined,
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    today: () => "2026-11-29",
  };
}

let view: EditorView | null = null;
afterEach(() => {
  view?.destroy();
  view = null;
  vi.useRealTimers();
});

function editor(markdown: string, host: NotesHost, context: { date?: string; taskId?: string } = {}) {
  const items = new NoteItems(host);
  const sync = new NoteSync(
    {
      host,
      items,
      view: () => view,
      noteId: () => "note-1",
      ensureNote: async () => "note-1",
      date: context.date,
      taskId: context.taskId,
    },
    markdown,
    [],
  );
  view = new EditorView(document.createElement("div"), {
    state: EditorState.create({ doc: markdownToDoc(markdown), plugins: [history(), noteInputRules()] }),
    dispatchTransaction(tr) {
      if (!view) return;
      view.updateState(view.state.apply(tr));
      if (tr.docChanged) sync.changed(tr);
    },
  });
  return { view, sync };
}

function typeAt(target: EditorView, pos: number, text: string): void {
  target.dispatch(target.state.tr.setSelection(TextSelection.create(target.state.doc, pos)));
  for (const char of text) {
    const { from, to } = target.state.selection;
    const handled = target.someProp("handleTextInput", (handler) =>
      handler(target, from, to, char, () => target.state.tr.insertText(char, from, to)),
    );
    if (!handled) target.dispatch(target.state.tr.insertText(char, from, to));
  }
}

describe("note editor document", () => {
  it("round-trips Markdown through the editor document byte for byte", () => {
    expect(docToMarkdown(markdownToDoc(CANONICAL))).toBe(CANONICAL);
  });

  it("round-trips a 2,000-block note", () => {
    const lines = Array.from({ length: 2000 }, (_, index) =>
      index % 4 === 0 ? `- [ ] Task ${index} @task:t${index}` : `Line ${index} with **bold** and #tag`,
    );
    const markdown = lines
      .map((line, index) =>
        index > 0 && !(line.startsWith("- [") && lines[index - 1]?.startsWith("- [")) ? `\n${line}` : line,
      )
      .join("\n");
    const doc = markdownToDoc(markdown);
    expect(doc.childCount).toBe(2000);
    expect(docToMarkdown(doc)).toBe(markdown);
  });

  it("turns `[] ` into a to-do and `---` into a divider", () => {
    const { view: target } = editor("", fakeHost());
    typeAt(target, 1, "[] Buy milk");
    expect(target.state.doc.firstChild?.type.name).toBe("task");
    expect(target.state.doc.firstChild?.textContent).toBe("Buy milk");
    target.dispatch(target.state.tr.insert(target.state.doc.content.size, noteSchema.nodes.paragraph.create()));
    typeAt(target, target.state.doc.content.size - 1, "---");
    expect(target.state.doc.child(1).type.name).toBe("divider");
  });

  it("converts a block in place and inserts atom blocks below", () => {
    const { view: target } = editor("Call Anna", fakeHost());
    turnInto(0, "task")(target.state, target.dispatch);
    expect(docToMarkdown(target.state.doc)).toBe("- [ ] Call Anna");
    insertBlockBelow(noteSchema.nodes.view.create({ id: "builtin:today", title: "Today" }))(
      target.state,
      target.dispatch,
    );
    expect(docToMarkdown(target.state.doc)).toBe("- [ ] Call Anna\n\n@view:builtin:today Today\n");
  });
});

describe("note lines and planner items", () => {
  it("makes a real task for a new to-do line, due on the note's day, tagged from #tags", async () => {
    const host = fakeHost();
    const { view: target, sync } = editor("", host, { date: "2026-12-01" });
    typeAt(target, 1, "[] Buy milk #shop");
    await sync.flushItems();
    const create = host.ops[0];
    expect(create).toMatchObject({
      kind: "create",
      entity: "task",
      item: {
        title: "Buy milk",
        tags: ["shop"],
        due: { date: "2026-12-01" },
        source: "note",
        links: [{ kind: "note", id: "note-1" }],
      },
    });
    const id = create?.kind === "create" ? create.item.id : "";
    expect(docToMarkdown(target.state.doc)).toBe(`- [ ] Buy milk #shop @task:${id}`);
  });

  it("makes an indented to-do a subtask, and a task note's to-dos subtasks of the task", async () => {
    const host = fakeHost();
    const { view: target, sync } = editor("- [ ] Parent @task:p1\n  - [ ] Child", host, { taskId: "owner" });
    target.dispatch(target.state.tr.insertText("!", target.state.doc.content.size - 1));
    await sync.flushItems();
    expect(host.ops[0]).toMatchObject({ kind: "create", entity: "task", item: { title: "Child!", parentId: "p1" } });
  });

  it("trashes the task of a deleted line and restores it when undo brings the line back", async () => {
    const host = fakeHost();
    const { view: target, sync } = editor("Intro\n\n- [ ] Ship it @task:t9", host);
    const second = target.state.doc.child(0).nodeSize;
    target.dispatch(target.state.tr.delete(second, target.state.doc.content.size));
    await sync.flushItems();
    expect(host.ops.at(-1)).toEqual({ kind: "trash", entity: "task", ids: ["t9"] });
    undo(target.state, target.dispatch);
    await sync.flushItems();
    expect(host.ops.at(-1)).toEqual({ kind: "restore", entity: "task", ids: ["t9"] });
  });

  it("saves the body once per pause as one typing session", async () => {
    vi.useFakeTimers();
    const host = fakeHost();
    const { view: target, sync } = editor("Hello", host);
    typeAt(target, 6, " world");
    await sync.save();
    const saves = host.ops.filter((op) => op.kind === "update" && op.entity === "note");
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ patch: { bodyMd: "Hello world" } });
  });
});
