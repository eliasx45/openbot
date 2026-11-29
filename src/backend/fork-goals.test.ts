// Fork (docs/fork/FEATURES.md, "/goal"): a goal belongs to one thread. 29 Nov 2026: Elias started
// `/goal` in a side thread of Vegapunk; the goal was kept per agent, so the own chat's prompts got the
// "[Goal mode is on … (turn 1 of 25)]" footer and ran the same goal a second time (two sets of five
// subagents). The own chat then reported `goal_status(completed)`, but the goal ended only when that
// (long, steered) turn would end, so the next message steered into it carried "turn 1 of 25" again.
// These tests run the real ForkGoals and fork prompt builder on a real goals file.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QueueDelivery } from "@openbot/contracts/ipc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forkTeammatePrompt, forkUserPrompt } from "./fork-commands";
import { ForkGoals, type ForkGoalsHooks } from "./fork-goals";
import { forkHub } from "./fork-hub";

const AGENT = "agent-vegapunk";
const SIDE = "task-side-thread";
const OTHER_SIDE = "task-other-side-thread";
const FOOTER = "[Goal mode is on";
const ok = { outcome: "completed", stopped: false, mayContinue: true };

/** What an agent passes to `goal_status`. */
interface GoalArgs {
  status: string;
  next?: string;
  detail?: string;
  proof?: string;
}

let folder: string;
let databasePath: string;
let lines: Array<{ agentId: string; taskId: string | null; text: string }>;
let notices: string[];
/** The thread (task id) of each delivery, as the mailbox knows it. */
let deliveryTasks: Map<string, string | null>;

function hooks(extra: Partial<ForkGoalsHooks> = {}): ForkGoalsHooks {
  return {
    line: (agentId, taskId, text) => lines.push({ agentId, taskId, text }),
    notify: (title, body) => notices.push(`${title}: ${body}`),
    agentName: () => "Vegapunk",
    deliveryTask: (deliveryId) => deliveryTasks.get(deliveryId) ?? null,
    ...extra,
  };
}

function goals(extra: Partial<ForkGoalsHooks> = {}): ForkGoals {
  return new ForkGoals({ databasePath, hooks: hooks(extra) });
}

function status(taskId: string | null, args: GoalArgs, agentId = AGENT, inExecutionThread = false) {
  return {
    params: {
      threadId: "provider-thread",
      turnId: "turn",
      callId: "call",
      namespace: "openbot",
      tool: "goal_status",
      arguments: args,
    },
    caller: { agentId, taskId, inExecutionThread },
  };
}

function report(instance: ForkGoals, taskId: string | null, args: GoalArgs) {
  const { params, caller } = status(taskId, args);
  return instance.handleTool(params, caller);
}

function delivery(id: string, taskId: string | null, text: string): QueueDelivery {
  deliveryTasks.set(id, taskId);
  return {
    id,
    messageId: `message-${id}`,
    recipientAgentId: AGENT,
    sender: { kind: "user" },
    text,
    attachments: [],
    replyToMessageId: null,
    status: "starting",
    position: null,
    turnId: null,
    error: null,
    createdAt: new Date().toISOString(),
  };
}

/** The provider prompt of a user's message, as `deliveryPromptInput` builds it. */
function userPrompt(id: string, taskId: string | null, text: string): string {
  return forkUserPrompt(delivery(id, taskId, text), text, text);
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "openbot-fork-goals-"));
  databasePath = join(folder, "openbot.db");
  lines = [];
  notices = [];
  deliveryTasks = new Map();
});

afterEach(async () => {
  forkHub.goals = null;
  vi.useRealTimers();
  await rm(folder, { recursive: true, force: true });
});

