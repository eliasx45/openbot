// Fork (docs/fork/FEATURES.md, "The launcher reads on any background", fork #194): a launcher menu opens only once
// the window has grown to hold it, and the window shrinks back after the menu's exit.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LauncherMenuRoom } from "./launcher-menu-room";

function setup() {
  const grown: boolean[] = [];
  const ready: boolean[] = [];
  let settle: (() => void) | undefined;
  const room = new LauncherMenuRoom({
    grow: async (withRoom) => {
      grown.push(withRoom);
      return withRoom ? 500 : 200;
    },
    settle: () =>
      new Promise<void>((done) => {
        settle = done;
      }),
    ready: (next) => ready.push(next),
    releaseMs: 180,
  });
  return { room, grown, ready, settle: () => settle?.() };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("launcher menu room", () => {
  it("opens a menu only after the window has grown and settled", async () => {
    const { room, grown, ready, settle } = setup();
    room.want(true);
    await flush();
    expect(grown).toEqual([true]);
    expect(ready).toEqual([]);
    settle();
    await flush();
    expect(ready).toEqual([true]);
    expect(room.ready).toBe(true);
  });

  it("closes at once and shrinks the window after the exit", async () => {
    const { room, grown, ready, settle } = setup();
    room.want(true);
    await flush();
    settle();
    await flush();
    room.want(false);
    expect(ready).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(100);
    expect(grown).toEqual([true]);
    await vi.advanceTimersByTimeAsync(100);
    expect(grown).toEqual([true, false]);
  });

  it("a menu that opens again before the shrink never shrinks the window", async () => {
    const { room, grown, ready, settle } = setup();
    room.want(true);
    await flush();
    settle();
    await flush();
    room.want(false);
    room.want(true);
    await flush();
    expect(grown).toEqual([true, true]);
    settle();
    await flush();
    await vi.advanceTimersByTimeAsync(400);
    expect(grown).toEqual([true, true]);
    expect(ready.at(-1)).toBe(true);
  });

  it("a close before the window has grown never shows the menu", async () => {
    const { room, ready, settle } = setup();
    room.want(true);
    await flush();
    room.want(false);
    settle();
    await flush();
    expect(ready).toEqual([]);
    expect(room.ready).toBe(false);
  });
});
