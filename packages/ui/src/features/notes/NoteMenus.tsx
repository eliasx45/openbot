/**
 * Fork (WP-NOTES): the editor's menus: the `/` block menu, `@` link menu, `#` tag menu, `@` date menu in to-do
 * lines, and the six-dot handle's block menu. All open in a `NotePopover` (§3b #4) with the first row
 * highlighted; ↑ ↓ move, Return or Tab picks, Esc closes.
 */

import type { AppTextKey } from "@openbot/i18n";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { Button } from "../../button";
import {
  CalendarDays,
  Check,
  Code,
  Copy,
  CopyPlus,
  File as FileIcon,
  Film,
  Globe2,
  Hash,
  Heading1,
  Image as ImageIcon,
  LayoutGrid,
  List,
  ListOrdered,
  ListTodo,
  MessageSquare,
  Minus,
  StickyNote,
  TableIcon,
  TextQuote,
  Trash2,
  Type,
  UserRound,
} from "../../icons";
import { currentText } from "../../text";
import { NotePopover, type PopoverAnchor } from "./NotePopover";

export type SlashBlock =
  | "paragraph"
  | "heading"
  | "bullet"
  | "ordered"
  | "task"
  | "event"
  | "note_link"
  | "quote"
  | "divider"
  | "code_block"
  | "image"
  | "video"
  | "bookmark"
  | "file"
  | "table"
  | "view";

export interface MenuItem {
  key: string;
  label: string;
  hint?: string | undefined;
  icon?: (() => import("@solidjs/web").JSX.Element) | undefined;
  checked?: boolean | undefined;
  danger?: boolean | undefined;
  run: () => void;
}

const SLASH_BLOCKS: readonly { block: SlashBlock; label: AppTextKey; words: string; icon: typeof Type }[] = [
  { block: "paragraph", label: "app.notes.blockText", words: "text paragraph plain", icon: Type },
  { block: "heading", label: "app.notes.blockHeading", words: "heading title h1", icon: Heading1 },
  { block: "bullet", label: "app.notes.blockBullet", words: "bullet list unordered", icon: List },
  { block: "ordered", label: "app.notes.blockNumbered", words: "numbered list ordered", icon: ListOrdered },
  { block: "task", label: "app.notes.blockTask", words: "task todo to-do checkbox", icon: ListTodo },
  { block: "event", label: "app.notes.blockEvent", words: "event calendar meeting", icon: CalendarDays },
  { block: "note_link", label: "app.notes.blockNote", words: "note page link", icon: StickyNote },
  { block: "quote", label: "app.notes.blockQuote", words: "quote blockquote", icon: TextQuote },
  { block: "divider", label: "app.notes.blockDivider", words: "divider rule line separator", icon: Minus },
  { block: "code_block", label: "app.notes.blockCode", words: "code snippet", icon: Code },
  { block: "image", label: "app.notes.blockImage", words: "image picture photo", icon: ImageIcon },
  { block: "video", label: "app.notes.blockVideo", words: "video youtube vimeo", icon: Film },
  { block: "bookmark", label: "app.notes.blockLink", words: "link bookmark url web", icon: Globe2 },
  { block: "file", label: "app.notes.blockFile", words: "file attachment pdf", icon: FileIcon },
  { block: "table", label: "app.notes.blockTable", words: "table grid", icon: TableIcon },
  { block: "view", label: "app.notes.blockView", words: "view embed saved list", icon: LayoutGrid },
];

const TURN_INTO: readonly SlashBlock[] = [
  "paragraph",
  "heading",
  "bullet",
  "ordered",
  "task",
  "event",
  "note_link",
  "quote",
  "code_block",
];