describe("a goal belongs to one thread", () => {
  it("a side thread's goal does not reach the own chat", () => {
    const instance = goals();
    forkHub.goals = instance;
    const started = userPrompt("goal-side", SIDE, "/goal Analyze the repos with 5 subagents");
    expect(started).toContain("[Goal mode] The user gave you a goal.");
    expect(instance.active(AGENT, SIDE)?.text).toBe("Analyze the repos with 5 subagents");

    // The own chat: no goal, no footer, no goal_status, no turn count, no continuation.
    expect(instance.get(AGENT, null)).toBeNull();
    const main = userPrompt("main-1", null, "also look at the Joseph video");
    expect(main).not.toContain(FOOTER);
    expect(main).toBe("also look at the Joseph video");
    const teammate = forkTeammatePrompt({ id: "main-reply", recipientAgentId: AGENT }, "a teammate's answer");
    expect(teammate).toBe("a teammate's answer");
    const refused = report(instance, null, { status: "completed", detail: "done", proof: "none: test" });
    expect(refused?.success).toBe(false);
    expect(refused?.contentItems[0]?.text).toContain("No goal runs in this thread");
    expect(instance.turnEnded(AGENT, null, ok)).toBeNull();
    expect(instance.takeLine(AGENT, null)).toBeNull();
    instance.skipTurn(AGENT, null);

    // The side thread's goal is untouched by all of that.
    const side = instance.get(AGENT, SIDE);
    expect(side).toMatchObject({ state: "working", turn: 1, misses: 0 });
    // A user message in the side thread carries the footer.
    expect(userPrompt("side-2", SIDE, "also analyze this repo")).toContain(FOOTER);
  });

  it("the own chat's goal does not reach a side thread", () => {
    const instance = goals();
    forkHub.goals = instance;
    userPrompt("goal-main", null, "/goal Ship the landing page");
    expect(instance.active(AGENT, null)?.text).toBe("Ship the landing page");

    expect(instance.get(AGENT, SIDE)).toBeNull();
    expect(userPrompt("side-1", SIDE, "a side question")).toBe("a side question");
    deliveryTasks.set("side-reply", SIDE);
    expect(forkTeammatePrompt({ id: "side-reply", recipientAgentId: AGENT }, "answer")).toBe("answer");
    expect(report(instance, SIDE, { status: "continue", next: "x" })?.success).toBe(false);
    // The side thread's turn ending does not count a missed report against the own chat's goal.
    expect(instance.turnEnded(AGENT, SIDE, ok)).toBeNull();
    expect(instance.turnEnded(AGENT, SIDE, ok)).toBeNull();
    expect(instance.get(AGENT, null)).toMatchObject({ state: "working", turn: 1, misses: 0 });
    // `/goal stop` in the side thread stops nothing of the own chat.
    expect(userPrompt("side-stop", SIDE, "/goal stop")).toContain("no goal is running here");
    expect(instance.get(AGENT, null)?.state).toBe("working");
    // The own chat's messages carry the footer.
    expect(userPrompt("main-2", null, "how is it going?")).toContain(FOOTER);
  });

  it("two threads run separate goals at once, each with its own turns, reports and lines", () => {
    vi.useFakeTimers();
    const instance = goals();
    forkHub.goals = instance;
    userPrompt("goal-main", null, "/goal Main goal");
    userPrompt("goal-side", SIDE, "/goal --turns 3 Side goal");
    userPrompt("goal-other", OTHER_SIDE, "/goal Other side goal");

    // Both report in their turns; neither report is read by the other thread.
    expect(report(instance, SIDE, { status: "continue", next: "side step 2" })?.success).toBe(true);
    const main = instance.turnEnded(AGENT, null, ok);
    // The own chat reported nothing: one reminder turn, and the side thread's report stays its own.
    expect(main?.note).toContain("ended without openbot.goal_status");
    expect(main).toMatchObject({ current: 2, limit: 25 });
    const side = instance.turnEnded(AGENT, SIDE, ok);
    expect(side?.note).toContain("Your next step: side step 2");
    expect(side).toMatchObject({ current: 2, limit: 3 });
    expect(side?.note).toContain("Goal: Side goal");

    // The own chat completes; the side threads keep going.
    report(instance, null, { status: "completed", detail: "main done", proof: "none: test" });
    expect(instance.turnEnded(AGENT, null, ok)).toBeNull();
    expect(instance.takeLine(AGENT, null)).toContain("main done");
    expect(instance.active(AGENT, null)).toBeNull();
    expect(instance.active(AGENT, SIDE)).toMatchObject({ state: "working", turn: 2 });
    expect(instance.active(AGENT, OTHER_SIDE)).toMatchObject({ state: "working", turn: 1 });

    // The side thread reaches its limit; its end line goes to its own thread, not the own chat.
    report(instance, SIDE, { status: "continue", next: "side step 3" });
    expect(instance.turnEnded(AGENT, SIDE, ok)).toMatchObject({ current: 3 });
    report(instance, SIDE, { status: "continue", next: "side step 4" });
    expect(instance.turnEnded(AGENT, SIDE, ok)).toBeNull();
    expect(instance.get(AGENT, SIDE)?.state).toBe("limit");
    expect(instance.takeLine(AGENT, null)).toBeNull();
    expect(instance.takeLine(AGENT, SIDE)).toContain("3");
    expect(instance.active(AGENT, OTHER_SIDE)?.state).toBe("working");

    // A command line made outside a turn waits for that thread's next turn, then lands in that thread.
    userPrompt("stop-other", OTHER_SIDE, "/goal stop");
    expect(instance.takeStartLines(AGENT, null)).toEqual([]);
    vi.advanceTimersByTime(61_000);
    expect(lines).toEqual([expect.objectContaining({ agentId: AGENT, taskId: OTHER_SIDE })]);
  });

  it("other agents never share a goal", () => {
    const instance = goals();
    instance.command(AGENT, null, "m1", "Agent goal");
    expect(instance.footer("agent-other", null, true)).toBeNull();
    const { params, caller } = status(null, { status: "continue", next: "x" }, "agent-other");
    expect(instance.handleTool(params, caller)?.success).toBe(false);
  });

  it("a channel thread takes no goal_status", () => {
    const instance = goals();
    instance.command(AGENT, null, "m1", "Main goal");
    const { params, caller } = status(null, { status: "completed", detail: "x", proof: "none" }, AGENT, true);
    expect(instance.handleTool(params, caller)?.success).toBe(false);
    expect(instance.get(AGENT, null)?.state).toBe("working");
  });
});

