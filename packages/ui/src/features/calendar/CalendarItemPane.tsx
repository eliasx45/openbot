import { Button, CalendarDays, ExternalLink, IconButton, Input, Lock, Repeat, Trash2, X } from "@openbot/ui";
import { CheckboxComplete } from "@openbot/ui/planner-motion/CheckboxComplete";
import { createSignal, For, Show, useContext } from "solid-js";
import { useText } from "../../text";
import { CalendarGridContext } from "./calendar-grid-context";
import { type CalendarItem, itemTiming } from "./calendar-model";

/** What the page knows about a card beyond the grid's item. */
export interface CalendarItemDetails {
  notes?: string | undefined;
  location?: string | undefined;
  links: readonly { url: string; title?: string | undefined }[];
  /** "Google · Work", "Apple Calendar · Home", "Routine", the collection's name. */
  sourceLabel?: string | undefined;
  color?: string | undefined;
  /** A repeating event, in words ("Every week"). */
  repeatText?: string | undefined;
  /** People and agents can change it (not synced, not a run or a collection row). */
  editable: boolean;
  /** Google Meet: a room is asked for, or here. */
  meet: "none" | "requested" | "ready";
  meetUrl?: string | undefined;
}

export interface CalendarItemPaneProps {
  item: CalendarItem;
  details: CalendarItemDetails;
  onRename: (title: string) => void;
  onNotes: (notes: string) => void;
  onLocation: (location: string) => void;
  onToggle?: ((done: boolean) => void) | undefined;
  onDelete?: (() => void) | undefined;
  /** "Add Google Meet link" (events of OpenBot's own, with a two-way Google account). */
  onAddMeet?: (() => void) | undefined;
  /** Shown under a requested Meet link when no Google account can make it yet. */
  meetHint?: string | undefined;
  /** A routine run or a collection row: open where it lives. */
  onOpenSource?: (() => void) | undefined;
  onClose: () => void;
}

/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): the item pane in the right sidebar (WP-MOTION's `SidePane`: in the
 * layout at once, an 80 ms fade, a new item cross-fades). Title, notes and place save when the field is left or on
 * Return; synced items, routine runs and collection rows are read-only and say where they come from.
 */
