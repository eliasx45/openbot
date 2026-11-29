import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { cx } from "../utils";

export interface LineSkeletonProps {
  /** While true the shimmer pill shows; the answer replaces it in one frame. */
  pending: boolean;
  /** Spoken while pending, such as "Working out the answer". */
  pendingLabel: string;
  /** An answer that no longer matches its line: struck through. */
  stale?: boolean;
  class?: string;
  children: JSX.Element;
}

/**
 * An AI answer slot (REPORT §3b #10, Magic Lines; also a bot's "thinking" chip): a 40 × 6 px pill fades in over
 * 167 ms (10 frames) and shimmers, then swaps to the answer in one frame with no fade. With "Reduce motion" the
 * pill shows at once and does not shimmer.
 */
export function LineSkeleton(props: LineSkeletonProps): JSX.Element {
  return (
    <span class={cx("ui-line-answer", props.class)} data-stale={props.stale ? "" : undefined}>
      <Show when={props.pending} fallback={<span class="ui-line-answer-value">{props.children}</span>}>
        <span class="ui-line-skeleton" role="status" aria-label={props.pendingLabel} />
      </Show>
    </span>
  );
}
