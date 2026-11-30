// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the Today page's day strip (REPORT §3 #12). Hover shows a white
// pill with a hairline border and press a pale red, both in one frame; the selected red fill cross-fades from the
// old day to the new one in 100 ms, with no slide (today.css). Arrow keys move along the strip.

import { plannerWeekday } from "@openbot/contracts/planner-today";
import { Button } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { For } from "solid-js";

export interface DayStripProps {
  days: readonly string[];
  selected: string;
  today: string;
  label: string;
  onSelect: (date: string) => void;
}

function dateOf(day: string): Date {
  return new Date(`${day}T12:00:00`);
}

export function DayStrip(props: DayStripProps) {
  const { format } = useText();
  let strip: HTMLDivElement | undefined;
  const focusDay = (index: number) => {
    const target = props.days[Math.max(0, Math.min(props.days.length - 1, index))];
    if (!target) return;
    props.onSelect(target);
    strip?.querySelector<HTMLButtonElement>(`[data-day="${target}"]`)?.focus();
  };
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    if (event.key === "ArrowRight") focusDay(index + 1);
    else if (event.key === "ArrowLeft") focusDay(index - 1);
    else if (event.key === "Home") focusDay(0);
    else if (event.key === "End") focusDay(props.days.length - 1);
    else return;
    event.preventDefault();
  };
  return (
    <div class="today-strip" role="toolbar" aria-label={props.label} ref={strip}>
      <For each={props.days}>
        {(day, index) => (
          <Button
            type="button"
            variant="ghost"
            class="today-day"
            data-day={day}
            data-today={day === props.today ? "" : undefined}
            data-weekend={plannerWeekday(day) % 6 === 0 ? "" : undefined}
            aria-pressed={day === props.selected ? "true" : "false"}
            aria-label={format.date(dateOf(day), { weekday: "long", month: "long", day: "numeric" })}
            tabindex={day === props.selected ? 0 : -1}
            onClick={() => props.onSelect(day)}
            onKeyDown={(event) => onKeyDown(event, index())}
          >
            <span class="today-day-number">{format.date(dateOf(day), { day: "numeric" })}</span>
            <span class="today-day-weekday">{format.date(dateOf(day), { weekday: "short" })}</span>
          </Button>
        )}
      </For>
    </div>
  );
}
