import { createFrameBudget, rowsToDraw } from "@openbot/ui/features/conversation/chat-row-batches";
import { createChatRowSizeCache } from "@openbot/ui/features/conversation/createChatVirtualizer";
import { describe, expect, it } from "vitest";

const rows = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, offset) => ({ key: `row-${first + offset}`, index: first + offset }));

const keys = (list: readonly { key: string }[]) => list.map((row) => row.key);

describe("the rows a long chat draws in one frame", () => {
  it("draws every wanted row while the view is not known yet", () => {
    const batch = rowsToDraw(rows(40, 49), new Set(), undefined, 0);
    expect(keys(batch.rows)).toEqual(keys(rows(40, 49)));
    expect(batch.waiting).toEqual([]);
  });

  it("draws the rows in view at once and lets the rows around them wait", () => {
    const batch = rowsToDraw(rows(10, 20), new Set(), { first: 13, last: 16 }, 0);
    expect(keys(batch.rows)).toEqual(keys(rows(13, 16)));
    expect(keys(batch.waiting)).toEqual(["row-17", "row-12", "row-18", "row-11", "row-19", "row-10", "row-20"]);
  });

  it("keeps the rows it drew before, also out of view", () => {
    const drawn = new Set(["row-10", "row-11"]);
    const batch = rowsToDraw(rows(10, 20), drawn, { first: 15, last: 16 }, 0);
    expect(keys(batch.rows)).toEqual(["row-10", "row-11", "row-15", "row-16"]);
  });

  it("adds the nearest waiting rows first when a frame has room", () => {
    const drawn = new Set(keys(rows(13, 16)));
    const batch = rowsToDraw(rows(10, 20), drawn, { first: 13, last: 16 }, 2);
    expect(keys(batch.rows)).toEqual(["row-12", "row-13", "row-14", "row-15", "row-16", "row-17"]);
    expect(batch.waiting).toHaveLength(5);
  });

  it("lets the rows in view wait too while the chat opens, the latest first", () => {
    const batch = rowsToDraw(rows(95, 99), new Set(), { first: 96, last: 99 }, 1, { viewWaits: true });
    expect(keys(batch.rows)).toEqual(["row-99"]);
    expect(keys(batch.waiting)).toEqual(["row-98", "row-97", "row-96", "row-95"]);
    expect(batch.waitingInView).toBe(3);
  });

  it("reports zero waitingInView once all rows in view are drawn, even while overscan waits", () => {
    const drawn = new Map(keys(rows(96, 99)).map((key) => [key, true]));
    const batch = rowsToDraw(rows(94, 99), drawn, { first: 96, last: 99 }, 0, { viewWaits: true });
    expect(keys(batch.rows)).toEqual(keys(rows(96, 99)));
    expect(keys(batch.waiting)).toEqual(["row-95", "row-94"]);
    expect(batch.waitingInView).toBe(0);
  });

  it("draws the rows above first while the reader scrolls up into an older page", () => {
    const drawn = new Set(keys(rows(60, 63)));
    const batch = rowsToDraw(rows(9, 70), drawn, { first: 60, last: 63 }, 0, { towardsStart: true });
    expect(keys(batch.rows)).toEqual(keys(rows(60, 63)));
    expect(batch.waiting[0]?.key).toBe("row-59");
    expect(batch.waiting[1]?.key).toBe("row-64");
    expect(batch.waitingInView).toBe(0);
  });
});

describe("the bounded LRU row-size cache", () => {
  it("remembers heights for the same width (within 1px) and invalidates on resize", () => {
    const cache = createChatRowSizeCache(4);
    cache.set("row-1", 600, 184);
    expect(cache.get("row-1", 600)).toBe(184);
    expect(cache.get("row-1", 601)).toBe(184);
    expect(cache.get("row-1", 0)).toBe(184);
    expect(cache.get("row-1", 420)).toBeUndefined();
  });

  it("evicts the least-recently-used entry when over capacity", () => {
    const cache = createChatRowSizeCache(2);
    cache.set("row-1", 600, 100);
    cache.set("row-2", 600, 200);
    expect(cache.get("row-1", 600)).toBe(100);
    cache.set("row-3", 600, 300);
    expect(cache.size).toBe(2);
    expect(cache.get("row-1", 600)).toBe(100);
    expect(cache.get("row-2", 600)).toBeUndefined();
    expect(cache.get("row-3", 600)).toBe(300);
  });

  it("ignores invalid widths and non-positive sizes", () => {
    const cache = createChatRowSizeCache(4);
    cache.set("row-1", 1, 100);
    cache.set("row-2", 600, 0);
    cache.set("row-3", 600, Number.NaN);
    expect(cache.size).toBe(0);
  });
});

describe("the time a frame gives to waiting rows", () => {
  function clock() {
    let now = 0;
    return { now: () => now, set: (value: number) => (now = value) };
  }

  it("gives room until the frame used its budget", () => {
    const time = clock();
    const budget = createFrameBudget(time.now, 8, 2);
    budget.start(0);
    expect(budget.hasRoom()).toBe(true);
    time.set(5);
    expect(budget.hasRoom()).toBe(true);
    time.set(9);
    expect(budget.hasRoom()).toBe(false);
  });

  it("skips a frame that other work already filled, but never more than the limit in a row", () => {
    const time = clock();
    const budget = createFrameBudget(time.now, 8, 2);
    const frame = (start: number, spent: number) => {
      budget.start(start);
      time.set(start + spent);
      return budget.hasRoom();
    };
    expect(frame(0, 12)).toBe(false);
    expect(frame(16, 12)).toBe(false);
    expect(frame(32, 12)).toBe(true);
    expect(frame(48, 12)).toBe(false);
  });

  it("starts each frame with a fresh budget", () => {
    const time = clock();
    const budget = createFrameBudget(time.now, 8, 2);
    budget.start(0);
    time.set(20);
    expect(budget.hasRoom()).toBe(false);
    budget.start(20);
    expect(budget.hasRoom()).toBe(true);
  });
});
