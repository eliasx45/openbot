// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher body's rows, the Calendar tab's mini
// month, the Ask hint and the picker/actions menus. Rows never animate in or out (REPORT §3a); the highlighted
// row follows the arrow keys from the capture line (the keyboard stays in the line), so rows are not tab stops.

import { Button, Kbd } from "@openbot/ui";
import { AnchoredPopover } from "@openbot/ui/planner-motion/AnchoredPopover";
import { CheckboxComplete } from "@openbot/ui/planner-motion/CheckboxComplete";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

/** Fork 194: a real pointer move (not the one Chromium sends when content moves under a resting pointer). */
function pointerMoved(event: PointerEvent): boolean {
  return event.movementX !== 0 || event.movementY !== 0;
}

export function LauncherSection(props: { label: string }): JSX.Element {
  return <p class="launcher-section">{props.label}</p>;
}

export interface LauncherRowProps {
  /** The row's place among the selectable rows (the arrow keys' index). */
  index: number;
  active: boolean;
  title: JSX.Element;
  meta?: JSX.Element | undefined;
  leading?: JSX.Element | undefined;
  done?: boolean | undefined;
  tone?: string | undefined;
  /** The key hint at the row's end while highlighted (↩). */
  hint?: JSX.Element | undefined;
  onHover: (index: number) => void;
  onOpen: () => void;
  entity?: string | undefined;
  itemId?: string | undefined;
}

export function LauncherRow(props: LauncherRowProps): JSX.Element {
  return (
    <li
      class="launcher-row"
      data-launcher-index={props.index}
      data-active={props.active ? "" : undefined}
      data-done={props.done ? "" : undefined}
      data-tone={props.tone}
      data-entity={props.entity}
      data-id={props.itemId}
      onPointerMove={(event) => {
        // Fork 194: only a pointer that moved takes the highlight. Chromium also sends a move when rows change
        // under a resting pointer (a tab switch, a scroll), which stole the arrow keys' row.
        if (!props.active && pointerMoved(event)) props.onHover(props.index);
      }}
    >
      {props.leading}
      <Button type="button" variant="ghost" class="launcher-row-open" tabindex={-1} onClick={() => props.onOpen()}>
        <span class="launcher-row-title">{props.title}</span>
        <Show when={props.meta}>
          <span class="launcher-row-meta">{props.meta}</span>
        </Show>
      </Button>
      <Show when={props.hint}>
        <Kbd class="launcher-row-kbd" aria-hidden="true">
          {props.hint}
        </Kbd>
      </Show>
    </li>
  );
}

/** A task's ring (WP-MOTION's CheckboxComplete: 67 ms fill, strike on the click frame). */
export function LauncherCheck(props: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  onComplete?: () => void;
}): JSX.Element {
  return (
    <CheckboxComplete
      class="launcher-row-check"
      checked={props.checked}
      onChange={props.onChange}
      onComplete={() => props.onComplete?.()}
      label={<span class="sr-only">{props.label}</span>}
    />
  );
}

export function LauncherIcon(props: { children: JSX.Element }): JSX.Element {
  return (
    <span class="launcher-row-icon" aria-hidden="true">
      {props.children}
    </span>
  );
}

/** The typed text marked in a result. */
export function LauncherHighlight(props: { text: string; query: string }): JSX.Element {
  const parts = () => {
    const query = props.query.trim().toLowerCase();
    if (!query) return [{ text: props.text, match: false }];
    const lower = props.text.toLowerCase();
    const found: { text: string; match: boolean }[] = [];
    let cursor = 0;
    for (;;) {
      const at = lower.indexOf(query, cursor);
      if (at < 0) break;
      if (at > cursor) found.push({ text: props.text.slice(cursor, at), match: false });
      found.push({ text: props.text.slice(at, at + query.length), match: true });
      cursor = at + query.length;
    }
    if (cursor < props.text.length) found.push({ text: props.text.slice(cursor), match: false });
    return found;
  };
  return (
    <For each={parts()}>
      {(part) => (
        <Show when={part.match} fallback={part.text}>
          <mark class="launcher-match">{part.text}</mark>
        </Show>
      )}
    </For>
  );
}

/* ------------------------------------------------------------------ mini month */

export interface LauncherMonthDay {
  date: string;
  day: number;
}

