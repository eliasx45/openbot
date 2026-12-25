import { type ConversationMemoryChange, countConversationMemoryChanges } from "@openbot/contracts/ipc";
import { markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { Badge } from "../../badge";
import { Button } from "../../button";
import type { AgentStep, AgentStepsFacts, TraceSpan } from "../../data";
import { Brain, ChevronRight, Puzzle, Sparkles } from "../../icons";
import { Presence } from "../../presence";
import { type TextValue, useText } from "../../text";
import { prefersReducedMotion } from "../../utils";
import { ActivityShine } from "./ActivityShine";
import { useDuration } from "./RunGroup";
import { type TraceKeyboard, TraceWaterfallDialog } from "./TraceWaterfall";

export type { AgentStep, AgentStepsFacts } from "../../data";

const STEPS_MAX_HEIGHT = 220;

const MEMORY_ACTION_LABEL = {
  saved: "chat.steps.saved",
  updated: "chat.steps.updated",
  forgotten: "chat.steps.forgotten",
  notChanged: "chat.steps.notChanged",
} as const;

export function AgentStepList(props: {
  steps: readonly AgentStep[];
  live: boolean;
  id?: string | undefined;
  focus?: { id: string } | null | undefined;
}) {
  const { t } = useText();
  const [contentHeight, setContentHeight] = createSignal(0);
  const [measured, setMeasured] = createSignal(false);
  let viewport: HTMLElement | undefined;
  let content: HTMLOListElement | undefined;
  onSettled(() => {
    const element = content;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      const height = entry?.borderBoxSize?.[0]?.blockSize ?? element.offsetHeight;
      setContentHeight(Math.round(height));
      setMeasured(true);
    });
    observer.observe(element);
    return () => observer.disconnect();
  });
  createEffect(
    () => props.focus,
    (focus) => {
      if (!focus || !viewport || !content) return;
      const step = content.querySelector<HTMLElement>(`[data-step-id="${CSS.escape(focus.id)}"]`);
      if (!step) return;
      const maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (maxScroll <= 0) return;
      const viewportRect = viewport.getBoundingClientRect();
      const stepRect = step.getBoundingClientRect();
      const stepTop = viewportRect.height > 0 ? stepRect.top - viewportRect.top + viewport.scrollTop : step.offsetTop;
      const stepHeight = stepRect.height > 0 ? stepRect.height : step.offsetHeight;
      const top = Math.min(maxScroll, Math.max(0, stepTop - (viewport.clientHeight - stepHeight) / 2));
      if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
      } else {
        viewport.scrollTop = top;
      }
    },
  );
  const capped = () => contentHeight() > STEPS_MAX_HEIGHT;
  const scrolls = () => !props.live && capped();
  const offset = () => (props.live && capped() ? STEPS_MAX_HEIGHT - contentHeight() : 0);
  return (
    <section
      ref={viewport}
      id={props.id}
      class="agent-steps-viewport"
      aria-label={t("chat.steps.list")}
      data-capped={capped() ? "" : undefined}
      data-live={props.live ? "" : undefined}
      data-scrolls={scrolls() ? "" : undefined}
      tabindex={scrolls() ? 0 : undefined}
    >
      <ol
        ref={content}
        class="agent-steps-list"
        data-live={props.live ? "" : undefined}
        data-measured={measured() ? "" : undefined}
        style={{ transform: `translateY(${offset()}px)` }}
      >
        <For each={props.steps} keyed={(step) => step.id}>
          {(step, index) => (
            <li
              class="agent-step"
              data-kind={step().kind}
              data-step-id={step().id}
              data-focused={props.focus?.id === step().id ? "" : undefined}
            >
              <StepIcon kind={step().kind} />
              <StepBody step={step()} newest={props.live && index() === props.steps.length - 1} />
            </li>
          )}
        </For>
      </ol>
    </section>
  );
}

function StepBody(props: { step: AgentStep; newest: boolean }) {
  const memoryChange = () => (props.step.kind === "memory" ? props.step.change : undefined);
  return (
    <Show when={memoryChange()} fallback={<TextStepBody step={props.step} newest={props.newest} />}>
      {(change) => <MemoryStepBody change={change()} />}
    </Show>
  );
}

