import type { ConversationMessage } from "@openbot/contracts/ipc";
import type { WebRuntimeFactory } from "../features/web-client/web-client-context";
import type { WebWorkspaceRuntime } from "../features/web-client/web-runtime";
import { STORY_AGENT_SUMMARIES } from "./fixtures";
import { createMockOpenBot } from "./mock-openbot";
import { mockWebRuntimeFor } from "./mock-web-runtime";

const SEEDED_MESSAGES = 40;
const START = Date.parse("2026-10-01T09:00:00.000Z");

export const STREAMING_BENCH_REPLY = [
  "## Release review",
  "",
  "I went through the **release branch**, the open issues and the build logs. Here is what I found, in the order you should read it. The short version: the build is ready, two small risks remain, and the migration needs one more check before we ship it to everyone.",
  "",
  "### What changed",
  "",
  "- **Sync engine:** the new batching code sends one request per frame instead of one per change, which cuts the traffic by about 70 % on busy chats.",
  "- **Storage:** the database now writes the full text at most once a second while a reply streams.",
  "  - The writer keeps the last saved length, so a crash loses at most one second of text.",
  "  - The reader does not change.",
  "- **Charts:** big charts render near the viewport first, and the rest wait until you scroll to them.",
  "- **Settings:** the Appearance page has a new contrast slider, with the value kept per computer.",
  "",
  "### Numbers",
  "",
  "| Area | Before | After | Change |",
  "| --- | ---: | ---: | :---: |",
  "| Cold start | 1.9 s | 1.4 s | −26 % |",
  "| Chat switch | 310 ms | 120 ms | −61 % |",
  "| Streaming CPU | 38 % | 14 % | −63 % |",
  "| Memory, 100 chats | 612 MB | 498 MB | −19 % |",
  "| Database writes per reply | 240 | 12 | −95 % |",
  "",
  "The cold start number is the median of ten runs on the M2 test machine. The chat switch number is the time from the click to the first painted frame of the new chat.",
  "",
  "### The batching code",
  "",
  "This is the core of the new sender. It collects changes during a frame and flushes them in one message:",
  "",
  "```ts",
  "export class FrameBatcher<T> {",
  "  #pending: T[] = [];",
  "  #frame: number | undefined;",
  "",
  "  constructor(private readonly send: (items: readonly T[]) => void) {}",
  "",
  "  push(item: T): void {",
  "    this.#pending.push(item);",
  "    this.#frame ??= requestAnimationFrame(() => this.flush());",
  "  }",
  "",
  "  flush(): void {",
  "    this.#frame = undefined;",
  "    if (this.#pending.length === 0) return;",
  "    const items = this.#pending;",
  "    this.#pending = [];",
  "    this.send(items);",
  "  }",
  "}",
  "```",
  "",
  "And the writer that saves the streamed text at most once a second:",
  "",
  "```python",
  "import time",
  "",
  "class ThrottledWriter:",
  "    def __init__(self, save, interval=1.0):",
  "        self.save = save",
  "        self.interval = interval",
  "        self.last = 0.0",
  "        self.pending = None",
  "",
  "    def write(self, text):",
  "        self.pending = text",
  "        now = time.monotonic()",
  "        if now - self.last >= self.interval:",
  "            self.flush(now)",
  "",
  "    def flush(self, now=None):",
  "        if self.pending is None:",
  "            return",
  "        self.save(self.pending)",
  "        self.pending = None",
  "        self.last = now if now is not None else time.monotonic()",
  "```",
  "",
  "### How a reply flows",
  "",
  "```mermaid",
  "flowchart LR",
  "  Model[Model stream] --> Buffer[Delta buffer]",
  "  Buffer --> Writer[Throttled writer]",
  "  Buffer --> IPC[Frame batcher]",
  "  IPC --> Renderer[Chat renderer]",
  "  Writer --> DB[(Database)]",
  "  Renderer --> Screen[Screen]",
  "```",
  "",
  "### Risks",
  "",
  "1. **Migration order.** The new column is added before the old index is dropped. On a database with more than a million rows this takes about four seconds, and the app shows the upgrade screen meanwhile.",
  "2. **Old clients.** A phone on the previous release still reads the full snapshot. That path stays in place, so nothing breaks, but those phones do not get the savings until they update.",
  "3. **Charts off screen.** A chart you never scroll to is never drawn. Copying the whole reply still copies its source, which is what we want.",
  "",
  "### Checks I ran",
  "",
  "- [x] Unit tests on all three platforms",
  "- [x] The streaming harness at normal and five times normal speed",
  "- [x] A cold start with a 2 GB database",
  "- [ ] The migration on the largest customer copy (needs the VPN)",
  "",
  "### Open issues by owner",
  "",
  "| Owner | Issue | Status |",
  "| --- | --- | --- |",
  "| Mira | The upgrade screen flickers once on Windows | In review |",
  "| Jonas | A long table scrolls the whole bubble on iPad | Fixed, not released |",
  "| Ada | Search skips text inside collapsed code blocks | Open |",
  "| Leo | The contrast slider resets after a profile switch | Open |",
  "",
  "### Migration plan",
  "",
  "1. **Back up the database.** The app does this by itself before the upgrade, but a manual copy is cheap and lets us roll back in seconds:",
  "",
  "   ```bash",
  "   sqlite3 openbot.db \".backup 'openbot-before-0.78.db'\"",
  "   ls -lh openbot-before-0.78.db",
  "   ```",
  "",
  "2. **Add the new column.** This step is fast because the column has no default and SQLite only rewrites the schema:",
  "",
  "   ```sql",
  "   ALTER TABLE messages ADD COLUMN saved_length INTEGER;",
  "   CREATE INDEX messages_saved_length ON messages (saved_length);",
  "   ```",
  "",
  "3. **Drop the old index.** This is the slow part on big databases, so the app shows the upgrade screen while it runs.",
  "4. **Check the result.** Open three long chats, scroll to the top of each and compare the message counts with the backup.",
  "",
  "> If any step fails, the app restores the backup and starts the previous release. Nothing is lost, and the next start tries the migration again.",
  "",
  "### Timeline",
  "",
  "| Day | Step | Who |",
  "| --- | --- | --- |",
  "| Monday | Tag the release candidate | Ada |",
  "| Tuesday | Run the migration on the customer copy | Leo |",
  "| Wednesday | Beta channel gets the build | Mira |",
  "| Thursday | Review the crash reports and memory numbers | Jonas |",
  "| Friday | Ship to everyone | Ada |",
  "",
  "A few notes on the timeline:",
  "",
  "- The beta channel has about four hundred people on it, which is enough to catch a crash that hits one in a hundred starts.",
  "- If Thursday's review finds a problem, Friday moves to the next Monday. We never ship on a weekend.",
  "- The customer copy is the biggest database we have access to, at about 2.4 GB with 1.3 million messages.",
  "",
  "### Next steps",
  "",
  "Once the migration check passes I will tag the release, write the notes and post them in the team channel. If the check fails, I will move the migration behind a flag and ship the rest, so the speed work is not held back by one slow step.",
  "",
  "Here is the command I will run for the tag:",
  "",
  "```bash",
  "git tag -s v0.78.0 -m 'Release 0.78.0'",
  "git push origin v0.78.0",
  "bun run release:notes --from v0.77.2 --to v0.78.0 > notes.md",
  "```",
  "",
  "Tell me if you want the notes before I post them, or if I should go ahead as soon as the check passes.",
].join("\n");

