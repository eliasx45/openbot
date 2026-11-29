/**
 * Fork (docs/fork/FEATURES.md, "/goal"): an agent keeps working until a goal is done. Idea and
 * prompt wording adapted from OpenMausBot's goal mode (Apache-2.0, `server/group-goal-run.ts`).
 *
 * The user sends `/goal <goal>` in an agent's own chat or in one of its side threads. A goal belongs to
 * that one thread (agent + side thread's task id, null for the own chat): its prompts, footers,
 * continuation turns, turn count, `goal_status` and waits never reach another thread of the agent
 * (fixed 2026-11-29: a side thread's goal was keyed by agent only, so the own chat got its footer and
 * ran it a second time). Each turn ends with the agent calling
 * `openbot.goal_status`: `continue` (with its next step), `waiting` (teammates work for it),
 * `completed`, `needs-input` or `blocked`. On `continue`, the turn goes on the way a plan does
 * (`PlanContinuation.continueGoal`): the same deliveries, the same provider session, so the agent
 * keeps everything it knew, with the goal prompt as the note of the next turn. A turn that ends
 * without a status gets one reminder turn, then the goal stops as blocked.
 *
 * Stops: the user's Stop button, `/goal stop`, `completed` / `needs-input` / `blocked` (for good, from
 * the moment the tool records it: a message steered into the same turn gets no footer, and only a
 * `/goal` command starts it again), the turn limit (`/goal continue` gives it the same number of
 * turns again). A goal that waits for teammates, or lost its chain (a failed turn, a queued message),
 * continues at the agent's next turn in the same thread: every prompt there carries a goal footer that
 * asks for `goal_status`.
 *
 * Goals are kept in a small JSON file beside the database, one per thread. Rows saved before the
 * thread scope (no `taskId`) are moved to the thread of the `/goal` message that started them.
 */

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { z } from "zod";
import { type OpenBotToolResponse, openBotToolFailure, openBotToolResult } from "./agent/routine-tools";
import type { DynamicToolCallParams } from "./protocol";

export const GOAL_STATUS_TOOL = "goal_status";
const DEFAULT_GOAL_TURNS = 25;
const MAX_GOAL_TURNS = 200;
const FILE = "fork-goals.json";
/** How long a command line waits for its turn to start before it is appended on its own. */
const START_LINE_WAIT_MS = 60_000;
/**
 * The chat shows only the text after a turn's last tool call as the answer; Claude and ACP fold the
 * text before a call into the steps. So the update goes after `goal_status`, never before it.
 */
const UPDATE_AFTER_CALL =
  "the chat shows only the text after your last tool call, and folds earlier text into the steps";

export const goalStatusToolSchema = z.strictObject({
  status: z
    .enum(["continue", "waiting", "completed", "needs-input", "blocked"])
    .describe(
      "continue: OpenBot starts your next goal turn now. waiting: teammates work for you; their answers start your next turn. completed / needs-input / blocked end the goal turns.",
    ),
  next: z.string().trim().max(2000).optional().describe("For continue: the concrete next step you will do."),
  detail: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .describe("For the other statuses: the result, the question for the user, what you wait for, or the blocker."),
  // Fork (docs/fork/FEATURES.md, "A goal is done only when its result is shown").
  proof: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe(
      "For completed: the paths of what shows the checked result (the render or clip, screenshots, files), or 'none: <why>' when nothing can be shown.",
    ),
});

type GoalReport = z.infer<typeof goalStatusToolSchema>;

export type GoalState =
  | "working"
  | "waiting"
  | "paused"
  | "completed"
  | "needs-input"
  | "blocked"
  | "limit"
  | "stopped";

export interface Goal {
  agentId: string;
  /** The side thread's task id; null for the agent's own chat. */
  taskId: string | null;
  text: string;
  state: GoalState;
  /** Goal turns started so far, the first one included. */
  turn: number;
  maxTurns: number;
  /** The `/goal` message that started it, so a retried prompt does not start it twice. */
  startedBy: string;
  startedAt: string;
  /** Consecutive turns that ended without `goal_status`. */
  misses: number;
  next: string | null;
  detail: string | null;
  /** For needs-input: the user wrote in the thread since, so the question needs no phone push. */
  answered?: boolean;
}

