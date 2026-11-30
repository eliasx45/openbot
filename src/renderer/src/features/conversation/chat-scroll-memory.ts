import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

/**
 * Fork (docs/fork/FEATURES.md #165): where the reader stopped in each chat. A chat left at its latest
 * message has no entry and opens at its latest again; a chat left higher up keeps the row at the top edge
 * of the view (by message id) and how far into that row the view began, so new rows at the end, rows
 * drawn or measured again, and a page loaded later do not change the place it opens at.
 *
 * Kept for the session in memory and, capped to the chats read last, in localStorage across restarts.
 */
export interface ChatReadingPosition {
  /** The id of the message whose row held the top edge of the view. */
  rowKey: string;
  /** How far below the top of that row the view began, in px. */
  offset: number;
  /** The rows after it, in order: the place to open at when that row is gone (grouped or deleted). */
  nextKeys: readonly string[];
  savedAt: number;
}

export interface ChatScrollMemoryStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "openbot:chat-reading-positions-v1";
const CHAT_SCROLL_MEMORY_LIMIT = 200;
const SAVE_DELAY_MS = 600;
const NEXT_KEYS = 3;

export function chatScrollMemoryKey(serverId: string, ownerId: string, threadId?: string | null): string {
  return threadId ? `${serverId}:${ownerId}#${threadId}` : `${serverId}:${ownerId}`;
}

function decodePosition(value: unknown): ChatReadingPosition | undefined {
  if (!isDynamicRecord(value) || !isString(value.rowKey) || typeof value.offset !== "number") return undefined;
  if (!Number.isFinite(value.offset) || typeof value.savedAt !== "number") return undefined;
  const nextKeys = Array.isArray(value.nextKeys) ? value.nextKeys.filter(isString).slice(0, NEXT_KEYS) : [];
  return { rowKey: value.rowKey, offset: value.offset, nextKeys, savedAt: value.savedAt };
}

function decodePositions(value: unknown): Map<string, ChatReadingPosition> {
  const positions = new Map<string, ChatReadingPosition>();
  if (!Array.isArray(value)) return positions;
  for (const entry of value) {
    if (!Array.isArray(entry) || !isString(entry[0])) continue;
    const position = decodePosition(entry[1]);
    if (position) positions.set(entry[0], position);
  }
  return positions;
}

export function decodeChatScrollMemory(text: string | null): Map<string, ChatReadingPosition> {
  if (!text) return new Map();
  try {
    return decodePositions(JSON.parse(text));
  } catch {
    return new Map();
  }
}

function samePosition(left: ChatReadingPosition | undefined, right: ChatReadingPosition): boolean {
  return (
    left !== undefined &&
    left.rowKey === right.rowKey &&
    Math.abs(left.offset - right.offset) < 0.5 &&
    left.nextKeys.length === right.nextKeys.length &&
    left.nextKeys.every((key, index) => key === right.nextKeys[index])
  );
}

export function createChatScrollMemory(options: {
  storage: () => ChatScrollMemoryStorage | undefined;
  limit?: number;
  schedule?: (run: () => void, ms: number) => () => void;
}) {
  const limit = options.limit ?? CHAT_SCROLL_MEMORY_LIMIT;
  const schedule =
    options.schedule ??
    ((run: () => void, ms: number) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    });
  let positions: Map<string, ChatReadingPosition> | undefined;
  let cancelSave: (() => void) | undefined;

  const loaded = (): Map<string, ChatReadingPosition> => {
    if (positions) return positions;
    try {
      positions = decodeChatScrollMemory(options.storage()?.getItem(STORAGE_KEY) ?? null);
    } catch {
      positions = new Map();
    }
    return positions;
  };

  const save = (): void => {
    cancelSave = undefined;
    try {
      options.storage()?.setItem(STORAGE_KEY, JSON.stringify([...loaded()]));
    } catch {
      // A full or unavailable storage keeps the positions for this session only.
    }
  };
  const saveSoon = (): void => {
    cancelSave ??= schedule(save, SAVE_DELAY_MS);
  };

  return {
    get(chat: string): ChatReadingPosition | undefined {
      return loaded().get(chat);
    },
    remember(chat: string, position: ChatReadingPosition): void {
      const all = loaded();
      if (samePosition(all.get(chat), position)) return;
      // Most recent last, so the cap drops the chats read longest ago.
      all.delete(chat);
      all.set(chat, { ...position, nextKeys: position.nextKeys.slice(0, NEXT_KEYS) });
      while (all.size > limit) {
        const oldest = all.keys().next().value;
        if (oldest === undefined) break;
        all.delete(oldest);
      }
      saveSoon();
    },
    forget(chat: string): void {
      if (loaded().delete(chat)) saveSoon();
    },
    flush(): void {
      if (!cancelSave) return;
      cancelSave();
      save();
    },
  };
}

