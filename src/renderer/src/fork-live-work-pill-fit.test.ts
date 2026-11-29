import { fitPillCount, PILL_FIT_SLACK } from "@openbot/ui/features/conversation/live-work-pill-fit";
import { describe, expect, it } from "vitest";

// Fork (docs/fork/FEATURES.md #144): the subagent pills fill one line above the composer.
const base = { gap: 6, moreWidth: 40, slack: PILL_FIT_SLACK, previous: undefined };

describe("the pill line", () => {
  it("shows every pill when all fit, with no +N pill", () => {
    expect(fitPillCount({ ...base, available: 3 * 106, widths: [100, 100, 100], total: 3 })).toBe(3);
  });

  it("keeps room for the +N pill when some do not fit", () => {
    // 2 pills (212) + "+N" (46) = 258 fit in 300; 3 pills (318) do not.
    expect(fitPillCount({ ...base, available: 300, widths: [100, 100, 100], total: 3 })).toBe(2);
  });

  it("counts the running subagents that have no pill drawn", () => {
    expect(fitPillCount({ ...base, available: 1000, widths: [100, 100], total: 30 })).toBe(2);
  });

  it("shows no pill when not even one fits next to the +N pill", () => {
    expect(fitPillCount({ ...base, available: 120, widths: [100, 100], total: 2 })).toBe(0);
  });

  it("takes a pill back onto the line only with some room to spare", () => {
    const widths = [100, 100, 100];
    // 3 pills need exactly 318: a line of 320 has the room, but not the slack, so the count stays 2.
    expect(fitPillCount({ ...base, available: 320, widths, total: 3, previous: 2 })).toBe(2);
    expect(fitPillCount({ ...base, available: 318 + PILL_FIT_SLACK, widths, total: 3, previous: 2 })).toBe(3);
  });

  it("drops a pill at once when the line gets too short", () => {
    expect(fitPillCount({ ...base, available: 250, widths: [100, 100, 100], total: 3, previous: 3 })).toBe(1);
  });

  it("does not flip while an elapsed time changes the width of a pill by a few pixels", () => {
    const counts: number[] = [];
    let previous: number | undefined;
    for (const width of [104, 105, 104, 106, 104, 105, 104]) {
      previous = fitPillCount({ ...base, available: 322, widths: [100, 100, width], total: 3, previous });
      counts.push(previous);
    }
    expect(counts).toEqual([3, 2, 2, 2, 2, 2, 2]);
  });
});
