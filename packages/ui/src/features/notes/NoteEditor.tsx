/**
 * Fork (docs/fork/FEATURES.md #155, WP-NOTES): the block editor used for notes, the day note and
 * task notes. ProseMirror with Solid node views (the spike's pick, ~/OpenBot/Shared/gotham/planner/notes/SPIKE.md).
 *
 * - Markdown shortcuts and the `/` menu make blocks; `@` links tasks, notes, events, agents and chats (a due
 *   date in a to-do line); `#` tags; the six-dot handle moves a block (drag) or converts it (click).
 * - `[] Buy milk` becomes a real task through `planner.apply` (see note-sync.ts), and the body is saved as
 *   Woday-grammar Markdown, losslessly.
 * - ⌘Z undoes typing in the editor first; when the editor has nothing left to undo, the planner's undo runs.
 */

import type { NoteMentionKind } from "@openbot/contracts/planner-note-markdown";
import type { AppTextKey } from "@openbot/i18n";
import type { JSX } from "@solidjs/web";
import { baseKeymap } from "prosemirror-commands";
import { history, redo, redoDepth, undo, undoDepth } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import type { Node as PMNode } from "prosemirror-model";
import { EditorState, NodeSelection, Plugin, TextSelection } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { createSignal, onSettled, runWithOwner, Show, untrack } from "solid-js";
import { Button } from "../../button";
import { GripVertical, Plus } from "../../icons";
import { currentText } from "../../text";
import {
  blockMenuItems,
  MENTION_ICONS,
  type MenuItem,
  MenuPopover,
  type SlashBlock,
  slashItems,
  TAG_ICON,
} from "./NoteMenus";
import type { PopoverAnchor } from "./NotePopover";
import { currentBlock, insertBlockBelow, noteInputRules, noteKeymap, turnInto } from "./note-commands";
import { docToMarkdown, markdownToDoc } from "./note-doc";
import { NoteItems } from "./note-items";
import { type NoteLineDecorator, noteLineDecorationsPlugin } from "./note-line-decorations";
import {
  CodeView,
  ItemLineView,
  MediaView,
  MentionView,
  type NoteViewContext,
  TableView,
  TaskView,
  ViewBlockView,
} from "./note-node-views";
import { isTextBlockName, noteSchema } from "./note-schema";
import { closeSuggest, noteSuggestPlugin, type SuggestState, suggestKey } from "./note-suggest";
import { NoteSync } from "./note-sync";
import type { NotesHost } from "./notes-host";

const s = noteSchema;

const KIND_LABEL: Record<NoteMentionKind, AppTextKey> = {
  task: "app.notes.kindTask",
  note: "app.notes.kindNote",
  event: "app.notes.kindEvent",
  view: "app.notes.kindView",
  agent: "app.notes.kindAgent",
  chat: "app.notes.kindChat",
};

export interface NoteEditorApi {
  view: () => EditorView | null;
  /** Writes pending changes now. */
  flush: () => Promise<void>;
  focus: () => void;
  markdown: () => string;
}

export interface NoteEditorProps {
  host: NotesHost;
  noteId: string | null;
  bodyMd: string;
  tags?: readonly string[] | undefined;
  /** The note's day: new to-dos are due on it. */
  date?: string | undefined;
  /** A task's note: its to-dos become subtasks of this task. */
  taskId?: string | undefined;
  /** Makes the note on first edit (a day note or task note that does not exist yet). */
  ensureNote?: (() => Promise<string>) | undefined;
  /** Magic Lines (WP-MAGIC) and other per-line decorations. */
  decorators?: readonly NoteLineDecorator[] | undefined;
  knownTags?: (() => readonly string[]) | undefined;
  onOpenTask?: ((id: string) => void) | undefined;
  onSaved?: ((markdown: string) => void) | undefined;
  placeholder?: AppTextKey | undefined;
  autofocus?: boolean | undefined;
  class?: string | undefined;
  ref?: ((api: NoteEditorApi) => void) | undefined;
}

type OpenMenu =
  | { type: "suggest"; state: SuggestState; anchor: PopoverAnchor }
  | { type: "block"; pos: number; anchor: PopoverAnchor };