function MemoryStepBody(props: { change: ConversationMemoryChange }) {
  const text = useText();
  return (
    <span class="agent-step-memory" data-action={props.change.action}>
      <span class="agent-step-memory-action">{text.t(MEMORY_ACTION_LABEL[props.change.action])}</span>
      <Show when={props.change.previousText}>
        {(previous) => (
          <s class="agent-step-memory-previous" dir="auto">
            {previous()}
          </s>
        )}
      </Show>
      <Show when={props.change.action === "forgotten"} fallback={<span dir="auto">{props.change.text}</span>}>
        <s dir="auto">{props.change.text}</s>
      </Show>
    </span>
  );
}

function TextStepBody(props: { step: AgentStep; newest: boolean }) {
  const text = useText();
  const thinking = () => props.step.kind === "thinking";
  const label = () => {
    if (props.step.kind === "memory") return "";
    return props.step.kind === "thinking" ? markdownPreviewText(props.step.text) : text.sourceText(props.step.text);
  };
  const shines = () => props.newest && !thinking();
  const error = () => (props.step.kind === "progress" && props.step.error ? props.step.error : undefined);
  return (
    <div class={error() ? "agent-step-failed" : "agent-step-body"}>
      <span class={["agent-step-text", { "agent-activity-label": shines() }]} dir={thinking() ? "auto" : undefined}>
        {label()}
        <Show when={shines()}>
          <ActivityShine text={label()} />
        </Show>
      </span>
      <Show when={error()}>{(message) => <StepErrorDisclosure error={message()} />}</Show>
    </div>
  );
}

function StepErrorDisclosure(props: { error: string }) {
  const { t } = useText();
  const outputId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const expanded = () => (open() ? "true" : "false");
  const controls = () => (open() ? outputId : undefined);
  const label = () => t(open() ? "chat.steps.hideError" : "chat.steps.showError");
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        class="agent-step-error-toggle"
        aria-expanded={expanded()}
        aria-controls={controls()}
        onClick={() => setOpen(!open())}
      >
        <ChevronRight class="agent-steps-chevron" aria-hidden="true" />
        {label()}
      </Button>
      <Presence when={open()}>
        {(presence) => (
          <pre ref={presence.ref} id={outputId} class="agent-step-error" dir="auto" inert={!open()}>
            {props.error}
          </pre>
        )}
      </Presence>
    </>
  );
}

function StepIcon(props: { kind: AgentStep["kind"] }) {
  return (
    <>
      {props.kind === "thinking" ? (
        <Sparkles class="agent-step-icon" aria-hidden="true" />
      ) : props.kind === "progress" ? (
        <Puzzle class="agent-step-icon" aria-hidden="true" />
      ) : (
        <Brain class="agent-step-icon" aria-hidden="true" />
      )}
    </>
  );
}

function isThinkingOnly(steps: readonly AgentStep[]): boolean {
  return steps.length > 0 && steps.every((step) => step.kind === "thinking");
}

