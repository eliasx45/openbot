/**
 * Fork (WP-NOTES): node views rendered with Solid. Each view is plain DOM for ProseMirror (`dom`, and
 * `contentDOM` where the line's text stays editable); the Solid part mounts with `render()` and is disposed in
 * `destroy()`. Item lines read their task, event or note from the shared live cache.
 */

import {
  isPlannerEvent,
  isPlannerNote,
  type PlannerEvent,
  type PlannerNote,
  type PlannerTask,
} from "@openbot/contracts/planner";
import { NOTE_MENTION_KINDS, type NoteMentionKind } from "@openbot/contracts/planner-note-markdown";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { render } from "@solidjs/web";
import type { Attrs, Node as PMNode } from "prosemirror-model";
import type { EditorView, NodeView, ViewMutationRecord } from "prosemirror-view";
import { type Accessor, createSignal, For, runWithOwner, type Setter, Show } from "solid-js";
import { Button } from "../../button";
import { Input, NativeSelect } from "../../form";
import {
  AtSign,
  CalendarDays,
  Check,
  ChevronRight,
  Copy,
  File as FileIcon,
  Film,
  Globe2,
  Image as ImageIcon,
  MessageSquare,
  Plus,
  StickyNote,
  Trash2,
  UserRound,
} from "../../icons";
import { CheckboxComplete } from "../../planner-motion/CheckboxComplete";
import { currentText } from "../../text";
import { tableRows } from "./note-doc";
import type { NoteItems } from "./note-items";
import { SYNC_META } from "./note-sync";
import type { NotesHost } from "./notes-host";
import { ViewBlock } from "./ViewBlock";

export interface NoteViewContext {
  host: NotesHost;
  items: NoteItems;
  openTask: (id: string) => void;
  onComplete?: (id: string, done: boolean) => void;
}

const t = currentText().t;

function mount(host: HTMLElement, component: () => import("@solidjs/web").JSX.Element): () => void {
  return render(component, host);
}

function shortDate(date: string, today: string): string {
  if (date === today) return t("app.notes.today");
  const value = new Date(`${date}T12:00:00`);
  const days = Math.round((value.getTime() - new Date(`${today}T12:00:00`).getTime()) / 86_400_000);
  if (days === 1) return t("app.notes.tomorrow");
  return new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(value);
}

/** A to-do line: a real task with a checkbox, its text, and a meta line (due date, tags) once it has them. */
export class TaskView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  #node: PMNode;
  #setNode: Setter<PMNode>;
  #dispose: () => void;

  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined, context: NoteViewContext) {
    this.#node = node;
    this.dom = document.createElement("div");
    this.dom.className = "nb nb-task";
    const box = document.createElement("span");
    box.className = "nb-task-check-host";
    box.contentEditable = "false";
    this.contentDOM = document.createElement("span");
    this.contentDOM.className = "nb-text";
    const meta = document.createElement("span");
    meta.className = "nb-task-meta-host";
    meta.contentEditable = "false";
    this.dom.append(box, this.contentDOM, meta);
    const [current, setNode] = runWithOwner(null, () => createSignal(node, { equals: false }));
    this.#setNode = setNode;
    this.#apply(node);
    const task = (): PlannerTask | null => {
      const value = current();
      if (!value.attrs.live || !value.attrs.id) return null;
      const item = context.items.get("task", String(value.attrs.id));
      return item && "drafts" in item ? item : null;
    };
    const done = () => {
      const item = task();
      return item ? item.status === "done" : Boolean(current().attrs.done);
    };
    const toggle = () => {
      const pos = getPos();
      if (pos === undefined) return;
      const next = !done();
      const value = current();
      view.dispatch(
        view.state.tr.setNodeAttribute(pos, "done", next).setMeta("addToHistory", false).setMeta(SYNC_META, "internal"),
      );
      const item = task();
      if (item && value.attrs.id) {
        context.items.set("task", item.id, { ...item, status: next ? "done" : "todo" });
        context.onComplete?.(item.id, next);
        void context.host.apply({ kind: "complete", id: item.id, done: next }).catch(() => {
          context.items.refresh("task", item.id);
        });
      }
    };
    const disposeBox = mount(box, () => (
      <CheckboxComplete
        checked={done()}
        onChange={() => toggle()}
        onComplete={() => context.host.completionSound?.()}
        label={<span class="sr-only">{t("app.notes.completeTask")}</span>}
        class="nb-check-complete"
      />
    ));
    const disposeMeta = mount(meta, () => (
      <Show when={task()}>
        {(item) => (
          <>
            <Show when={item().due?.date}>
              {(date) => (
                <span class="nb-chip" data-overdue={date() < context.host.today() && !done() ? "true" : "false"}>
                  {shortDate(date(), context.host.today())}
                </span>
              )}
            </Show>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="nb-row-open"
              aria-label={t("app.notes.openTask")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => context.openTask(item().id)}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </>
        )}
      </Show>
    ));
    this.#dispose = () => {
      disposeBox();
      disposeMeta();
    };
  }

  #apply(node: PMNode): void {
    this.dom.dataset.indent = String(node.attrs.indent);
    this.dom.dataset.done = node.attrs.done ? "true" : "false";
    this.dom.dataset.live = node.attrs.live ? "true" : "false";
  }

  update(node: PMNode): boolean {
    if (node.type !== this.#node.type) return false;
    this.#node = node;
    this.#apply(node);
    this.#setNode(node);
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return mutation.type === "attributes" || !inside(this.contentDOM, mutation.target);
  }

  destroy(): void {
    this.#dispose();
  }
}