export function slashItems(query: string, run: (block: SlashBlock) => void): MenuItem[] {
  const t = currentText().t;
  const wanted = query.trim().toLowerCase();
  return SLASH_BLOCKS.filter(
    (entry) => wanted === "" || t(entry.label).toLowerCase().includes(wanted) || entry.words.includes(wanted),
  ).map((entry) => ({
    key: entry.block,
    label: t(entry.label),
    icon: () => <entry.icon aria-hidden="true" />,
    run: () => run(entry.block),
  }));
}

export const MENTION_ICONS = {
  task: ListTodo,
  note: StickyNote,
  event: CalendarDays,
  view: LayoutGrid,
  agent: UserRound,
  chat: MessageSquare,
} as const;

export const TAG_ICON = Hash;

/** A keyboard-driven list in a popover. `keys` is how the editor forwards ↑ ↓ Return Tab Esc. */
export function MenuPopover(props: {
  anchor: PopoverAnchor;
  label: string;
  heading?: string | undefined;
  items: MenuItem[];
  empty?: string | undefined;
  onClose: () => void;
  keys?: ((handler: ((key: string) => boolean) | null) => void) | undefined;
}) {
  const [active, setActive] = createSignal(0);
  createEffect(
    () => props.items.length,
    () => {
      setActive(0);
    },
  );
  const handle = (key: string): boolean => {
    const count = props.items.length;
    if (key === "Escape") {
      props.onClose();
      return true;
    }
    if (count === 0) return false;
    if (key === "ArrowDown") setActive((active() + 1) % count);
    else if (key === "ArrowUp") setActive((active() - 1 + count) % count);
    else if (key === "Enter" || key === "Tab") props.items[Math.min(active(), count - 1)]?.run();
    else return false;
    return true;
  };
  props.keys?.(handle);
  onCleanup(() => props.keys?.(null));
  return (
    <NotePopover anchor={props.anchor} label={props.label} onClose={props.onClose} class="note-menu" keepFocus>
      <Show when={props.heading}>{(heading) => <div class="note-menu-heading">{heading()}</div>}</Show>
      <div class="note-menu-list">
        <For each={props.items} fallback={<div class="note-menu-empty">{props.empty}</div>}>
          {(item, index) => (
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="note-menu-item"
              data-active={index() === active() ? "true" : "false"}
              data-danger={item.danger ? "true" : "false"}
              onPointerMove={() => void setActive(index())}
              onClick={() => item.run()}
            >
              <span class="note-menu-icon">{item.icon?.()}</span>
              <span class="note-menu-label">{item.label}</span>
              <Show when={item.hint}>{(hint) => <span class="note-menu-hint">{hint()}</span>}</Show>
              <Show when={item.checked}>
                <Check class="note-menu-check" aria-hidden="true" />
              </Show>
            </Button>
          )}
        </For>
      </div>
    </NotePopover>
  );
}

export function blockMenuItems(options: {
  current: string;
  convertible: boolean;
  turnInto: (block: SlashBlock) => void;
  duplicate: () => void;
  copy: () => void;
  remove: () => void;
}): MenuItem[] {
  const t = currentText().t;
  const turn: MenuItem[] = options.convertible
    ? TURN_INTO.map((block) => {
        const entry = SLASH_BLOCKS.find((candidate) => candidate.block === block);
        return {
          key: `turn-${block}`,
          label: entry ? t(entry.label) : block,
          icon: () => (entry ? <entry.icon aria-hidden="true" /> : null),
          checked: options.current === block,
          run: () => options.turnInto(block),
        };
      })
    : [];
  return [
    ...turn,
    {
      key: "duplicate",
      label: t("app.notes.duplicate"),
      icon: () => <CopyPlus aria-hidden="true" />,
      run: options.duplicate,
    },
    { key: "copy", label: t("app.notes.copy"), icon: () => <Copy aria-hidden="true" />, run: options.copy },
    {
      key: "delete",
      label: t("app.notes.delete"),
      icon: () => <Trash2 aria-hidden="true" />,
      danger: true,
      run: options.remove,
    },
  ];
}
