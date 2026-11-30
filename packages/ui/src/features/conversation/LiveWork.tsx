/**
 * Fork: the live work of a chat in one bar under its header (Elias, 8 Nov 2026: "i keep asking
 * 'whats the progress'"). It shows while anything works: what waits for the person, then each agent
 * with its own plan and, under it, every subagent it started, each with its own task list. A click
 * opens the tree; a subagent row opens its steps on the side, a plan row scrolls to the plan. A click
 * on an agent's name in the chat's working line opens the tree at that agent (`focusLiveWork`).
 * Fork #141: the bar sits above the composer as a row of pills: one summary pill that opens the tree
 * upward, then one pill per running subagent ("Video slider · 2m") that opens its thread on the side.
 * Fork #144: the pills use the full width of the composer and stay on one line: as many as fit show, the
 * rest go behind a "+N" pill that opens the tree. Pills fade in and out and the others slide to their places.
 */

import type { ConversationSubagent } from "@openbot/contracts/ipc";
import { Badge, Button, ChevronRight, CircleAlert, ListChecks, RadialProgress } from "@openbot/ui";
import { createPresence } from "@openbot/ui/presence";
import { useText } from "@openbot/ui/text";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onSettled, Show } from "solid-js";
import { fitPillCount, PILL_FIT_SLACK } from "./live-work-pill-fit";
import {
  createClock,
  elapsedMs,
  LiveLine,
  SubagentModel,
  type SubagentModelNames,
  SubagentPlanBadge,
  SubagentStatus,
  subagentPlanProgress,
  useDuration,
} from "./Subagents";

export interface LiveWorkPlan {
  title: string | null;
  done: number;
  total: number;
  current: string | null;
}

export type LiveWorkItem =
  | { kind: "subagent"; key: string; cardId: string; agentId: string | undefined; subagent: ConversationSubagent }
  | { kind: "plan"; key: string; cardId: string; agentId: string | undefined; plan: LiveWorkPlan }
  /** Something that waits for the person: a question or an approval. */
  | { kind: "waiting"; key: string; agentId: string | undefined; label: string };

type SubagentWork = Extract<LiveWorkItem, { kind: "subagent" }>;
type PlanWork = Extract<LiveWorkItem, { kind: "plan" }>;
type WaitingWork = Extract<LiveWorkItem, { kind: "waiting" }>;

interface AgentWork {
  agentId: string | undefined;
  plan: PlanWork | undefined;
  subagents: SubagentWork[];
}

/**
 * Fork #144: the most subagent pills that are drawn (and measured). How many of them show depends on the
 * width of the line; the summary pill's tree lists them all.
 */
const MAX_SUBAGENT_PILLS = 24;
/** Fork #144: the time a pill takes to fade out, or the others to slide to their places. */
const PILL_EXIT_MS = 160;
const PILL_SLIDE_MS = 200;

/** A click on a name in the working line: the bar opens at that agent. */
const [focus, setFocus] = createSignal<{ agentId: string; at: number }>();
export function focusLiveWork(agentId: string): void {
  setFocus({ agentId, at: Date.now() });
}

export interface LiveWorkDockProps {
  /** All the live work of the chat, empty when nothing works. */
  items: readonly LiveWorkItem[];
  /** The name of the agent that does a piece of work; `undefined` is the chat's own agent. */
  agentName: (agentId: string | undefined) => string;
  /** Opens a subagent on the side. */
  onOpenSubagent: (subagentId: string) => void;
  /** Scrolls the chat to a card. */
  onReveal: (cardId: string) => void;
  /** Fork (docs/fork/FEATURES.md #78): the names of the app's models, for each subagent's model. */
  modelNames?: SubagentModelNames | undefined;
  /** Fork (docs/fork/FEATURES.md #171): the chat it shows; the tree closes again when this changes. */
  chatKey?: string | undefined;
}

/** Fork #171: a name click older than this no longer opens a dock (it only opens the dock that was on screen). */
const FOCUS_FRESH_MS = 1000;