/** An event or note line: an icon, the line's text (the item's title), and a meta line with the event's day. */
export class ItemLineView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  #node: PMNode;
  #setNode: Setter<PMNode>;
  #dispose: () => void;

  constructor(node: PMNode, context: NoteViewContext) {
    this.#node = node;
    const kind = node.type.name === "event" ? "event" : "note";
    this.dom = document.createElement("div");
    this.dom.className = `nb nb-${kind}`;
    this.dom.dataset.indent = "0";
    const icon = document.createElement("span");
    icon.className = "nb-line-icon";
    icon.contentEditable = "false";
    this.contentDOM = document.createElement("span");
    this.contentDOM.className = "nb-text";
    const meta = document.createElement("span");
    meta.className = "nb-task-meta-host";
    meta.contentEditable = "false";
    this.dom.append(icon, this.contentDOM, meta);
    const [current, setNode] = runWithOwner(null, () => createSignal(node, { equals: false }));
    this.#setNode = setNode;
    const item = () => {
      const value = current();
      if (!value.attrs.live || !value.attrs.id) return null;
      const found = context.items.get(kind, String(value.attrs.id));
      return found && (isPlannerEvent(found) || isPlannerNote(found)) ? found : null;
    };
    const disposeIcon = mount(icon, () =>
      kind === "event" ? <CalendarDays aria-hidden="true" /> : <StickyNote aria-hidden="true" />,
    );
    const disposeMeta = mount(meta, () => (
      <Show when={item()}>
        {(value) => (
          <>
            <Show when={eventOf(value())}>
              {(event) => (
                <span class="nb-chip">
                  {shortDate(event().start.slice(0, 10), context.host.today())}
                  {event().allDay ? "" : ` · ${event().start.slice(11, 16)}`}
                </span>
              )}
            </Show>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="nb-row-open"
              aria-label={t(kind === "event" ? "app.notes.openEvent" : "app.notes.openNote")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => context.host.open({ kind, id: value().id })}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </>
        )}
      </Show>
    ));
    this.#dispose = () => {
      disposeIcon();
      disposeMeta();
    };
  }

  update(node: PMNode): boolean {
    if (node.type !== this.#node.type) return false;
    this.#node = node;
    this.#setNode(node);
    return true;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return mutation.type === "attributes" || !inside(this.contentDOM, mutation.target);
  }

  destroy(): void {
    this.#dispose();
  }
}

const MENTION_ICON: Record<NoteMentionKind, typeof AtSign> = {
  task: Check,
  note: StickyNote,
  event: CalendarDays,
  view: AtSign,
  agent: UserRound,
  chat: MessageSquare,
};

/** An inline `@` mention: a pill with the item's live title; a click opens the item. */
export class MentionView implements NodeView {
  dom: HTMLElement;
  #dispose: () => void;

