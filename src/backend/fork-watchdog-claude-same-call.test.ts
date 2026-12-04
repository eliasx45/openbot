// @vitest-environment node
// Fork (docs/fork/FEATURES.md #193, "The team watchdog sees a Claude call's arguments"): Robin, 4 Dec 2026
// 15:31-15:32: four Reads of four different images (`f_883.png`, `f_913.png`, `f_935.png`, `f_985.png`)
// were reported to the lead as "its last 4 tool calls were the same call, `Read {}`", and the lead
// interrupted a turn that worked. Claude's started `Read` item names its path; its completed item does not,
// and the watchdog kept the completed item's empty arguments. Here the real Claude client runs against an
// in-process stand-in of the SDK query, and its items go to the watchdog as `TurnLifecycle` passes them.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { toolFailed, toThreadItem } from "./agent/thread-items";
import type { ClaudeAgentClient as ClaudeAgentClientType } from "./claude-client";
import type { ClaudeCliInfo } from "./cli";
import type { TeamRequestRecord } from "./fork-team-guards";
import { loopEvidence, TurnToolLog, watchFlags } from "./fork-team-watchdog";
import { getRecord, getString, type ThreadItem } from "./protocol";

type Message = object;
type Call = { input: { file_path?: string }; error?: string };

function asQueryFactory<T>(factory: unknown): T {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the stand-in has only the members the client calls.
  return factory as T;
}

const WORK = "/Users/robin/work/dec04";
const MISSING_PATH =
  "<tool_use_error>InputValidationError: Read failed due to the following issue:\nThe required parameter `file_path` is missing</tool_use_error>";

/** The calls the model makes for a prompt, one assistant message and one tool result each, as Robin's turn. */
const SCRIPTS: Record<string, Call[]> = {
  images: ["f_883.png", "f_913.png", "f_935.png", "f_985.png"].map((file) => ({
    input: { file_path: `${WORK}/${file}` },
  })),
  same: [1, 2, 3, 4].map(() => ({ input: { file_path: `${WORK}/notes.md` } })),
  empty: [1, 2, 3].map(() => ({ input: {}, error: MISSING_PATH })),
};

function standIn() {
  return (params: Parameters<typeof query>[0]) => {
    const sessionId = params.options?.resume ?? params.options?.sessionId ?? randomUUID();
    let closed = false;
    const out: Message[] = [];
    const waiters: Array<(result: IteratorResult<Message>) => void> = [];
    const write = (message: Message) => {
      const waiter = waiters.shift();
      if (waiter) waiter({ value: message, done: false });
      else out.push(message);
    };
    const base = () => ({ parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
    const assistant = (content: unknown[]) =>
      write({
        type: "assistant",
        message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: "claude-test", content },
        ...base(),
      });
    const prompt = params.prompt;
    void (async () => {
      if (typeof prompt === "string") return;
      for await (const message of prompt) {
        const content = message.message.content;
        const text =
          typeof content === "string" ? content : content.map((b) => (b.type === "text" ? b.text : "")).join("");
        for (const call of SCRIPTS[text] ?? []) {
          const id = `toolu_${randomUUID()}`;
          assistant([{ type: "tool_use", id, name: "Read", input: call.input }]);
          write({
            type: "user",
            message: {
              role: "user",
              content: [
                call.error
                  ? { type: "tool_result", tool_use_id: id, is_error: true, content: call.error }
                  : {
                      type: "tool_result",
                      tool_use_id: id,
                      content: [
                        { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
                      ],
                    },
              ],
            },
            ...base(),
          });
        }
        assistant([{ type: "text", text: "Done." }]);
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
      }
    })();
    return {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise<IteratorResult<Message>>((resolve) => {
            const next = out.shift();
            if (next) resolve({ value: next, done: false });
            else if (closed) resolve({ value: undefined, done: true });
            else waiters.push(resolve);
          }),
      }),
      interrupt: async () => {},
      supportedModels: async () => [],
      setModel: async () => {},
      applyFlagSettings: async () => {},
      close: () => {
        closed = true;
        for (const waiter of waiters.splice(0)) waiter({ value: undefined, done: true });
      },
    };
  };
}