export interface ForkGoalsHooks {
  /** A status line in the goal's thread (own chat or side thread), outside any turn. */
  line(agentId: string, taskId: string | null, text: string): void;
  notify(title: string, body: string): void;
  agentName(agentId: string): string;
  /** The side thread (task id) of a delivery, or null for the own chat. */
  deliveryTask(deliveryId: string): string | null;
  /** For a goal saved before the thread scope: the side thread of the `/goal` delivery that started it. */
  legacyTask?(agentId: string, deliveryId: string): string | null;
}

/** The key of a thread: the own chat is the agent id, a side thread adds its task id. */
function scopeKey(agentId: string, taskId: string | null): string {
  return taskId === null ? agentId : `${agentId}\u0000${taskId}`;
}

/** States in which the thread's prompts carry the goal footer. */
const ACTIVE_STATES: ReadonlySet<GoalState> = new Set(["working", "waiting", "paused"]);

/** What a turn that just ended does next: continue with this note, or end. */
export interface GoalContinuation {
  note: string;
  line: string;
  current: number;
  limit: number;
}

export class ForkGoals {
  readonly #file: string | null;
  readonly #hooks: ForkGoalsHooks;
  /** One goal per thread, by `scopeKey`. */
  readonly #goals = new Map<string, Goal>();
  /** The status that the turn running now in a thread reported, by `scopeKey`. */
  readonly #reports = new Map<string, GoalReport>();
  /** While `turnEnded` runs: the thread whose ending turn takes the chat line, and that line. */
  #ending: { key: string; line: string | null } | null = null;
  /** Lines of `/goal` commands, per thread, for the turn that starts next. */
  readonly #starting = new Map<string, string[]>();
  /** Threads whose next turn runs a provider command (`/compact`): it neither reports nor misses. */
  readonly #skipped = new Set<string>();

  /** Whether the saved goals are read (`load`). */
  #loaded = false;

  constructor(options: { databasePath: string; hooks: ForkGoalsHooks }) {
    this.#hooks = options.hooks;
    this.#file = options.databasePath.startsWith("/") ? join(dirname(options.databasePath), FILE) : null;
  }