function placeholderPlugin(text: (node: PMNode, first: boolean) => string) {
  return new Plugin({
    props: {
      decorations(state) {
        const block = currentBlock(state);
        const decorations: Decoration[] = [];
        if (state.doc.childCount === 1) {
          const first = state.doc.firstChild;
          if (first?.isTextblock && first.content.size === 0)
            decorations.push(
              Decoration.node(0, first.nodeSize, { class: "nb-empty", "data-placeholder": text(first, true) }),
            );
        } else if (block?.node.isTextblock && block.node.content.size === 0 && state.selection.empty)
          decorations.push(
            Decoration.node(block.pos, block.pos + block.node.nodeSize, {
              class: "nb-empty",
              "data-placeholder": text(block.node, false),
            }),
          );
        return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null;
      },
    },
  });
}

function anchorAt(view: EditorView, pos: number): PopoverAnchor {
  const coords = view.coordsAtPos(Math.min(pos, view.state.doc.content.size));
  return { left: coords.left, top: coords.top, bottom: coords.bottom };
}

function dayAfter(today: string, days: number): string {
  const value = new Date(`${today}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function NoteEditor(props: NoteEditorProps): JSX.Element {
  const t = currentText().t;
  let mountPoint!: HTMLDivElement;
  let wrapper!: HTMLDivElement;
  let view: EditorView | null = null;
  // One editor instance is bound to one note: its parents remount it (keyed) for another note, so the note,
  // its first body and the host are read once, on purpose.
  const initial = untrack(() => ({
    host: props.host,
    noteId: props.noteId,
    bodyMd: props.bodyMd,
    tags: props.tags ?? [],
    date: props.date,
    taskId: props.taskId,
  }));
  let noteId = initial.noteId;
  let menuKeys: ((key: string) => boolean) | null = null;
  const items = new NoteItems(initial.host);
  const [menu, setMenu] = createSignal<OpenMenu | null>(null);
  const [mentionHits, setMentionHits] = createSignal<MenuItem[]>([]);
  const [handle, setHandle] = createSignal<{ top: number; pos: number } | null>(null);
  const [dropLine, setDropLine] = createSignal<number | null>(null);
  const [error, setError] = createSignal("");

  const sync = new NoteSync(
    {
      host: initial.host,
      items,
      view: () => view,
      noteId: () => noteId,
      ensureNote: async () => {
        if (noteId) return noteId;
        if (!props.ensureNote) throw new Error("No note to write to.");
        noteId = await props.ensureNote();
        return noteId;
      },
      date: initial.date,
      taskId: initial.taskId,
      onSaved: (markdown) => props.onSaved?.(markdown),
      onError: (message) => setError(message),
    },
    initial.bodyMd,
    initial.tags,
  );

  const openTask = (id: string) => (props.onOpenTask ? props.onOpenTask(id) : props.host.open({ kind: "task", id }));
  const viewContext: NoteViewContext = { host: initial.host, items, openTask };

  const deleteQuery = (state: SuggestState) => {
    if (!view) return;
    view.dispatch(closeSuggest(view.state.tr.delete(state.from, state.to)));
  };

  const runSlash = (state: SuggestState, block: SlashBlock) => {
    if (!view) return;
    deleteQuery(state);
    setMenu(null);
    const current = view.state;
    const here = currentBlock(current);
    if (!here) return;
    if (isTextBlockName(block)) {
      turnInto(here.pos, block)(view.state, view.dispatch);
    } else {
      const node =
        block === "table"
          ? s.nodes.table.create({
              rows: [
                ["", "", ""],
                ["", "", ""],
                ["", "", ""],
              ],
            })
          : block === "divider"
            ? s.nodes.divider.create()
            : s.nodes[block].create();
      insertBlockBelow(node, false)(view.state, view.dispatch);
    }
    view.focus();
  };

  const insertMention = (state: SuggestState, kind: NoteMentionKind, id: string, label: string) => {
    if (!view) return;
    const node = s.nodes.mention.create({ kind, id, label });
    const tr = view.state.tr.replaceWith(state.from, state.to, [node, s.text(" ")]);
    view.dispatch(closeSuggest(tr));
    setMenu(null);
    view.focus();
  };

  const insertTag = (state: SuggestState, tag: string) => {
    if (!view) return;
    view.dispatch(closeSuggest(view.state.tr.insertText(`#${tag} `, state.from, state.to)));
    setMenu(null);
    view.focus();
  };

  const setDue = async (state: SuggestState, date: string | null) => {
    if (!view) return;
    deleteQuery(state);
    setMenu(null);
    const block = currentBlock(view.state);
    if (!block || block.node.type !== s.nodes.task) return;
    const pos = block.pos;
    if (!block.node.attrs.live) await sync.flushItems();
    const node = view?.state.doc.nodeAt(pos);
    if (!node?.attrs.live) return;
    const id = String(node.attrs.id);
    await props.host
      .apply({ kind: "update", entity: "task", id, patch: { due: date ? { date } : null } })
      .then(() => items.refresh("task", id))
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
    view?.focus();
  };

  const suggestItems = (state: SuggestState): MenuItem[] => {
    if (state.kind === "slash") return slashItems(state.query, (block) => runSlash(state, block));
    if (state.kind === "tag") {
      const query = state.query.toLowerCase();
      const known = [...new Set((props.knownTags?.() ?? []).map((tag) => tag.toLowerCase()))]
        .filter((tag) => tag.includes(query))
        .slice(0, 8);
      const list: MenuItem[] = known.map((tag) => ({
        key: tag,
        label: `#${tag}`,
        icon: () => <TAG_ICON aria-hidden="true" />,
        run: () => insertTag(state, tag),
      }));
      if (query && !known.includes(query) && /^[\p{L}\p{N}_][\p{L}\p{N}_/-]*$/u.test(query))
        list.push({
          key: `new:${query}`,
          label: t("app.notes.createTag", { tag: query }),
          icon: () => <TAG_ICON aria-hidden="true" />,
          run: () => insertTag(state, query),
        });
      return list;
    }
    if (state.kind === "date") {
      const today = props.host.today();
      const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long" });
      const day = (offset: number) => dayAfter(today, offset);
      const options: { key: string; label: string; date: string | null }[] = [
        { key: "today", label: t("app.notes.today"), date: today },
        { key: "tomorrow", label: t("app.notes.tomorrow"), date: day(1) },
        { key: "next-week", label: t("app.notes.nextWeek"), date: day(7) },
        ...[2, 3, 4, 5, 6].map((offset) => ({
          key: `d${offset}`,
          label: weekday.format(new Date(`${day(offset)}T12:00:00`)),
          date: day(offset),
        })),
        { key: "none", label: t("app.notes.noDate"), date: null },
      ];
      const query = state.query.toLowerCase();
      return options
        .filter((option) => option.label.toLowerCase().startsWith(query) || query === "")
        .map((option) => ({
          key: option.key,
          label: option.label,
          hint: option.date ?? "",
          run: () => void setDue(state, option.date),
        }));
    }
    return mentionHits();
  };

  let mentionTimer: ReturnType<typeof setTimeout> | undefined;
  let mentionQuery: string | null = null;
  const loadMentions = (state: SuggestState) => {
    if (mentionQuery === state.query) return;
    mentionQuery = state.query;
    clearTimeout(mentionTimer);
    mentionTimer = setTimeout(async () => {
      const query = state.query.trim();
      const [hits, others] = await Promise.all([
        query ? props.host.search(query, ["task", "note", "event"]).catch(() => []) : Promise.resolve([]),
        props.host.mentionables(query).catch(() => []),
      ]);
      if (mentionQuery !== state.query) return;
      const current = suggestOpen()?.state ?? state;
      const list: MenuItem[] = [
        ...hits.slice(0, 8).map((hit) => ({
          key: `${hit.entity}:${hit.id}`,
          label: hit.title,
          hint: t(KIND_LABEL[hit.entity]),
          icon: () => {
            const Icon = MENTION_ICONS[hit.entity];
            return <Icon aria-hidden="true" />;
          },
          run: () => insertMention(current, hit.entity, hit.id, hit.title),
        })),
        ...others.slice(0, 6).map((other) => ({
          key: `${other.kind}:${other.id}`,
          label: other.label,
          hint: other.hint ?? t(KIND_LABEL[other.kind]),
          icon: () => {
            const Icon = MENTION_ICONS[other.kind];
            return <Icon aria-hidden="true" />;
          },
          run: () => insertMention(current, other.kind, other.id, other.label),
        })),
      ];
      setMentionHits(list);
    }, 80);
  };

  const showSuggest = (state: SuggestState | null) => {
    const open = menu();
    if (!state) {
      if (open?.type === "suggest") setMenu(null);
      return;
    }
    if (!view) return;
    if (state.kind === "mention") loadMentions(state);
    const anchor =
      open?.type === "suggest" && open.state.from === state.from ? open.anchor : anchorAt(view, state.from);
    setMenu({ type: "suggest", state, anchor });
  };

  const blockMenuOpen = () => {
    const open = menu();
    return open?.type === "block" ? open : null;
  };
  const suggestOpen = () => {
    const open = menu();
    return open?.type === "suggest" ? open : null;
  };
  const suggestHeading = (state: SuggestState) =>
    state.kind === "slash"
      ? t("app.notes.blocks")
      : state.kind === "mention"
        ? t("app.notes.linkTo")
        : state.kind === "tag"
          ? t("app.notes.tag")
          : t("app.notes.due");

  const undoKey = (state: EditorState, dispatch?: EditorView["dispatch"]) => {
    if (undoDepth(state) > 0) return undo(state, dispatch);
    // The editor's own history is used up: the planner's undo comes next (Woday: typing first).
    void sync.flush().then(async () => {
      sync.newSession();
      await props.host
        .undo()
        .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
    });
    return true;
  };

  const blockAt = (clientY: number): { pos: number; node: PMNode; dom: HTMLElement } | null => {
    if (!view) return null;
    const box = view.dom.getBoundingClientRect();
    const hit = view.posAtCoords({ left: box.left + Math.min(80, box.width / 3), top: clientY });
    if (!hit) return null;
    const $pos = view.state.doc.resolve(Math.min(hit.inside >= 0 ? hit.inside : hit.pos, view.state.doc.content.size));
    const pos = $pos.depth === 0 ? (hit.inside >= 0 ? hit.inside : $pos.pos) : $pos.before(1);
    const node = view.state.doc.nodeAt(pos);
    const dom = view.nodeDOM(pos);
    if (!node || !(dom instanceof HTMLElement)) return null;
    return { pos, node, dom };
  };

  const onPointerMove = (event: PointerEvent) => {
    if (dragging || !view) return;
    const found = blockAt(event.clientY);
    if (!found) return;
    const top = found.dom.getBoundingClientRect().top - wrapper.getBoundingClientRect().top;
    const current = handle();
    if (current?.pos !== found.pos || current.top !== top) setHandle({ top, pos: found.pos });
  };

  let dragging = false;
  const onHandleDown = (event: PointerEvent) => {
    const start = handle();
    if (!start || !view) return;
    event.preventDefault();
    const target = event.currentTarget;
    if (!(target instanceof HTMLElement)) return;
    target.setPointerCapture(event.pointerId);
    const startY = event.clientY;
    let moved = false;
    let drop: number | null = null;
    const move = (next: PointerEvent) => {
      if (!view) return;
      if (!moved && Math.abs(next.clientY - startY) < 4) return;
      moved = true;
      dragging = true;
      const found = blockAt(next.clientY);
      if (!found) return;
      const rect = found.dom.getBoundingClientRect();
      const after = next.clientY > rect.top + rect.height / 2;
      drop = after ? found.pos + found.node.nodeSize : found.pos;
      const base = wrapper.getBoundingClientRect().top;
      setDropLine((after ? rect.bottom : rect.top) - base);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      dragging = false;
      setDropLine(null);
      if (!view) return;
      if (!moved) {
        const rect = target.getBoundingClientRect();
        setMenu({ type: "block", pos: start.pos, anchor: { left: rect.left, top: rect.top, bottom: rect.bottom } });
        return;
      }
      const node = view.state.doc.nodeAt(start.pos);
      if (drop === null || !node || (drop >= start.pos && drop <= start.pos + node.nodeSize)) return;
      const tr = view.state.tr.delete(start.pos, start.pos + node.nodeSize);
      const at = tr.mapping.map(drop);
      tr.insert(at, node);
      tr.setSelection(node.isTextblock ? TextSelection.create(tr.doc, at + 1) : NodeSelection.create(tr.doc, at));
      view.dispatch(tr.scrollIntoView());
      view.focus();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };

  const onPlus = () => {
    const at = handle();
    if (!view || !at) return;
    const node = view.state.doc.nodeAt(at.pos);
    if (!node) return;
    const after = at.pos + node.nodeSize;
    const tr = view.state.tr.insert(after, s.nodes.paragraph.create(null, s.text("/")));
    tr.setSelection(TextSelection.create(tr.doc, after + 2));
    const state: SuggestState = { kind: "slash", from: after + 1, to: after + 2, query: "" };
    view.dispatch(tr.setMeta(suggestKey, state));
    view.focus();
  };

  const blockMenu = (pos: number): MenuItem[] => {
    const node = view?.state.doc.nodeAt(pos);
    if (!view || !node) return [];
    const close = () => setMenu(null);
    return blockMenuItems({
      current: node.type.name,
      convertible: node.isTextblock,
      turnInto: (block) => {
        close();
        if (view && isTextBlockName(block)) turnInto(pos, block)(view.state, view.dispatch);
        view?.focus();
      },
      duplicate: () => {
        close();
        if (!view) return;
        const copy = node.type.create(
          node.attrs.live !== undefined ? { ...node.attrs, id: null, live: false } : node.attrs,
          node.content,
          node.marks,
        );
        view.dispatch(view.state.tr.insert(pos + node.nodeSize, copy));
        view.focus();
      },
      copy: () => {
        close();
        const clean =
          node.attrs.live !== undefined
            ? node.type.create({ ...node.attrs, id: null, live: false }, node.content)
            : node;
        void navigator.clipboard?.writeText(docToMarkdown(s.nodes.doc.create(null, [clean])));
        view?.focus();
      },
      remove: () => {
        close();
        if (!view) return;
        view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
        view.focus();
      },
    });
  };

  // The view is built after the settled pass: node views call Solid's render(), which flushes, and a flush
  // cannot run inside onSettled.
  const setup = (): (() => void) => {
    const decorations = noteLineDecorationsPlugin(props.decorators ?? [], () => view, {
      noteId: () => noteId,
      // WP-MAGIC: a chip's item and the line it changes are one planner change (one undo step).
      commit: async (ops) => {
        const result = await sync.saveWith(ops);
        if (result?.status === "applied")
          for (const ref of result.refs) if (ref.entity !== "note") items.refresh(ref.entity, ref.id);
        return result;
      },
    });
    const state = EditorState.create({
      doc: markdownToDoc(initial.bodyMd),
      plugins: [
        ...decorations.plugins,
        history({ newGroupDelay: 500 }),
        noteSuggestPlugin(),
        noteInputRules(),
        keymap({
          "Mod-z": undoKey,
          "Shift-Mod-z": (st, d) => (redoDepth(st) > 0 ? redo(st, d) : false),
          "Mod-y": redo,
        }),
        keymap(noteKeymap()),
        keymap(baseKeymap),
        placeholderPlugin((node, first) => {
          if (first) return t(props.placeholder ?? "app.notes.placeholder");
          if (node.type === s.nodes.task) return t("app.notes.blockTask");
          if (node.type === s.nodes.heading) return t("app.notes.blockHeading");
          if (node.type === s.nodes.code_block) return t("app.notes.codePlaceholder");
          return t("app.notes.placeholderLine");
        }),
        decorations.plugin,
      ],
    });
    // Node views mount Solid roots and signals of their own; they must not belong to this settled scope.
    view = runWithOwner(
      null,
      () =>
        new EditorView(mountPoint, {
          state,
          attributes: {
            class: "note-prose",
            spellcheck: "true",
            "aria-label": t("app.notes.editorLabel"),
            role: "textbox",
            "aria-multiline": "true",
          },
          nodeViews: {
            task: (node, editor, getPos) => new TaskView(node, editor, getPos, viewContext),
            event: (node) => new ItemLineView(node, viewContext),
            note_link: (node) => new ItemLineView(node, viewContext),
            mention: (node) => new MentionView(node, viewContext),
            code_block: (node, editor, getPos) => new CodeView(node, editor, getPos),
            image: (node, editor, getPos) => new MediaView(node, editor, getPos, viewContext),
            video: (node, editor, getPos) => new MediaView(node, editor, getPos, viewContext),
            bookmark: (node, editor, getPos) => new MediaView(node, editor, getPos, viewContext),
            file: (node, editor, getPos) => new MediaView(node, editor, getPos, viewContext),
            table: (node, editor, getPos) => new TableView(node, editor, getPos),
            view: (node, editor, getPos) => new ViewBlockView(node, editor, getPos, viewContext),
          },
          handleKeyDown: (_view, event) => {
            if (
              menuKeys &&
              ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key) &&
              !event.isComposing
            )
              return menuKeys(event.key);
            return false;
          },
          handlePaste: (editor, event) => {
            const text = event.clipboardData?.getData("text/plain") ?? "";
            if (!text.includes("\n") && !/^https?:\/\/\S+$/u.test(text.trim())) return false;
            const block = currentBlock(editor.state);
            const empty = block?.node.type === s.nodes.paragraph && block.node.content.size === 0;
            if (!text.includes("\n") && !empty) return false;
            const pasted = markdownToDoc(text.trim()).content;
            const stripped: PMNode[] = [];
            pasted.forEach((node) => {
              stripped.push(
                node.attrs.live !== undefined
                  ? node.type.create({ ...node.attrs, id: null, live: false }, node.content)
                  : node,
              );
            });
            const tr = editor.state.tr;
            if (block && empty) tr.replaceWith(block.pos, block.pos + block.node.nodeSize, stripped);
            else tr.insert(block ? block.pos + block.node.nodeSize : tr.doc.content.size, stripped);
            editor.dispatch(tr.scrollIntoView());
            return true;
          },
          dispatchTransaction(tr) {
            if (!view) return;
            const next = view.state.apply(tr);
            view.updateState(next);
            if (tr.docChanged) sync.changed(tr);
            const suggest = suggestKey.getState(next) ?? null;
            const open = menu();
            if (suggest || open?.type === "suggest") showSuggest(suggest);
          },
        }),
    );
    const stopItems = items.onItem((_name, item) => {
      if (!view || !item) return;
      const tr = sync.itemChanged(item, view.state);
      if (tr) view.dispatch(tr);
    });
    const stopChanges = props.host.onChanged((event) => {
      if (!noteId || !event.refs.some((ref) => ref.entity === "note" && ref.id === noteId)) return;
      if (event.groupId?.startsWith(`note-edit:${noteId}:`)) return;
      void props.host.note({ id: noteId }).then((note) => {
        if (note) sync.external(note);
      });
    });
    const stopDecorations = decorations.attach();
    props.ref?.({
      view: () => view,
      flush: () => sync.flush(),
      focus: () => view?.focus(),
      markdown: () => (view ? docToMarkdown(view.state.doc) : props.bodyMd),
    });
    if (props.autofocus) view.focus();
    return () => {
      void sync.flush();
      sync.dispose();
      stopItems();
      stopChanges();
      stopDecorations();
      items.dispose();
      clearTimeout(mentionTimer);
      view?.destroy();
      view = null;
    };
  };

  onSettled(() => {
    let teardown: (() => void) | null = null;
    let gone = false;
    queueMicrotask(() => {
      if (!gone) teardown = setup();
    });
    return () => {
      gone = true;
      teardown?.();
    };
  });

  return (
    <div
      ref={wrapper}
      class={`note-editor ${props.class ?? ""}`}
      onPointerMove={onPointerMove}
      onPointerLeave={() => !dragging && setHandle(null)}
    >
      <Show when={handle()}>
        {(at) => (
          <div class="nb-gutter" style={{ top: `${at().top}px` }} contenteditable="false">
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="nb-gutter-button"
              aria-label={t("app.notes.addBlock")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={onPlus}
            >
              <Plus aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="nb-gutter-button nb-handle"
              aria-label={t("app.notes.blockHandle")}
              onPointerDown={onHandleDown}
              onContextMenu={(event) => {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                setMenu({
                  type: "block",
                  pos: at().pos,
                  anchor: { left: rect.left, top: rect.top, bottom: rect.bottom },
                });
              }}
            >
              <GripVertical aria-hidden="true" />
            </Button>
          </div>
        )}
      </Show>
      <Show when={dropLine()}>{(top) => <div class="nb-drop-line" style={{ top: `${top()}px` }} />}</Show>
      <div ref={mountPoint} class="note-editor-mount" />
      <Show when={blockMenuOpen()}>
        {(open) => (
          <MenuPopover
            anchor={open().anchor}
            label={t("app.notes.blockMenu")}
            heading={view?.state.doc.nodeAt(open().pos)?.isTextblock ? t("app.notes.turnInto") : undefined}
            items={blockMenu(open().pos)}
            onClose={() => setMenu(null)}
            keys={(handler) => {
              menuKeys = handler;
            }}
          />
        )}
      </Show>
      <Show when={suggestOpen()}>
        {(open) => (
          <MenuPopover
            anchor={open().anchor}
            label={suggestHeading(open().state)}
            heading={suggestHeading(open().state)}
            items={suggestItems(open().state)}
            empty={t(
              open().state.kind === "mention" && open().state.query === ""
                ? "app.notes.typeToSearch"
                : "app.notes.noMatches",
            )}
            onClose={() => {
              setMenu(null);
              if (view) view.dispatch(closeSuggest(view.state.tr));
            }}
            keys={(handler) => {
              menuKeys = handler;
            }}
          />
        )}
      </Show>
      <Show when={error()}>
        <div class="nb-error" role="alert">
          {error()}
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-icon-button"
            onClick={() => setError("")}
            aria-label={t("app.notes.dismiss")}
          >
            ×
          </Button>
        </div>
      </Show>
    </div>
  );
}
