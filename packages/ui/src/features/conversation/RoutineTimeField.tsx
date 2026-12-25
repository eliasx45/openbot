import type { AppTextKey } from "@openbot/i18n";
import { Input, Popover, RadioGroup } from "@openbot/ui";
import { createSignal, Show } from "solid-js";
import { useText } from "../../text";
import { createStableChipAnchor } from "./routine-popover-anchor";
import {
  clockHour24,
  clockHourFrom24,
  formatRoutineClockShort,
  joinClock,
  type RoutineClock,
  type RoutineClockParts,
  type RoutineMeridiem,
  splitClock,
  typedClockHour,
  wrapClockValue,
} from "./routine-schedule-draft";

interface RoutineTimeFieldProps {
  label: string;
  value: RoutineClock;
  onChange: (value: RoutineClock) => void;
  disabled?: boolean | undefined;
  onClose?: () => void;
}

export function RoutineTimeField(props: RoutineTimeFieldProps) {
  const text = useText();
  const anchor = createStableChipAnchor(() => props.onClose?.());
  return (
    <Popover.Root
      modal
      placement="bottom-start"
      gutter={6}
      getAnchorRect={anchor.getAnchorRect}
      onOpenChange={anchor.onOpenChange}
    >
      <Popover.Trigger
        class="routine-chip"
        aria-label={text.t("routine.time.chipLabel", {
          label: props.label,
          time: formatRoutineClockShort(props.value, text),
        })}
        disabled={props.disabled}
      >
        <span class="routine-chip-text">{formatRoutineClockShort(props.value, text)}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content ref={anchor.setContent} class="ui-popover-menu-surface routine-popover routine-time-popover">
          <Popover.Title class="sr-only">{props.label}</Popover.Title>
          <RoutineClockInput label={props.label} value={props.value} onChange={props.onChange} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const MERIDIEM_LABEL = {
  AM: "routine.clock.am",
  PM: "routine.clock.pm",
} as const satisfies Record<RoutineMeridiem, AppTextKey>;

function RoutineClockInput(props: { label: string; value: RoutineClock; onChange: (value: RoutineClock) => void }) {
  const text = useText();
  const { t } = text;
  const parts = () => splitClock(props.value);
  const usesPeriod = () => text.format.hour12;
  const hourValue = (value: RoutineClock) => (usesPeriod() ? splitClock(value).hour : clockHour24(value));
  const hourDigits = (value: RoutineClock) => String(hourValue(value)).padStart(usesPeriod() ? 1 : 2, "0");
  const [hourText, setHourText] = createSignal(() => hourDigits(props.value));
  const [minuteText, setMinuteText] = createSignal(() => String(parts().minute).padStart(2, "0"));

  const commit = (next: Partial<RoutineClockParts>) => {
    const value = joinClock({ ...parts(), ...next });
    if (value !== props.value) props.onChange(value);
    setHourText(hourDigits(value));
    setMinuteText(String(splitClock(value).minute).padStart(2, "0"));
  };

  const typed = (text: string, fallback: number) => {
    const value = Number.parseInt(text, 10);
    return Number.isFinite(value) ? value : fallback;
  };

  const updateHour = (hour: number, step = 0) => {
    if (!usesPeriod()) {
      commit(clockHourFrom24(step ? wrapClockValue(hour + step, 0, 23) : hour));
    } else if (step) {
      commit({ hour: wrapClockValue(hour + step, 1, 12) });
    } else {
      commit(typedClockHour(hour, parts().meridiem));
    }
  };
  const commitHour = () => updateHour(typed(hourText(), hourValue(props.value)));
  const commitMinute = () => commit({ minute: typed(minuteText(), parts().minute) });

  const stepKey = (event: KeyboardEvent, field: "hour" | "minute") => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (field === "hour") commitHour();
      else commitMinute();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const step = event.key === "ArrowUp" ? 1 : -1;
    if (field === "hour") updateHour(hourValue(props.value), step);
    else commit({ minute: wrapClockValue(parts().minute + step, 0, 59) });
  };

  const periodOption = (period: RoutineMeridiem) => (
    <RadioGroup.Item class="routine-segmented-item" value={period}>
      <RadioGroup.ItemInput />
      <RadioGroup.ItemControl class="routine-segmented-control">
        <RadioGroup.ItemLabel>{t(MERIDIEM_LABEL[period])}</RadioGroup.ItemLabel>
      </RadioGroup.ItemControl>
    </RadioGroup.Item>
  );
  const choosePeriod = (period: string) => {
    commit({ meridiem: period === "PM" ? "PM" : "AM" });
  };

  return (
    <div class="routine-clock-input">
      <Input
        class="routine-clock-segment"
        size="sm"
        inputmode="numeric"
        maxlength={2}
        aria-label={t("routine.time.hour", { label: props.label })}
        value={hourText()}
        onValueChange={setHourText}
        onKeyDown={(event) => stepKey(event, "hour")}
        onBlur={commitHour}
      />
      <span class="routine-clock-separator" aria-hidden="true">
        :
      </span>
      <Input
        class="routine-clock-segment"
        size="sm"
        inputmode="numeric"
        maxlength={2}
        aria-label={t("routine.time.minute", { label: props.label })}
        value={minuteText()}
        onValueChange={setMinuteText}
        onKeyDown={(event) => stepKey(event, "minute")}
        onBlur={commitMinute}
      />
      <Show when={usesPeriod()}>
        <RadioGroup.Root
          value={parts().meridiem}
          onChange={choosePeriod}
          orientation="horizontal"
          aria-label={t("routine.time.meridiem", { label: props.label })}
          class="routine-segmented"
        >
          {periodOption("AM")}
          {periodOption("PM")}
        </RadioGroup.Root>
      </Show>
    </div>
  );
}
