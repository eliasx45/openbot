// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the chat's ```openbot-planner blocks as live planner item cards.
// The items are read from this computer's planner and read again when one of them changes. A tick completes
// the task through `planner.apply` (actor: the user), so ⌘Z and `plan_history` see it.

import type { PlannerItemRef, PlannerTask } from "@openbot/contracts/planner";
import { isPlannerChangedEvent } from "@openbot/contracts/planner";
import { PLANNER_ITEMS_FENCE, parsePlannerItemsBlock } from "@openbot/contracts/planner-today";
import { type MessageFenceProps, registerMessageFence } from "@openbot/ui/features/conversation/message-fences";
import { type PlannerCardItem, PlannerItemCards } from "@openbot/ui/features/planner/PlannerItemCards";
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { playTaskCompletionSound } from "../../completion-sound";

function plannerApi() {
  return typeof window === "undefined" ? undefined : window.openbot?.planner;
}

function PlannerItemsFence(props: MessageFenceProps) {
  const block = createMemo(() => (props.streaming ? null : parsePlannerItemsBlock(props.code)));
  const [items, setItems] = createSignal<PlannerCardItem[]>([]);
  const [state, setState] = createSignal<"loading" | "ready" | "unavailable" | "invalid">("loading");
  const [doneIds, setDoneIds] = createSignal<ReadonlySet<string>>(new Set());
  let reads = 0;
  const read = (refs: readonly PlannerItemRef[]) => {
    const api = plannerApi();
    if (!api) return setState("unavailable");
    const current = ++reads;
    api.items([...refs]).then(
      (found) => {
        if (current !== reads) return;
        setItems(
          refs.map((ref, index): PlannerCardItem => {
            const item = found[index];
            if (item && ref.entity === "task" && "status" in item) return { ref, kind: "task", task: item };
            if (item && ref.entity === "event" && "start" in item) return { ref, kind: "event", event: item };
            return { ref, kind: "missing" };
          }),
        );
        setDoneIds(new Set<string>());
        setState("ready");
      },
      () => current === reads && setState("unavailable"),
    );
  };
  createEffect(
    () => block(),
    (parsed) => {
      if (props.streaming) return;
      if (!parsed) return void setState("invalid");
      read(parsed.items);
      const ids = new Set(parsed.items.map((ref) => ref.id));
      const stop = onScopedAgentEvent(window.openbot.agent, (scoped) => {
        const event = scoped.event;
        if (isPlannerChangedEvent(event) && (event.refs.length === 0 || event.refs.some((ref) => ids.has(ref.id))))
          read(parsed.items);
      });
      return stop;
    },
  );
  onCleanup(() => {
    reads += 1;
  });
  const toggle = (task: PlannerTask, done: boolean) => {
    const api = plannerApi();
    if (!api) return;
    setDoneIds((ids) => {
      const next = new Set(ids);
      if (done) next.add(task.id);
      else next.delete(task.id);
      return next;
    });
    void api.apply({ op: { kind: "complete", id: task.id, done } }).catch(() => setDoneIds(new Set<string>()));
  };
  return (
    <PlannerItemCards
      title={block()?.title}
      state={props.streaming ? "loading" : state()}
      items={items()}
      count={block()?.items.length ?? 0}
      doneIds={doneIds()}
      onToggle={toggle}
      onComplete={() => playTaskCompletionSound()}
    />
  );
}

let registered = false;

/** Once, at start: chats show planner item cards for ```openbot-planner blocks. */
export function registerPlannerItemCards(): void {
  if (registered) return;
  registered = true;
  registerMessageFence(PLANNER_ITEMS_FENCE, PlannerItemsFence);
}
