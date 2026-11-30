/**
 * Fork (WP-NOTES): one note, top to bottom as in Woday's "The note page": cover, icon and title, the badge row
 * (created, edited, its day, tags, and a dashed + for Add tag / Add to day / Add cover), then the blocks.
 * Every change is a planner op.
 */

import type { PlannerNote, PlannerNotePatch } from "@openbot/contracts/planner";
import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show, untrack } from "solid-js";
import { Button } from "../../button";
import { Input } from "../../form";
import { CalendarDays, Clock3, Image as ImageIcon, Plus, Smile, Tag, X } from "../../icons";
import { currentText } from "../../text";
import { NoteEditor, type NoteEditorApi } from "./NoteEditor";
import { type MenuItem, MenuPopover } from "./NoteMenus";
import { NotePopover, type PopoverAnchor } from "./NotePopover";
import type { NoteExtensionFactory } from "./note-extension";
import type { NoteLineDecorator } from "./note-line-decorations";
import type { NotesHost } from "./notes-host";

const NOTE_ICONS = [
  "📝",
  "📌",
  "✅",
  "📅",
  "💡",
  "🚀",
  "🎯",
  "📚",
  "🧠",
  "🛒",
  "✈️",
  "🏠",
  "💼",
  "💰",
  "🧾",
  "📈",
  "🎨",
  "🎬",
  "🎵",
  "📷",
  "🍳",
  "🏃",
  "🧘",
  "🌱",
  "🐶",
  "🦕",
  "🌍",
  "⭐",
  "❤️",
  "🔥",
  "⚙️",
  "🤖",
];

/** Built-in covers: CSS gradients, so they need no download. Any https image URL works too. */
const NOTE_COVERS = [
  "gradient:dawn",
  "gradient:forest",
  "gradient:ocean",
  "gradient:dusk",
  "gradient:sand",
  "gradient:mono",
];

function coverStyle(cover: string | undefined): JSX.CSSProperties | undefined {
  if (!cover) return undefined;
  if (cover.startsWith("gradient:")) return undefined;
  return { "background-image": `url("${cover.replace(/"/gu, "%22")}")` };
}

function anchorOf(element: HTMLElement): PopoverAnchor {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, top: rect.top, bottom: rect.bottom };
}