describe("completed, blocked and needs-input end the goal for good", () => {
  it("completed ends it at once: a message steered into the same turn gets no footer", () => {
    const instance = goals();
    forkHub.goals = instance;
    userPrompt("goal-main", null, "/goal Main goal");
    expect(report(instance, null, { status: "completed", detail: "all 20 ideas", proof: "none: text" })?.success).toBe(
      true,
    );
    // The turn has not ended yet: Elias steers another message into it.
    expect(userPrompt("steer-1", null, "explain this selected text")).not.toContain(FOOTER);
    expect(instance.turnEnded(AGENT, null, ok)).toBeNull();
    expect(instance.takeLine(AGENT, null)).toContain("all 20 ideas");
    expect(notices).toHaveLength(1);
  });

  it("completed stays completed across the next user message, a restart and a resume", () => {
    const instance = goals();
    forkHub.goals = instance;
    userPrompt("goal-main", null, "/goal Main goal");
    report(instance, null, { status: "continue", next: "step 2" });
    expect(instance.turnEnded(AGENT, null, ok)).toMatchObject({ current: 2 });
    report(instance, null, { status: "completed", detail: "done", proof: "none: text" });
    instance.turnEnded(AGENT, null, ok);

    // The next user message.
    expect(userPrompt("next-1", null, "thanks, what next?")).not.toContain(FOOTER);
    expect(instance.get(AGENT, null)).toMatchObject({ state: "completed", turn: 2 });
    // A goal_status after the end is refused, and changes nothing.
    expect(report(instance, null, { status: "continue", next: "more" })?.success).toBe(false);
    expect(instance.turnEnded(AGENT, null, ok)).toBeNull();
    expect(instance.get(AGENT, null)).toMatchObject({ state: "completed", turn: 2 });

    // The `/goal` message runs again (a requeued delivery, a resume after a usage limit): no restart.
    const replay = userPrompt("goal-main", null, "/goal Main goal");
    expect(replay).toContain("already ended");
    expect(instance.get(AGENT, null)).toMatchObject({ state: "completed", turn: 2 });

    // A restart: a new instance reads the file.
    const restarted = goals();
    forkHub.goals = restarted;
    expect(restarted.get(AGENT, null)).toMatchObject({ state: "completed", turn: 2 });
    expect(userPrompt("after-restart", null, "hello again")).not.toContain(FOOTER);
    expect(restarted.turnEnded(AGENT, null, ok)).toBeNull();
    expect(restarted.get(AGENT, null)).toMatchObject({ state: "completed", turn: 2 });

    // Only an explicit `/goal continue` starts it again, and it counts on: never back to turn 1.
    expect(userPrompt("continue-1", null, "/goal continue")).toContain("This is goal turn 3 of");
    expect(restarted.active(AGENT, null)).toMatchObject({ state: "working", turn: 3 });
  });

  it("completed reported in a turn that then fails, is interrupted or stopped stays completed", () => {
    for (const end of [
      { outcome: "failed", stopped: false, mayContinue: false },
      { outcome: "interrupted", stopped: false, mayContinue: false },
      { outcome: "completed", stopped: true, mayContinue: false },
    ]) {
      const instance = goals();
      instance.command(AGENT, null, `goal-${end.outcome}-${end.stopped}`, "Main goal");
      report(instance, null, { status: "completed", detail: "done", proof: "none: text" });
      expect(instance.turnEnded(AGENT, null, end)).toBeNull();
      expect(instance.get(AGENT, null)?.state).toBe("completed");
      expect(instance.footer(AGENT, null, true)).toBeNull();
    }
  });

  it("blocked ends it for good", () => {
    const instance = goals();
    forkHub.goals = instance;
    userPrompt("goal-side", SIDE, "/goal Side goal");
    report(instance, SIDE, { status: "blocked", detail: "no access" });
    expect(instance.turnEnded(AGENT, SIDE, ok)).toBeNull();
    expect(instance.takeLine(AGENT, SIDE)).toContain("no access");
    expect(userPrompt("side-2", SIDE, "try again")).not.toContain(FOOTER);
    expect(instance.get(AGENT, SIDE)?.state).toBe("blocked");
  });

  it("needs-input ends it for good; the user's answer does not start it again", () => {
    const instance = goals();
    forkHub.goals = instance;
    userPrompt("goal-main", null, "/goal Main goal");
    report(instance, null, { status: "needs-input", detail: "Which of the 3 options?" });
    expect(instance.turnEnded(AGENT, null, ok)).toBeNull();
    expect(instance.takeLine(AGENT, null)).toContain("Which of the 3 options?");
    expect(notices[0]).toContain("goal needs you");
    expect(instance.waitsForUser(AGENT, null)).toBe(true);

    expect(userPrompt("answer", null, "option B")).not.toContain(FOOTER);
    expect(instance.get(AGENT, null)?.state).toBe("needs-input");
    // The question is answered: the phone push of feature 39 no longer goes out.
    expect(instance.waitsForUser(AGENT, null)).toBe(false);
    expect(goals().get(AGENT, null)).toMatchObject({ state: "needs-input", answered: true });
  });

  it("waiting resumes only in its own thread", () => {
    const instance = goals();
    forkHub.goals = instance;
    userPrompt("goal-side", SIDE, "/goal Side goal");
    report(instance, SIDE, { status: "waiting", detail: "teammates analyze" });
    expect(instance.turnEnded(AGENT, SIDE, ok)).toBeNull();
    expect(instance.get(AGENT, SIDE)?.state).toBe("waiting");
    // A teammate's answer in the own chat: no footer, the side goal still waits.
    expect(forkTeammatePrompt({ id: "main-reply", recipientAgentId: AGENT }, "result")).toBe("result");
    expect(instance.get(AGENT, SIDE)?.state).toBe("waiting");
    // The answer in the side thread resumes it there.
    deliveryTasks.set("side-reply", SIDE);
    expect(forkTeammatePrompt({ id: "side-reply", recipientAgentId: AGENT }, "result")).toContain(FOOTER);
    expect(instance.get(AGENT, SIDE)).toMatchObject({ state: "working", turn: 1 });
  });
});