const BACKGROUND_REPLY = [
  "Working through the logs now. ",
  "The build on the release branch passed, and the flaky test from yesterday did not come back. ",
  "I am checking the crash reports from the beta channel next, then the memory numbers. ",
].join("");

function seededText(index: number): string {
  if (index % 2 === 0) return `Question ${index}: can you check item ${index} and tell me what changed?`;
  const body = [
    `Here is what I found for item ${index - 1}.`,
    "",
    `- **Status:** ready, with ${index} files touched.`,
    "- **Risk:** low; the tests pass on every platform.",
    "",
  ];
  if (index % 6 === 1) body.push("```ts", `export const item${index} = { id: ${index}, ready: true };`, "```", "");
  body.push("I will keep watching the build and tell you when it finishes.");
  return body.join("\n");
}

interface StreamOptions {
  charsPerSecond: number;
  intervalMs?: number;
  background?: number;
  text?: string;
}

interface StreamingBench {
  ready: Promise<string>;
  idle: () => Promise<void>;
  stream: (options: StreamOptions) => Promise<{ chars: number; ms: number }>;
}

const nextTask = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => resolve();
    channel.port2.postMessage(null);
  });

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const createStreamingBenchRuntime: WebRuntimeFactory = (_accountId, events) => {
  const extra = STORY_AGENT_SUMMARIES.map((agent) => ({ ...agent, id: `${agent.id}-bg`, name: `${agent.name} 2` }));
  const mock = createMockOpenBot({ agents: [...STORY_AGENT_SUMMARIES, ...extra] });
  const base = mockWebRuntimeFor(mock, events);
  let resolveReady: (agentId: string) => void = () => {};
  const ready = new Promise<string>((resolve) => {
    resolveReady = resolve;
  });
  let agentIds: string[] = [];

  async function seed(): Promise<void> {
    agentIds = (await mock.api.agent.listAgents()).map((agent) => agent.id);
    const open = agentIds[0];
    if (!open || agentIds.length < 4) throw new Error("The streaming bench needs four agents.");
    mock.updateConversationSnapshot(open, (snapshot) => {
      const messages: ConversationMessage[] = [];
      for (let index = 0; index < SEEDED_MESSAGES; index++) {
        const user = index % 2 === 0;
        messages.push({
          id: `seed-${index}`,
          turnId: `seed-turn-${Math.floor(index / 2)}`,
          author: user ? "user" : "assistant",
          source: user ? "user" : "assistant",
          text: seededText(index),
          createdAt: new Date(START + index * 60_000).toISOString(),
          status: "completed",
        });
      }
      snapshot.messages = messages;
      snapshot.activeTurnId = null;
    });
    resolveReady(open);
  }

  const runtime: WebWorkspaceRuntime = {
    ...base,
    connect: async (...args) => {
      await seed();
      return base.connect(...args);
    },
  };

  async function idle(): Promise<void> {
    for (let quiet = 0; quiet < 3; quiet++) await nextTask();
  }

  async function streamInto(agentId: string, text: string, charsPerSecond: number, intervalMs: number) {
    const threadId = mock.readConversationSnapshot(agentId).threadId ?? `thread-${agentId}`;
    const turnId = `stream-${agentId}-${Date.now()}`;
    const messageId = `${turnId}-reply`;
    const createdAt = new Date().toISOString();
    mock.emitAgentEvent({ type: "turn-started", agentId, threadId, turnId });
    await idle();
    const started = performance.now();
    let sent = 0;
    while (sent < text.length) {
      await sleep(intervalMs);
      const due = Math.min(text.length, Math.round(((performance.now() - started) / 1000) * charsPerSecond));
      if (due <= sent) continue;
      mock.emitConversationDelta({ agentId, threadId, turnId, messageId, delta: text.slice(sent, due), createdAt });
      sent = due;
    }
    mock.updateConversationSnapshot(agentId, (snapshot) => {
      snapshot.activeTurnId = null;
      snapshot.messages = [
        ...snapshot.messages,
        { id: messageId, turnId, author: "assistant", source: "assistant", text, createdAt, status: "completed" },
      ];
    });
    mock.emitAgentEvent({ type: "turn-completed", agentId, threadId, turnId, status: "completed" });
    return performance.now() - started;
  }

  const bench: StreamingBench = {
    ready,
    idle,
    async stream(options) {
      const text = options.text ?? STREAMING_BENCH_REPLY;
      const interval = options.intervalMs ?? 50;
      const open = agentIds[0] ?? "";
      const others = agentIds.slice(1, 1 + (options.background ?? 3));
      const repeat = Math.ceil(text.length / BACKGROUND_REPLY.length);
      const backgroundText = BACKGROUND_REPLY.repeat(repeat).slice(0, text.length);
      const background = others.map((id) => streamInto(id, backgroundText, options.charsPerSecond, 80));
      const ms = await streamInto(open, text, options.charsPerSecond, interval);
      await Promise.all(background);
      await idle();
      return { chars: text.length, ms };
    },
  };
  Object.assign(globalThis, { openbotStreamingBench: bench });
  return runtime;
};
