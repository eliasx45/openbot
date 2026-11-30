import { describe, expect, it } from "vitest";
import {
  type ChatReadingPosition,
  chatScrollMemoryKey,
  createChatScrollMemory,
  decodeChatScrollMemory,
  keptMessageCount,
  readingPositionAt,
  readingPositionPlace,
  readingPositionRow,
} from "./chat-scroll-memory";

// Fork (docs/fork/FEATURES.md #165): where the reader stopped in each chat.
function fakeStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

function manualTimers() {
  const runs: (() => void)[] = [];
  return {
    runs,
    schedule: (run: () => void) => {
      runs.push(run);
      return () => runs.splice(runs.indexOf(run), 1);
    },
    runAll: () => {
      for (const run of runs.splice(0)) run();
    },
  };
}

const position = (rowKey: string, offset = 40, nextKeys: string[] = []): ChatReadingPosition =>
  readingPositionAt(rowKey, offset, nextKeys, 1);

describe("chat scroll memory", () => {
  it("remembers a reading position per chat and forgets it when the reader is back at the latest", () => {
    const memory = createChatScrollMemory({ storage: () => undefined, schedule: manualTimers().schedule });
    const atlas = chatScrollMemoryKey("local", "agent-atlas");
    memory.remember(atlas, position("m-120", 312.25, ["m-121", "m-122"]));
    expect(memory.get(atlas)).toEqual({ rowKey: "m-120", offset: 312.3, nextKeys: ["m-121", "m-122"], savedAt: 1 });
    expect(memory.get(chatScrollMemoryKey("local", "agent-nova"))).toBeUndefined();
    memory.forget(atlas);
    expect(memory.get(atlas)).toBeUndefined();
  });

  it("keeps a thread's place apart from the main chat's", () => {
    expect(chatScrollMemoryKey("local", "a", "task-1")).not.toBe(chatScrollMemoryKey("local", "a"));
    expect(chatScrollMemoryKey("local", "a", null)).toBe(chatScrollMemoryKey("local", "a"));
  });

  it("saves to storage once after a burst of scrolls, and a new session reads it back", () => {
    const storage = fakeStorage();
    const timers = manualTimers();
    const memory = createChatScrollMemory({ storage: () => storage, schedule: timers.schedule });
    for (let offset = 0; offset < 50; offset += 1) memory.remember("local:a", position("m-7", offset));
    expect(timers.runs).toHaveLength(1);
    expect(storage.items.size).toBe(0);
    timers.runAll();
    const next = createChatScrollMemory({ storage: () => storage, schedule: manualTimers().schedule });
    expect(next.get("local:a")?.rowKey).toBe("m-7");
    expect(next.get("local:a")?.offset).toBe(49);
  });

  it("writes at once on flush, as the window closes", () => {
    const storage = fakeStorage();
    const timers = manualTimers();
    const memory = createChatScrollMemory({ storage: () => storage, schedule: timers.schedule });
    memory.remember("local:a", position("m-1"));
    memory.flush();
    expect(timers.runs).toHaveLength(0);
    expect(decodeChatScrollMemory(storage.items.values().next().value ?? null).get("local:a")?.rowKey).toBe("m-1");
  });

  it("does not save again for the same place", () => {
    const timers = manualTimers();
    const memory = createChatScrollMemory({ storage: () => fakeStorage(), schedule: timers.schedule });
    memory.remember("local:a", position("m-1", 10));
    timers.runAll();
    memory.remember("local:a", position("m-1", 10.2));
    expect(timers.runs).toHaveLength(0);
  });

  it("keeps only the chats read last", () => {
    const memory = createChatScrollMemory({ storage: () => undefined, limit: 3, schedule: manualTimers().schedule });
    for (const chat of ["a", "b", "c"]) memory.remember(chat, position(`m-${chat}`));
    memory.remember("a", position("m-a2"));
    memory.remember("d", position("m-d"));
    expect(memory.get("b")).toBeUndefined();
    expect(memory.get("a")?.rowKey).toBe("m-a2");
    expect(memory.get("c")?.rowKey).toBe("m-c");
    expect(memory.get("d")?.rowKey).toBe("m-d");
  });

  it("ignores stored data it cannot read", () => {
    expect(decodeChatScrollMemory("not json").size).toBe(0);
    expect(decodeChatScrollMemory('{"a":1}').size).toBe(0);
    const decoded = decodeChatScrollMemory(
      JSON.stringify([
        ["ok", { rowKey: "m-1", offset: 4, nextKeys: ["m-2", 3], savedAt: 9 }],
        ["bad-offset", { rowKey: "m-1", offset: "4", savedAt: 9 }],
        ["no-key", { offset: 4, savedAt: 9 }],
        [7, { rowKey: "m-1", offset: 4, savedAt: 9 }],
      ]),
    );
    expect([...decoded.keys()]).toEqual(["ok"]);
    expect(decoded.get("ok")?.nextKeys).toEqual(["m-2"]);
  });

  it("works on with a storage that throws", () => {
    const memory = createChatScrollMemory({
      storage: () => ({
        getItem: () => {
          throw new Error("denied");
        },
        setItem: () => {
          throw new Error("full");
        },
      }),
      schedule: manualTimers().schedule,
    });
    memory.remember("local:a", position("m-1"));
    expect(() => memory.flush()).not.toThrow();
    expect(memory.get("local:a")?.rowKey).toBe("m-1");
  });
});