describe("saved goals", () => {
  it("rows saved per agent move to the thread of the /goal message that started them", async () => {
    await writeFile(
      join(folder, "fork-goals.json"),
      JSON.stringify({
        goals: [
          {
            agentId: AGENT,
            text: "Side thread goal",
            state: "working",
            turn: 1,
            maxTurns: 25,
            startedBy: "side-goal-message",
            startedAt: "2026-11-29T11:46:02.621Z",
            misses: 0,
            next: null,
            detail: null,
          },
          {
            agentId: "agent-other",
            text: "Own chat goal",
            state: "waiting",
            turn: 4,
            maxTurns: 25,
            startedBy: "main-goal-message",
            startedAt: "2026-11-05T16:12:14.546Z",
            misses: 0,
            next: null,
            detail: "teammates",
          },
        ],
      }),
    );
    const legacyTask = vi.fn((_agentId: string, messageId: string) =>
      messageId === "side-goal-message" ? SIDE : null,
    );
    const instance = goals({ legacyTask });
    expect(legacyTask).not.toHaveBeenCalled();
    instance.load();
    expect(legacyTask).toHaveBeenCalledTimes(2);
    expect(instance.get(AGENT, null)).toBeNull();
    expect(instance.footer(AGENT, null, true)).toBeNull();
    expect(instance.get(AGENT, SIDE)).toMatchObject({ text: "Side thread goal", taskId: SIDE, turn: 1 });
    expect(instance.get("agent-other", null)).toMatchObject({ state: "waiting", taskId: null, turn: 4 });

    const saved = JSON.parse(await readFile(join(folder, "fork-goals.json"), "utf8"));
    expect(saved.version).toBe(2);
    expect(saved.goals.map((goal: { taskId: string | null }) => goal.taskId)).toEqual([SIDE, null]);
    // Read again: no second lookup, the same scope.
    const again = goals({ legacyTask });
    expect(again.get(AGENT, SIDE)?.text).toBe("Side thread goal");
    expect(legacyTask).toHaveBeenCalledTimes(2);
  });

  it("a lookup that cannot run yet (database not open) reads nothing, and the next call tries again", async () => {
    await writeFile(
      join(folder, "fork-goals.json"),
      JSON.stringify({
        goals: [
          {
            agentId: AGENT,
            text: "Old side goal",
            state: "working",
            turn: 1,
            maxTurns: 25,
            startedBy: "side-goal-message",
            startedAt: "2026-11-29T11:46:02.621Z",
            misses: 0,
            next: null,
            detail: null,
          },
        ],
      }),
    );
    let open = false;
    const instance = goals({
      legacyTask: () => {
        if (!open) throw new Error("OpenBot database is not initialized.");
        return SIDE;
      },
    });
    // Before the database opens: no goal anywhere, so certainly none in the own chat.
    expect(instance.footer(AGENT, null, true)).toBeNull();
    expect(instance.get(AGENT, SIDE)).toBeNull();
    open = true;
    instance.load();
    expect(instance.get(AGENT, null)).toBeNull();
    expect(instance.get(AGENT, SIDE)).toMatchObject({ text: "Old side goal", taskId: SIDE });
  });

  it("a row whose thread is not found stays in the own chat", async () => {
    await writeFile(
      join(folder, "fork-goals.json"),
      JSON.stringify({
        goals: [
          {
            agentId: AGENT,
            text: "Old goal",
            state: "completed",
            turn: 2,
            maxTurns: 25,
            startedBy: "m",
            startedAt: "2026-11-01T00:00:00.000Z",
            misses: 0,
            next: null,
            detail: "done",
          },
        ],
      }),
    );
    const instance = goals({ legacyTask: () => null });
    expect(instance.get(AGENT, null)).toMatchObject({ state: "completed", taskId: null });
  });

  it("each thread's goal is saved and read back on its own", () => {
    const instance = goals();
    instance.command(AGENT, null, "m-main", "Main goal");
    instance.command(AGENT, SIDE, "m-side", "Side goal");
    report(instance, SIDE, { status: "continue", next: "n" });
    instance.turnEnded(AGENT, SIDE, ok);
    const restarted = goals();
    expect(restarted.get(AGENT, null)).toMatchObject({ text: "Main goal", turn: 1 });
    expect(restarted.get(AGENT, SIDE)).toMatchObject({ text: "Side goal", turn: 2 });
  });
});
