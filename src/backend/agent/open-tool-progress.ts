import type { AgentStepActivity } from "@openbot/contracts/ipc";
import { isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import type { ThreadItem } from "../protocol";
import { isToolItem, toolActivity } from "./thread-items";

/** A turn-progress line: the status text, its activity icon and a failed step's error. */
export interface ToolProgressStep {
  detail: string;
  activity: AgentStepActivity | null;
  error: string | null;
}

/**
 * Fork (docs/fork/FEATURES.md, "Live tool status"): the tools a running turn has open, each with the status
 * it showed when it started. A tool that ends while another still runs shows the running one again, not its
 * own "Reviewing the latest tool result…": Antigravity keeps a background command (`run_command`) open for
 * minutes while the model reads files and polls it with `manage_task`, and every poll used to leave the chat
 * on "Reviewing the latest tool result…" while the command still ran.
 */
export class OpenTools {
  readonly #steps = new Map<string, ToolProgressStep | null>();

  get size(): number {
    return this.#steps.size;
  }

  ids(): string[] {
    return [...this.#steps.keys()];
  }

  /**
   * Takes a tool item's start or end and returns the progress to show, in order. `text` is the item's own
   * `toolProgressText`; a failure shows its error first, then the tool that still runs.
   */
  progress(item: ThreadItem, completed: boolean, text: string | null, failure: string | null): ToolProgressStep[] {
    const own = text === null ? null : { detail: text, activity: toolActivity(item, completed), error: failure };
    if (!isToolItem(item) || !isString(item.id)) return own ? [own] : [];
    if (!completed) {
      const known = this.#steps.get(item.id);
      this.#steps.set(item.id, own ?? known ?? null);
      return own ? [own] : [];
    }
    const closed = this.#steps.delete(item.id);
    const running = this.#latestOpen();
    if (running) return own?.error ? [own, running] : [running];
    if (own) return [own];
    if (closed && this.#steps.size === 0)
      return [{ detail: sourceText("status.agent.toolResultReviewing"), activity: "reviewing", error: null }];
    return [];
  }

  #latestOpen(): ToolProgressStep | null {
    const steps = [...this.#steps.values()];
    for (let index = steps.length - 1; index >= 0; index -= 1) {
      const step = steps[index];
      if (step) return { ...step, error: null };
    }
    return null;
  }
}
