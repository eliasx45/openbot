import type { PlannerTask, TaskDraft } from "@openbot/contracts/planner";
import {
  Button,
  CalendarDays,
  Check,
  ChevronDown,
  DropdownMenu,
  Hash,
  ListTodo,
  LoaderCircle,
  Sparkles,
  Undo2,
} from "@openbot/ui";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { CheckboxComplete } from "@openbot/ui/planner-motion/CheckboxComplete";
import { LineSkeleton } from "@openbot/ui/planner-motion/LineSkeleton";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import { DraftsPanel, type DraftsPanelAgent } from "./DraftsPanel";
import {
  draftActive,
  plannerAnalysis,
  plannerDrafts,
  plannerDueLabel,
  plannerEstimate,
  plannerPriorityKey,
} from "./task-card-format";

/**
 * Fork (docs/fork/FEATURES.md #150): the task card `/task` posts in a chat. A checkbox, the parsed badges, the
 * bot OpenBot picked (and why; the user can change it), the bot's read-only analysis (plan and estimate), and
 * the two click-only ways to real work: Do it (the assigned bot drafts) and Draft with ▾ (several bots side by
 * side, then Accept one).
 */

export type TaskCardAgent = DraftsPanelAgent & { title?: string | null | undefined };

export interface TaskCardProps {
  task: PlannerTask;
  agents: readonly TaskCardAgent[];
  /** Today, `YYYY-MM-DD`. */
  today: string;
  locale?: string | undefined;
  busy?: boolean | undefined;
  error?: string | null | undefined;
  /** The most bots "Draft with" takes at once. */
  maxDrafts?: number | undefined;
  onToggleDone: (done: boolean) => void;
  /** The completion sound (WP-MOTION's `playTaskCompletionSound`), on the click that completes. */
  onComplete?: (() => void) | undefined;
  onAssign: (agentId: string) => void;
  onDraft: (agentIds: string[]) => void;
  onAccept: (draftId: string) => void;
  /** Shown after an Accept: brings the task and its drafts back (also ⌘Z in the card). */
  onUndo?: (() => void) | undefined;
  onOpenRun?: ((draft: TaskDraft) => void) | undefined;
}

