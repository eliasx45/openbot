// Fork perf harness (perf F5, "IPC intake"): what one chat event costs, stage by stage, for a chat
// shaped like the seed (data-shape.ts) at the snapshot limit. Plain numbers, no app.
//
//   bun scripts/fork/perf/ipc-event-bench.ts [--messages 100] [--big 10] [--listeners 20] [--rounds 200]
import { createHash } from "node:crypto";
import { deserialize, serialize } from "node:v8";
import {
  advanceConversationStream,
  applyConversationPatch,
  type ConversationMessage,
  type ConversationSnapshot,
  isConversationPatch,
  isConversationSnapshot,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { conversationContentSignature } from "../../../src/backend/agent/delivery-content";

function option(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? Number(process.argv[index + 1]) : Number.NaN;
  return Number.isFinite(value) ? value : fallback;
}

const MESSAGES = option("messages", 100);
const BIG = option("big", 10);
const LISTENERS = option("listeners", 20);
const ROUNDS = option("rounds", 200);

const words = "the release flow retries the deploy step and rolls back on a failed health check".split(" ");
function prose(chars: number, seed: number): string {
  let text = "";
  for (let index = seed; text.length < chars; index += 7) text += `${words[index % words.length]} `;
  return text.slice(0, chars);
}

function chart(seed: number): string {
  const nodes = Array.from({ length: 30 }, (_, index) => `  N${index}[Step ${index + seed}] --> N${index + 1}`);
  return `\n\n\`\`\`mermaid\nflowchart TD\n${nodes.join("\n")}\n\`\`\`\n\n`;
}

export function benchSnapshot(messages = MESSAGES, big = BIG): ConversationSnapshot {
  const list: ConversationMessage[] = [];
  const start = Date.parse("2026-11-29T10:00:00.000Z");
  for (let index = 0; index < messages; index += 1) {
    const createdAt = new Date(start + index * 1_000).toISOString();
    const turnId = `turn-${Math.floor(index / 9)}`;
    const slot = index % 9;
    if (slot === 0) {
      list.push({ id: `user-${index}`, author: "user", text: prose(84, index), createdAt, status: "completed" });
      continue;
    }
    if (slot < 7) {
      list.push({
        id: `commentary-${index}`,
        turnId,
        author: "assistant",
        itemType: "commentary",
        text: prose(197, index),
        createdAt,
        status: "completed",
      });
      continue;
    }
    const isBig = index >= messages - big * 9;
    list.push({
      id: `answer-${index}`,
      turnId,
      author: "assistant",
      text: isBig ? prose(6_000, index) + chart(index) + chart(index + 1) + prose(4_000, index) : prose(1_100, index),
      createdAt,
      status: "completed",
      trace: {
        startedAt: createdAt,
        endedAt: createdAt,
        steps: Array.from({ length: 14 }, (_, step) => ({
          id: `step-${index}-${step}`,
          kind: "tool" as const,
          text: `Ran ls -la /tmp/project-${step}`,
          command: `ls -la /tmp/project-${step}`,
          startedAt: createdAt,
          endedAt: createdAt,
        })),
        tokens: 1234,
        costUsd: 0.01,
      },
    });
  }
  return { agentId: "agent-bench", threadId: "thread-bench", activeTurnId: null, revision: 10, messages: list };
}

function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

function time(label: string, rounds: number, run: () => unknown): number {
  for (let index = 0; index < 5; index += 1) run();
  const started = performance.now();
  for (let index = 0; index < rounds; index += 1) run();
  const each = (performance.now() - started) / rounds;
  print(`${label.padEnd(64)} ${each.toFixed(3).padStart(9)} ms`);
  return each;
}

/** The chat signature before perf F5: the JSON of every message, hashed as one string. */
function oldSignature(snapshot: ConversationSnapshot): string {
  const hash = createHash("sha256").update(
    `{"agentId":${JSON.stringify(snapshot.agentId)},"threadId":${JSON.stringify(snapshot.threadId)},"activeTurnId":${JSON.stringify(snapshot.activeTurnId)},"messages":[`,
  );
  snapshot.messages.forEach((message, index) => {
    if (index > 0) hash.update(",");
    hash.update(JSON.stringify(message));
  });
  return hash.update("]}").digest("base64");
}

if (import.meta.main) {
  const snapshot = benchSnapshot();
  print(
    `chat: ${snapshot.messages.length} messages, ${(serialize(snapshot).byteLength / 1024).toFixed(0)} KB; one message changes per event; ${LISTENERS} page listeners`,
  );
  // One event: the last message grew.
  const next: ConversationSnapshot = structuredClone(snapshot);
  const last = next.messages.at(-1);
  if (last) last.text += " one more line";

  print("\nbefore (main):");
  const beforeMain =
    time("signature: JSON of all + one sha256", ROUNDS, () => oldSignature(next)) +
    time("changed check: sha256 (hex) of each message's JSON", ROUNDS, () =>
      next.messages.map((message) => createHash("sha256").update(JSON.stringify(message)).digest("hex")),
    ) +
    time("structuredClone(whole chat)", ROUNDS, () => structuredClone(next)) +
    time("IPC send: serialize whole chat (per window)", ROUNDS, () =>
      serialize({ serverId: "local", event: { type: "conversation", snapshot: next } }),
    );
  const wholeWire = serialize({ serverId: "local", event: { type: "conversation", snapshot: next } });
  print("before (page):");
  const beforePage =
    time("IPC receive: deserialize whole chat", ROUNDS, () => deserialize(wholeWire)) +
    time(`preload check x${LISTENERS} (isConversationSnapshot)`, ROUNDS, () => {
      for (let index = 0; index < LISTENERS; index += 1) isConversationSnapshot(next);
    }) +
    time(`context-bridge copy x${LISTENERS} (structuredClone stand-in)`, Math.max(10, ROUNDS / 10), () => {
      for (let index = 0; index < LISTENERS; index += 1) structuredClone(next);
    });

  print("\nafter (main):");
  const hashes = new Map<ConversationMessage, string>();
  const previous = advanceConversationStream(undefined, snapshot).state;
  let patchPayload: unknown = null;
  const afterMain =
    time("hash each message's JSON once, signature of the hashes", ROUNDS, () => {
      hashes.clear();
      const hash = (message: ConversationMessage) => {
        let value = hashes.get(message);
        if (value === undefined) {
          value = createHash("sha256").update(JSON.stringify(message)).digest("base64");
          hashes.set(message, value);
        }
        return value;
      };
      return conversationContentSignature(next, hash);
    }) +
    time("copy the changed message only", ROUNDS, () => structuredClone(last)) +
    time("patch: diff against the window's last state", ROUNDS, () => {
      const step = advanceConversationStream(previous, next);
      patchPayload = {
        serverId: "local",
        patch: {
          ...next,
          version: 2,
          baseVersion: 1,
          messages: step.changed,
          order: step.order,
        },
      };
    }) +
    time("IPC send: serialize patch (per window)", ROUNDS, () => serialize(patchPayload));
  const patchWire = serialize(patchPayload);
  print(
    `patch: ${(patchWire.byteLength / 1024).toFixed(1)} KB vs whole ${(wholeWire.byteLength / 1024).toFixed(0)} KB`,
  );
  print("after (page):");
  const pageState = advanceConversationStream(undefined, structuredClone(snapshot), 1).state;
  const afterPage =
    time("IPC receive: deserialize patch", ROUNDS, () => deserialize(patchWire)) +
    time("preload check once (isConversationPatch)", ROUNDS, () => {
      const decoded = deserialize(patchWire);
      return isDynamicRecord(decoded) && isConversationPatch(decoded.patch);
    }) +
    time("context-bridge copy once + hub makes the snapshot again", ROUNDS, () => {
      const decoded = deserialize(patchWire);
      if (isDynamicRecord(decoded) && isConversationPatch(decoded.patch))
        applyConversationPatch(pageState, structuredClone(decoded.patch));
    });
  print(
    `\nper event: main ${beforeMain.toFixed(2)} → ${afterMain.toFixed(2)} ms; page ${beforePage.toFixed(2)} → ${afterPage.toFixed(2)} ms (one window)`,
  );
}
