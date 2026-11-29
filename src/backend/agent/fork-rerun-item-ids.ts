import type { ConversationMessage } from "@openbot/contracts/ipc";

/**
 * Fork (docs/fork/FEATURES.md, vanish-2 V1). A turn that runs again under the same id, as after a
 * restart, gets item ids that its earlier run already used: Claude numbers its progress notes
 * `<turn>:narration:0, 1, …` and Antigravity its replies `<turn>:assistant:<n>` and thoughts
 * `<turn>:thought:<n>` from 0 in each run. The new note then replaced the stored note of the first run
 * (Bot Bot, 21 Nov 2026: three notes of turn cc3ae39e… overwritten after a restart).
 *
 * The earlier run's progress notes: commentary rows of the turn written before this run started. The
 * turn's answer (`<turn>:assistant`) and reasoning (`<turn>:reasoning`) keep their ids: the answer of the
 * run is the turn's answer, and the history import matches both by those ids.
 */
export function earlierRunNoteIds(
  stored: readonly ConversationMessage[],
  turnId: string,
  runStartedAt: number,
): Set<string> {
  const ids = new Set<string>();
  for (const message of stored) {
    if (message.turnId !== turnId || message.author !== "assistant" || message.itemType !== "commentary") continue;
    if (message.id === `${turnId}:assistant` || message.id === `${turnId}:reasoning`) continue;
    const createdAt = Date.parse(message.createdAt);
    if (Number.isFinite(createdAt) && createdAt < runStartedAt) ids.add(message.id);
  }
  return ids;
}

/**
 * An id for a new item whose provider id an earlier run took. It keeps the id's form, so a narration
 * row is still one (`:narration:<n>`, `:assistant:<n>`): the number grows by 1000 per run.
 */
export function rerunItemId(id: string, taken: ReadonlySet<string>): string {
  const numbered = /^(.*:)(\d+)$/u.exec(id);
  const base = numbered?.[1] ?? `${id}:`;
  const start = numbered?.[2] === undefined ? 0 : Number(numbered[2]);
  for (let run = 1; ; run += 1) {
    const candidate = `${base}${start + run * 1000}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The stored ids of a running turn's items: an earlier run's note ids map to new ones, once per turn. */
export class TurnRerunItems {
  readonly #turns = new Map<string, { taken: Set<string>; mapped: Map<string, string> }>();

  constructor(readonly readStored: (agentId: string, turnId: string) => readonly ConversationMessage[]) {}

  itemId(agentId: string, turnId: string, runStartedAt: number, itemId: string): string {
    let turn = this.#turns.get(turnId);
    if (!turn) {
      turn = { taken: earlierRunNoteIds(this.readStored(agentId, turnId), turnId, runStartedAt), mapped: new Map() };
      this.#turns.set(turnId, turn);
    }
    const mapped = turn.mapped.get(itemId);
    if (mapped !== undefined) return mapped;
    if (!turn.taken.has(itemId)) return itemId;
    const next = rerunItemId(itemId, turn.taken);
    turn.taken.add(next);
    turn.mapped.set(itemId, next);
    return next;
  }

  endTurn(turnId: string): void {
    this.#turns.delete(turnId);
  }

  clear(): void {
    this.#turns.clear();
  }
}

/**
 * Fork (docs/fork/FEATURES.md, vanish-2 V2): the row a reply's next chunk goes into when the live
 * snapshot does not hold it: the stored copy while it is still being written, so the chunk is added to
 * the stored text instead of replacing it.
 */
export function storedStreamingRow(
  stored: readonly ConversationMessage[],
  itemId: string,
): ConversationMessage | undefined {
  const row = stored.find((message) => message.id === itemId && message.status === "streaming");
  return row ? { ...row } : undefined;
}
