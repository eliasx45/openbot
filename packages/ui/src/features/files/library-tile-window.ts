import { type Accessor, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";

/**
 * Fork (perf-pages): the Library draws its tiles a batch at a time. Opening it drew every file of the server at once
 * (about 2,000 tiles, 16,000 elements and a menu per tile in a profile like Elias's): a 0.9-1.1 s freeze on every
 * open and 140 ms to close. Now it draws the first batch, and the next one each time the reader scrolls within two
 * screens of the end, one batch per frame, until every file is drawn.
 */
export const LIBRARY_TILE_BATCH = 48;

export function createLibraryTileWindow<T>(options: {
  items: Accessor<readonly T[]>;
  /** A new place, search or filter starts again at the first batch. */
  restart: Accessor<unknown>;
  batch?: number;
}) {
  const batch = options.batch ?? LIBRARY_TILE_BATCH;
  const [limit, setLimit] = createSignal(batch);
  let scroller: HTMLElement | undefined;
  let frame = 0;
  createEffect(options.restart, () => {
    setLimit(batch);
    schedule();
  });
  createEffect(
    () => options.items().length,
    () => schedule(),
  );
  const visible = createMemo(() => {
    const all = options.items();
    const count = limit();
    return all.length <= count ? all : all.slice(0, count);
  });
  function grow(): void {
    frame = 0;
    if (!scroller?.isConnected) return;
    const count = untrack(limit);
    if (count >= untrack(options.items).length) return;
    const left = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (left > scroller.clientHeight * 2) return;
    setLimit(count + batch);
    schedule();
  }
  function schedule(): void {
    if (frame === 0 && typeof requestAnimationFrame === "function") frame = requestAnimationFrame(grow);
  }
  function detach(): void {
    scroller?.removeEventListener("scroll", schedule);
    scroller = undefined;
  }
  onCleanup(() => {
    detach();
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
  });
  return {
    visible,
    /** The element that scrolls the tiles. */
    attach(element: HTMLElement): void {
      if (scroller === element) return;
      detach();
      scroller = element;
      element.addEventListener("scroll", schedule, { passive: true });
      schedule();
    },
    /** Draws at least `count` tiles (a picture the lightbox moved to, a tile to scroll to). */
    reach(count: number): void {
      if (count > untrack(limit)) setLimit(Math.ceil(count / batch) * batch);
    },
  };
}