  constructor(node: PMNode, context: NoteViewContext) {
    this.dom = document.createElement("span");
    this.dom.className = "nb-mention";
    this.dom.dataset.kind = node.attrs.kind;
    const kind: NoteMentionKind = isOneOf(NOTE_MENTION_KINDS, node.attrs.kind) ? node.attrs.kind : "task";
    const id = String(node.attrs.id);
    const live = (): string => {
      if (kind !== "task" && kind !== "note" && kind !== "event") return node.attrs.label;
      const item = context.items.get(kind, id);
      return item && "title" in item ? item.title : node.attrs.label;
    };
    const Icon = MENTION_ICON[kind] ?? AtSign;
    this.#dispose = mount(this.dom, () => (
      <Button
        variant="ghost"
        size="xs"
        type="button"
        class="nb-mention-pill"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => context.host.open({ kind, id })}
      >
        <Icon aria-hidden="true" />
        <span>{live()}</span>
      </Button>
    ));
  }

  stopEvent(): boolean {
    return false;
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.#dispose();
  }
}

const CODE_LANGUAGES = [
  "",
  "swift",
  "javascript",
  "typescript",
  "python",
  "json",
  "html",
  "css",
  "shell",
  "c",
  "java",
  "go",
  "rust",
  "sql",
  "ruby",
] as const;

/** A code block: a language menu and a copy button over the editable code. Return makes a new line; Tab two spaces. */
export class CodeView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  #node: PMNode;
  #setLang: Setter<string>;
  #dispose: () => void;

  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined) {
    this.#node = node;
    this.dom = document.createElement("div");
    this.dom.className = "nb nb-code";
    this.dom.dataset.indent = "0";
    const bar = document.createElement("div");
    bar.className = "nb-code-bar";
    bar.contentEditable = "false";
    const pre = document.createElement("pre");
    this.contentDOM = document.createElement("code");
    pre.append(this.contentDOM);
    this.dom.append(bar, pre);
    const [lang, setLang] = runWithOwner(null, () => createSignal(String(node.attrs.lang ?? "")));
    this.#setLang = setLang;
    const [copied, setCopied] = runWithOwner(null, () => createSignal(false));
    this.#dispose = mount(bar, () => (
      <>
        <NativeSelect
          class="nb-code-lang"
          aria-label={t("app.notes.codeLanguage")}
          value={lang()}
          onChange={(event) => {
            const pos = getPos();
            if (pos === undefined) return;
            view.dispatch(view.state.tr.setNodeAttribute(pos, "lang", event.currentTarget.value));
          }}
        >
          <For each={[...new Set([...CODE_LANGUAGES, lang()])]}>
            {(name) => <option value={name}>{name === "" ? t("app.notes.codePlain") : name}</option>}
          </For>
        </NativeSelect>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          class="nb-icon-button"
          aria-label={t("app.notes.copyCode")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            void navigator.clipboard?.writeText(this.#node.textContent);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied() ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </>
    ));
  }

  update(node: PMNode): boolean {
    if (node.type !== this.#node.type) return false;
    this.#node = node;
    this.#setLang(String(node.attrs.lang ?? ""));
    return true;
  }

  stopEvent(event: Event): boolean {
    return event.target instanceof HTMLSelectElement;
  }

  ignoreMutation(mutation: ViewMutationRecord): boolean {
    return !inside(this.contentDOM, mutation.target);
  }

  destroy(): void {
    this.#dispose();
  }
}

/** Base for atom blocks with their own Solid UI (media, table, view): the editor never reads their DOM. */
abstract class AtomView implements NodeView {
  dom: HTMLElement;
  protected node: Accessor<PMNode>;
  #setNode: Setter<PMNode>;
  #type: PMNode["type"];
  #dispose: () => void = () => undefined;

  constructor(node: PMNode, className: string) {
    this.#type = node.type;
    this.dom = document.createElement("div");
    this.dom.className = `nb nb-atom ${className}`;
    this.dom.dataset.indent = "0";
    this.dom.contentEditable = "false";
    const [read, write] = runWithOwner(null, () => createSignal(node, { equals: false }));
    this.node = read;
    this.#setNode = write;
  }

  protected mount(component: () => import("@solidjs/web").JSX.Element): void {
    this.#dispose = mount(this.dom, component);
  }

