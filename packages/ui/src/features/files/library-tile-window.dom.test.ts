import { createRoot, createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createLibraryTileWindow, LIBRARY_TILE_BATCH } from "./library-tile-window";

// Fork (docs/fork/FEATURES.md, perf-pages): opening the Library drew all of a server's files at once.

describe("the Library draws its tiles a batch at a time", () => {
  it("draws the first batch, then the next one when scrolled near the end, until all are drawn", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    /** Runs the frames asked for so far (one frame of the app), not the ones they ask for. */
    const runFrames = () => {
      for (const frame of frames.splice(0)) frame(0);
      flush();
    };
    const items = Array.from({ length: 200 }, (_, index) => index);
    const scroller = document.createElement("div");
    document.body.append(scroller);
    const box = { scrollTop: 0, scrollHeight: 3000, clientHeight: 800 };
    Object.defineProperty(scroller, "scrollTop", { get: () => box.scrollTop });
    Object.defineProperty(scroller, "scrollHeight", { get: () => box.scrollHeight });
    Object.defineProperty(scroller, "clientHeight", { get: () => box.clientHeight });
    const [search, setSearch] = createSignal("");
    const tiles = createRoot(() => createLibraryTileWindow({ items: () => items, restart: search }));
    flush();
    expect(tiles.visible()).toHaveLength(LIBRARY_TILE_BATCH);
    tiles.attach(scroller);
    runFrames();
    expect(tiles.visible()).toHaveLength(LIBRARY_TILE_BATCH);
    box.scrollTop = 1500;
    scroller.dispatchEvent(new Event("scroll"));
    runFrames();
    expect(tiles.visible()).toHaveLength(LIBRARY_TILE_BATCH * 2);
    box.scrollHeight = 6000;
    runFrames();
    expect(tiles.visible()).toHaveLength(LIBRARY_TILE_BATCH * 2);
    box.scrollHeight = 100_000;
    box.scrollTop = 100_000 - 800;
    scroller.dispatchEvent(new Event("scroll"));
    for (let index = 0; index < 10; index += 1) runFrames();
    expect(tiles.visible()).toHaveLength(200);
    setSearch("a");
    flush();
    expect(tiles.visible()).toHaveLength(LIBRARY_TILE_BATCH);
    scroller.remove();
    vi.unstubAllGlobals();
  });
});
