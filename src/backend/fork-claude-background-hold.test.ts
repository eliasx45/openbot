// @vitest-environment node
// Fork (#142): a background subagent of a Claude session holds the session, also when the CLI does
// not list it in `background_tasks_changed`. 28 Nov 2026 18:55: a refresh for the user's next message
// closed the process 97 s after the agent started a background `Agent`, and the subagent ended.
// The client runs against an in-process stand-in of the SDK query.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { ClaudeAgentClient as ClaudeAgentClientType } from "./claude-client";
import type { ClaudeCliInfo } from "./cli";
import { getRecord, getString } from "./protocol";

/** A message of the stream, in the CLI's shape. */
type Message = object;

/** The client takes its query factory as it takes the SDK's, which this stand-in replaces. */
function asQueryFactory<T>(factory: unknown): T {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the stand-in has only the members the client calls.
  return factory as T;
}

/** The stand-in query: "bg" starts a background subagent that the CLI does not report as background work. */
function standIn(queries: { closed: boolean }[]) {
  return (params: Parameters<typeof query>[0]) => {
    const sessionId = params.options?.resume ?? params.options?.sessionId ?? randomUUID();
    const record = { closed: false };
    queries.push(record);
    const out: Message[] = [];
    const waiters: Array<(result: IteratorResult<Message>) => void> = [];
    const write = (message: Message) => {
      const waiter = waiters.shift();
      if (waiter) waiter({ value: message, done: false });
      else out.push(message);
    };
    const finish = () => {
      record.closed = true;
      for (const waiter of waiters.splice(0)) waiter({ value: undefined, done: true });
    };
    const base = () => ({ parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
    const assistant = (content: unknown[]) =>
      write({
        type: "assistant",
        message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: "claude-test", content },
        ...base(),
      });
    const result = () =>
      write({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Done.",
        session_id: sessionId,
        uuid: randomUUID(),
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        total_cost_usd: 0,
        usage: { input_tokens: 1, output_tokens: 1 },
        permission_denials: [],
      });
    const prompt = params.prompt;
    void (async () => {
      if (typeof prompt === "string") return;
      for await (const message of prompt) {
        const content = message.message.content;
        const text =
          typeof content === "string"
            ? content
            : content.map((block) => (block.type === "text" ? block.text : "")).join("");
        if (text.includes("bg")) {
          assistant([
            {
              type: "tool_use",
              id: "toolu_bg",
              name: "Agent",
              input: { description: "Background work", prompt: "Work.", run_in_background: true },
            },
          ]);
          write({
            type: "user",
            message: {
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: "toolu_bg",
                  content: [{ type: "text", text: "Async agent launched successfully." }],
                },
              ],
            },
            tool_use_result: { status: "async_launched", isAsync: true, agentId: "agent-bg" },
            ...base(),
          });
          if (text.includes("task"))
            write({
              type: "system",
              subtype: "task_started",
              task_id: "task-bg",
              tool_use_id: "toolu_bg",
              task_type: "local_agent",
              description: "Background work",
              ...base(),
            });
        }
        assistant([{ type: "text", text: "Done." }]);
        result();
      }
    })();
    return {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise<IteratorResult<Message>>((resolve) => {
            const next = out.shift();
            if (next) resolve({ value: next, done: false });
            else if (record.closed) resolve({ value: undefined, done: true });
            else waiters.push(resolve);
          }),
      }),
      interrupt: async () => {},
      supportedModels: async () => [],
      setModel: async () => {},
      applyFlagSettings: async () => {},
      close: finish,
      /** The subagent ends: the CLI's task notification. */
      write,
    };
  };
}