function addDays(today: string, days: number): string {
  const value = new Date(`${today}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function formatDay(date: string): string {
  return new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(
    new Date(`${date}T12:00:00`),
  );
}

type Popup =
  | { kind: "icon"; anchor: PopoverAnchor }
  | { kind: "cover"; anchor: PopoverAnchor }
  | { kind: "plus"; anchor: PopoverAnchor }
  | { kind: "day"; anchor: PopoverAnchor }
  | { kind: "tag"; anchor: PopoverAnchor };

export function NotePage(props: {
  host: NotesHost;
  note: PlannerNote;
  knownTags?: (() => readonly string[]) | undefined;
  decorators?: readonly NoteLineDecorator[] | undefined;
  /** WP-MAGIC: Magic Lines (and other per-note features). */
  extension?: NoteExtensionFactory | undefined;
  onOpenTask?: ((id: string) => void) | undefined;
  autofocusTitle?: boolean | undefined;
}) {
  const t = currentText().t;
  const [note, setNote] = createSignal(() => props.note);
  let plusButton: HTMLElement | undefined;
  // One extension per open note (the page is keyed by note); it reads the note live.
  const extension = untrack(() => props.extension)?.({ note: () => note(), plusAnchor: () => plusButton });
  const decorators = untrack(() => [...(props.decorators ?? []), ...(extension?.decorators ?? [])]);
  const [popup, setPopup] = createSignal<Popup | null>(null);
  const [title, setTitle] = createSignal(() => props.note.title);
  let editor: NoteEditorApi | null = null;
  let titleTimer: ReturnType<typeof setTimeout> | undefined;
  onSettled(() => {
    const stop = props.host.onChanged((event) => {
      if (!event.refs.some((ref) => ref.entity === "note" && ref.id === props.note.id)) return;
      void props.host.note({ id: props.note.id }).then((fresh) => {
        if (!fresh) return;
        setNote(fresh);
        if (document.activeElement?.classList.contains("note-title") !== true) setTitle(fresh.title);
      });
    });
    return () => {
      stop();
      if (titleTimer) {
        clearTimeout(titleTimer);
        void patch({ title: title() });
      }
    };
  });
  const patch = (fields: PlannerNotePatch) =>
    props.host.apply({ kind: "update", entity: "note", id: props.note.id, patch: fields });
  const today = () => props.host.today();
  const close = () => setPopup(null);
  const plusItems = (): MenuItem[] => [
    ...(extension?.plusItems?.() ?? []),
    {
      key: "tag",
      label: t("app.notes.addTag"),
      icon: () => <Tag aria-hidden="true" />,
      run: () => setPopup((open) => (open ? { kind: "tag", anchor: open.anchor } : null)),
    },
    {
      key: "day",
      label: t("app.notes.addToDay"),
      icon: () => <CalendarDays aria-hidden="true" />,
      run: () => setPopup((open) => (open ? { kind: "day", anchor: open.anchor } : null)),
    },
    {
      key: "cover",
      label: t("app.notes.addCover"),
      icon: () => <ImageIcon aria-hidden="true" />,
      run: () => setPopup((open) => (open ? { kind: "cover", anchor: open.anchor } : null)),
    },
  ];
  const dayItems = (): MenuItem[] => {
    const pick = (date: string | null) => () => {
      close();
      void patch({ date });
    };
    return [
      { key: "today", label: t("app.notes.today"), hint: formatDay(today()), run: pick(today()) },
      {
        key: "tomorrow",
        label: t("app.notes.tomorrow"),
        hint: formatDay(addDays(today(), 1)),
        run: pick(addDays(today(), 1)),
      },
      {
        key: "next",
        label: t("app.notes.nextWeek"),
        hint: formatDay(addDays(today(), 7)),
        run: pick(addDays(today(), 7)),
      },
      ...(note().date ? [{ key: "remove", label: t("app.notes.removeFromDay"), danger: true, run: pick(null) }] : []),
    ];
  };
  const [tagDraft, setTagDraft] = createSignal("");
  const addTag = (raw: string) => {
    const tag = raw.trim().replace(/^#/u, "").toLowerCase();
    if (!tag) return;
    const tags = note().tags.includes(tag) ? note().tags : [...note().tags, tag];
    setTagDraft("");
    close();
    void patch({ tags });
  };
  const removeTag = (tag: string) => void patch({ tags: note().tags.filter((entry) => entry !== tag) });
  const [iconDraft, setIconDraft] = createSignal("");
  const [coverDraft, setCoverDraft] = createSignal("");
  return (
    <article class="note-page" data-has-cover={note().cover ? "true" : "false"}>
      <Show when={note().cover}>
        {(cover) => (
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="note-cover"
            data-cover={cover().startsWith("gradient:") ? cover().slice(9) : "image"}
            style={coverStyle(cover())}
            aria-label={t("app.notes.changeCover")}
            onClick={(event) => setPopup({ kind: "cover", anchor: anchorOf(event.currentTarget) })}
          />
        )}
      </Show>
      <div class="note-page-column">
        <header class="note-head">
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="note-icon-button"
            aria-label={t("app.notes.changeIcon")}
            onClick={(event) => setPopup({ kind: "icon", anchor: anchorOf(event.currentTarget) })}
          >
            <Show when={note().icon} fallback={<Smile aria-hidden="true" />}>
              {(icon) => <span class="note-icon">{icon()}</span>}
            </Show>
          </Button>
          <Input
            class="note-title"
            value={title()}
            placeholder={t("app.notes.untitled")}
            aria-label={t("app.notes.title")}
            ref={(element: HTMLInputElement) => {
              if (props.autofocusTitle) requestAnimationFrame(() => element.focus());
            }}
            onInput={(event) => {
              setTitle(event.currentTarget.value);
              clearTimeout(titleTimer);
              titleTimer = setTimeout(() => {
                titleTimer = undefined;
                void patch({ title: title() });
              }, 500);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === "ArrowDown") {
                event.preventDefault();
                editor?.focus();
              }
            }}
          />
        </header>
        <div class="note-badges">
          <span class="nb-badge">
            <CalendarDays aria-hidden="true" />
            {t("app.notes.created", { date: formatDay(note().createdAt.slice(0, 10)) })}
          </span>
          <span class="nb-badge">
            <Clock3 aria-hidden="true" />
            {t("app.notes.edited", { date: formatDay(note().updatedAt.slice(0, 10)) })}
          </span>
          <Show when={note().date}>
            {(date) => (
              <Button
                variant="ghost"
                size="xs"
                type="button"
                class="nb-badge nb-badge-button"
                data-kind="day"
                onClick={(event) => setPopup({ kind: "day", anchor: anchorOf(event.currentTarget) })}
              >
                <CalendarDays aria-hidden="true" />
                {date() === today() ? t("app.notes.today") : formatDay(date())}
              </Button>
            )}
          </Show>
          <For each={note().tags}>
            {(tag) => (
              <span class="nb-badge" data-kind="tag">
                #{tag}
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  class="nb-badge-x"
                  aria-label={t("app.notes.removeTag", { tag })}
                  onClick={() => removeTag(tag)}
                >
                  <X aria-hidden="true" />
                </Button>
              </span>
            )}
          </For>
          {extension?.badges?.()}
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-badge nb-badge-plus"
            aria-label={t("app.notes.addDetail")}
            ref={(element: HTMLButtonElement) => {
              plusButton = element;
            }}
            onClick={() => plusButton && setPopup({ kind: "plus", anchor: anchorOf(plusButton) })}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
        <NoteEditor
          host={props.host}
          noteId={props.note.id}
          bodyMd={props.note.bodyMd}
          tags={props.note.tags}
          date={props.note.date}
          taskId={props.note.parentId}
          decorators={decorators}
          knownTags={props.knownTags}
          onOpenTask={props.onOpenTask}
          class={extension?.editorClass?.()}
          ref={(api) => {
            editor = api;
          }}
        />
        {extension?.layer?.()}
      </div>
      <Show when={popup()} keyed>
        {(current) => {
          if (current.kind === "plus")
            return (
              <MenuPopover
                anchor={current.anchor}
                label={t("app.notes.addDetail")}
                items={plusItems()}
                onClose={close}
              />
            );
          if (current.kind === "day")
            return (
              <MenuPopover anchor={current.anchor} label={t("app.notes.addToDay")} items={dayItems()} onClose={close} />
            );
          if (current.kind === "tag")
            return (
              <NotePopover anchor={current.anchor} label={t("app.notes.addTag")} onClose={close} class="note-menu">
                <form
                  class="note-popover-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    addTag(tagDraft());
                  }}
                >
                  <Input
                    class="note-popover-input"
                    value={tagDraft()}
                    placeholder={t("app.notes.tagPlaceholder")}
                    aria-label={t("app.notes.addTag")}
                    ref={(element: HTMLInputElement) => requestAnimationFrame(() => element.focus())}
                    onInput={(event) => setTagDraft(event.currentTarget.value)}
                    onKeyDown={(event) => event.key === "Escape" && close()}
                  />
                </form>
                <div class="note-menu-list">
                  <For
                    each={(props.knownTags?.() ?? [])
                      .filter((tag) => !note().tags.includes(tag) && tag.includes(tagDraft().toLowerCase()))
                      .slice(0, 8)}
                  >
                    {(tag) => (
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        class="note-menu-item"
                        onClick={() => addTag(tag)}
                      >
                        <span class="note-menu-label">#{tag}</span>
                      </Button>
                    )}
                  </For>
                </div>
              </NotePopover>
            );
          if (current.kind === "icon")
            return (
              <NotePopover
                anchor={current.anchor}
                label={t("app.notes.changeIcon")}
                onClose={close}
                class="note-picker"
              >
                <form
                  class="note-popover-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const value = [...iconDraft().trim()].slice(0, 2).join("");
                    if (value) {
                      close();
                      void patch({ icon: value });
                    }
                  }}
                >
                  <Input
                    class="note-popover-input"
                    value={iconDraft()}
                    placeholder={t("app.notes.iconPlaceholder")}
                    aria-label={t("app.notes.changeIcon")}
                    onInput={(event) => setIconDraft(event.currentTarget.value)}
                  />
                  <Show when={note().icon}>
                    <Button
                      variant="ghost"
                      size="xs"
                      type="button"
                      class="note-text-button"
                      onClick={() => {
                        close();
                        void patch({ icon: null });
                      }}
                    >
                      {t("app.notes.removeIcon")}
                    </Button>
                  </Show>
                </form>
                <div class="note-icon-grid">
                  <For each={NOTE_ICONS}>
                    {(icon) => (
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        class="note-icon-choice"
                        aria-label={icon}
                        onClick={() => {
                          close();
                          void patch({ icon });
                        }}
                      >
                        {icon}
                      </Button>
                    )}
                  </For>
                </div>
              </NotePopover>
            );
          return (
            <NotePopover anchor={current.anchor} label={t("app.notes.addCover")} onClose={close} class="note-picker">
              <div class="note-cover-grid">
                <For each={NOTE_COVERS}>
                  {(cover) => (
                    <Button
                      variant="ghost"
                      size="xs"
                      type="button"
                      class="note-cover-choice"
                      data-cover={cover.slice(9)}
                      aria-label={cover.slice(9)}
                      onClick={() => {
                        close();
                        void patch({ cover });
                      }}
                    />
                  )}
                </For>
              </div>
              <form
                class="note-popover-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const url = coverDraft().trim();
                  if (/^https:\/\/\S+$/iu.test(url) && url.length <= 2_000) {
                    close();
                    void patch({ cover: url });
                  }
                }}
              >
                <Input
                  class="note-popover-input"
                  value={coverDraft()}
                  placeholder={t("app.notes.coverPlaceholder")}
                  aria-label={t("app.notes.coverPlaceholder")}
                  onInput={(event) => setCoverDraft(event.currentTarget.value)}
                />
                <Show when={note().cover}>
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    class="note-text-button"
                    onClick={() => {
                      close();
                      void patch({ cover: null });
                    }}
                  >
                    {t("app.notes.removeCover")}
                  </Button>
                </Show>
              </form>
            </NotePopover>
          );
        }}
      </Show>
    </article>
  );
}