const folders: string[] = [];
const clients: ClaudeAgentClientType[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await Effect.runPromise(Effect.ignore(client.stop()));
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

/** Runs one Claude turn and gives its tool items in order, as `TurnLifecycle` gets them. */
async function claudeTurnItems(prompt: string) {
  const { ClaudeAgentClient } = await import("./claude-client");
  const cwd = await mkdtemp(join(tmpdir(), "openbot-watchdog-claude-"));
  folders.push(cwd);
  const factory = standIn();
  const cli: ClaudeCliInfo = { executable: "/bin/false", version: "2.1.336" };
  const client = new ClaudeAgentClient(
    cli,
    asQueryFactory<ConstructorParameters<typeof ClaudeAgentClient>[1]>(factory),
  );
  clients.push(client);
  const items: Array<{ turnId: string; item: ThreadItem; completed: boolean }> = [];
  let done = false;
  client.on("notification", (notification) => {
    const params = getRecord(notification, "params");
    if (notification.method === "turn/completed") done = true;
    if (notification.method !== "item/started" && notification.method !== "item/completed") return;
    // As `TurnLifecycle` takes a provider item (`toThreadItem` of the raw record).
    const raw = getRecord(params, "item");
    const item = raw && toThreadItem(raw);
    if (item?.type !== "toolCall") return;
    items.push({
      turnId: getString(params, "turnId") ?? "",
      item,
      completed: notification.method === "item/completed",
    });
  });
  client.start();
  const request = (method: string, params: unknown) =>
    Effect.runPromise(client.request(method, params, (value) => value));
  const thread = await request("thread/start", { cwd, developerInstructions: "Find footage." });
  const threadId = getString(getRecord(thread, "thread"), "id") ?? "";
  await request("turn/start", { threadId, input: [{ type: "text", text: prompt }] });
  await expect.poll(() => done, { timeout: 5_000 }).toBe(true);
  return items;
}

const THRESHOLDS = { quietMs: 20 * 60_000, repeats: 4, failures: 3 };

/** The watchdog's tool log fed as `TurnLifecycle.#observeTraceStep` feeds it. */
function watched(items: Awaited<ReturnType<typeof claudeTurnItems>>) {
  const log = new TurnToolLog();
  for (const [index, { turnId, item, completed }] of items.entries())
    log.observe(turnId, item, completed, completed && toolFailed(item), 1_000 + index);
  const turnId = items[0]?.turnId ?? "";
  return { steps: log.steps(turnId), turnId };
}

function leadEvidence(steps: ReturnType<typeof watched>["steps"], turnId: string): string[] {
  const record: TeamRequestRecord = {
    id: "5a514093",
    senderAgentId: "tapa",
    text: "Asset request for Tapa video 3-12.",
    createdAt: new Date(0).toISOString(),
    channel: false,
    deliveries: [
      {
        id: "82fa40e7",
        recipientAgentId: "robin",
        status: "running",
        turnId,
        createdAt: new Date(0).toISOString(),
        steeredAt: null,
        repliedAt: null,
      },
    ],
  };
  const delivery = record.deliveries[0];
  if (!delivery) throw new Error("no delivery");
  return watchFlags({
    request: record,
    delivery,
    meta: undefined,
    teammate: { turnStartedAt: 0, lastEventAt: null, declaredWait: null, backgroundHold: false, steps },
    now: 60_000,
    thresholds: THRESHOLDS,
    timezone: "UTC",
  }).map((flag) => flag.evidence);
}

describe("the team watchdog and a Claude turn's Read calls (fork #193)", () => {
  it("four Reads of four different images are not 'the same call, `Read {}`'", async () => {
    const items = await claudeTurnItems("images");
    // The cause: the started item names the path, the completed item of the same call does not.
    const started = items.filter((entry) => !entry.completed).map((entry) => entry.item.path);
    expect(started).toEqual(SCRIPTS.images?.map((call) => call.input.file_path));
    expect(items.filter((entry) => entry.completed).map((entry) => entry.item.path)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    const { steps, turnId } = watched(items);
    expect(steps.map((step) => step.signature)).toEqual(
      ["f_883.png", "f_913.png", "f_935.png", "f_985.png"].map((file) => `Read {"path":"${WORK}/${file}"}`),
    );
    expect(loopEvidence(steps, 0, THRESHOLDS)).toBeNull();
    expect(leadEvidence(steps, turnId)).toEqual([]);
  });

  it("four Reads of one file still are the same call, named with its path and that each succeeded", async () => {
    const { steps, turnId } = watched(await claudeTurnItems("same"));
    expect(loopEvidence(steps, 0, THRESHOLDS)).toMatchObject({ kind: "same-call", count: 4, failed: 0 });
    expect(leadEvidence(steps, turnId)).toEqual([
      expect.stringContaining(
        `looping: its last 4 tool calls were the same call, \`Read {"path":"${WORK}/notes.md"}\` (each one succeeded)`,
      ),
    ]);
  });

  it("a truly empty Read that fails three times is flagged as failures, not as an unknown same call", async () => {
    const { steps, turnId } = watched(await claudeTurnItems("empty"));
    expect(steps.map((step) => [step.signature, step.argumentsSeen, step.failed])).toEqual([
      ["Read {}", false, true],
      ["Read {}", false, true],
      ["Read {}", false, true],
    ]);
    expect(loopEvidence(steps, 0, THRESHOLDS)).toMatchObject({ kind: "failures", count: 3 });
    expect(leadEvidence(steps, turnId)).toEqual([
      expect.stringContaining("looping: its last 3 tool calls failed, the last `Read`"),
    ]);
  });
});
