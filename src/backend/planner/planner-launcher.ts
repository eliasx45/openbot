/**
 * Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher's backend side.
 * - **Ask:** the question goes to a bot the user picks, or by default the best fit (the `/task` auto-assign
 *   matcher, `pickPlannerAssignee`, over the question's words). It runs as that bot's own side thread (the
 *   normal agent send), and the turn's answer comes back to the launcher. The brief asks the bot to list the
 *   items it names in a ```openbot-planner block, which the launcher shows as live item rows.
 * - **Notes tab:** the 20 most recently changed notes, without task notes, as the Notes page lists them (read
 *   only; writes go through `PlannerStore.apply`).
 */
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PlannerNote } from "@openbot/contracts/planner";
import {
  LAUNCHER_ASK_MARKER,
  type LauncherAskAnswer,
  type LauncherAskInput,
  type LauncherAskStarted,
  type LauncherBotPick,
} from "@openbot/contracts/planner-launcher";
import { PLANNER_ITEMS_FENCE } from "@openbot/contracts/planner-today";
import { isString } from "@openbot/contracts/runtime-values";
import { pickPlannerAssignee } from "./planner-assign";
import { parsePlannerRow } from "./planner-ops";

export const LAUNCHER_QUESTION_LIMIT = 2_000;
const LAUNCHER_RECENT_NOTES = 20;
const ASKS_KEPT = 50;

interface PlannerLauncherAgent {
  id: string;
  name: string;
  title?: string | null;
  description?: string | null;
}

export interface PlannerLauncherHooks {
  db: () => DatabaseSync;
  agents: () => PlannerLauncherAgent[];
  /** Starts the bot's side thread with the brief as its first message (the normal agent send). */
  startRun: (input: { agentId: string; title: string; brief: string }) => Promise<{ agentTaskId: string }>;
  answered: (answer: LauncherAskAnswer) => void;
  today: () => string;
  now?: () => Date;
}

class PlannerLauncherError extends Error {}

/** The side thread's first message: the question and how to answer it for the launcher. */
function launcherAskBrief(question: string, today: string): string {
  return [
    `${LAUNCHER_ASK_MARKER} The user asked from the OpenBot launcher (today is ${today}):`,
    "",
    question,
    "",
    "Answer short and plainly. Read the planner with the openbot tools (find them with tool_search: plan_agenda, " +
      "plan_list_tasks, plan_list_events, plan_search). When your answer names planner tasks or events, list " +
      `them in a \`\`\`${PLANNER_ITEMS_FENCE} block ({"title":"…","items":[{"entity":"task","id":"…"}]}), so ` +
      "they show as live rows the user can tick. Change nothing unless the question asks for it.",
  ].join("\n");
}

export class PlannerLauncher {
  readonly #hooks: PlannerLauncherHooks;
  /** Open asks by their run (AgentTasks task id). */
  readonly #asks = new Map<string, string>();

  constructor(hooks: PlannerLauncherHooks) {
    this.#hooks = hooks;
  }

  /** The bot an Ask goes to: the user's pick, else the best fit for the question, else the first bot. */
  pick(question: string, agentId?: string): LauncherBotPick | null {
    const agents = this.#hooks.agents();
    if (agentId !== undefined) {
      const chosen = agents.find((agent) => agent.id === agentId);
      if (!chosen) return null;
      return { agentId: chosen.id, name: chosen.name, reason: "You picked this bot.", auto: false };
    }
    const fallback = agents[0];
    if (!fallback) return null;
    const assignment = pickPlannerAssignee({
      title: question.slice(0, 500),
      agents,
      chatAgentId: fallback.id,
      at: (this.#hooks.now?.() ?? new Date()).toISOString(),
    });
    const agent = agents.find((candidate) => candidate.id === assignment?.agentId) ?? fallback;
    return {
      agentId: agent.id,
      name: agent.name,
      reason: assignment?.method === "auto" ? assignment.reason : `No bot matches better, so ${agent.name} answers.`,
      auto: true,
    };
  }

  async ask(input: LauncherAskInput): Promise<LauncherAskStarted> {
    const question = input.question.trim();
    if (question === "") throw new PlannerLauncherError("Ask something first.");
    if (question.length > LAUNCHER_QUESTION_LIMIT) throw new PlannerLauncherError("The question is too long.");
    const pick = this.pick(question, input.agentId);
    if (!pick) throw new PlannerLauncherError(input.agentId ? "That bot is gone." : "There is no bot to ask.");
    const title = question.length > 60 ? `${question.slice(0, 59).trimEnd()}…` : question;
    const { agentTaskId } = await this.#hooks.startRun({
      agentId: pick.agentId,
      title: `Launcher: ${title}`,
      brief: launcherAskBrief(question, this.#hooks.today()),
    });
    const askId = `ask-${randomUUID()}`;
    this.#asks.set(agentTaskId, askId);
    while (this.#asks.size > ASKS_KEPT) {
      const oldest = this.#asks.keys().next().value;
      if (oldest === undefined) break;
      this.#asks.delete(oldest);
    }
    return { ...pick, askId, agentTaskId };
  }

  /** A side thread's turn ended. An Ask's first turn is its answer. Returns whether the run was an Ask. */
  turnEnded(agentTaskId: string, status: string, answer: () => string | null): boolean {
    const askId = this.#asks.get(agentTaskId);
    if (askId === undefined) return false;
    this.#asks.delete(agentTaskId);
    const text = status === "completed" ? (answer() ?? "").trim() : "";
    this.#hooks.answered(
      status === "completed" && text !== ""
        ? { askId, status: "completed", text }
        : { askId, status: "failed", text: status === "completed" ? "The bot ended without an answer." : "" },
    );
    return true;
  }

  /** The most recently changed notes, newest first (the Notes tab). */
  recentNotes(limit = LAUNCHER_RECENT_NOTES): PlannerNote[] {
    const rows = this.#hooks
      .db()
      .prepare(
        `SELECT item_json FROM planner_notes WHERE trashed_at IS NULL AND json_extract(item_json, '$.parentId') IS NULL
         ORDER BY updated_at DESC, note_id LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 100));
    const notes: PlannerNote[] = [];
    for (const row of rows) {
      if (!isString(row.item_json)) continue;
      const item = parsePlannerRow("note", row.item_json);
      if ("bodyMd" in item) notes.push(item);
    }
    return notes;
  }
}
