import {
  type CollectionDateValue,
  dateFromDayNumber,
  dayNumber,
  parseCollectionDate,
} from "@openbot/contracts/collection-values";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For } from "solid-js";
import { Button, IconButton } from "../../button";
import { Checkbox } from "../../checkbox";
import { Input } from "../../form";
import { ChevronLeft, ChevronRight } from "../../icons";
import { useText } from "../../text";

export interface CollectionDatePickerProps {
  value: CollectionDateValue | null;
  today: string;
  includeTime: boolean;
  onDone: (value: CollectionDateValue | null) => void;
}

function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function shiftMonth(start: string, months: number): string {
  const [year, month] = start.split("-").map(Number);
  const index = (year ?? 1970) * 12 + ((month ?? 1) - 1) + months;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}-01`;
}

export function CollectionDatePicker(props: CollectionDatePickerProps): JSX.Element {
  const { t, format } = useText();
  const [selected, setSelected] = createSignal(props.value?.date ?? props.today);
  const [month, setMonth] = createSignal(monthStart(props.value?.date ?? props.today));
  const [withTime, setWithTime] = createSignal(
    props.value?.time !== null && props.value !== null ? true : props.includeTime,
  );
  const [time, setTime] = createSignal(props.value?.time ?? "09:00");
  const [typed, setTyped] = createSignal(props.value?.date ?? props.today);

  const days = createMemo(() => {
    const first = dayNumber(month());
    const weekday = (new Date(first * 86_400_000).getUTCDay() + 6) % 7;
    const start = first - weekday;
    return Array.from({ length: 42 }, (_, index) => dateFromDayNumber(start + index));
  });
  const weekdays = createMemo(() => {
    const monday = dayNumber("2024-01-01");
    return Array.from({ length: 7 }, (_, index) =>
      format.date(new Date((monday + index) * 86_400_000), { weekday: "narrow", timeZone: "UTC" }),
    );
  });
  const title = () =>
    format.date(new Date(dayNumber(month()) * 86_400_000), { year: "numeric", month: "long", timeZone: "UTC" });
  const pick = (date: string) => {
    setSelected(date);
    setTyped(date);
  };
  const done = () => {
    const parsed = parseCollectionDate(typed());
    const date = parsed?.date ?? selected();
    props.onDone({ date, time: withTime() && /^([01]\d|2[0-3]):[0-5]\d$/u.test(time()) ? time() : null });
  };

  return (
    <div class="collection-date-picker">
      <div class="collection-date-head">
        <IconButton
          label={t("app.collections.date.previous")}
          size="icon-xs"
          variant="ghost"
          onClick={() => setMonth(shiftMonth(month(), -1))}
        >
          <ChevronLeft aria-hidden="true" />
        </IconButton>
        <span class="collection-date-title">{title()}</span>
        <IconButton
          label={t("app.collections.date.next")}
          size="icon-xs"
          variant="ghost"
          onClick={() => setMonth(shiftMonth(month(), 1))}
        >
          <ChevronRight aria-hidden="true" />
        </IconButton>
      </div>
      <div class="collection-date-grid">
        <For each={weekdays()}>{(day) => <span class="collection-date-weekday">{day}</span>}</For>
        <For each={days()}>
          {(day) => (
            <Button
              variant="ghost"
              size="xs"
              class="collection-date-day"
              data-outside={day.slice(0, 7) !== month().slice(0, 7) ? "" : undefined}
              data-today={day === props.today ? "" : undefined}
              data-selected={day === selected() ? "" : undefined}
              aria-pressed={day === selected() ? "true" : "false"}
              aria-label={format.date(new Date(dayNumber(day) * 86_400_000), { dateStyle: "full", timeZone: "UTC" })}
              onClick={() => pick(day)}
              onDblClick={() => {
                pick(day);
                done();
              }}
            >
              {Number(day.slice(8))}
            </Button>
          )}
        </For>
      </div>
      <div class="collection-date-row">
        <Input
          size="sm"
          aria-label={t("app.collections.date.typed")}
          value={typed()}
          onValueChange={(text) => {
            setTyped(text);
            const parsed = parseCollectionDate(text);
            if (parsed) {
              setSelected(parsed.date);
              setMonth(monthStart(parsed.date));
            }
          }}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter") {
              event.preventDefault();
              done();
            }
          }}
        />
      </div>
      <div class="collection-date-row">
        <span class="collection-check-row">
          <Checkbox
            aria-label={t("app.collections.date.time")}
            checked={withTime()}
            onChange={(event) => setWithTime(event.currentTarget.checked)}
          />
          {t("app.collections.date.time")}
        </span>
        <Input
          size="sm"
          class="collection-date-time"
          aria-label={t("app.collections.date.time")}
          disabled={!withTime()}
          value={time()}
          onValueChange={setTime}
        />
      </div>
      <div class="collection-popover-actions">
        <Button variant="ghost" size="sm" onClick={() => props.onDone(null)}>
          {t("app.collections.clear")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => pick(props.today)}>
          {t("app.collections.date.today")}
        </Button>
        <Button size="sm" onClick={done}>
          {t("app.collections.done")}
        </Button>
      </div>
    </div>
  );
}
