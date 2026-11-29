// Fork (docs/fork/FEATURES.md #151, WP-TODAY): "Good afternoon, you have [2 events] [1 habit] and [2 important]".
// The chips come from `plannerSummaryChips(agenda.counts)` only, so they match `plan_agenda`. On the page's
// first load the words and chips reveal one by one (REPORT §3 #16: each sharpens from a 5 px low, grey blur in
// 100 ms, 130 ms apart); later updates change in one frame. Reduced motion shows them at once (today.css).

import type { PlannerSummaryChip, PlannerSummaryChipKind } from "@openbot/contracts/planner-today";
import { CalendarDays, Flame, ListTodo, TriangleAlert } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { Dynamic } from "@solidjs/web";
import { For, Show } from "solid-js";

const CHIP_ICONS: Record<PlannerSummaryChipKind, (props: { class?: string }) => JSX.Element> = {
  events: CalendarDays,
  habits: Flame,
  important: TriangleAlert,
  tasks: ListTodo,
};

export function SummaryChip(props: { chip: PlannerSummaryChip; index?: number; onClick?: (() => void) | undefined }) {
  const { t, format } = useText();
  const label = () => {
    const count = props.chip.count;
    const shown = format.number(count);
    switch (props.chip.kind) {
      case "events":
        return t("app.today.chip.events", { count, shown });
      case "habits":
        return t("app.today.chip.habits", { count, shown });
      case "important":
        return t("app.today.chip.important", { count, shown });
      case "tasks":
        return t("app.today.chip.tasks", { count, shown });
    }
  };
  return (
    <span
      class="today-chip today-reveal"
      data-kind={props.chip.kind}
      style={{ "--today-reveal-index": String(props.index ?? 0) }}
    >
      <Dynamic component={CHIP_ICONS[props.chip.kind]} class="today-chip-icon" aria-hidden="true" />
      <span>{label()}</span>
    </span>
  );
}

/** "[a] [b] and [c]" with the joining words, each a revealed piece. */
export function ChipList(props: { chips: readonly PlannerSummaryChip[]; startIndex?: number }) {
  const { t } = useText();
  const start = () => props.startIndex ?? 0;
  return (
    <For each={props.chips}>
      {(chip, index) => (
        <>
          <Show when={index() > 0 && index() === props.chips.length - 1}>
            <span class="today-reveal today-joiner" style={{ "--today-reveal-index": String(start() + index() + 0.5) }}>
              {t("app.today.and")}
            </span>
          </Show>
          <SummaryChip chip={chip} index={start() + index() + 1} />
        </>
      )}
    </For>
  );
}

export interface SummarySentenceProps {
  /** The greeting part, already worded: "Good afternoon, you have" or "This day has". */
  lead: string;
  /** Shown instead of the chips when there are none. */
  empty: string;
  chips: readonly PlannerSummaryChip[];
  /** Play the first-load reveal. */
  reveal: boolean;
}

export function SummarySentence(props: SummarySentenceProps) {
  const { t } = useText();
  return (
    <p
      class="today-summary"
      role="status"
      aria-label={t("app.today.summary")}
      data-reveal={props.reveal ? "" : undefined}
    >
      <Show
        when={props.chips.length > 0}
        fallback={
          <span class="today-reveal" style={{ "--today-reveal-index": "0" }}>
            {props.empty}
          </span>
        }
      >
        <span class="today-reveal" style={{ "--today-reveal-index": "0" }}>
          {props.lead}
        </span>
        <ChipList chips={props.chips} />
      </Show>
    </p>
  );
}