export interface LauncherMonthProps {
  title: string;
  weekdays: readonly string[];
  /** Leading blanks before the 1st (Monday first). */
  offset: number;
  days: readonly LauncherMonthDay[];
  selected: string;
  today: string;
  marked: ReadonlySet<string>;
  previousLabel: string;
  nextLabel: string;
  dayLabel: (date: string) => string;
  onSelect: (date: string) => void;
  onMonth: (step: 1 | -1) => void;
  previousIcon: JSX.Element;
  nextIcon: JSX.Element;
}

/** The Calendar tab's month (Woday: ‹ November 2026 ›, today in red, a dot under days with items). */
export function LauncherMonth(props: LauncherMonthProps): JSX.Element {
  return (
    <div class="launcher-month">
      <div class="launcher-month-head">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={props.previousLabel}
          onClick={() => props.onMonth(-1)}
        >
          {props.previousIcon}
        </Button>
        <span>{props.title}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={props.nextLabel}
          onClick={() => props.onMonth(1)}
        >
          {props.nextIcon}
        </Button>
      </div>
      <div class="launcher-month-grid">
        <For each={props.weekdays}>{(weekday) => <span class="launcher-month-weekday">{weekday}</span>}</For>
        <For each={Array.from({ length: props.offset }, (_, index) => index)}>{() => <span />}</For>
        <For each={props.days}>
          {(day) => (
            <Button
              type="button"
              variant="ghost"
              class="launcher-month-day"
              tabindex={-1}
              data-date={day.date}
              data-today={day.date === props.today ? "" : undefined}
              data-marked={props.marked.has(day.date) ? "" : undefined}
              aria-pressed={day.date === props.selected ? "true" : "false"}
              aria-label={props.dayLabel(day.date)}
              onClick={() => props.onSelect(day.date)}
            >
              {day.day}
            </Button>
          )}
        </For>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Ask */

export function LauncherAskHint(props: {
  icon: JSX.Element;
  text: string;
  asking: boolean;
  bot?: JSX.Element;
  enterIcon: JSX.Element;
}): JSX.Element {
  return (
    <div class="launcher-ask-hint" data-asking={props.asking ? "" : undefined} role="status">
      {props.icon}
      <span class="launcher-ask-hint-text">{props.text}</span>
      {props.bot}
      <Show when={!props.asking}>
        <Kbd aria-hidden="true">{props.enterIcon}</Kbd>
      </Show>
    </div>
  );
}

/* ------------------------------------------------------------------ menus */

export interface LauncherMenuItem {
  id: string;
  label: string;
  detail?: string | undefined;
  danger?: boolean | undefined;
}

export interface LauncherMenuProps {
  open: boolean;
  label: string;
  title?: string | undefined;
  items: readonly LauncherMenuItem[];
  active: number;
  anchor?: HTMLElement | undefined;
  getAnchorRect?: (() => { x: number; y: number; width: number; height: number } | undefined) | undefined;
  placement?: "bottom-start" | "bottom-end" | "top-start" | "right-start";
  onOpenChange: (open: boolean) => void;
  onPick: (item: LauncherMenuItem) => void;
  onHover: (index: number) => void;
}

/**
 * A picker (`@` dates, `#` tags, `!` priority) or the ⌘Return actions: WP-MOTION's AnchoredPopover, which grows
 * from its tip in 100 ms and closes in one frame. The keyboard stays in the capture line (arrows move, Return
 * picks, Esc closes this first).
 */
export function LauncherMenu(props: LauncherMenuProps): JSX.Element {
  return (
    <AnchoredPopover
      open={props.open}
      onOpenChange={props.onOpenChange}
      anchor={props.anchor}
      getAnchorRect={props.getAnchorRect}
      placement={props.placement ?? "bottom-start"}
      keepFocus
      label={props.label}
      class="launcher-menu-popover"
    >
      <div class="launcher-menu" data-launcher-menu={props.label}>
        <Show when={props.title}>{(title) => <p class="launcher-menu-title">{title()}</p>}</Show>
        <For each={props.items}>
          {(item, index) => (
            <Button
              type="button"
              variant="ghost"
              class="launcher-menu-item"
              tabindex={-1}
              data-active={index() === props.active ? "" : undefined}
              data-danger={item.danger ? "" : undefined}
              data-menu-item={item.id}
              onPointerMove={(event: PointerEvent) => {
                if (index() !== props.active && pointerMoved(event)) props.onHover(index());
              }}
              onPointerDown={(event: PointerEvent) => event.preventDefault()}
              onClick={() => props.onPick(item)}
            >
              <span>{item.label}</span>
              <Show when={item.detail}>
                <span class="launcher-menu-detail">{item.detail}</span>
              </Show>
            </Button>
          )}
        </For>
      </div>
    </AnchoredPopover>
  );
}
