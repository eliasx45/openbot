import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { CircleCheck } from "../icons";
import { cx } from "../utils";

/**
 * Give a Sonner toast this class (`toast(…, { class: FADE_TOAST_CLASS })`) and it fades in where it is from 45 %
 * to 100 % in 133 ms instead of sliding in for 340 ms. Its exit and the stack are unchanged. Styles:
 * planner-motion/planner-motion.css.
 */
export const FADE_TOAST_CLASS = "ui-toast-fade";

export interface FadeToastAction {
  label: string;
  onClick: () => void;
}

export interface FadeToastProps {
  /** What happened, such as "Saved to Tasks". */
  title: string;
  /** The item it happened to. */
  item?: string;
  actions?: readonly FadeToastAction[];
  icon?: JSX.Element;
  class?: string;
}

/**
 * The undo toast card `✓ Title · item · Undo · Open` (REPORT §3b #11): it fades in place from 45 % to 100 % in
 * 133 ms (8 frames), ease-out, with no slide or scale. With "Reduce motion" it shows at once.
 */
export function FadeToast(props: FadeToastProps): JSX.Element {
  return (
    <div class={cx("ui-fade-toast", props.class)} role="status">
      <span class="ui-fade-toast-icon" aria-hidden="true">
        {props.icon ?? <CircleCheck />}
      </span>
      <span class="ui-fade-toast-text">
        <span class="ui-fade-toast-title">{props.title}</span>
        <Show when={props.item}>
          <span class="ui-fade-toast-item">{props.item}</span>
        </Show>
      </span>
      <For each={props.actions ?? []}>
        {(action) => (
          <button type="button" class="ui-fade-toast-action" onClick={() => action.onClick()}>
            {action.label}
          </button>
        )}
      </For>
    </div>
  );
}
