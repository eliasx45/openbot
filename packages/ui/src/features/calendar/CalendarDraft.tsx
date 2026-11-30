import { Button, Input } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createSignal, onSettled, Show, useContext } from "solid-js";
import { useText } from "../../text";
import { CalendarGridContext } from "./calendar-grid-context";

/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): a new item typed in place, where the click or drag made it. Return
 * saves, Esc drops it, a click elsewhere saves a typed title (and drops an empty one). Event or Task picks what
 * it becomes; the switch keeps the focus in the title.
 */
export function CalendarDraftCard(props: { variant: "block" | "chip"; style?: JSX.CSSProperties }) {
  const { t } = useText();
  const ctx = useContext(CalendarGridContext);
  const [title, setTitle] = createSignal("");
  let field: HTMLInputElement | undefined;
  let done = false;
  onSettled(() => {
    field?.focus();
  });
  const save = () => {
    if (done) return;
    done = true;
    ctx.saveDraft(title());
  };
  const kind = () => ctx.draft()?.kind ?? "event";
  const setKind = (next: "event" | "task") => {
    const current = ctx.draft();
    if (current) ctx.setDraft({ ...current, kind: next });
  };
  const when = () => {
    const current = ctx.draft();
    if (!current || current.timing.allDay) return "";
    return `${ctx.timeText(current.timing.start)} – ${ctx.timeText(current.timing.end)}`;
  };
  return (
    <div class="cal-card cal-draft" data-variant={props.variant} data-kind={kind()} style={props.style}>
      <Input
        ref={(element: HTMLInputElement) => {
          field = element;
        }}
        size="sm"
        class="cal-draft-title"
        value={title()}
        placeholder={t(kind() === "event" ? "app.calendar.newEvent" : "app.calendar.newTask")}
        aria-label={t(kind() === "event" ? "app.calendar.newEvent" : "app.calendar.newTask")}
        onValueChange={setTitle}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter") {
            event.preventDefault();
            save();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            done = true;
            ctx.setDraft(null);
          }
        }}
        onBlur={save}
      />
      <div class="cal-draft-row">
        <Show when={when()}>
          <span class="cal-card-time">{when()}</span>
        </Show>
        <span class="cal-draft-kinds">
          <Button
            variant="ghost"
            size="xs"
            class="cal-draft-kind"
            aria-pressed={kind() === "event" ? "true" : "false"}
            onPointerDown={(event: PointerEvent) => event.preventDefault()}
            onClick={() => setKind("event")}
          >
            {t("app.calendar.kindEvent")}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            class="cal-draft-kind"
            aria-pressed={kind() === "task" ? "true" : "false"}
            onPointerDown={(event: PointerEvent) => event.preventDefault()}
            onClick={() => setKind("task")}
          >
            {t("app.calendar.kindTask")}
          </Button>
        </span>
      </div>
    </div>
  );
}