describe("placing a remembered reading position", () => {
  const rows = ["m-1", "m-2", "m-3", "m-4"];
  const indexOf = (key: string) => (rows.includes(key) ? rows.indexOf(key) : undefined);

  it("puts the remembered row at the top edge, as far into it as before", () => {
    const place = readingPositionPlace(position("m-3", 75), indexOf, (index) => ({ top: index * 500, drawn: true }));
    expect(place).toEqual({ kind: "place", index: 2, scrollTop: 1075, drawn: true });
  });

  it("does not depend on rows that came after it", () => {
    const before = readingPositionPlace(position("m-2", 30), indexOf, (index) => ({ top: index * 400, drawn: true }));
    rows.push("m-5", "m-6");
    const after = readingPositionPlace(position("m-2", 30), indexOf, (index) => ({ top: index * 400, drawn: true }));
    rows.splice(4);
    expect(after).toEqual(before);
  });

  it("places a row not drawn yet by its estimated start and says it is not exact yet", () => {
    const place = readingPositionPlace(position("m-4", 10), indexOf, () => ({ top: 900, drawn: false }));
    expect(place).toEqual({ kind: "place", index: 3, scrollTop: 910, drawn: false });
  });

  it("opens at the next remembered row when that row is gone", () => {
    const place = readingPositionPlace(position("gone", 200, ["also-gone", "m-2"]), indexOf, (index) => ({
      top: index * 100,
      drawn: true,
    }));
    expect(place).toEqual({ kind: "place", index: 1, scrollTop: 100, drawn: true });
  });

  it("reports a row that is not loaded, and waits for a row with no position yet", () => {
    expect(readingPositionPlace(position("m-older"), indexOf, () => ({ top: 0, drawn: true }))).toEqual({
      kind: "missing",
    });
    expect(readingPositionPlace(position("m-1"), indexOf, () => ({ top: undefined, drawn: false }))).toEqual({
      kind: "wait",
    });
  });
  it("names the row to open at before any row is drawn, for the virtualizer's first draw", () => {
    expect(readingPositionRow(position("m-3", 75), indexOf)).toEqual({ index: 2, offset: 75 });
    expect(readingPositionRow(position("gone", 200, ["m-4"]), indexOf)).toEqual({ index: 3, offset: 0 });
    expect(readingPositionRow(position("m-older"), indexOf)).toBeUndefined();
  });
});

describe("rows a closed chat keeps", () => {
  const messages = Array.from({ length: 300 }, (_, index) => ({ id: `m-${index}` }));

  it("keeps the latest page when the reader left at the latest", () => {
    expect(keptMessageCount(messages, 50)).toBe(50);
    expect(keptMessageCount(messages, 50, "not-loaded")).toBe(50);
  });

  it("keeps the rows from just above where the reader stopped", () => {
    expect(keptMessageCount(messages, 50, "m-200")).toBe(110);
    expect(keptMessageCount(messages, 50, "m-290")).toBe(50);
  });

  it("drops a place too far back rather than keep a huge chat in memory", () => {
    const long = Array.from({ length: 1000 }, (_, index) => ({ id: `m-${index}` }));
    expect(keptMessageCount(long, 50, "m-100")).toBe(50);
  });
});
