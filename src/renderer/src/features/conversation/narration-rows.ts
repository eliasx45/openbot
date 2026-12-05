import type { AgentProviderRef } from "@openbot/contracts/agent-providers";
import {
  isNarrationItemId,
  isProgressBubbleItemId,
  narrationKey,
  showsNarration,
} from "@openbot/contracts/conversation-narration";
import type { AgentMessage } from "@openbot/ui/data";
import { type Accessor, createMemo, createProjection } from "solid-js";
import { formatMessageTime } from "../../app-message-projection";
import { sameItems, sameSet } from "./timeline-identity";
import { isTurnAnswer } from "./turn-steps";

type NarrationItemFilter = (id: string, provider: AgentProviderRef | undefined) => boolean;

export function narrationRows(
  thinking: AgentMessage,
  provider: AgentProviderRef | undefined,
  shownItem: NarrationItemFilter = isProgressBubbleItemId,
  answers?: ReadonlyMap<string, ReadonlySet<string>>,
): AgentMessage[] {
  const items = thinking.items ?? [];
  const rows: AgentMessage[] = [];
  const shown = new Set<string>(thinking.turnId === undefined ? undefined : answers?.get(thinking.turnId));
  for (const [index, body] of items.entries()) {
    const id = thinking.itemIds?.[index];
    if (!id || !shownItem(id, provider) || !showsNarration(body, shown)) continue;
    const createdAt = thinking.itemCreatedAt?.[index];
    rows.push({
      id,
      ...(thinking.turnId === undefined ? {} : { turnId: thinking.turnId }),
      author: "agent",
      ...(thinking.senderAgentId === undefined ? {} : { senderAgentId: thinking.senderAgentId }),
      body,
      time: createdAt ? formatMessageTime(createdAt) : thinking.time,
      ...(createdAt ? { createdAt } : {}),
      streaming: thinking.itemStreaming?.[index] === true,
      itemType: "commentary",
      kind: "text",
      animate: thinking.animate,
    });
  }
  return rows;
}

// Fork (docs/fork/FEATURES.md, perf F4): one row object per narration item, whose fields change in place.
// Upstream (#21805): `answers` (turnAnswerTexts) hides a progress note that repeats the turn's answer; only this
// turn's set is read, so a new message elsewhere does not rebuild the rows.
export function createNarrationRows(
  thinking: AgentMessage,
  provider: () => AgentProviderRef | undefined,
  answers?: () => ReadonlyMap<string, ReadonlySet<string>>,
): Accessor<readonly AgentMessage[]> {
  const answered = createMemo(() => (thinking.turnId === undefined ? undefined : answers?.().get(thinking.turnId)), {
    equals: sameSet,
  });
  const plain = createMemo(() => {
    const turnId = thinking.turnId;
    const texts = answered();
    return narrationRows(
      thinking,
      provider(),
      isProgressBubbleItemId,
      turnId !== undefined && texts ? new Map([[turnId, texts]]) : undefined,
    );
  });
  const byId = createProjection<Record<string, AgentMessage>>((draft) => {
    for (const row of plain()) {
      const current = draft[row.id];
      if (!current) {
        draft[row.id] = row;
        continue;
      }
      writeChangedFields(current, row);
    }
  }, {});
  const ids = createMemo(() => plain().map((row) => row.id), { equals: sameItems });
  return createMemo(
    () =>
      ids().flatMap((id) => {
        const row = byId[id];
        return row ? [row] : [];
      }),
    { equals: sameItems },
  );
}

function writeChangedFields(current: AgentMessage, next: AgentMessage): void {
  if (current.body !== next.body) current.body = next.body;
  if (current.time !== next.time) current.time = next.time;
  if (current.createdAt !== next.createdAt) {
    if (next.createdAt === undefined) delete current.createdAt;
    else current.createdAt = next.createdAt;
  }
  if (current.streaming !== next.streaming) {
    if (next.streaming === undefined) delete current.streaming;
    else current.streaming = next.streaming;
  }
  if (current.animate !== next.animate) {
    if (next.animate === undefined) delete current.animate;
    else current.animate = next.animate;
  }
  if (current.senderAgentId !== next.senderAgentId) current.senderAgentId = next.senderAgentId;
  if (current.turnId !== next.turnId) current.turnId = next.turnId;
}

export function turnAnswerTexts(messages: readonly AgentMessage[]): Map<string, Set<string>> {
  const answers = new Map<string, Set<string>>();
  for (const message of messages) {
    if (message.turnId === undefined || !isTurnAnswer(message)) continue;
    const texts = answers.get(message.turnId) ?? new Set<string>();
    texts.add(narrationKey(message.body));
    answers.set(message.turnId, texts);
  }
  return answers;
}

export function questionContextRows(thinking: AgentMessage, provider: AgentProviderRef | undefined): AgentMessage[] {
  return narrationRows(thinking, provider, isNarrationItemId);
}