  /**
   * Reads the saved goals, once. The service calls it when the database and the mailbox are ready (a
   * row saved before goals were per thread needs them to find its thread); every method calls it too.
   * When that lookup fails (the database is not open yet), nothing is read and the next call tries again.
   */
  load(): void {
    if (this.#loaded) return;
    if (!this.#file) {
      this.#loaded = true;
      return;
    }
    let goals: unknown[] = [];
    try {
      const file = JSON.parse(readFileSync(this.#file, "utf8"));
      goals = isDynamicRecord(file) && Array.isArray(file.goals) ? file.goals : [];
    } catch {}
    const loaded = new Map<string, Goal>();
    let migrated = false;
    for (const saved of goals) {
      if (!isSavedGoal(saved)) continue;
      const savedTask = saved.taskId;
      let taskId: string | null;
      if (savedTask !== undefined) taskId = savedTask;
      else {
        // Saved before the thread scope: one row per agent. It belongs to the thread of the `/goal`
        // delivery that started it (2026-11-29: a side thread's goal ran in the own chat too).
        try {
          taskId = this.#hooks.legacyTask?.(saved.agentId, saved.startedBy) ?? null;
        } catch {
          return;
        }
        migrated = true;
      }
      const goal: Goal = { ...saved, taskId };
      const key = scopeKey(goal.agentId, goal.taskId);
      const kept = loaded.get(key);
      if (!kept || kept.startedAt <= goal.startedAt) loaded.set(key, goal);
    }
    this.#loaded = true;
    for (const [key, goal] of loaded) if (!this.#goals.has(key)) this.#goals.set(key, goal);
    if (migrated) this.#save();
  }

  /** The thread's goal, whatever its state. */
  get(agentId: string, taskId: string | null): Goal | null {
    this.load();
    return this.#goals.get(scopeKey(agentId, taskId)) ?? null;
  }

  /** The thread's goal while its prompts carry the goal footer. */
  active(agentId: string, taskId: string | null): Goal | null {
    const goal = this.get(agentId, taskId);
    return goal && ACTIVE_STATES.has(goal.state) ? goal : null;
  }

  /** The thread's goal ended with a question for the user, and the user has not written since. */
  waitsForUser(agentId: string, taskId: string | null): boolean {
    const goal = this.get(agentId, taskId);
    return goal?.state === "needs-input" && goal.answered !== true;
  }

  /** The side thread (task id) of a delivery, or null for the own chat. */
  deliveryTask(deliveryId: string): string | null {
    try {
      return this.#hooks.deliveryTask(deliveryId);
    } catch {
      return null;
    }
  }

  /**
   * The prompt for a `/goal …` message in one thread. `rest` is what follows `/goal`. Idempotent per
   * message: the same delivery prompt built again (a retry, a steer) gives the same text, and never
   * starts the goal again once it ended.
   */
  command(agentId: string, taskId: string | null, messageId: string, rest: string): string {
    this.load();
    const words = rest.trim();
    const current = this.get(agentId, taskId);
    if (/^(?:stop|cancel|off|end)$/iu.test(words)) {
      if (current && this.active(agentId, taskId)) {
        this.#finish(current, "stopped", "");
        return `The user stopped goal mode for the goal "${current.text}". Do not continue working on it. Acknowledge in one short line.`;
      }
      return "The user asked to stop goal mode, but no goal is running here. Say so in one short line.";
    }
    const resume =
      /^(?:continue|resume|go on)$/iu.test(words) || (words === "" && current && current.state !== "working");
    const resumeNote = "The user asked you to continue this goal. Pick up from where the conversation stands.";
    if (current?.startedBy === messageId) {
      return ACTIVE_STATES.has(current.state)
        ? goalPrompt(current, resume ? resumeNote : null)
        : `The goal "${current.text}" already ended (${current.state}). Do not work on it again; the user starts it again with /goal continue. Say so in one short line.`;
    }
    if (resume) {
      if (!current)
        return "The user asked to continue a goal, but there is none here yet. Tell them to start one with /goal <goal>.";
      current.startedBy = messageId;
      current.maxTurns = Math.min(MAX_GOAL_TURNS, current.turn + current.maxTurns);
      current.turn += 1;
      current.state = "working";
      current.misses = 0;
      delete current.answered;
      this.#reports.delete(scopeKey(agentId, taskId));
      this.#save();
      this.#line(
        current,
        sourceText("status.agent.goalResumed", {
          current: current.turn,
          limit: current.maxTurns,
          goal: current.text,
        }),
      );
      return goalPrompt(current, resumeNote);
    }
    if (words === "") {
      return current
        ? `Goal mode runs for "${current.text}" (turn ${current.turn} of ${current.maxTurns}). Call openbot.${GOAL_STATUS_TOOL}, then tell the user where it stands in a few lines (${UPDATE_AFTER_CALL}).`
        : "The user typed /goal without a goal. Explain in two lines: /goal <goal> makes you keep working turn after turn until the goal is done (or /goal --turns N <goal>), and /goal stop ends it.";
    }
    const turns = /^--turns\s+(\d{1,3})\s+/u.exec(words);
    const text = (turns ? words.slice(turns[0].length) : words).trim().slice(0, 4000);
    const goal: Goal = {
      agentId,
      taskId,
      text,
      state: "working",
      turn: 1,
      maxTurns: Math.max(2, Math.min(MAX_GOAL_TURNS, turns ? Number(turns[1]) : DEFAULT_GOAL_TURNS)),
      startedBy: messageId,
      startedAt: new Date().toISOString(),
      misses: 0,
      next: null,
      detail: null,
    };
    if (current && this.active(agentId, taskId))
      this.#line(goal, sourceText("status.agent.goalReplaced", { goal: current.text }));
    this.#goals.set(scopeKey(agentId, taskId), goal);
    this.#reports.delete(scopeKey(agentId, taskId));
    this.#save();
    return goalPrompt(goal, null);
  }

  /** The thread's next turn runs a provider command, not goal work. */
  skipTurn(agentId: string, taskId: string | null): void {
    if (this.active(agentId, taskId)) this.#skipped.add(scopeKey(agentId, taskId));
  }

  /** The user wrote in the thread: a question the goal ended with is answered. */
  userWrote(agentId: string, taskId: string | null): void {
    this.load();
    const goal = this.get(agentId, taskId);
    if (goal?.state !== "needs-input" || goal.answered) return;
    goal.answered = true;
    this.#save();
  }

  /**
   * The footer for any other prompt in the goal's thread while the goal runs: a teammate's answer,
   * the user's reply, a message queued during the goal. Prompts of other threads get none.
   */
  footer(agentId: string, taskId: string | null, fromUser: boolean): string | null {
    const goal = this.active(agentId, taskId);
    if (!goal) return null;
    if (goal.state !== "working") {
      goal.state = "working";
      goal.misses = 0;
      this.#save();
    }
    return [
      `[Goal mode is on — goal: "${goal.text}" (turn ${goal.turn} of ${goal.maxTurns}).`,
      fromUser
        ? "Handle this message from the user first; it can change the goal or answer your question."
        : "Use this message for the goal.",
      `Then call openbot.${GOAL_STATUS_TOOL}: continue (with next), waiting, completed, needs-input or blocked. Write your reply to the user after that call, as your last text: ${UPDATE_AFTER_CALL}.]`,
    ].join(" ");
  }

  /**
   * `goal_status` from a turn in one thread. `taskId` is the caller's side thread (null: own chat);
   * `inExecutionThread` is a thread that holds no goal (a channel).
   */
  handleTool(
    params: DynamicToolCallParams,
    caller: { agentId: string; taskId: string | null; inExecutionThread: boolean },
  ): OpenBotToolResponse | null {
    if (params.tool !== GOAL_STATUS_TOOL) return null;
    this.load();
    const parsed = goalStatusToolSchema.safeParse(params.arguments);
    if (!parsed.success) return openBotToolFailure(z.prettifyError(parsed.error));
    const report = parsed.data;
    if (caller.inExecutionThread)
      return openBotToolFailure("Goal mode runs only in your own chat and your side threads.");
    const goal = this.active(caller.agentId, caller.taskId);
    if (!goal) {
      const ended = this.get(caller.agentId, caller.taskId);
      return openBotToolFailure(
        ended && this.#reports.has(scopeKey(caller.agentId, caller.taskId))
          ? `The goal of this thread already ended with this turn (${ended.state}). Write your update for the user.`
          : "No goal runs in this thread. The user starts one with /goal <goal>.",
      );
    }
    if (report.status === "continue" && !report.next) return openBotToolFailure("continue needs next: your next step.");
    if (report.status !== "continue" && !report.detail) return openBotToolFailure(`${report.status} needs detail.`);
    if (report.status === "completed" && !report.proof)
      return openBotToolFailure(
        "completed needs proof: check the result yourself, show it in your update, and give the paths (or 'none: <why>').",
      );
    this.#reports.set(scopeKey(caller.agentId, caller.taskId), report);
    const ending = endState(report.status);
    if (ending) {
      // Ended for good now, not at the turn's end: a message steered into this turn, a retried
      // delivery or a restart before the turn ends must not see the goal running (2026-11-29).
      goal.state = ending;
      goal.detail = report.detail ?? null;
      goal.misses = 0;
      this.#save();
    }
    const left = goal.maxTurns - goal.turn;
    const reply = `Now write your update for the user, with everything they need to read: ${UPDATE_AFTER_CALL}.`;
    return openBotToolResult({
      recorded: report.status,
      note:
        report.status === "continue"
          ? left > 0
            ? `OpenBot starts goal turn ${goal.turn + 1} of ${goal.maxTurns} when this turn ends. ${reply} Then end your turn.`
            : `This was the last goal turn: the goal stops at the turn limit. ${reply} Tell them what is left.`
          : report.status === "waiting"
            ? `The goal waits. Your next turn starts when a teammate answers or the user writes. ${reply}`
            : `The goal turns end with this turn. ${reply} Give the result, your question or the blocker in full.`,
    });
  }

  /**
   * A turn of the thread ended. Returns the continuation to run now, or null. `mayContinue` is false
   * when the turn cannot go on by itself (it failed, was stopped, the agent asked the user something
   * in the UI, or another message waits in the thread's lane).
   */
  turnEnded(
    agentId: string,
    taskId: string | null,
    input: { outcome: string; stopped: boolean; mayContinue: boolean },
  ): GoalContinuation | null {
    this.load();
    const key = scopeKey(agentId, taskId);
    this.#ending = { key, line: null };
    try {
      return this.#turnEnded(key, this.get(agentId, taskId), input);
    } finally {
      if (this.#ending?.line === null) this.#ending = null;
    }
  }

  /**
   * The line that the thread's turn which just ended adds after its answer (the goal ended or
   * paused), or null. The turn writes it with its own snapshot, so the chat shows it at once.
   */
  takeLine(agentId: string, taskId: string | null): string | null {
    const ending = this.#ending;
    if (ending?.key !== scopeKey(agentId, taskId)) return null;
    this.#ending = null;
    return ending.line;
  }

  #turnEnded(
    key: string,
    goal: Goal | null,
    input: { outcome: string; stopped: boolean; mayContinue: boolean },
  ): GoalContinuation | null {
    const report = this.#reports.get(key);
    this.#reports.delete(key);
    if (this.#skipped.delete(key)) return null;
    if (!goal) return null;
    // Ended by its own report in this turn: whatever the turn's outcome, it stays ended.
    const ending = report ? endState(report.status) : null;
    if (ending) {
      if (goal.state === ending) this.#announce(goal, report?.detail ?? "");
      return null;
    }
    if (goal.state !== "working") return null;
    if (input.stopped) {
      this.#finish(goal, "stopped", "");
      return null;
    }
    // Interrupted by OpenBot, not the user (a requeue after a usage limit): the delivery runs again.
    if (input.outcome === "interrupted") return null;
    if (input.outcome === "failed") {
      goal.state = "paused";
      this.#save();
      this.#line(goal, sourceText("status.agent.goalFailedTurn"));
      return null;
    }
    if (report?.status === "waiting") {
      goal.state = "waiting";
      goal.detail = report.detail ?? null;
      goal.misses = 0;
      this.#save();
      this.#line(goal, sourceText("status.agent.goalWaits", { detail: report.detail ?? "" }));
      return null;
    }
    let note: string;
    if (report) {
      goal.misses = 0;
      goal.next = report.next ?? null;
      note = `Your next step: ${report.next}`;
    } else {
      goal.misses += 1;
      if (goal.misses > 1) {
        this.#finish(goal, "blocked", `Two turns ended without openbot.${GOAL_STATUS_TOOL}.`);
        return null;
      }
      note = `Your last turn ended without openbot.${GOAL_STATUS_TOOL}. Decide now: continue the work, or report completed, needs-input or blocked.`;
    }
    if (goal.turn >= goal.maxTurns) {
      this.#finish(goal, "limit", "");
      return null;
    }
    if (!input.mayContinue) {
      goal.state = "paused";
      this.#save();
      return null;
    }
    goal.turn += 1;
    this.#save();
    return {
      note: goalPrompt(goal, note),
      line: goal.next
        ? sourceText("status.agent.goalTurn", {
            current: goal.turn,
            limit: goal.maxTurns,
            next: goal.next.slice(0, 160),
          })
        : sourceText("status.agent.goalTurnNoStep", { current: goal.turn, limit: goal.maxTurns }),
      current: goal.turn,
      limit: goal.maxTurns,
    };
  }

  #finish(goal: Goal, state: GoalState, detail: string): void {
    goal.state = state;
    goal.detail = detail;
    this.#save();
    this.#announce(goal, detail);
  }

  /** The chat line and the notification of a goal that just ended. */
  #announce(goal: Goal, detail: string): void {
    const state = goal.state;
    if (state === "needs-input") {
      this.#line(goal, sourceText("status.agent.goalNeedsYou", { detail }));
      this.#hooks.notify(`${this.#hooks.agentName(goal.agentId)}: goal needs you`, detail);
      return;
    }
    const line =
      state === "completed"
        ? sourceText("status.agent.goalCompleted", { detail })
        : state === "stopped"
          ? sourceText("status.agent.goalStopped")
          : state === "limit"
            ? sourceText("status.agent.goalLimit", { limit: goal.maxTurns })
            : sourceText("status.agent.goalBlocked", { detail });
    this.#line(goal, line);
    if (state !== "stopped") this.#hooks.notify(this.#hooks.agentName(goal.agentId), line);
  }

  /**
   * The lines that a `/goal` command made (resumed, replaced, stopped) for the turn that the command
   * starts now in the thread. That turn writes them with its own snapshot, so the chat shows them at once.
   */
  takeStartLines(agentId: string, taskId: string | null): string[] {
    const key = scopeKey(agentId, taskId);
    const lines = this.#starting.get(key) ?? [];
    this.#starting.delete(key);
    return lines;
  }

  /** A chat line in the goal's thread: with the ending turn when one ends now, else on its own. */
  #line(goal: Goal, text: string): void {
    const key = scopeKey(goal.agentId, goal.taskId);
    if (this.#ending?.key === key) {
      this.#ending.line = text;
      return;
    }
    // A command line waits for the turn the command starts; with no turn, it is appended later.
    this.#starting.set(key, [...(this.#starting.get(key) ?? []), text]);
    setTimeout(() => {
      const waiting = this.#starting.get(key);
      if (!waiting?.includes(text)) return;
      this.#starting.set(
        key,
        waiting.filter((line) => line !== text),
      );
      this.#hooks.line(goal.agentId, goal.taskId, text);
    }, START_LINE_WAIT_MS).unref?.();
  }

