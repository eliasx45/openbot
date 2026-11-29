import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { Check } from "../icons";
import { cx } from "../utils";

export interface CheckboxCompleteProps {
  checked: boolean;
  /** Called on the click, before anything else changes. */
  onChange: (checked: boolean) => void;
  /** Plays the completion sound; called on the click that completes (not on unchecking). */
  onComplete?: () => void;
  label: JSX.Element;
  /** A line under the label (date, subtask counter with its pie). */
  meta?: JSX.Element;
  disabled?: boolean;
  class?: string;
}

/**
 * A task checkbox (REPORT §3b #9). Completing fills the box grey to solid with the check in 67 ms (4 frames, no
 * bounce); the strike-through, and whatever the parent shows (its n/m counter and `ProgressPie`), change in the
 * click frame; the sound plays on the click. Unchecking is instant. The row's move to another group is not
 * animated (the rule: list inserts change in one frame). With "Reduce motion" the fill is instant too.
 */
export function CheckboxComplete(props: CheckboxCompleteProps): JSX.Element {
  return (
    <label class={cx("ui-check-complete", props.class)} data-checked={props.checked ? "" : undefined}>
      <input
        type="checkbox"
        class="ui-check-complete-input"
        checked={props.checked}
        disabled={props.disabled}
        data-cuelume-toggle=""
        onChange={(event) => {
          const next = event.currentTarget.checked;
          if (next) props.onComplete?.();
          props.onChange(next);
        }}
      />
      <span class="ui-check-complete-box" aria-hidden="true">
        <Check />
      </span>
      <span class="ui-check-complete-text">
        <span class="ui-check-complete-label">{props.label}</span>
        <Show when={props.meta}>
          <span class="ui-check-complete-meta">{props.meta}</span>
        </Show>
      </span>
    </label>
  );
}

export interface ProgressPieProps {
  done: number;
  total: number;
  /** Spoken label, such as "2 of 4 subtasks done". */
  label: string;
  class?: string;
}

/** A parent task's pie: the share of its subtasks done, redrawn in the same frame as the click (no tween). */
export function ProgressPie(props: ProgressPieProps): JSX.Element {
  const share = () => (props.total > 0 ? Math.min(1, Math.max(0, props.done / props.total)) : 0);
  return (
    <span
      class={cx("ui-progress-pie", props.class)}
      role="img"
      aria-label={props.label}
      data-complete={share() >= 1 ? "" : undefined}
      style={{ "--ui-progress-pie-share": String(share()) }}
    />
  );
}
