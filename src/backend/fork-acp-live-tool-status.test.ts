// Fork (docs/fork/FEATURES.md, "Live tool status"): an Antigravity turn's status line names the work that runs,
// also after a teammate's message is steered into the turn. Replays the pattern of a real Tony turn
// (Antigravity transcript of 30 Nov, 10:47-11:03): a background `run_command` (task-91, a render bench) stays
// open for minutes while the model reads files and polls it with `manage_task`; a teammate message is steered
// in mid-turn. The chat showed "Reviewing the latest tool result…" from the first poll on, though the bench ran.
// Drives the real `AcpAgentClient` with Antigravity's flavor over a fake `agy acp`, and turns its item events
// into status lines the way `TurnLifecycle.#applyItem` does.
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { afterEach, describe, expect, it } from "vitest";
import { installFakeAgent, readJsonl, startThread, stopClients } from "../../scripts/provider-fakes/host";
import { AcpAgentClient } from "./acp-client";
import { ANTIGRAVITY_ACP_FLAVOR } from "./acp-flavor-antigravity";
import { OpenTools } from "./agent/open-tool-progress";
import { toolProgressText, toThreadItem } from "./agent/thread-items";
import type { AgentClient } from "./agent-client";
import { runCauseEffect } from "./effect-boundary";
import { type AppServerNotification, getRecord, getString } from "./protocol";

const roots: string[] = [];
const clients: AgentClient[] = [];