export function TaskCard(props: TaskCardProps) {
  const { t } = useText();
  const [picked, setPicked] = createSignal<string[]>([]);
  const [planOpen, setPlanOpen] = createSignal(false);
  const done = () => props.task.status === "done";
  const agent = (id: string | undefined) => props.agents.find((entry) => entry.id === id);
  const assignee = createMemo(() => agent(props.task.assignees[0]));
  const due = createMemo(() => plannerDueLabel(props.task.due, props.today, props.locale));
  const analysis = createMemo(() => plannerAnalysis(props.task));
  const drafts = createMemo(() => plannerDrafts(props.task));
  const working = createMemo(() => drafts().some(draftActive));
  const accepted = createMemo(() => drafts().find((draft) => draft.state === "accepted"));
  const max = () => props.maxDrafts ?? 3;
  const contextCount = () => {
    for (const link of props.task.links) if (link.kind === "chat") return link.messageIds?.length ?? 0;
    return 0;
  };
  let root: HTMLDivElement | undefined;
  let undoButton: HTMLButtonElement | undefined;
  // After Accept, the pressed button is gone: Undo takes the focus, so ⌘Z (and Enter) bring the task back.
  createEffect(
    () => Boolean(accepted() && props.onUndo),
    (shown) => {
      if (!shown) return;
      queueMicrotask(() => {
        const active = document.activeElement;
        if (active === null || active === document.body || (root?.contains(active) ?? false)) undoButton?.focus();
      });
    },
  );
  const dueText = () => {
    const label = due();
    if (!label) return "";
    const day =
      label.kind === "date"
        ? label.text
        : t(
            label.kind === "today"
              ? "app.plannerTask.today"
              : label.kind === "tomorrow"
                ? "app.plannerTask.tomorrow"
                : label.kind === "yesterday"
                  ? "app.plannerTask.yesterday"
                  : "app.plannerTask.someday",
          );
    return label.time ? `${day} ${label.time}` : day;
  };
  const togglePicked = (id: string) =>
    setPicked((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id].slice(-max()),
    );
  const onKeyDown = (event: KeyboardEvent) => {
    if (!props.onUndo || event.key.toLowerCase() !== "z" || !(event.metaKey || event.ctrlKey) || event.shiftKey) return;
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable='true']"))
      return;
    event.preventDefault();
    event.stopPropagation();
    props.onUndo();
  };
  return (
    <div
      ref={(element) => {
        root = element;
        // ⌘Z inside the card undoes its last Accept (a listener, so the card stays a plain container).
        element.addEventListener("keydown", onKeyDown);
      }}
      class="planner-task-card"
      data-done={done() ? "" : undefined}
      data-busy={props.busy ? "" : undefined}
      data-planner-task={props.task.id}
    >
      <div class="planner-task-head">
        <div class="planner-task-main">
          <CheckboxComplete
            class="planner-task-check"
            checked={done()}
            disabled={props.busy === true}
            label={<span class="planner-task-title">{props.task.title}</span>}
            onComplete={() => props.onComplete?.()}
            onChange={(checked) => props.onToggleDone(checked)}
          />
          <div class="planner-task-badges">
            <span class="planner-task-badge planner-task-kind">
              <ListTodo aria-hidden="true" />
              {t("app.plannerTask.kind")}
            </span>
            <Show when={due()}>
              {(label) => (
                <span class="planner-task-badge planner-task-due" data-overdue={label().overdue ? "" : undefined}>
                  <CalendarDays aria-hidden="true" />
                  {dueText()}
                </span>
              )}
            </Show>
            <Show when={plannerPriorityKey(props.task.priority)}>
              {(key) => (
                <span class="planner-task-badge planner-task-priority" data-priority={props.task.priority}>
                  {"!".repeat(props.task.priority)} {t(key())}
                </span>
              )}
            </Show>
            <For each={props.task.tags}>
              {(tag) => (
                <span class="planner-task-badge planner-task-tag">
                  <Hash aria-hidden="true" />
                  {tag}
                </span>
              )}
            </For>
            <Show when={contextCount() > 0 ? contextCount() : undefined}>
              {(count) => (
                <span class="planner-task-badge planner-task-context">
                  {t("app.plannerTask.context", { count: count() })}
                </span>
              )}
            </Show>
          </div>
        </div>
        <DropdownMenu.Root placement="bottom-end" gutter={4}>
          <DropdownMenu.Trigger
            class="planner-task-assignee"
            aria-label={t("app.plannerTask.changeBot")}
            title={props.task.assignment?.reason}
            disabled={props.busy}
          >
            <Show
              when={assignee()}
              fallback={<span class="planner-task-assignee-name">{t("app.plannerTask.noBot")}</span>}
            >
              {(bot) => (
                <>
                  <AgentAvatar agent={bot()} class="planner-task-avatar" />
                  <span class="planner-task-assignee-name">{bot().name}</span>
                </>
              )}
            </Show>
            <ChevronDown class="planner-task-chevron" aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="planner-task-menu" aria-label={t("app.plannerTask.changeBot")}>
              <Show when={props.task.assignment}>
                {(assignment) => (
                  <div class="planner-task-menu-note">
                    {assignment().method === "auto" ? <Sparkles aria-hidden="true" /> : null}
                    <span>{assignment().reason}</span>
                  </div>
                )}
              </Show>
              <For each={props.agents}>
                {(bot) => (
                  <DropdownMenu.Item
                    class="planner-task-menu-agent"
                    data-current={bot.id === assignee()?.id ? "" : undefined}
                    onSelect={() => bot.id !== assignee()?.id && props.onAssign(bot.id)}
                  >
                    <AgentAvatar agent={bot} class="planner-task-avatar" />
                    <span class="planner-task-menu-name">{bot.name}</span>
                    <Show when={bot.title}>
                      <span class="planner-task-menu-title">{bot.title}</span>
                    </Show>
                    <Show when={bot.id === assignee()?.id}>
                      <Check class="planner-task-menu-check" aria-hidden="true" />
                    </Show>
                  </DropdownMenu.Item>
                )}
              </For>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <Show when={analysis()}>
        {(draft) => {
          const name = () => agent(draft().agentId)?.name ?? t("app.plannerTask.theBot");
          return (
            <div class="planner-task-analysis" data-state={draft().state}>
              <Show
                when={!draftActive(draft())}
                fallback={
                  <div class="planner-task-thinking" role="status">
                    <LineSkeleton pending pendingLabel={t("app.plannerTask.theBot")}>
                      {""}
                    </LineSkeleton>
                    <span>
                      {t(
                        draft().state === "queued"
                          ? "app.plannerTask.analysisQueued"
                          : "app.plannerTask.analysisRunning",
                        { name: name() },
                      )}
                    </span>
                  </div>
                }
              >
                <Show
                  when={draft().state !== "failed"}
                  fallback={
                    <div class="planner-task-analysis-line" data-failed="">
                      {t("app.plannerTask.analysisFailed", { name: name(), reason: draft().summary ?? "" })}
                    </div>
                  }
                >
                  <div class="planner-task-analysis-line">
                    <Sparkles aria-hidden="true" />
                    <span class="planner-task-analysis-summary">
                      {draft().summary ?? t("app.plannerTask.analysisReady", { name: name() })}
                    </span>
                    <Show when={plannerEstimate(draft().estimateMin)}>
                      {(estimate) => (
                        <span class="planner-task-estimate">{t("app.plannerTask.estimate", { time: estimate() })}</span>
                      )}
                    </Show>
                    <Show when={draft().contentMd}>
                      <Button
                        variant="link"
                        size="xs"
                        type="button"
                        class="planner-task-link"
                        aria-expanded={planOpen() ? "true" : "false"}
                        onClick={() => setPlanOpen((open) => !open)}
                      >
                        {t(planOpen() ? "app.plannerTask.hidePlan" : "app.plannerTask.showPlan")}
                      </Button>
                    </Show>
                  </div>
                  <Show when={planOpen() ? draft().contentMd : undefined}>
                    {(plan) => <div class="planner-task-plan">{plan()}</div>}
                  </Show>
                </Show>
              </Show>
            </div>
          );
        }}
      </Show>
      <Show when={drafts().length > 0}>
        <DraftsPanel
          drafts={drafts()}
          agents={props.agents}
          busy={props.busy}
          onAccept={props.onAccept}
          onOpenRun={props.onOpenRun}
        />
      </Show>
      <Show when={props.error}>
        <div class="planner-task-error" role="alert">
          {props.error}
        </div>
      </Show>
      <div class="planner-task-actions">
        <Show when={accepted() && props.onUndo}>
          <Button
            ref={(element: HTMLButtonElement) => {
              undoButton = element;
            }}
            variant="ghost"
            size="sm"
            type="button"
            class="planner-task-undo"
            onClick={() => props.onUndo?.()}
          >
            <Undo2 aria-hidden="true" />
            {t("app.plannerTask.undo")}
          </Button>
        </Show>
        <Show when={!done() && !accepted()}>
          <div class="planner-task-split">
            <Button
              variant="default"
              size="sm"
              type="button"
              class="planner-task-do"
              disabled={props.busy || working() || !assignee()}
              onClick={() => {
                const bot = assignee();
                if (bot) props.onDraft([bot.id]);
              }}
            >
              <Show when={working()} fallback={t("app.plannerTask.doIt")}>
                <LoaderCircle class="planner-task-spin" aria-hidden="true" />
                {t("app.plannerTask.drafting")}
              </Show>
            </Button>
            <DropdownMenu.Root placement="bottom-end" gutter={4} onOpenChange={(open) => open && setPicked([])}>
              <DropdownMenu.Trigger
                class="planner-task-draft-with"
                disabled={props.busy || working()}
                aria-label={t("app.plannerTask.draftWith")}
              >
                {t("app.plannerTask.draftWith")}
                <ChevronDown aria-hidden="true" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="planner-task-menu" aria-label={t("app.plannerTask.draftWith")}>
                  <div class="planner-task-menu-note">{t("app.plannerTask.draftWithHint", { count: max() })}</div>
                  <For each={props.agents}>
                    {(bot) => (
                      <DropdownMenu.CheckboxItem
                        class="planner-task-menu-agent"
                        checked={picked().includes(bot.id)}
                        closeOnSelect={false}
                        onChange={() => togglePicked(bot.id)}
                      >
                        <span class="planner-task-menu-box" data-on={picked().includes(bot.id) ? "" : undefined}>
                          <Check aria-hidden="true" />
                        </span>
                        <AgentAvatar agent={bot} class="planner-task-avatar" />
                        <span class="planner-task-menu-name">{bot.name}</span>
                        <Show when={bot.title}>
                          <span class="planner-task-menu-title">{bot.title}</span>
                        </Show>
                      </DropdownMenu.CheckboxItem>
                    )}
                  </For>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item
                    class="planner-task-menu-start"
                    disabled={picked().length === 0}
                    onSelect={() => props.onDraft(picked())}
                  >
                    {picked().length === 0
                      ? t("app.plannerTask.pickBots")
                      : t("app.plannerTask.startDrafts", { count: picked().length })}
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </Show>
      </div>
    </div>
  );
}
