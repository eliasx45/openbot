import { CirclePause, Lock, Repeat, TableIcon, X } from "@openbot/ui";
import { CheckboxComplete } from "@openbot/ui/planner-motion/CheckboxComplete";
import type { JSX } from "@solidjs/web";
import { Dynamic } from "@solidjs/web";
import { createSignal, Show, useContext } from "solid-js";
import { useText } from "../../text";
import { CalendarGridContext } from "./calendar-grid-context";
import {
  CALENDAR_HOUR_PX,
  CALENDAR_SNAP_MIN,
  type CalendarItem,
  type CalendarTiming,
  itemTiming,
  nudgedEnd,
  nudgedTiming,
} from "./calendar-model";

export interface CalendarCardProps {
  item: CalendarItem;
  variant: "block" | "chip";
  /** The timing to show (a ghost shows where the card lands). */
  timing?: CalendarTiming | undefined;
  ghost?: boolean;
  style?: JSX.CSSProperties;
  /** Block cards: minutes from the item's start to this segment's top (a card that crosses midnight). */
  offsetMin?: number;
  continuesBefore?: boolean;
  continuesAfter?: boolean;
  /** Block cards too short for two lines. */
  compact?: boolean;
}

export function CalendarCard(props: CalendarCardProps) {
  const { t } = useText();
  const ctx = useContext(CalendarGridContext);
  const [pending, setPending] = createSignal<{ item: CalendarItem; done: boolean } | null>(null);
  const done = () => {
    const local = pending();
    return local && local.item === props.item ? local.done : props.item.done === true;
  };
  const timing = () => props.timing ?? itemTiming(props.item);
  const color = () => ctx.calendarColor(props.item.calendar);
  const movable = () => ctx.canMove() && !props.item.readOnly && !props.ghost;
  const dragging = () => !props.ghost && ctx.draggingKey() === props.item.key;
  const label = () => {
    const when = ctx.whenText(timing());
    if (props.item.kind === "run") return t("app.calendar.runLabel", { title: props.item.title, when });
    if (props.item.kind === "record")
      return t("app.calendar.recordLabel", { title: props.item.title, when, source: props.item.meta ?? "" });
    return t("app.calendar.cardLabel", { title: props.item.title, when });
  };
  const timeLine = () => {
    const current = timing();
    if (current.allDay || current.period) return null;
    if (props.ghost) return `${ctx.timeText(current.start)} – ${ctx.timeText(current.end)}`;
    return ctx.timeText(current.start);
  };
  const toggle = (next: boolean) => {
    setPending({ item: props.item, done: next });
    ctx.toggle(props.item, next);
  };
  const press = (event: PointerEvent) => {
    if (props.ghost) return;
    const target = event.currentTarget;
    let grab = props.offsetMin ?? 0;
    if (props.variant === "block" && target instanceof HTMLElement) {
      const rect = target.getBoundingClientRect();
      grab += Math.max(0, ((event.clientY - rect.top) / CALENDAR_HOUR_PX) * 60);
    }
    ctx.beginDrag(event, props.item, "move", grab, () => {
      ctx.select(props.item.key);
      ctx.openPane(`item:${props.item.key}`);
    });
  };
  const keys = (event: KeyboardEvent) => {
    const item = props.item;
    const move = (next: CalendarTiming) => {
      event.preventDefault();
      if (movable()) ctx.commit(item, next);
    };
    switch (event.key) {
      case "ArrowUp":
        return move(
          event.shiftKey && !item.allDay
            ? nudgedEnd(item, -CALENDAR_SNAP_MIN)
            : nudgedTiming(item, -CALENDAR_SNAP_MIN, 0),
        );
      case "ArrowDown":
        return move(
          event.shiftKey && !item.allDay
            ? nudgedEnd(item, CALENDAR_SNAP_MIN)
            : nudgedTiming(item, CALENDAR_SNAP_MIN, 0),
        );
      case "ArrowLeft":
        return move(nudgedTiming(item, 0, -1));
      case "ArrowRight":
        return move(nudgedTiming(item, 0, 1));
      case " ":
        if (item.checkable && ctx.canToggle() && !item.readOnly) {
          event.preventDefault();
          toggle(!done());
        }
        return;
      case "Enter":
        event.preventDefault();
        ctx.select(item.key);
        ctx.openPane(`item:${item.key}`);
        return;
      case "Delete":
      case "Backspace":
        if (ctx.canRemove() && !item.readOnly) {
          event.preventDefault();
          ctx.remove(item);
        }
        return;
      case "Escape":
        ctx.select(null);
        return;
    }
  };
  const resize = (edge: "start" | "end") => (event: PointerEvent) => {
    event.stopPropagation();
    if (!movable()) return;
    ctx.beginDrag(event, props.item, edge, 0);
  };
  return (
    <div
      class="cal-card"
      data-kind={props.item.kind}
      data-variant={props.variant}
      data-done={done() ? "" : undefined}
      data-faint={props.item.faint ? "" : undefined}
      data-readonly={props.item.readOnly ? "" : undefined}
      data-selected={!props.ghost && ctx.selected() === props.item.key ? "" : undefined}
      data-dragging={dragging() ? "" : undefined}
      data-ghost={props.ghost ? "" : undefined}
      data-priority={props.item.priority && props.item.priority >= 2 ? String(props.item.priority) : undefined}
      data-compact={props.compact ? "" : undefined}
      data-before={props.continuesBefore ? "" : undefined}
      data-after={props.continuesAfter ? "" : undefined}
      data-key={props.ghost ? undefined : props.item.key}
      data-colored={color() ? "" : undefined}
      data-synced={props.item.synced ? "" : undefined}
      style={color() ? { ...props.style, "--cal-color": color() } : props.style}
    >
      <Show when={props.item.checkable}>
        {/* The press stays on the checkbox: it never starts a drag of the card. */}
        <span class="cal-check" onPointerDown={(event: PointerEvent) => event.stopPropagation()}>
          <CheckboxComplete
            checked={done()}
            disabled={props.ghost || props.item.readOnly || !ctx.canToggle()}
            label={
              <span class="sr-only">
                {t(done() ? "app.calendar.reopen" : "app.calendar.complete", { title: props.item.title })}
              </span>
            }
            onComplete={() => ctx.completeSound()}
            onChange={toggle}
          />
        </span>
      </Show>
      {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2 uses the lowercase tabindex DOM attribute. */}
      {/* biome-ignore lint/a11y/useSemanticElements: a busy week has hundreds of cards; a plain element with its own key map (arrows move the card) keeps a view switch cheap, and the checkbox sits beside it, not inside. */}
      <div
        class="cal-card-body"
        role="button"
        tabindex={props.ghost ? -1 : 0}
        aria-label={props.ghost ? undefined : label()}
        aria-hidden={props.ghost ? "true" : undefined}
        onPointerDown={press}
        onKeyDown={keys}
        onDblClick={() => ctx.open(props.item)}
      >
        <Show when={props.variant === "chip" && !props.item.checkable}>
          <CardMark item={props.item} />
        </Show>
        <span class="cal-card-title">{props.item.title}</span>
        <Show when={props.item.synced || props.item.occurrence}>
          <span class="cal-card-flags" aria-hidden="true">
            <Show when={props.item.occurrence}>
              <Repeat />
            </Show>
            <Show when={props.item.synced}>
              <Lock />
            </Show>
          </span>
        </Show>
        <span class="cal-card-time">{timeLine() ?? ""}</span>
        <span class="cal-card-meta">{props.variant === "block" ? (props.item.meta ?? "") : ""}</span>
      </div>
      {/* Both edges are always there; CSS hides them on read-only, continued and ghost cards (fewer branches
          per card keeps a busy week's switch cheap). */}
      <Show when={props.variant === "block"}>
        <div class="cal-resize" data-edge="start" aria-hidden="true" onPointerDown={resize("start")} />
        <div class="cal-resize" data-edge="end" aria-hidden="true" onPointerDown={resize("end")} />
      </Show>
    </div>
  );
}

function CardMark(props: { item: CalendarItem }) {
  const icon = () => {
    if (props.item.kind === "record") return TableIcon;
    if (props.item.kind !== "run") return null;
    return props.item.status === "paused" ? CirclePause : props.item.status === "failed" ? X : Repeat;
  };
  return (
    <span class="cal-card-mark" aria-hidden="true">
      <Show when={icon()} fallback={<span class="cal-card-dot" />}>
        {(Icon) => <Dynamic component={Icon()} />}
      </Show>
    </span>
  );
}