export function LiveWorkDock(props: LiveWorkDockProps) {
  const { t, format } = useText();
  const duration = useDuration();
  const listId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [focused, setFocused] = createSignal<string>();
  let list: HTMLUListElement | undefined;
  const waiting = createMemo(() =>
    props.items.flatMap((item): WaitingWork[] => (item.kind === "waiting" ? [item] : [])),
  );
  const subagents = createMemo(() =>
    props.items.flatMap((item): SubagentWork[] => (item.kind === "subagent" ? [item] : [])),
  );
  /** One group per agent, in the order its work started, with its plan first. */
  const groups = createMemo(() => {
    const byAgent = new Map<string, AgentWork>();
    const group = (agentId: string | undefined) => {
      const key = agentId ?? "";
      let found = byAgent.get(key);
      if (!found) {
        found = { agentId, plan: undefined, subagents: [] };
        byAgent.set(key, found);
      }
      return found;
    };
    for (const item of props.items) {
      if (item.kind === "plan") group(item.agentId).plan = item;
      if (item.kind === "subagent") group(item.agentId).subagents.push(item);
    }
    return [...byAgent.values()];
  });
  const now = createClock(() => subagents().length > 0);
  const workCount = () => subagents().length + groups().filter((entry) => entry.plan).length;
  const names = createMemo(() => groups().map((entry) => props.agentName(entry.agentId)));
  const pills = createPillRow(subagents);
  // Fork (perf F9): the tree rises and fades in above the pills, and plays its exit before it unmounts.
  const tree = createPresence(open);
  // Fork #171: closed by default. One dock serves every chat, so close it when the chat changes and when the
  // chat's work ends; otherwise one open click kept it open in every chat and for every later run.
  createEffect(
    () => `${props.chatKey ?? ""}\u0000${props.items.length > 0 ? "busy" : "idle"}`,
    () => {
      setOpen(false);
    },
  );

  createEffect(focus, (request) => {
    if (!request || Date.now() - request.at > FOCUS_FRESH_MS) return;
    if (!groups().some((entry) => entry.agentId === request.agentId)) return;
    setOpen(true);
    setFocused(request.agentId);
    requestAnimationFrame(() => {
      if (!list) return;
      const target = list.querySelector<HTMLElement>(`[data-agent="${CSS.escape(request.agentId)}"]`);
      if (!target) return;
      const listRect = list.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      if (targetRect.top >= listRect.top && targetRect.bottom <= listRect.bottom) return;
      const nextTop =
        targetRect.top < listRect.top
          ? list.scrollTop + (targetRect.top - listRect.top)
          : list.scrollTop + (targetRect.bottom - listRect.bottom);
      list.scrollTo({ top: Math.max(0, nextTop), behavior: prefersReducedMotion() ? "auto" : "smooth" });
    });
    const timer = window.setTimeout(() => setFocused(undefined), 1600);
    return () => window.clearTimeout(timer);
  });

  return (
    <div class="subagents-dock live-work-dock">
      <Show when={props.items.length > 0}>
        <div class="live-work-panel" data-open={open() ? "true" : undefined}>
          <Show when={tree.present()}>
            <ul
              id={listId}
              ref={(element) => {
                list = element;
                tree.ref(element);
              }}
              class="subagents-list live-work-list"
              inert={!open()}
            >
              <For each={waiting()} keyed={(item) => item.key}>
                {(item) => (
                  <li class="live-work-waiting">
                    <CircleAlert class="live-work-waiting-icon" aria-hidden="true" />
                    <span class="subagents-row-copy">
                      <span class="subagents-row-title">
                        <span class="live-work-agent">{props.agentName(item().agentId)}</span>
                        {t("chat.liveWork.waitsForYou")}
                      </span>
                      <span class="subagents-live">
                        <span class="subagents-live-text">{item().label}</span>
                      </span>
                    </span>
                  </li>
                )}
              </For>
              <For each={groups()} keyed={(entry) => entry.agentId ?? ""}>
                {(entry) => (
                  <li
                    class="live-work-group"
                    data-agent={entry().agentId ?? ""}
                    data-focused={focused() !== undefined && focused() === entry().agentId ? "true" : undefined}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      class="subagents-row live-work-row live-work-agent-row"
                      disabled={!entry().plan}
                      onClick={() => {
                        const plan = entry().plan;
                        if (plan) props.onReveal(plan.cardId);
                      }}
                    >
                      <ListChecks class="live-work-plan-icon" aria-hidden="true" />
                      <span class="subagents-row-copy">
                        <span class="subagents-row-title">
                          <span class="live-work-agent-name">{props.agentName(entry().agentId)}</span>
                          {entry().plan?.plan.title ?? ""}
                        </span>
                        <Show when={entry().plan?.plan.current}>
                          {(current) => (
                            <span class="subagents-live">
                              <span
                                class="subagents-live-text agent-activity-label"
                                style={{ "-webkit-line-clamp": "1", "line-height": "var(--openbot-leading-sm)" }}
                              >
                                {current()}
                              </span>
                            </span>
                          )}
                        </Show>
                      </span>
                      <Show when={entry().plan}>
                        {(plan) => (
                          <Badge class="subagents-progress">
                            <RadialProgress
                              class="subagents-ring"
                              aria-hidden="true"
                              value={(plan().plan.done / Math.max(plan().plan.total, 1)) * 100}
                            />
                            {t("chat.taskList.count", { done: plan().plan.done, total: plan().plan.total })}
                          </Badge>
                        )}
                      </Show>
                    </Button>
                    <ul class="live-work-children">
                      <For each={entry().subagents} keyed={(item) => item.key}>
                        {(item) => (
                          <li>
                            <Button
                              type="button"
                              variant="ghost"
                              class="subagents-row live-work-row live-work-child"
                              onClick={() => props.onOpenSubagent(item().subagent.id)}
                            >
                              <SubagentStatus status={item().subagent.status} />
                              <span class="subagents-row-copy">
                                <span class="subagents-row-title subagents-row-title-model">
                                  <span class="subagents-row-title-text">{item().subagent.title}</span>
                                  <SubagentModel subagent={item().subagent} names={props.modelNames} />
                                </span>
                                <Show
                                  when={subagentPlanProgress(item().subagent)?.current}
                                  fallback={<LiveLine subagent={item().subagent} />}
                                >
                                  {(current) => (
                                    <span class="subagents-live">
                                      <span
                                        class="subagents-live-text agent-activity-label"
                                        style={{
                                          "-webkit-line-clamp": "1",
                                          "line-height": "var(--openbot-leading-sm)",
                                        }}
                                      >
                                        {current()}
                                      </span>
                                    </span>
                                  )}
                                </Show>
                              </span>
                              <SubagentPlanBadge subagent={item().subagent} />
                              <span class="subagents-elapsed">{duration(elapsedMs(item().subagent, now()))}</span>
                              <ChevronRight class="subagents-row-chevron" aria-hidden="true" />
                            </Button>
                          </li>
                        )}
                      </For>
                    </ul>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <div class="live-work-pills" ref={pills.rowRef}>
            <Button
              ref={pills.summaryRef}
              type="button"
              variant="ghost"
              class="subagents-dock-bar live-work-bar live-work-pill no-drag"
              aria-expanded={open() ? "true" : "false"}
              aria-controls={open() ? listId : undefined}
              onClick={() => setOpen(!open())}
            >
              <span class="live-work-pulse" aria-hidden="true" />
              <Show when={workCount() > 0}>
                <span class="subagents-group-title">{t("chat.liveWork.title", { count: workCount() })}</span>
              </Show>
              <Show when={waiting().length > 0}>
                <Badge class="live-work-waiting-badge">{t("chat.liveWork.waiting", { count: waiting().length })}</Badge>
              </Show>
              <Show when={groups().length > 1}>
                <span class="live-work-names">{format.list(names())}</span>
              </Show>
              <ChevronRight class="subagents-dock-chevron live-work-chevron" aria-hidden="true" />
            </Button>
            <For each={pills.drawn()} keyed={(item) => item.key}>
              {(item, index) => (
                <Button
                  ref={(element: HTMLButtonElement) => pills.pillRef(item().key, element)}
                  type="button"
                  variant="ghost"
                  class="live-work-pill live-work-subagent-pill no-drag"
                  data-overflow={index() >= pills.shown() ? "true" : undefined}
                  aria-hidden={index() >= pills.shown() ? "true" : undefined}
                  tabIndex={index() >= pills.shown() ? -1 : undefined}
                  title={item().subagent.title}
                  onClick={() => props.onOpenSubagent(item().subagent.id)}
                >
                  <SubagentPillContent
                    subagent={item().subagent}
                    elapsed={duration(elapsedMs(item().subagent, now()))}
                  />
                </Button>
              )}
            </For>
            <Button
              ref={pills.moreRef}
              type="button"
              variant="ghost"
              class="live-work-pill live-work-more-pill no-drag"
              data-overflow={pills.hidden() === 0 ? "true" : undefined}
              aria-hidden={pills.hidden() === 0 ? "true" : undefined}
              tabIndex={pills.hidden() === 0 ? -1 : undefined}
              aria-label={t("chat.liveWork.moreLabel", { count: Math.max(1, pills.hidden()) })}
              aria-expanded={open() ? "true" : "false"}
              onClick={() => setOpen(!open())}
            >
              {t("chat.liveWork.more", { count: Math.max(1, pills.hidden()) })}
            </Button>
            <For each={pills.leaving()} keyed={(item) => item.key}>
              {(item) => (
                <span
                  class="live-work-pill live-work-subagent-pill live-work-pill-leaving"
                  aria-hidden="true"
                  style={{ left: `${item().left}px`, top: `${item().top}px` }}
                >
                  <SubagentPillContent subagent={item().subagent} elapsed={item().elapsed} />
                </span>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  );
}

function SubagentPillContent(props: { subagent: ConversationSubagent; elapsed: string }) {
  return (
    <>
      <SubagentStatus status={props.subagent.status} />
      <span class="live-work-pill-title">{props.subagent.title}</span>
      <span class="live-work-pill-dot" aria-hidden="true">
        ·
      </span>
      <span class="subagents-elapsed">{props.elapsed}</span>
    </>
  );
}

interface LeavingPill {
  key: string;
  subagent: ConversationSubagent;
  elapsed: string;
  left: number;
  top: number;
}

/**
 * Fork #144: the pill line. It measures the line and each pill in one animation frame after a change of
 * size (window, zoom, screen scale, side panels, pill text) and shows as many pills as fit; it reads in
 * the frame and only then writes, so there is no measure loop. A pill that goes fades out where it was,
 * and the pills after it slide to their new places.
 */
function createPillRow(subagents: () => readonly SubagentWork[]) {
  const drawn = createMemo(() => subagents().slice(0, MAX_SUBAGENT_PILLS));
  // Until the line is measured, every drawn pill shows (the first measure runs before the first paint).
  const [shown, setShown] = createSignal(MAX_SUBAGENT_PILLS);
  const [ready, setReady] = createSignal(false);
  const [leaving, setLeaving] = createSignal<readonly LeavingPill[]>([]);
  let measured: number | undefined;
  let row: HTMLDivElement | undefined;
  let summary: HTMLElement | undefined;
  let more: HTMLElement | undefined;
  const pillElements = new Map<string, HTMLElement>();
  const places = new Map<string, { left: number; top: number; elapsed: string; subagent: ConversationSubagent }>();
  const slideAnimations = new Map<string, Animation>();
  const leaveTimers = new Set<number>();
  let frame: number | undefined;
  let slideFrame: number | undefined;
  let slideAfterMeasure = false;
  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => schedule());

  const schedule = (slide = false): void => {
    slideAfterMeasure ||= slide;
    if (frame !== undefined || typeof requestAnimationFrame === "undefined") return;
    frame = requestAnimationFrame(measure);
  };

  function measure(): void {
    frame = undefined;
    const slide = slideAfterMeasure;
    slideAfterMeasure = false;
    if (!row || !summary || !more) return;
    // A line with no width is not laid out (hidden, or no layout engine): keep every pill.
    if (row.clientWidth <= 0) return;
    const style = getComputedStyle(row);
    const gap = Number.parseFloat(style.columnGap) || 0;
    const items = drawn();
    const widths = items.map((item) => pillElements.get(item.key)?.getBoundingClientRect().width ?? 0);
    const next = fitPillCount({
      available: row.clientWidth - summary.getBoundingClientRect().width - gap,
      gap,
      widths,
      moreWidth: more.getBoundingClientRect().width,
      total: subagents().length,
      previous: measured,
      slack: PILL_FIT_SLACK,
    });
    const before = new Map(places);
    places.clear();
    for (const item of items) {
      const element = pillElements.get(item.key);
      if (element)
        places.set(item.key, {
          left: element.offsetLeft,
          top: element.offsetTop,
          elapsed: element.querySelector(".subagents-elapsed")?.textContent ?? "",
          subagent: item.subagent,
        });
    }
    const previousMeasured = measured;
    measured = next;
    setShown(next);
    setReady(true);
    if (slide && !prefersReducedMotion()) slidePills(before, next, previousMeasured !== next);
  }

  /** Pills that stay on the line slide from where they were to where the change put them. */
  function slidePills(
    before: ReadonlyMap<string, { left: number; top: number }>,
    count: number,
    waitForOverflowUpdate: boolean,
  ): void {
    const animate = () => {
      slideFrame = undefined;
      drawn()
        .slice(0, count)
        .forEach((item) => {
          const element = pillElements.get(item.key);
          const from = before.get(item.key);
          if (!element || !from || element.dataset.overflow) return;
          const dx = from.left - element.offsetLeft;
          const dy = from.top - element.offsetTop;
          if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
          slideAnimations.get(item.key)?.cancel();
          const animation = element.animate(
            [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
            {
              duration: PILL_SLIDE_MS,
              easing: "cubic-bezier(0.23, 1, 0.32, 1)",
            },
          );
          slideAnimations.set(item.key, animation);
          const clear = () => {
            if (slideAnimations.get(item.key) === animation) slideAnimations.delete(item.key);
          };
          animation.finished?.then(clear, clear);
        });
    };
    if (slideFrame !== undefined) {
      cancelAnimationFrame(slideFrame);
      slideFrame = undefined;
    }
    if (waitForOverflowUpdate) {
      slideFrame = requestAnimationFrame(animate);
    } else {
      animate();
    }
  }

  createEffect(
    () =>
      drawn()
        .map((item) => item.key)
        .join("\n"),
    (joined, previousJoined) => {
      const keys = joined ? joined.split("\n") : [];
      const previousKeys = previousJoined === undefined ? undefined : previousJoined ? previousJoined.split("\n") : [];
      const current = new Set(keys);
      for (const [key, element] of pillElements)
        if (!current.has(key)) {
          observer?.unobserve(element);
          pillElements.delete(key);
        }
      if (previousKeys === undefined) return;
      const kept = new Set(keys);
      const gone = previousKeys.filter((key) => !kept.has(key));
      if (gone.length > 0 && !prefersReducedMotion()) {
        const visible = new Set(previousKeys.slice(0, measured ?? previousKeys.length));
        const exits: LeavingPill[] = gone.flatMap((key) => {
          const place = places.get(key);
          return place && visible.has(key) ? [{ key: `${key}:leaving`, ...place }] : [];
        });
        if (exits.length > 0) {
          setLeaving((current) => [...current, ...exits]);
          const timer = window.setTimeout(() => {
            leaveTimers.delete(timer);
            const ended = new Set(exits.map((exit) => exit.key));
            setLeaving((current) => current.filter((exit) => !ended.has(exit.key)));
          }, PILL_EXIT_MS);
          leaveTimers.add(timer);
        }
      }
      schedule(true);
    },
  );

  onSettled(() => {
    const view = row?.ownerDocument.defaultView ?? window;
    let resolution: MediaQueryList | undefined;
    const watchResolution = () => {
      resolution?.removeEventListener("change", onResolution);
      resolution = view.matchMedia?.(`(resolution: ${view.devicePixelRatio}dppx)`);
      resolution?.addEventListener("change", onResolution);
    };
    const onResolution = () => {
      watchResolution();
      schedule();
    };
    const onResize = () => schedule();
    watchResolution();
    view.addEventListener("resize", onResize);
    void row?.ownerDocument.fonts?.ready.then(() => schedule());
    schedule();
    return () => {
      resolution?.removeEventListener("change", onResolution);
      view.removeEventListener("resize", onResize);
    };
  });

  onCleanup(() => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (slideFrame !== undefined) cancelAnimationFrame(slideFrame);
    for (const animation of slideAnimations.values()) animation.cancel();
    slideAnimations.clear();
    for (const timer of leaveTimers) window.clearTimeout(timer);
    observer?.disconnect();
  });

  const observe = (element: HTMLElement | undefined, previous: HTMLElement | undefined): void => {
    if (previous && previous !== element) observer?.unobserve(previous);
    if (element && previous !== element) observer?.observe(element);
  };

  return {
    drawn,
    shown: () => Math.min(shown(), drawn().length),
    hidden: () => (ready() ? Math.max(0, subagents().length - Math.min(shown(), drawn().length)) : 0),
    leaving,
    rowRef: (element: HTMLDivElement) => {
      observe(element, row);
      row = element;
    },
    summaryRef: (element: HTMLElement) => {
      observe(element, summary);
      summary = element;
    },
    moreRef: (element: HTMLElement) => {
      observe(element, more);
      more = element;
    },
    pillRef: (key: string, element: HTMLElement) => {
      observe(element, pillElements.get(key));
      pillElements.set(key, element);
    },
  };
}