/**
 * Fork (docs/fork/FEATURES.md, thread-bugs B2): a thread's rows in the "natural" style, as the main
 * chat shows them: each progress note of a turn as its own row (so a reply that became a progress
 * note at the agent's next step stays where it was), the updates after a steer below the steer, and
 * no reply while it is still being written (`held`).
 */
export function naturalThreadRows(
  messages: readonly AgentMessage[],
  provider: AgentProviderRef | undefined,
  held: (message: AgentMessage) => boolean,
): AgentMessage[] {
  const turns: AgentMessage[][] = [];
  const answers = turnAnswerTexts(messages);
  const listed = messages.flatMap((message) => {
    if (message.kind !== "thinking") return [message];
    const rows = [...narrationRows(message, provider, isProgressBubbleItemId, answers), message];
    turns.push(rows);
    return rows;
  });
  return placeUpdatesAfterSteers(listed, turns).filter((message) => !held(message));
}

export function placeTurnRowsByTime(rows: readonly AgentMessage[], turns: readonly AgentMessage[][]): AgentMessage[] {
  const timed = turns.flatMap((turn) => {
    let at = "";
    return turn.map((row) => {
      if (row.kind !== "thinking" || !at) at = row.createdAt ?? at;
      return { row, at };
    });
  });
  if (timed.length === 0) return [...rows];
  timed.sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
  const placed: AgentMessage[] = [];
  let next = 0;
  for (const row of rows) {
    const at = row.createdAt;
    for (let update = timed[next]; at && update && update.at < at; update = timed[++next]) placed.push(update.row);
    placed.push(row);
  }
  for (const { row } of timed.slice(next)) placed.push(row);
  return placed;
}

export function placeUpdatesAfterSteers(rows: AgentMessage[], turns: readonly AgentMessage[][]): AgentMessage[] {
  const steerTimes = turnSteerTimes(rows);
  const moved = new Map<string, { row: AgentMessage; at: string }[]>();
  for (const turn of turns) {
    const turnId = turn[0]?.turnId;
    const steerAt = turnId ? steerTimes.get(turnId) : undefined;
    if (!turnId || steerAt === undefined) continue;
    const later = turn.flatMap((row) =>
      row.kind !== "thinking" && row.createdAt && row.createdAt >= steerAt ? [{ row, at: row.createdAt }] : [],
    );
    const last = later.at(-1);
    if (!last) continue;
    const steps = turn.at(-1);
    if (steps?.kind === "thinking") later.push({ row: steps, at: last.at });
    moved.set(turnId, later);
  }
  if (moved.size === 0) return rows;
  const movedRows = new Set([...moved.values()].flat().map(({ row }) => row));
  const kept = rows.filter((row) => !movedRows.has(row));
  const lastOfTurn = new Map(kept.flatMap((row, index) => (row.turnId ? [[row.turnId, index] as const] : [])));
  const placed: AgentMessage[] = [];
  for (const [index, row] of kept.entries()) {
    const waiting = row.turnId ? moved.get(row.turnId) : undefined;
    const createdAt = row.createdAt;
    if (waiting && createdAt) {
      const newer = waiting.findIndex(({ at }) => at >= createdAt);
      placed.push(...waiting.splice(0, newer < 0 ? waiting.length : newer).map((update) => update.row));
    }
    placed.push(row);
    if (waiting && lastOfTurn.get(row.turnId ?? "") === index) placed.push(...waiting.splice(0).map(({ row }) => row));
  }
  return placed;
}

function turnSteerTimes(rows: readonly AgentMessage[]): Map<string, string> {
  const firstTimes = new Map<string, string>();
  const inputs = new Map<string, AgentMessage[]>();
  const questions = new Map<string, string>();
  for (const row of rows) {
    if (!row.turnId || !row.createdAt) continue;
    const first = firstTimes.get(row.turnId);
    if (first === undefined || row.createdAt < first) firstTimes.set(row.turnId, row.createdAt);
    const asked = questions.get(row.turnId);
    if (row.questionPrompt && (asked === undefined || row.createdAt < asked)) questions.set(row.turnId, row.createdAt);
    if (row.author !== "you" && row.exchange?.direction !== "incoming") continue;
    inputs.set(row.turnId, [...(inputs.get(row.turnId) ?? []), row]);
  }
  const steerTimes = new Map(questions);
  for (const [turnId, turnInputs] of inputs) {
    const second = turnInputs.map((row) => row.createdAt ?? "").sort()[1];
    const first = firstTimes.get(turnId) ?? "";
    const steers = turnInputs.flatMap((row) =>
      row.steered && row.createdAt && row.createdAt > first ? [row.createdAt] : [],
    );
    const asked = questions.get(turnId);
    const steerAt = [
      ...(second === undefined ? [] : [second]),
      ...steers,
      ...(asked === undefined ? [] : [asked]),
    ].sort()[0];
    if (steerAt !== undefined) steerTimes.set(turnId, steerAt);
  }
  return steerTimes;
}
