import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  effectivePlannerAutonomy,
  PLANNER_DRAFT_KINDS,
  PLANNER_DRAFT_STATES,
  PLANNER_LIMITS,
  type PlannerActor,
  type PlannerApplyResult,
  type PlannerAssignment,
  type PlannerChangedEvent,
  type PlannerDraftKind,
  type PlannerLink,
  type PlannerOp,
  type PlannerTask,
  type PlannerTaskInput,
  type TaskDraft,
} from "@openbot/contracts/planner";
import { parsePlannerQuickAdd } from "@openbot/contracts/planner-quick-add";
import {
  PLANNER_QUICK_TASK_LIMITS,
  PLANNER_TASK_CARD_ITEM_TYPE_PREFIX,
  type PlannerAcceptDraftInput,
  type PlannerAssignInput,
  type PlannerDraftRun,
  type PlannerQuickTaskInput,
  type PlannerQuickTaskResult,
  type PlannerRequestDraftsInput,
} from "@openbot/contracts/planner-slash";
import { isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";
import { pickPlannerAssignee } from "./planner-assign";
import { newPlannerId, plannerFail } from "./planner-ops";
import type { PlannerStore } from "./planner-store";

/**
 * Fork (docs/fork/FEATURES.md #150, "`/task` in any chat"): `/task` (deterministic: parse, link, assign, write,
 * post the card; no model call), the drafts bots write for a task (each in its own AgentTasks side thread), the
 * automatic read-only analysis ("analyze auto, act on click"), and accepting one draft. Every write goes through
 * `PlannerStore.apply`; this class only decides what to write and starts the runs.
 *
 * A draft in state `queued` without a run is what starts a run: `request` writes queued drafts, and the
 * `planner-changed` watcher starts each one. So a request an agent made that waited for approval starts when
 * the user approves it, through the same path.
 */

export interface PlannerSlashAgent {
  id: string;
  name: string;
  title?: string | null;
  description?: string | null;
}

interface PlannerSlashMessage {
  id: string;
  /** "You", or the agent's name. */
  name: string;
  text: string;
  createdAt: string;
}

interface PlannerSlashRun {
  agentTaskId: string;
  threadId: string;
}

export interface PlannerSlashHooks {
  planner: () => PlannerStore | null;
  /** The planner's database, for read-only lookups of draft runs. */
  db: () => DatabaseSync;
  agents: () => PlannerSlashAgent[];
  /** The thread of a chat: the side thread `agentTaskId`, or the agent's own chat. */
  threadOf: (agentId: string, agentTaskId: string | null) => string | null;
  messages: (agentId: string, threadId: string, messageIds: readonly string[]) => PlannerSlashMessage[];
  /** Post a system card in that chat; returns the message id. */
  postCard: (agentId: string, threadId: string, card: { itemType: string; text: string }) => string;
  /**
   * Start a side thread of `agentId` titled `title` whose first message is `brief`. `created` runs once the
   * thread exists and before its first turn can start, so the run is known (read-only) from its first turn.
   */
  startRun: (input: {
    agentId: string;
    title: string;
    brief: string;
    created: (run: PlannerSlashRun) => void;
  }) => Promise<PlannerSlashRun>;
  timezone?: () => string | undefined;
  now?: () => Date;
  log?: (message: string, detail: { taskId?: string; agentTaskId?: string; error: string }) => void;
}

interface RunRef {
  taskId: string;
  draftId: string;
  kind: PlannerDraftKind;
  agentId: string;
  threadId?: string;
}

const ACTIVE = new Set<TaskDraft["state"]>(["queued", "running"]);
const OPEN = new Set<TaskDraft["state"]>(["queued", "running", "ready"]);
const NEGATIVE_CACHE = 2_000;
const BRIEF_CONTEXT = 6_000;

/** Tools an analysis run may use: reading only, and handing in its draft. */
const ANALYSIS_TOOLS = new Set([
  "tool_search",
  "tool_describe",
  "plan_submit_draft",
  "plan_list_drafts",
  "plan_agenda",
  "plan_list_tasks",
  "plan_list_events",
  "plan_search",
  "plan_history",
  "plan_find_free_time",
  "plan_calendar", // Fork (WP-CALENDAR): read-only.
  "plan_list_views", // Fork (WP-VIEWS): read-only.
  "plan_run_view",
  "plan_list_habits", // Fork (WP-HABITS): read-only.
  "plan_stats", // Fork (WP-HABITS): read-only.
  "list_agents",
  "team_board",
  "search_memories",
  "web_search",
  "web_fetch",
]);

export function plannerAnalysisAllowsTool(tool: string): boolean {
  return (
    ANALYSIS_TOOLS.has(tool) ||
    /^(list|get|read|search|query|find|describe|lookup|fetch|view|show)_/u.test(tool) ||
    /_(list|get|read|search|query|describe)$/u.test(tool)
  );
}

export const PLANNER_ANALYSIS_REFUSAL =
  "This is a read-only analysis of a planner task: only reading tools work here. Real work starts when the user clicks Do it. Hand in your plan and estimate with plan_submit_draft.";

function parseDraft(text: string): TaskDraft | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return isDynamicRecord(value) &&
    isString(value.id) &&
    isString(value.taskId) &&
    isOneOf(PLANNER_DRAFT_KINDS, value.kind) &&
    isString(value.agentId) &&
    isOneOf(PLANNER_DRAFT_STATES, value.state) &&
    isString(value.startedAt)
    ? {
        id: value.id,
        taskId: value.taskId,
        kind: value.kind,
        agentId: value.agentId,
        state: value.state,
        startedAt: value.startedAt,
        ...(isString(value.threadId) ? { threadId: value.threadId } : {}),
        ...(isString(value.agentTaskId) ? { agentTaskId: value.agentTaskId } : {}),
        ...(isString(value.finishedAt) ? { finishedAt: value.finishedAt } : {}),
      }
    : null;
}