const folders: string[] = [];
const clients: ClaudeAgentClientType[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await Effect.runPromise(Effect.ignore(client.stop()));
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function startClient() {
  const { ClaudeAgentClient } = await import("./claude-client");
  const cwd = await mkdtemp(join(tmpdir(), "openbot-claude-hold-"));
  folders.push(cwd);
  const queries: { closed: boolean }[] = [];
  const created: Array<ReturnType<ReturnType<typeof standIn>>> = [];
  const factory = standIn(queries);
  const cli: ClaudeCliInfo = { executable: "/bin/false", version: "2.1.302" };
  const client = new ClaudeAgentClient(
    cli,
    asQueryFactory<ConstructorParameters<typeof ClaudeAgentClient>[1]>((params: Parameters<typeof factory>[0]) => {
      const made = factory(params);
      created.push(made);
      return made;
    }),
  );
  clients.push(client);
  const completed: string[] = [];
  const started: { turnId: string; continues: unknown }[] = [];
  client.on("notification", (notification) => {
    if (notification.method === "turn/started")
      started.push({
        turnId: getString(getRecord(notification.params, "turn"), "id") ?? "",
        continues: getRecord(notification, "params")?.continues,
      });
    if (notification.method === "turn/completed")
      completed.push(getString(getRecord(notification.params, "turn"), "id") ?? "");
  });
  client.start();
  const request = (method: string, params: unknown) =>
    Effect.runPromise(client.request(method, params, (value) => value));
  const thread = await request("thread/start", { cwd, developerInstructions: "First." });
  const threadId = getString(getRecord(thread, "thread"), "id") ?? "";
  const runTurn = async (text: string) => {
    const before = completed.length;
    await request("turn/start", { threadId, input: [{ type: "text", text }] });
    await expect.poll(() => completed.length, { timeout: 5_000 }).toBeGreaterThan(before);
  };
  const holds = () => Effect.runPromise(client.holdsBackgroundWork(threadId));
  return { client, cwd, threadId, queries, created, request, runTurn, holds, started, completed };
}

describe("a Claude background subagent holds its session (fork #142)", () => {
  it("holds the session while OpenBot's record shows it running, though the CLI reports no background task", async () => {
    const { client, threadId, created, runTurn, holds } = await startClient();
    await runTurn("plain");
    expect(await holds()).toBe(false);
    await runTurn("start bg");
    // The refresh for the next message (`ThreadLifecycle.applyPendingRuntimeRefresh`) asks this, and waits.
    expect(await holds()).toBe(true);
    expect(client.runningBackgroundSubagents(threadId)).toBe(1);
    // The plan continuation's check of the CLI's own wake stays as it was.
    expect(await Effect.runPromise(client.wakesAfterBackgroundWork(threadId))).toBe(false);
    // The subagent ends: the session is free again.
    created[0]?.write({
      type: "system",
      subtype: "task_notification",
      task_id: "task-bg",
      tool_use_id: "toolu_bg",
      status: "completed",
      summary: "Finished.",
      session_id: threadId,
      uuid: randomUUID(),
    });
    await expect.poll(() => client.runningBackgroundSubagents(threadId), { timeout: 5_000 }).toBe(0);
    expect(await holds()).toBe(false);
  });

  it("a resume with new instructions keeps the process while the subagent runs; an access change restarts it", async () => {
    const { cwd, threadId, queries, request, runTurn } = await startClient();
    await runTurn("start bg");
    await request("thread/resume", { threadId, cwd, developerInstructions: "Second." });
    expect(queries.map((query) => query.closed)).toEqual([false]);
    await request("thread/resume", { threadId, cwd, developerInstructions: "Second.", workspaceOnly: true });
    expect(queries[0]?.closed).toBe(true);
    expect(queries).toHaveLength(2);
  });

  it("without background work a resume with new instructions restarts the process as before", async () => {
    const { cwd, threadId, queries, request, runTurn } = await startClient();
    await runTurn("plain");
    await request("thread/resume", { threadId, cwd, developerInstructions: "Second." });
    expect(queries[0]?.closed).toBe(true);
    expect(queries).toHaveLength(2);
  });

  // Fork (docs/fork/FEATURES.md #TBD): Cloner, 1 Dec 2026: one background task notified 7 times without a
  // SendMessage between; from the second wake on, `routine_no_update` was refused for a turn with no origin.
  it("a repeat notification of the same task wakes a turn that continues the task's original turn", async () => {
    const { threadId, created, runTurn, started, completed } = await startClient();
    await runTurn("start bg task");
    const origin = started[0]?.turnId;
    expect(origin).toBeTruthy();
    const wake = async (runId: string) => {
      const before = completed.length;
      const base = { parent_tool_use_id: null, session_id: threadId };
      created[0]?.write({
        type: "system",
        subtype: "task_notification",
        task_id: "task-bg",
        tool_use_id: "toolu_bg",
        run_id: runId,
        status: "completed",
        summary: "Finished.",
        ...base,
        uuid: randomUUID(),
      });
      created[0]?.write({
        type: "assistant",
        message: {
          id: `msg_${randomUUID()}`,
          type: "message",
          role: "assistant",
          model: "claude-test",
          content: [{ type: "text", text: "Noted." }],
        },
        ...base,
        uuid: randomUUID(),
      });
      created[0]?.write({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Noted.",
        ...base,
        uuid: randomUUID(),
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        total_cost_usd: 0,
        usage: { input_tokens: 1, output_tokens: 1 },
        permission_denials: [],
      });
      await expect.poll(() => completed.length, { timeout: 5_000 }).toBeGreaterThan(before);
      return started.at(-1);
    };
    expect((await wake("run-1"))?.continues).toEqual([origin]);
    expect((await wake("run-2"))?.continues).toEqual([origin]);
  });

  // Cloner, 4 Dec 2026: 78 Bash tasks of other subagents ended between two notifications of one subagent
  // (each Bash call over about 3 s is a task). They pushed its origin out of the last 64, and 48 wakes refused
  // `routine_no_update`. The event shapes are from a probe of CLI 2.1.336.
  it("keeps a subagent's origin while other subagents end many tasks of their own", async () => {
    const { threadId, created, runTurn, started, completed } = await startClient();
    await runTurn("start bg task");
    const origin = started[0]?.turnId;
    expect(origin).toBeTruthy();
    const write = (message: Message) =>
      created[0]?.write({ parent_tool_use_id: null, session_id: threadId, uuid: randomUUID(), ...message });
    const wake = async (runId: string) => {
      const before = completed.length;
      write({ type: "system", subtype: "task_started", task_id: "task-bg", run_id: runId, task_type: "local_agent" });
      write({ type: "system", subtype: "task_updated", task_id: "task-bg", patch: { status: "completed" } });
      write({ type: "system", subtype: "task_notification", task_id: "task-bg", run_id: runId, status: "completed" });
      write({
        type: "assistant",
        message: {
          id: `msg_${randomUUID()}`,
          type: "message",
          role: "assistant",
          model: "claude-test",
          content: [{ type: "text", text: "ok" }],
        },
      });
      write({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "ok",
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        total_cost_usd: 0,
        usage: { input_tokens: 1, output_tokens: 1 },
        permission_denials: [],
      });
      await expect.poll(() => completed.length, { timeout: 5_000 }).toBeGreaterThan(before);
      return started.at(-1);
    };
    expect((await wake("run-1"))?.continues).toEqual([origin]);
    for (let index = 0; index < 80; index++) {
      const taskId = `bash-${index}`;
      write({
        type: "system",
        subtype: "task_started",
        task_id: taskId,
        task_type: "local_bash",
        owned_by_subagent: true,
        parent_task_id: `other-agent-${index % 6}`,
      });
      write({ type: "system", subtype: "task_notification", task_id: taskId, status: "completed" });
    }
    expect((await wake("run-2"))?.continues).toEqual([origin]);
  });
});