  update(node: PMNode): boolean {
    if (node.type !== this.#type) return false;
    this.#setNode(node);
    return true;
  }

  stopEvent(event: Event): boolean {
    const target = event.target;
    return (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLButtonElement ||
      target instanceof HTMLSelectElement ||
      (target instanceof HTMLElement && target.isContentEditable && target !== this.dom)
    );
  }

  ignoreMutation(): boolean {
    return true;
  }

  selectNode(): void {
    this.dom.classList.add("is-selected");
  }

  deselectNode(): void {
    this.dom.classList.remove("is-selected");
  }

  destroy(): void {
    this.#dispose();
  }
}

function setAttrs(view: EditorView, getPos: () => number | undefined, attrs: Attrs): void {
  const pos = getPos();
  if (pos === undefined) return;
  const node = view.state.doc.nodeAt(pos);
  if (!node) return;
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }));
}

function removeBlock(view: EditorView, getPos: () => number | undefined): void {
  const pos = getPos();
  if (pos === undefined) return;
  const node = view.state.doc.nodeAt(pos);
  if (node) view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
  view.focus();
}

function inside(host: HTMLElement, target: unknown): boolean {
  return target instanceof Node && host.contains(target);
}

function eventOf(item: PlannerEvent | PlannerNote): PlannerEvent | null {
  return isPlannerEvent(item) ? item : null;
}

function videoEmbed(src: string): string | null {
  const youtube = /(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/)([\w-]{6,})/u.exec(src);
  if (youtube) return `https://www.youtube-nocookie.com/embed/${youtube[1]}`;
  const vimeo = /vimeo\.com\/(\d+)/u.exec(src);
  if (vimeo) return `https://player.vimeo.com/video/${vimeo[1]}`;
  return null;
}

const MAX_INLINE_IMAGE = 1_000_000;

/** An empty media block: paste a link (or, for images, pick a small file). */
function MediaEmpty(props: {
  kind: "image" | "video" | "bookmark" | "file";
  onSet: (value: string, name?: string) => void;
  onRemove: () => void;
}) {
  const [error, setError] = createSignal("");
  const icon = () => {
    if (props.kind === "image") return <ImageIcon aria-hidden="true" />;
    if (props.kind === "video") return <Film aria-hidden="true" />;
    if (props.kind === "file") return <FileIcon aria-hidden="true" />;
    return <Globe2 aria-hidden="true" />;
  };
  const placeholder = () =>
    props.kind === "video"
      ? t("app.notes.pasteVideo")
      : props.kind === "image"
        ? t("app.notes.pasteImage")
        : props.kind === "file"
          ? t("app.notes.pasteFile")
          : t("app.notes.pasteLink");
  let input!: HTMLInputElement;
  const pick = (file: File | undefined) => {
    if (!file) return;
    if (props.kind === "image" && file.size > MAX_INLINE_IMAGE) {
      setError(t("app.notes.imageTooLarge"));
      return;
    }
    if (props.kind === "image") {
      const reader = new FileReader();
      reader.onload = () => props.onSet(String(reader.result), file.name);
      reader.readAsDataURL(file);
      return;
    }
  };
  return (
    <div class="nb-media-empty">
      {icon()}
      <form
        class="nb-media-form"
        onSubmit={(event) => {
          event.preventDefault();
          const value = input.value.trim();
          if (/^https?:\/\/\S+$/iu.test(value) || /^file:\/\//iu.test(value)) props.onSet(value);
          else setError(t("app.notes.needLink"));
        }}
      >
        <Input
          ref={input}
          class="nb-media-input"
          placeholder={placeholder()}
          aria-label={placeholder()}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            if (props.kind !== "image") return;
            event.preventDefault();
            pick(event.dataTransfer?.files[0]);
          }}
        />
        <Button variant="ghost" size="xs" type="submit" class="nb-media-button">
          {t("app.notes.embed")}
        </Button>
        <Show when={props.kind === "image"}>
          <label class="nb-media-button">
            {t("app.notes.upload")}
            <Input
              type="file"
              hidden
              accept={props.kind === "image" ? "image/*" : undefined}
              onChange={(event) => pick(event.currentTarget.files?.[0])}
            />
          </label>
        </Show>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          class="nb-icon-button"
          aria-label={t("app.notes.removeBlock")}
          onClick={props.onRemove}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </form>
      <Show when={error()}>
        <span class="nb-media-error" role="alert">
          {error()}
        </span>
      </Show>
    </div>
  );
}