export function CalendarItemPane(props: CalendarItemPaneProps) {
  const { t } = useText();
  const ctx = useContext(CalendarGridContext);
  return (
    <div class="cal-pane cal-item-pane" data-kind={props.item.kind} style={{ "--cal-color": props.details.color }}>
      <div class="cal-pane-header">
        <Show when={props.item.checkable && props.onToggle}>
          {(toggle) => (
            <span class="cal-check">
              <CheckboxComplete
                checked={props.item.done === true}
                disabled={!props.details.editable}
                label={
                  <span class="sr-only">
                    {t(props.item.done ? "app.calendar.reopen" : "app.calendar.complete", { title: props.item.title })}
                  </span>
                }
                onChange={(done) => toggle()(done)}
              />
            </span>
          )}
        </Show>
        <Show when={props.item.kind === "event"}>
          <span class="cal-calendar-dot" aria-hidden="true" />
        </Show>
        <PaneField
          class="cal-pane-name"
          value={props.item.title}
          label={t("app.calendar.fieldTitle")}
          disabled={!props.details.editable}
          onCommit={(value) => {
            if (value.trim()) props.onRename(value.trim());
          }}
        />
        <IconButton variant="ghost" size="icon-sm" label={t("app.calendar.closePane")} onClick={() => props.onClose()}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <p class="cal-pane-when">{ctx.whenText(itemTiming(props.item))}</p>
      <div class="cal-pane-badges">
        <Show when={props.details.sourceLabel}>
          {(label) => (
            <span class="cal-badge" data-locked={props.details.editable ? undefined : ""}>
              <Show when={!props.details.editable}>
                <Lock aria-hidden="true" />
              </Show>
              {label()}
            </span>
          )}
        </Show>
        <Show when={props.details.repeatText}>
          {(text) => (
            <span class="cal-badge">
              <Repeat aria-hidden="true" />
              {text()}
            </span>
          )}
        </Show>
        <Show when={!props.details.editable && !props.details.sourceLabel}>
          <span class="cal-badge" data-locked="">
            <Lock aria-hidden="true" />
            {t("app.calendar.readOnly")}
          </span>
        </Show>
      </div>
      <Show when={props.item.kind === "event" && (props.details.editable || props.details.location)}>
        <PaneField
          value={props.details.location ?? ""}
          label={t("app.calendar.fieldLocation")}
          placeholder={t("app.calendar.fieldLocationEmpty")}
          disabled={!props.details.editable}
          onCommit={(value) => props.onLocation(value)}
        />
      </Show>
      <Show
        when={
          (props.item.kind === "event" || props.item.kind === "task") && (props.details.editable || props.details.notes)
        }
      >
        <PaneField
          value={props.details.notes ?? ""}
          label={t("app.calendar.fieldNotes")}
          placeholder={t("app.calendar.fieldNotesEmpty")}
          disabled={!props.details.editable}
          onCommit={(value) => props.onNotes(value)}
        />
      </Show>
      <Show when={props.item.kind === "event"}>
        <div class="cal-pane-meet">
          <Show
            when={props.details.meet === "ready" && props.details.meetUrl}
            fallback={
              <Show
                when={props.details.meet === "requested"}
                fallback={
                  <Show when={props.onAddMeet && props.details.editable}>
                    <Button variant="outline" size="sm" class="cal-meet-button" onClick={() => props.onAddMeet?.()}>
                      {t("app.calendar.addMeet")}
                    </Button>
                  </Show>
                }
              >
                <p class="cal-pane-note">{props.meetHint ?? t("app.calendar.meetRequested")}</p>
              </Show>
            }
          >
            {(url) => (
              <a class="cal-pane-link" href={url()} target="_blank" rel="noreferrer">
                <ExternalLink aria-hidden="true" />
                {t("app.calendar.joinMeet")}
              </a>
            )}
          </Show>
        </div>
      </Show>
      <Show when={props.details.links.filter((link) => !/meet\.google\.com\//u.test(link.url)).length > 0}>
        <ul class="cal-pane-links">
          <For each={props.details.links.filter((link) => !/meet\.google\.com\//u.test(link.url))}>
            {(link) => (
              <li>
                <a class="cal-pane-link" href={link.url} target="_blank" rel="noreferrer">
                  <ExternalLink aria-hidden="true" />
                  {link.title ?? link.url}
                </a>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="cal-pane-actions">
        <Button variant="outline" size="sm" onClick={() => ctx.openDay(props.item.start.slice(0, 10))}>
          <CalendarDays aria-hidden="true" />
          {t("app.calendar.openDayView")}
        </Button>
        <Show when={props.onOpenSource}>
          {(open) => (
            <Button variant="outline" size="sm" onClick={() => open()()}>
              <ExternalLink aria-hidden="true" />
              {t(props.item.kind === "run" ? "app.calendar.openRoutine" : "app.calendar.openCollection")}
            </Button>
          )}
        </Show>
        <Show when={props.onDelete && props.details.editable}>
          <Button variant="destructive-ghost" size="sm" onClick={() => props.onDelete?.()}>
            <Trash2 aria-hidden="true" />
            {t("app.calendar.delete")}
          </Button>
        </Show>
      </div>
    </div>
  );
}

/** A text field that keeps its own draft and saves when it is left or on Return; Esc puts the saved text back. */
function PaneField(props: {
  value: string;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  class?: string;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = createSignal<string | null>(null);
  const shown = () => draft() ?? props.value;
  const commit = () => {
    const value = draft();
    setDraft(null);
    if (value !== null && value !== props.value) props.onCommit(value);
  };
  return (
    <Input
      size="sm"
      class={props.class ? `cal-pane-field ${props.class}` : "cal-pane-field"}
      value={shown()}
      placeholder={props.placeholder}
      aria-label={props.label}
      disabled={props.disabled}
      onValueChange={setDraft}
      onBlur={commit}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}