function firstLine(text: string, limit: number): string {
  const line =
    text
      .split("\n")
      .map((part) => part.replace(/^[#>*\-\s]+/u, "").trim())
      .find((part) => part !== "") ?? "";
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

function contextSnapshot(messages: readonly PlannerSlashMessage[]): string | undefined {
  if (messages.length === 0) return undefined;
  const text = messages
    .map((message) => `${message.name} (${message.createdAt}):\n${message.text.trim()}`)
    .join("\n\n");
  return text.length > PLANNER_LIMITS.contextSnapshot ? `${text.slice(0, PLANNER_LIMITS.contextSnapshot - 1)}…` : text;
}

function dueText(task: PlannerTask): string | null {
  const due = task.due;
  if (!due) return null;
  if (due.period === "someday") return "someday";
  return [due.date, due.time].filter(Boolean).join(" ") || null;
}

function taskFacts(task: PlannerTask): string {
  const facts = [
    `Task: "${task.title}" (planner task id ${task.id})`,
    dueText(task) ? `Due: ${dueText(task)}` : null,
    task.priority > 0 ? `Priority: ${["none", "low", "medium", "high"][task.priority]}` : null,
    task.tags.length > 0 ? `Tags: ${task.tags.map((tag) => `#${tag}`).join(" ")}` : null,
    task.notes ? `Notes:\n${task.notes.slice(0, BRIEF_CONTEXT)}` : null,
  ];
  const chat = task.links.find((link) => link.kind === "chat");
  if (chat?.kind === "chat" && chat.contextSnapshot)
    facts.push(`Chat context the user picked:\n${chat.contextSnapshot.slice(0, BRIEF_CONTEXT)}`);
  return facts.filter((fact): fact is string => fact !== null).join("\n");
}

function plannerRunBrief(task: PlannerTask, kind: PlannerDraftKind): string {
  if (kind === "analysis")
    return [
      "[Planner analysis, read-only] The user added this task to their planner and you were picked for it.",
      taskFacts(task),
      "",
      "Look into it and write a short plan: the steps, what you would need, open questions, and how long it takes.",
      "Read only. Do not change files, send messages or start the work: the user clicks Do it for that.",
      'When done, call plan_submit_draft (find it with tool_search "plan_submit_draft") with summary (one line), contentMd (the plan), estimateMin and confidence (0 to 1). If you cannot, just answer with the plan.',
    ].join("\n");
  return [
    "[Planner draft] The user asked you to work this planner task and hand back the result as a draft.",
    taskFacts(task),
    "",
    'Do the work. When done, call plan_submit_draft (find it with tool_search "plan_submit_draft") with summary (one line), contentMd (the result in Markdown), files (paths you made) and confidence (0 to 1). The user compares drafts and accepts one. If you cannot call it, end with the result as your answer.',
  ].join("\n");
}

export class PlannerSlash {
  readonly #hooks: PlannerSlashHooks;
  readonly #runs = new Map<string, RunRef>();
  readonly #notRuns = new Set<string>();
  readonly #starting = new Set<string>();
  readonly #started = new Set<string>();
  #stopped = false;

  constructor(hooks: PlannerSlashHooks) {
    this.#hooks = hooks;
  }

  stop(): void {
    this.#stopped = true;
  }

  #planner(): PlannerStore {
    const planner = this.#hooks.planner();
    if (!planner) throw plannerFail("refused", "The planner is not ready.");
    return planner;
  }

  #now(): string {
    return (this.#hooks.now?.() ?? new Date()).toISOString();
  }

  #agents(): PlannerSlashAgent[] {
    return this.#hooks.agents();
  }

  #agentName(agentId: string): string {
    return this.#agents().find((agent) => agent.id === agentId)?.name ?? "the bot";
  }

  #task(taskId: string): PlannerTask {
    const task = this.#planner().task(taskId);
    if (!task || task.trashedAt) throw plannerFail("missing", "This planner task is gone.");
    return task;
  }

  /** `/task …` and "Make task": deterministic, no model call. */
  quickTask(input: PlannerQuickTaskInput): PlannerQuickTaskResult {
    const started = performance.now();
    const planner = this.#planner();
    const settings = planner.settings();
    const agentTaskId = input.agentTaskId ?? null;
    const threadId = this.#hooks.threadOf(input.agentId, agentTaskId);
    if (!threadId) throw plannerFail("missing", "This chat is gone.");
    const text = input.text.slice(0, PLANNER_QUICK_TASK_LIMITS.text);
    const parsed = settings.capture.inlineTokens
      ? parsePlannerQuickAdd(text, { today: planner.today(this.#hooks.timezone?.()) })
      : { title: text.trim(), tags: [], agentIds: [], tokens: [] };
    const messageIds = [
      ...new Set([...(input.messageIds ?? []), ...(input.replyToMessageId ? [input.replyToMessageId] : [])]),
    ].slice(0, PLANNER_QUICK_TASK_LIMITS.messageIds);
    const messages =
      settings.capture.selectedMessages && messageIds.length > 0
        ? this.#hooks.messages(input.agentId, threadId, messageIds)
        : [];
    const context = contextSnapshot(messages);
    const title = (parsed.title || firstLine(messages[0]?.text ?? "", 120) || "Untitled task").slice(
      0,
      PLANNER_LIMITS.title,
    );
    const link: PlannerLink | null = settings.capture.chatLink
      ? {
          kind: "chat",
          agentId: input.agentId,
          threadId,
          ...(messageIds[0] ? { messageId: input.replyToMessageId ?? messageIds[0] } : {}),
          ...(messages.length > 0 ? { messageIds: messages.map((message) => message.id) } : {}),
          ...(context ? { contextSnapshot: context } : {}),
        }
      : null;
    const at = this.#now();
    const agents = this.#agents();
    const named = parsed.agentIds.find((agentId) => agents.some((agent) => agent.id === agentId));
    const assignment: PlannerAssignment | null = named
      ? {
          agentId: named,
          method: "manual",
          reason: `You named ${this.#agentName(named)} in the task.`,
          at,
        }
      : settings.defaultAssignee === "auto"
        ? pickPlannerAssignee({
            title,
            tags: parsed.tags,
            context: context ?? "",
            agents,
            chatAgentId: input.agentId,
            at,
          })
        : settings.defaultAssignee === "chat_agent"
          ? { agentId: input.agentId, method: "chat", reason: "This chat's bot takes the tasks made here.", at }
          : null;
    const item: PlannerTaskInput = {
      title,
      tags: parsed.tags,
      ...(parsed.due ? { due: parsed.due } : {}),
      ...(parsed.priority === undefined ? {} : { priority: parsed.priority }),
      owner: settings.defaultOwner === "chat_agent" ? { kind: "agent", agentId: input.agentId } : { kind: "user" },
      assignees: assignment ? [assignment.agentId] : [],
      ...(assignment ? { assignment } : {}),
      links: link ? [link] : [],
      source: "slash",
    };
    const result = planner.apply(
      { kind: "create", entity: "task", item },
      { kind: "user" },
      { groupId: `slash:${randomUUID()}` },
    );
    if (result.status !== "applied") throw plannerFail("refused", "The task was not created.");
    const created = result.refs[0];
    const task = created ? planner.task(created.id) : null;
    if (!task) throw plannerFail("missing", "The task was not created.");
    const messageId = this.#hooks.postCard(input.agentId, threadId, {
      itemType: `${PLANNER_TASK_CARD_ITEM_TYPE_PREFIX}${task.id}`,
      text: `Task: ${task.title}`,
    });
    const ms = Math.round((performance.now() - started) * 10) / 10;
    setTimeout(() => this.#autoAnalyze(task.id), 0);
    return { task, messageId, ms };
  }

  /** Analyze auto: the assigned bot plans and estimates at once (read-only), unless the autonomy says no. */
  #autoAnalyze(taskId: string): void {
    if (this.#stopped) return;
    try {
      const planner = this.#planner();
      const task = planner.task(taskId);
      const agentId = task?.assignees[0];
      if (!task || !agentId || task.status === "done" || task.status === "cancelled") return;
      if (effectivePlannerAutonomy(task, planner.settings()) === "draft_only") return;
      if (
        task.drafts.some(
          (draft) => draft.kind === "analysis" && draft.agentId === agentId && draft.state !== "discarded",
        )
      )
        return;
      this.request({ taskId, agentIds: [agentId], kind: "analysis" }, { kind: "user" });
    } catch (error) {
      this.#hooks.log?.("The automatic task analysis did not start.", { taskId, error: String(error) });
    }
  }

  /** Ask bots for drafts (or an analysis). Writes queued drafts; the watcher starts their runs. */
  request(input: PlannerRequestDraftsInput, actor: PlannerActor): PlannerApplyResult | null {
    const planner = this.#planner();
    const task = this.#task(input.taskId);
    const settings = planner.settings();
    const known = new Set(this.#agents().map((agent) => agent.id));
    const agentIds = [...new Set(input.agentIds)].filter((agentId) => known.has(agentId));
    if (agentIds.length === 0) throw plannerFail("invalid", "Pick at least one bot that exists.");
    const max = input.kind === "draft" ? settings.drafts.sideBySideMax : PLANNER_QUICK_TASK_LIMITS.agentIds;
    if (agentIds.length > max) throw plannerFail("refused", `Ask at most ${max} bots at once.`);
    const fresh = agentIds.filter(
      (agentId) =>
        !task.drafts.some((draft) => draft.agentId === agentId && draft.kind === input.kind && ACTIVE.has(draft.state)),
    );
    if (fresh.length === 0) return null;
    const brief = plannerRunBrief(task, input.kind);
    const ops: PlannerOp[] = fresh.map((agentId) => ({
      kind: "draft",
      taskId: task.id,
      draft: { id: newPlannerId(), kind: input.kind, agentId, state: "queued", brief },
    }));
    const [only] = ops;
    const op: PlannerOp = ops.length === 1 && only ? only : { kind: "batch", ops };
    return planner.apply(op, actor, { groupId: `drafts:${randomUUID()}` });
  }

  /** The planner changed: start a run for each new queued draft of the touched tasks. */
  changed(event: PlannerChangedEvent): void {
    if (this.#stopped || event.changeId === null) return;
    const taskIds = event.refs.filter((ref) => ref.entity === "task").map((ref) => ref.id);
    if (taskIds.length === 0) return;
    setTimeout(() => {
      for (const taskId of taskIds) this.#startQueued(taskId);
    }, 0);
  }

  #startQueued(taskId: string): void {
    if (this.#stopped) return;
    const planner = this.#hooks.planner();
    const task = planner?.task(taskId);
    if (!planner || !task || task.trashedAt) return;
    for (const draft of task.drafts) {
      if (draft.state !== "queued" || draft.agentTaskId || this.#starting.has(draft.id) || this.#started.has(draft.id))
        continue;
      this.#starting.add(draft.id);
      void this.#startRun(task, draft).finally(() => {
        this.#starting.delete(draft.id);
        this.#started.add(draft.id);
      });
    }
  }

  async #startRun(task: PlannerTask, draft: TaskDraft): Promise<void> {
    const actor: PlannerActor = { kind: "agent", agentId: draft.agentId };
    const update = (fields: Partial<TaskDraft>) => {
      const planner = this.#hooks.planner();
      const current = planner?.task(task.id)?.drafts.find((entry) => entry.id === draft.id);
      if (!planner || !current) return;
      const { id: _id, taskId: _taskId, ...rest } = { ...current, ...fields };
      planner.apply({ kind: "draft", taskId: task.id, draft: { ...rest, id: draft.id } }, actor, {
        groupId: `run:${draft.id}`,
      });
    };
    const label = draft.kind === "analysis" ? "Analysis" : "Draft";
    let known = false;
    const created = (run: PlannerSlashRun) => {
      if (known) return;
      known = true;
      this.#runs.set(run.agentTaskId, {
        taskId: task.id,
        draftId: draft.id,
        kind: draft.kind,
        agentId: draft.agentId,
        threadId: run.threadId,
      });
      this.#notRuns.delete(run.agentTaskId);
      update({ state: "running", agentTaskId: run.agentTaskId, threadId: run.threadId });
    };
    try {
      created(
        await this.#hooks.startRun({
          agentId: draft.agentId,
          title: `${label}: ${task.title}`.slice(0, 200),
          brief: draft.brief ?? plannerRunBrief(task, draft.kind),
          created,
        }),
      );
    } catch (error) {
      this.#hooks.log?.("A planner draft run did not start.", { taskId: task.id, error: String(error) });
      try {
        update({
          state: "failed",
          summary: `Could not start: ${error instanceof Error ? error.message : String(error)}`.slice(0, 500),
          finishedAt: this.#now(),
        });
      } catch {
        // The task is gone or changed; nothing to mark.
      }
    }
  }

  #lookup(where: string, value: string): RunRef | null {
    const row = this.#hooks
      .db()
      .prepare(
        `SELECT t.task_id AS task_id, d.value AS draft FROM planner_tasks t, json_each(t.item_json, '$.drafts') d
         WHERE json_array_length(t.item_json, '$.drafts') > 0 AND json_extract(d.value, '$.${where}') = ? LIMIT 1`,
      )
      .get(value);
    if (!row || !isString(row.task_id) || !isString(row.draft)) return null;
    const draft = parseDraft(row.draft);
    if (!draft) return null;
    return {
      taskId: row.task_id,
      draftId: draft.id,
      kind: draft.kind,
      agentId: draft.agentId,
      ...(draft.threadId ? { threadId: draft.threadId } : {}),
    };
  }

  /** The draft an AgentTasks side thread works, or null (cached; an id seen once as no draft stays no draft). */
  run(agentTaskId: string): RunRef | null {
    const known = this.#runs.get(agentTaskId);
    if (known) return known;
    if (this.#notRuns.has(agentTaskId)) return null;
    let found: RunRef | null = null;
    try {
      found = this.#lookup("agentTaskId", agentTaskId);
    } catch {
      found = null;
    }
    if (found) this.#runs.set(agentTaskId, found);
    else {
      if (this.#notRuns.size >= NEGATIVE_CACHE) this.#notRuns.clear();
      this.#notRuns.add(agentTaskId);
    }
    return found;
  }

  #runOfThread(threadId: string): RunRef | null {
    for (const ref of this.#runs.values()) if (ref.threadId === threadId) return ref;
    try {
      return this.#lookup("threadId", threadId);
    } catch {
      return null;
    }
  }

  /** The planner task a side thread drafts for, for `AgentTask.draftFor`. */
  draftFor(agentTaskId: string): { taskId: string; draftId: string; kind: PlannerDraftKind } | null {
    const ref = this.run(agentTaskId);
    return ref ? { taskId: ref.taskId, draftId: ref.draftId, kind: ref.kind } : null;
  }

  /** An analysis run is read-only while it works. */
  readOnlyRun(agentTaskId: string | null): boolean {
    if (!agentTaskId) return false;
    const ref = this.run(agentTaskId);
    if (ref?.kind !== "analysis") return false;
    const draft = this.#hooks
      .planner()
      ?.task(ref.taskId)
      ?.drafts.find((entry) => entry.id === ref.draftId);
    return draft !== undefined && ACTIVE.has(draft.state);
  }

  /** A run's turn ended. A draft the bot did not hand in takes the turn's answer; a failed turn fails it. */
  runTurnEnded(agentTaskId: string, status: string, answer: () => string | null): void {
    const ref = this.run(agentTaskId);
    if (!ref) return;
    const planner = this.#hooks.planner();
    const draft = planner?.task(ref.taskId)?.drafts.find((entry) => entry.id === ref.draftId);
    if (!planner || !draft || !ACTIVE.has(draft.state)) return;
    const text = status === "completed" ? (answer() ?? "").trim() : "";
    const next: TaskDraft =
      status === "completed" && text !== ""
        ? {
            ...draft,
            state: "ready",
            summary: draft.summary ?? firstLine(text, 200),
            contentMd: draft.contentMd ?? text.slice(0, PLANNER_LIMITS.text),
            finishedAt: this.#now(),
          }
        : {
            ...draft,
            state: "failed",
            summary: status === "completed" ? "The bot ended without an answer." : `The run ${status}.`,
            finishedAt: this.#now(),
          };
    const { id: _nextId, taskId: _nextTask, ...fields } = next;
    try {
      planner.apply(
        { kind: "draft", taskId: ref.taskId, draft: { ...fields, id: draft.id } },
        { kind: "agent", agentId: draft.agentId },
        { groupId: `run:${draft.id}` },
      );
    } catch (error) {
      this.#hooks.log?.("A planner draft did not take its run's answer.", { agentTaskId, error: String(error) });
    }
  }

  /** `plan_submit_draft`: the bot hands in its draft (or analysis). In a run, the run's draft; else a new one. */
  submit(
    actor: Extract<PlannerActor, { kind: "agent" }>,
    input: {
      taskId?: string | undefined;
      draftId?: string | undefined;
      summary: string;
      contentMd?: string | undefined;
      files?: string[] | undefined;
      confidence?: number | undefined;
      estimateMin?: number | undefined;
      failed?: boolean | undefined;
    },
  ): PlannerApplyResult {
    const planner = this.#planner();
    const own = actor.threadId ? this.#runOfThread(actor.threadId) : null;
    const taskId = input.taskId ?? own?.taskId;
    if (!taskId) throw plannerFail("invalid", "Say which task (taskId): this thread is not a planner draft run.");
    const task = this.#task(taskId);
    const draftId =
      input.draftId ?? (own && own.taskId === taskId && own.agentId === actor.agentId ? own.draftId : undefined);
    const previous = draftId ? task.drafts.find((draft) => draft.id === draftId) : undefined;
    if (draftId && !previous) throw plannerFail("missing", "This draft is not on that task.");
    const fields = {
      kind: previous?.kind ?? ("draft" as const),
      agentId: previous?.agentId ?? actor.agentId,
      ...(previous?.threadId ? { threadId: previous.threadId } : actor.threadId ? { threadId: actor.threadId } : {}),
      ...(previous?.agentTaskId ? { agentTaskId: previous.agentTaskId } : {}),
      ...(previous?.brief ? { brief: previous.brief } : {}),
      ...(previous?.startedAt ? { startedAt: previous.startedAt } : {}),
      state: input.failed ? ("failed" as const) : ("ready" as const),
      summary: input.summary.slice(0, 4_000),
      ...(input.contentMd === undefined ? {} : { contentMd: input.contentMd.slice(0, PLANNER_LIMITS.text) }),
      ...(input.files === undefined ? {} : { files: input.files.slice(0, 50) }),
      ...(input.confidence === undefined ? {} : { confidence: input.confidence }),
      ...(input.estimateMin === undefined ? {} : { estimateMin: input.estimateMin }),
      finishedAt: this.#now(),
    };
    return planner.apply({ kind: "draft", taskId, draft: { ...fields, ...(draftId ? { id: draftId } : {}) } }, actor);
  }

  /**
   * Accept one draft: it becomes `accepted`, every other open draft of the task is `discarded`, and (by default)
   * the task is done. One journal group, so one ⌘Z brings the task and its drafts back.
   */
  accept(input: PlannerAcceptDraftInput, actor: PlannerActor): PlannerApplyResult {
    const planner = this.#planner();
    const task = this.#task(input.taskId);
    const chosen = task.drafts.find((draft) => draft.id === input.draftId);
    if (!chosen) throw plannerFail("missing", "This draft is not on that task.");
    if (chosen.state !== "ready" && chosen.state !== "running")
      throw plannerFail("refused", `This draft is ${chosen.state}; only a ready draft can be accepted.`);
    const asDraftOp = (draft: TaskDraft, state: TaskDraft["state"]): PlannerOp => {
      const { taskId: _taskId, ...fields } = draft;
      return { kind: "draft", taskId: task.id, draft: { ...fields, state } };
    };
    const ops: PlannerOp[] = [asDraftOp(chosen, "accepted")];
    for (const draft of task.drafts)
      if (draft.id !== chosen.id && draft.kind === chosen.kind && OPEN.has(draft.state))
        ops.push(asDraftOp(draft, "discarded"));
    if ((input.complete ?? chosen.kind === "draft") && task.status !== "done")
      ops.push({ kind: "complete", id: task.id, done: true });
    const [only] = ops;
    return planner.apply(ops.length === 1 && only ? only : { kind: "batch", ops }, actor, {
      groupId: `accept:${randomUUID()}`,
      reason: `Accept ${this.#agentName(chosen.agentId)}'s ${chosen.kind} for "${task.title}".`,
    });
  }

  /** The user picks another bot for the task; it analyzes the task too, if it has not yet. */
  assign(input: PlannerAssignInput, actor: PlannerActor): PlannerApplyResult {
    const planner = this.#planner();
    const task = this.#task(input.taskId);
    if (!this.#agents().some((agent) => agent.id === input.agentId))
      throw plannerFail("invalid", "This bot does not exist.");
    const assignment: PlannerAssignment = {
      agentId: input.agentId,
      method: "manual",
      reason:
        actor.kind === "user"
          ? `You picked ${this.#agentName(input.agentId)}.`
          : `${actor.kind === "agent" ? this.#agentName(actor.agentId) : "Sync"} picked ${this.#agentName(input.agentId)}.`,
      ...(task.assignment?.candidates ? { candidates: task.assignment.candidates } : {}),
      at: this.#now(),
    };
    const result = planner.apply(
      {
        kind: "update",
        entity: "task",
        id: task.id,
        patch: {
          assignees: [input.agentId, ...task.assignees.filter((id) => id !== input.agentId)].slice(0, 20),
          assignment,
        },
      },
      actor,
      { groupId: `assign:${randomUUID()}` },
    );
    if (result.status === "applied") setTimeout(() => this.#autoAnalyze(task.id), 0);
    return result;
  }

  /** Tasks by id (missing ones left out), for the chat cards. */
  tasks(ids: readonly string[]): PlannerTask[] {
    const planner = this.#planner();
    return [...new Set(ids)].slice(0, 200).flatMap((id) => {
      const task = planner.task(id);
      return task ? [task] : [];
    });
  }

  /** Open drafts (queued, running, ready) across all tasks, newest first. */
  runs(limit = 100): PlannerDraftRun[] {
    const rows = this.#hooks
      .db()
      .prepare(
        `SELECT t.task_id AS task_id, t.title AS title, d.value AS draft
         FROM planner_tasks t, json_each(t.item_json, '$.drafts') d
         WHERE t.trashed_at IS NULL AND json_array_length(t.item_json, '$.drafts') > 0
           AND json_extract(d.value, '$.state') IN ('queued', 'running', 'ready')
         ORDER BY json_extract(d.value, '$.startedAt') DESC LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 200));
    return rows.flatMap((row) => {
      if (!isString(row.task_id) || !isString(row.title) || !isString(row.draft)) return [];
      const draft = parseDraft(row.draft);
      if (!draft) return [];
      return [
        {
          taskId: row.task_id,
          taskTitle: row.title,
          draftId: draft.id,
          kind: draft.kind,
          agentId: draft.agentId,
          ...(draft.agentTaskId ? { agentTaskId: draft.agentTaskId } : {}),
          ...(draft.threadId ? { threadId: draft.threadId } : {}),
          state: draft.state,
          startedAt: draft.startedAt,
          ...(draft.finishedAt ? { finishedAt: draft.finishedAt } : {}),
        },
      ];
    });
  }
}