export class MediaView extends AtomView {
  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined, context: NoteViewContext) {
    super(node, `nb-${node.type.name}`);
    const name = node.type.name;
    const kind = name === "image" || name === "video" || name === "file" ? name : "bookmark";
    const field = kind === "bookmark" ? "url" : "src";
    const src = () => String(this.node().attrs[field] ?? "");
    this.mount(() => (
      <Show
        when={src()}
        fallback={
          <MediaEmpty
            kind={kind}
            onSet={(value, name) =>
              setAttrs(view, getPos, {
                [field]: value,
                ...(kind === "file" ? { name: name ?? value.split("/").at(-1) ?? value } : {}),
                ...(kind === "image" && name ? { alt: name } : {}),
              })
            }
            onRemove={() => removeBlock(view, getPos)}
          />
        }
      >
        {(value) => {
          if (kind === "image")
            return <img class="nb-image" src={value()} alt={this.node().attrs.alt} loading="lazy" />;
          if (kind === "video") {
            const embed = videoEmbed(value());
            return embed ? (
              <iframe
                class="nb-video"
                src={embed}
                title={this.node().attrs.title || t("app.notes.video")}
                allow="encrypted-media; picture-in-picture; fullscreen"
                sandbox="allow-scripts allow-same-origin allow-presentation"
              />
            ) : (
              // biome-ignore lint/a11y/useMediaCaption: a user's own video file has no caption track
              <video class="nb-video" src={value()} controls preload="metadata" />
            );
          }
          if (kind === "file")
            return (
              <Button
                variant="ghost"
                size="xs"
                type="button"
                class="nb-file"
                onClick={() => context.host.openUrl(value())}
              >
                <FileIcon aria-hidden="true" />
                <span>{this.node().attrs.name || value()}</span>
              </Button>
            );
          return (
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="nb-bookmark"
              onClick={() => context.host.openUrl(value())}
            >
              <Globe2 aria-hidden="true" />
              <span class="nb-bookmark-text">
                <span class="nb-bookmark-title">{this.node().attrs.title || hostOf(value())}</span>
                <span class="nb-bookmark-url">{value()}</span>
              </span>
            </Button>
          );
        }}
      </Show>
    ));
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A table: the first row is the header; cells hold inline Markdown; + buttons add a row or a column. */
export class TableView extends AtomView {
  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined) {
    super(node, "nb-table");
    const rows = () => tableRows(this.node().attrs.rows);
    const write = (next: string[][]) => setAttrs(view, getPos, { rows: next });
    const setCell = (row: number, column: number, value: string) => {
      const next = rows().map((cells) => [...cells]);
      const target = next[row];
      if (!target || target[column] === value) return;
      target[column] = value;
      write(next);
    };
    const width = () => Math.max(1, ...rows().map((row) => row.length));
    this.mount(() => (
      <div class="nb-table-wrap">
        <table class="nb-table-grid">
          <tbody>
            <For each={rows()}>
              {(row, rowIndex) => (
                <tr>
                  <For each={Array.from({ length: width() }, (_, index) => index)}>
                    {(column) => (
                      <td
                        class="nb-cell"
                        data-header={rowIndex() === 0 ? "true" : "false"}
                        contenteditable="plaintext-only"
                        onBlur={(event) => setCell(rowIndex(), column, event.currentTarget.textContent ?? "")}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            event.currentTarget.blur();
                          }
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          const next = rows().filter((_, index) => index !== rowIndex());
                          if (rowIndex() > 0 && next.length > 0) write(next);
                        }}
                      >
                        {row[column] ?? ""}
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          class="nb-table-add nb-table-add-row"
          aria-label={t("app.notes.addRow")}
          onClick={() => write([...rows(), Array.from({ length: width() }, () => "")])}
        >
          <Plus aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          type="button"
          class="nb-table-add nb-table-add-column"
          aria-label={t("app.notes.addColumn")}
          onClick={() =>
            write(rows().map((row) => [...row, ...Array.from({ length: width() - row.length + 1 }, () => "")]))
          }
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
    ));
  }
}

export class ViewBlockView extends AtomView {
  constructor(node: PMNode, view: EditorView, getPos: () => number | undefined, context: NoteViewContext) {
    super(node, "nb-view");
    this.mount(() => (
      <ViewBlock
        host={context.host}
        items={context.items}
        viewId={String(this.node().attrs.id ?? "")}
        title={String(this.node().attrs.title ?? "")}
        onPick={(id, title) => setAttrs(view, getPos, { id, title })}
        onRemove={() => removeBlock(view, getPos)}
        onOpenTask={context.openTask}
      />
    ));
  }
}