  #save(): void {
    if (!this.#file) return;
    try {
      const temporary = `${this.#file}.tmp`;
      writeFileSync(temporary, JSON.stringify({ version: 2, goals: [...this.#goals.values()] }, null, 2));
      renameSync(temporary, this.#file);
    } catch {}
  }
}

/** The state that a `goal_status` ends the goal in, or null when the goal goes on. */
function endState(status: GoalReport["status"]): GoalState | null {
  return status === "completed" || status === "blocked" || status === "needs-input" ? status : null;
}

/** The prompt of one goal turn. */
function goalPrompt(goal: Goal, note: string | null): string {
  const left = goal.maxTurns - goal.turn;
  return [
    "[Goal mode] The user gave you a goal. Keep working on it turn after turn: OpenBot starts your next turn by itself after each one, until you report the goal completed, needing the user, or blocked.",
    `Goal: ${goal.text}`,
    `This is goal turn ${goal.turn} of ${goal.maxTurns}; ${left} turn(s) remain after this one.`,
    note ? `Note from OpenBot: ${note}` : null,
    "Use the conversation as the progress ledger. Do the next concrete piece of work now with your tools — real work, not a plan of it. You may hand parts to teammates with openbot.send_message; their answers come back to this chat.",
    "Do not continue merely to generate discussion. Do not claim completion unless the requested deliverable or answer exists and you checked it.",
    // Fork (docs/fork/FEATURES.md, "A goal is done only when its result is shown").
    "Done means shown. Before you report completed, look at the result as the user will: for a video or an animation, render it, check the frames and the timing, fix what you find, and check again (at most 3 rounds). In your update, show it: a clip up to 2 minutes goes in whole; a longer one as a highlights reel of what changed (3–5 s per part, with its audio, each labelled with its timecode) plus the path of the full render.",
    // Fork (docs/fork/FEATURES.md, "Goals build every option, then ask with a question card").
    "A choice for the user (a design, a setting, an approach) does not stop the goal. Build each reasonable option (at most 3) side by side, each separate and named: code on its own branch with its commits, an edit as its own copy (a duplicated comp, a new file or version). Do not change the original or what the user runs now. Then go on with the rest of the goal.",
    "When the options are built and checked, ask once with ask_user (or ask_ui with a choice block), never only in your message: what each option is, where it is, how to try it, and which one you recommend. When the user answers, apply the choice and go on; when the question is skipped or expires, report needs-input with the same summary. Ask before you build only when building would change or delete the user's real data, publish or send something, spend money, or cannot be undone.",
    `When the work of this turn is done, call openbot.${GOAL_STATUS_TOOL} once: status "continue" with "next" (your concrete next step); "waiting" with "detail" while teammates work for you; or "completed", "needs-input" or "blocked" with "detail" (the result, your question, or the blocker); "completed" also needs "proof". After that call, end the turn with a brief update for the user (${UPDATE_AFTER_CALL}). Do not write the update before the call.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** A saved goal row; one saved before goals were per thread has no `taskId`. */
type SavedGoal = Omit<Goal, "taskId"> & { taskId?: string | null | undefined };

function isSavedGoal(value: unknown): value is SavedGoal {
  return (
    isDynamicRecord(value) &&
    typeof value.agentId === "string" &&
    typeof value.text === "string" &&
    typeof value.state === "string" &&
    typeof value.turn === "number" &&
    typeof value.maxTurns === "number" &&
    typeof value.startedBy === "string" &&
    (value.taskId === undefined || value.taskId === null || typeof value.taskId === "string")
  );
}