function stepsSummary(steps: readonly AgentStep[], text: TextValue): string {
  if (isThinkingOnly(steps)) return text.t("chat.trace.step.thinking");
  const work = steps.filter((step) => step.kind === "thinking" || step.kind === "progress").length;
  const changes = steps.flatMap((step) => (step.kind === "memory" ? [step.change] : []));
  const counts = countConversationMemoryChanges(changes);
  const memory = text.format.list(
    [
      counts.saved ? text.t("chat.steps.memorySaved", { count: counts.saved }) : null,
      counts.updated ? text.t("chat.steps.memoryUpdated", { count: counts.updated }) : null,
      counts.forgotten ? text.t("chat.steps.memoryForgotten", { count: counts.forgotten }) : null,
      counts.notChanged ? text.t("chat.steps.memoryNotChanged", { count: counts.notChanged }) : null,
    ].filter((part): part is string => part !== null),
  );
  const fallback = steps.find((step) => step.kind === "memory-summary");
  return [
    work > 0 ? text.t("chat.steps.count", { count: work }) : null,
    changes.length > 0 ? text.t("chat.steps.memory", { changes: memory }) : null,
    fallback?.kind === "memory-summary" ? text.sourceText(fallback.text) : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

export interface AgentStepsTrace {
  spans: () => readonly TraceSpan[];
  keyboard: TraceKeyboard;
  canSelectSpan?: (id: string) => boolean;
  onSelectSpan?: (id: string) => void;
}

export interface AgentStepsControl {
  open: () => boolean;
  setOpen: (open: boolean) => void;
  traceUsed: () => boolean;
  traceOpenedAt: () => number | null;
  openTrace: () => void;
  closeTrace: () => void;
}

export function createAgentStepsControl(defaultOpen: () => boolean): AgentStepsControl {
  const [choice, setChoice] = createSignal<boolean>();
  const [traceOpenedAt, setTraceOpenedAt] = createSignal<number | null>(null);
  const [traceUsed, setTraceUsed] = createSignal(false);
  return {
    open: () => choice() ?? defaultOpen(),
    setOpen: (open) => setChoice(open),
    traceUsed,
    traceOpenedAt,
    openTrace: () => {
      setTraceUsed(true);
      setTraceOpenedAt(Date.now());
    },
    closeTrace: () => setTraceOpenedAt(null),
  };
}

export function MessageAgentSteps(props: {
  steps: readonly AgentStep[];
  control: AgentStepsControl;
  list: boolean;
  trace?: AgentStepsTrace | undefined;
  panelId?: string | undefined;
}) {
  const [focus, setFocus] = createSignal<{ id: string } | null>(null);
  const isStep = (id: string) => props.steps.some((step) => step.id === id);
  const canSelectSpan = (id: string) => (props.list && isStep(id)) || (props.trace?.canSelectSpan?.(id) ?? false);
  const selectSpan = (id: string) => {
    props.control.closeTrace();
    if (!isStep(id)) {
      props.trace?.onSelectSpan?.(id);
      return;
    }
    props.control.setOpen(true);
    setFocus({ id });
  };
  createEffect(
    () => props.control.open(),
    (open) => {
      if (!open) setFocus(null);
    },
  );
  return (
    <>
      <Show when={props.control.traceUsed() && props.trace}>
        {(trace) => {
          const spans = createMemo(() => trace().spans());
          return (
            <TraceWaterfallDialog
              open={props.control.traceOpenedAt() !== null}
              onOpenChange={(next) => {
                if (!next) props.control.closeTrace();
              }}
              spans={spans()}
              now={props.control.traceOpenedAt() ?? 0}
              keyboard={trace().keyboard}
              canSelectSpan={canSelectSpan}
              onSelectSpan={selectSpan}
            />
          );
        }}
      </Show>
      <Presence when={props.list && props.control.open() ? props.steps : undefined}>
        {(presence) => (
          <div ref={presence.ref} class="agent-steps-panel" inert={!props.control.open()}>
            <AgentStepList id={props.panelId} steps={presence.value() ?? []} live={false} focus={focus()} />
          </div>
        )}
      </Presence>
    </>
  );
}

export function AgentStepsDisclosure(props: {
  steps: readonly AgentStep[];
  defaultOpen: boolean;
  trace?: AgentStepsTrace | undefined;
  facts?: AgentStepsFacts | undefined;
}) {
  const text = useText();
  const duration = useDuration();
  const turnTime = (ms: number) => duration(Math.round(ms / 1_000) * 1_000);
  const panelId = createUniqueId();
  const control = createAgentStepsControl(() => props.defaultOpen);
  return (
    <div class="agent-steps" data-open={control.open() ? "" : undefined}>
      <div class="agent-steps-bar">
        <Button
          type="button"
          variant="ghost"
          class="agent-steps-header"
          aria-expanded={control.open() ? "true" : "false"}
          aria-controls={control.open() ? panelId : undefined}
          onClick={() => control.setOpen(!control.open())}
        >
          <Show when={isThinkingOnly(props.steps)}>
            <Sparkles class="agent-step-icon" aria-hidden="true" />
          </Show>
          <span class="agent-steps-summary">{stepsSummary(props.steps, text)}</span>
          <Show when={props.facts}>
            {(facts) => (
              <>
                <Show when={facts().failed > 0}>
                  <Badge class="agent-steps-failed">{text.t("chat.steps.failed", { count: facts().failed })}</Badge>
                </Show>
                <span class="agent-steps-duration">{turnTime(facts().durationMs)}</span>
              </>
            )}
          </Show>
          <ChevronRight class="agent-steps-chevron" aria-hidden="true" />
        </Button>
        <Show when={props.trace}>
          <Button
            type="button"
            variant="ghost"
            class="agent-steps-trace"
            aria-haspopup="dialog"
            onClick={control.openTrace}
          >
            {text.t("chat.trace.title")}
          </Button>
        </Show>
      </div>
      <MessageAgentSteps steps={props.steps} control={control} list trace={props.trace} panelId={panelId} />
    </div>
  );
}