function windowStorage(): ChatScrollMemoryStorage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

/** The app's one memory of reading positions, shared by every chat view of the window. */
export const chatScrollMemory = createChatScrollMemory({ storage: windowStorage });
if (typeof window !== "undefined") window.addEventListener("pagehide", () => chatScrollMemory.flush());

/** The keys to look for, in order, and how far into the found row the view begins. */
function readingPositionCandidates(position: ChatReadingPosition): { key: string; offset: number }[] {
  return [{ key: position.rowKey, offset: position.offset }, ...position.nextKeys.map((key) => ({ key, offset: 0 }))];
}

export type ReadingPositionPlace =
  /** None of the remembered rows is loaded: load older rows, or open at the latest. */
  | { kind: "missing" }
  /** Scroll to `scrollTop`; `drawn` says whether that row is drawn, so the place is exact. */
  | { kind: "place"; index: number; scrollTop: number; drawn: boolean }
  /** The row is loaded but has no position yet. */
  | { kind: "wait" };

/**
 * Where to scroll so the remembered row is at the top edge of the view, as far into it as before. A row
 * that is not drawn yet is placed by its estimated start, and the caller places it again once drawn.
 */
export function readingPositionPlace(
  position: ChatReadingPosition,
  indexOf: (key: string) => number | undefined,
  rowTop: (index: number) => { top: number | undefined; drawn: boolean },
): ReadingPositionPlace {
  const row = readingPositionRow(position, indexOf);
  if (!row) return { kind: "missing" };
  const { top, drawn } = rowTop(row.index);
  if (top === undefined) return { kind: "wait" };
  return { kind: "place", index: row.index, scrollTop: Math.max(0, top + row.offset), drawn };
}

/**
 * The loaded row to open at (the remembered row, else the first loaded row after it) and how far into it
 * the view begins, or undefined when none of them is loaded.
 */
export function readingPositionRow(
  position: ChatReadingPosition,
  indexOf: (key: string) => number | undefined,
): { index: number; offset: number } | undefined {
  for (const candidate of readingPositionCandidates(position)) {
    const index = indexOf(candidate.key);
    if (index !== undefined) return { index, offset: candidate.offset };
  }
  return undefined;
}

/** The reading position of a view whose top edge is `offset` px into the row of `rowKey`. */
export function readingPositionAt(
  rowKey: string,
  offset: number,
  nextKeys: readonly string[],
  now: number,
): ChatReadingPosition {
  return {
    rowKey,
    offset: Math.max(0, Math.round(offset * 10) / 10),
    nextKeys: nextKeys.slice(0, NEXT_KEYS),
    savedAt: now,
  };
}

/** Fork (docs/fork/FEATURES.md #165): rows kept above where the reader stopped, and at most this many in all. */
const READING_ROWS_ABOVE = 10;
const READING_ROWS_KEPT = 400;

/**
 * How many of the newest messages a closed chat keeps: its latest page, or the rows from just above where
 * the reader stopped, so the chat opens there again without loading older pages first.
 */
export function keptMessageCount(messages: readonly { id: string }[], pageSize: number, readingRowId?: string): number {
  const start = readingRowId ? messages.findIndex((message) => message.id === readingRowId) : -1;
  if (start < 0) return pageSize;
  const kept = messages.length - Math.max(0, start - READING_ROWS_ABOVE);
  return kept > READING_ROWS_KEPT ? pageSize : Math.max(pageSize, kept);
}