afterEach(async () => {
  await stopClients(clients.splice(0));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function waitFor(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((settle) => setTimeout(settle, 10));
  }
}

interface Status {
  turnId: string;
  detail: string;
  running: boolean;
}

/** The status lines `TurnLifecycle` would emit, and the one the chat shows (the last). */
class StatusLine {
  readonly lines: Status[] = [];
  readonly #open = new OpenTools();

  take(notification: AppServerNotification): void {
    if (notification.method !== "item/started" && notification.method !== "item/completed") return;
    const turnId = getString(notification.params, "turnId") ?? "";
    const raw = getRecord(notification.params, "item");
    const item = raw ? toThreadItem(raw) : null;
    if (!item) return;
    const completed = notification.method === "item/completed";
    const text = toolProgressText(item, completed);
    for (const step of this.#open.progress(item, completed, text, null))
      this.lines.push({ turnId, detail: step.detail, running: this.#open.size > 0 });
  }

  get shown(): string | undefined {
    return this.lines.at(-1)?.detail;
  }
}

async function openAntigravity() {
  const root = await mkdtemp(join(tmpdir(), "openbot-acp-live-status-"));
  roots.push(root);
  const control = join(root, "control.jsonl");
  const log = join(root, "agent.jsonl");
  const executable = join(root, "bin", "antigravity");
  await mkdir(join(root, "bin"), { recursive: true });
  await appendFile(control, "");
  await installFakeAgent(executable, "steer-read", { FAKE_CONTROL: control, FAKE_LOG: log, FAKE_MODE: "prompt" });
  const client = new AcpAgentClient({ executable, version: "1.5.20", source: "managed" }, 10_000, {
    provider: "antigravity",
    flavor: ANTIGRAVITY_ACP_FLAVOR,
    argv: ["acp"],
    env: {},
    signInMessage: "Sign in to the fake agent.",
  });
  clients.push(client);
  const status = new StatusLine();
  const marks = new Set<number>();
  client.on("notification", (notification: AppServerNotification) => {
    status.take(notification);
    if (notification.method === "thread/tokenUsage/updated") {
      const used = getRecord(getRecord(notification.params, "tokenUsage"), "last")?.totalTokens;
      if (typeof used === "number") marks.add(used);
    }
  });
  client.start();
  const thread = await startThread(client, { cwd: root });
  let mark = 1_000;
  const command = async (body: { update?: SessionUpdate; end?: true }) => {
    mark += 1;
    const expected = mark;
    await appendFile(control, `${JSON.stringify({ ...body, mark: expected })}\n`);
    return expected;
  };
  const prompts = async () =>
    (await readJsonl<{ event: string }>(log)).filter((entry) => entry.event === "prompt").length;
  return {
    status,
    send: async (update: SessionUpdate) => {
      const expected = await command({ update });
      await waitFor(() => marks.has(expected), `the client to take ${update.sessionUpdate}`);
    },
    start: async (text: string) => {
      const before = await prompts();
      let finish: (value: string | null) => void = () => undefined;
      const ended = new Promise<string | null>((settle) => {
        finish = settle;
      });
      client.on("notification", (notification: AppServerNotification) => {
        if (notification.method === "turn/completed" && getString(notification.params, "threadId") === thread)
          finish(getString(getRecord(notification.params, "turn"), "status"));
      });
      const response = await runCauseEffect(
        client.request(
          "turn/start",
          { threadId: thread, input: [{ type: "text", text, text_elements: [] }] },
          (value) => value,
        ),
      );
      await waitFor(async () => (await prompts()) > before, "the prompt");
      return { id: getString(getRecord(response, "turn"), "id") ?? "", ended };
    },
    steer: (turnId: string, deliveryId: string, text: string) =>
      runCauseEffect(
        client.request(
          "turn/steer",
          {
            threadId: thread,
            expectedTurnId: turnId,
            clientUserMessageId: deliveryId,
            input: [{ type: "text", text, text_elements: [] }],
          },
          (value) => getString(value, "turnId"),
        ),
      ),
    end: () => command({ end: true }),
  };
}

const thought = (text: string): SessionUpdate => ({
  sessionUpdate: "agent_thought_chunk",
  content: { type: "text", text },
});
const answer = (text: string): SessionUpdate => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
});
const echo = (text: string): SessionUpdate => ({
  sessionUpdate: "user_message_chunk",
  content: { type: "text", text },
});
/** An Antigravity tool call as the ACP server announces it: the tool's name as title, its PascalCase input. */
const call = (
  toolCallId: string,
  title: string,
  kind: "execute" | "read" | "other" | "search",
  rawInput: DynamicRecord,
): SessionUpdate => ({ sessionUpdate: "tool_call", toolCallId, title, kind, status: "in_progress", rawInput });
const done = (toolCallId: string): SessionUpdate => ({
  sessionUpdate: "tool_call_update",
  toolCallId,
  status: "completed",
});

const BENCH = 'cd /lab/tony-bench/motion-kit-wt\ntools/mk_py tools/shelf_global_clash.py\necho "clash_rc=$?"';
const RUNNING_BENCH = sourceText("status.agent.commandRunning", { program: "mk_py" });
const REVIEWING = sourceText("status.agent.toolResultReviewing");

describe("live tool status of an Antigravity turn (fork, live tool status)", () => {
  it("shows the background command that still runs, not 'Reviewing the latest tool result…', also after a steer", async () => {
    const agent = await openAntigravity();
    const turn = await agent.start("Phase 2: build and benchmark the Cloner upgrades.");
    await agent.send(thought("Reviewing requirements for Phase 2."));

    // Step 91 (10:57:43): the render bench goes to the background; Antigravity keeps its call open.
    await agent.send(call("call_91", "run_command", "execute", { CommandLine: BENCH, WaitMsBeforeAsync: 500 }));
    expect(agent.status.shown).toBe(RUNNING_BENCH);
    expect(RUNNING_BENCH).toContain("mk_py");

    // 10:52:38-style steer: a teammate message joins the running turn by a second prompt.
    expect(await agent.steer(turn.id, "delivery-vegapunk", "Quick steer from Elias for your Phase 2.")).toBe(turn.id);
    await agent.send(echo("Quick steer from Elias for your Phase 2."));
    await agent.send(thought("Design must stay model-agnostic."));
    expect(agent.status.shown).toBe(RUNNING_BENCH);

    // Step 102: reads while the bench runs; the read names its file, then the bench shows again.
    await agent.send(
      call("call_102a", "read_file", "read", { Path: '"/lab/runs/R18_w3/measure.json"', EndLine: "90" }),
    );
    expect(agent.status.shown).toBe(sourceText("status.agent.fileReading", { name: "measure.json" }));
    await agent.send(done("call_102a"));
    expect(agent.status.shown).toBe(RUNNING_BENCH);

    // Steps 106, 114, 120, 125, 132: `manage_task status task-91` polls answer "Status: RUNNING".
    for (const poll of ["call_106", "call_114", "call_120"]) {
      await agent.send(call(poll, "manage_task", "other", { Action: "status", TaskId: "71fa1438/task-91" }));
      expect(agent.status.shown).toBe(sourceText("status.agent.toolStepWorking"));
      await agent.send(done(poll));
      // Before the fix the poll's own end showed here, for minutes: "Reviewing the latest tool result…".
      expect(toolProgressText({ type: "toolCall", id: poll, name: "manage_task", toolKind: "other" }, true)).toBe(
        REVIEWING,
      );
      expect(agent.status.shown).toBe(RUNNING_BENCH);
      await agent.send(thought("Benchmark still running; checking the next file."));
      expect(agent.status.shown).toBe(RUNNING_BENCH);
    }

    // The bench ends: nothing runs any more, so the model really reviews its result.
    await agent.send(done("call_91"));
    expect(agent.status.shown).toBe(REVIEWING);
    expect(agent.status.lines.at(-1)?.running).toBe(false);

    // Every status line belongs to the one turn: the steer neither ended it nor started another.
    expect(new Set(agent.status.lines.map((line) => line.turnId))).toEqual(new Set([turn.id]));
    expect(agent.status.lines.filter((line) => line.detail === RUNNING_BENCH).every((line) => line.running)).toBe(true);

    await agent.send(answer("Phase 2 done."));
    await agent.end();
    expect(await turn.ended).toBe("completed");
  });
});
