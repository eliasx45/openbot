import {
  defaultRangeExtractor,
  elementScroll,
  measureElement as measureRowElement,
  observeElementOffset,
  observeElementRect,
  type Range,
  type VirtualItem,
  Virtualizer,
} from "@tanstack/virtual-core";
import { createEffect, createSignal, createStore, flush, onCleanup, onSettled, untrack } from "solid-js";
import { formerFirstKey, keepsViewOnResize, type RowResize } from "./chat-resize-anchor";
import { createFrameBudget, type RowBatch, type RowsInView, rowsToDraw } from "./chat-row-batches";
import { CHAT_ROW_CONTENT_EVENT } from "./chat-row-content";
import { type ChatRowSizeCache, createChatRowSizeCache } from "./chat-row-size-cache";
import { keepRecentChatImage } from "./recent-chat-images";

export { type ChatRowSizeCache, createChatRowSizeCache };

interface ChatVirtualizerOptions<TScrollElement extends Element, TItemElement extends Element> {
  count: () => number;
  getScrollElement: () => TScrollElement | null;
  estimateSize: (index: number) => number;
  getItemKey: (index: number) => string | number;
  scrollMargin: () => number;
  sizeCache?: ChatRowSizeCache;
  keptIndexes?: () => readonly number[];
  stickToLatest?: () => boolean;
  followLatest?: (element: TScrollElement) => void;
  /**
   * Fork (hyper-smooth): the chat placed the view itself in this frame (a new reply at its start). It
   * places it again with the final layout instead of a kept-view restore; true when it did.
   */
  placesView?: (element: TScrollElement) => boolean;
  onChange?: (virtualizer: Virtualizer<TScrollElement, TItemElement>) => void;
  drawsAllRows?: () => boolean;
  /**
   * Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the list opens (a chat
   * switch). The rows in view are drawn, measured and placed in the switch's own task, so the first frame
   * after the click can show them where they stay.
   */
  opening?: () => boolean;
  /**
   * Fork (docs/fork/FEATURES.md #165): where a list that replaced another one (a chat switch) opens: a row
   * and how far into it the view begins. Undefined opens it at the latest (with `stickToLatest`).
   */
  openAt?: (() => { index: number; offset: number } | undefined) | undefined;
  /**
   * Fork (docs/fork/FEATURES.md #165, "Chat switch shows the chat in the next frame"): a switched list drew the
   * rows of its view (at `openAt`, or at the latest) and measured them, in the switch's task.
   */
  openedAt?: (() => void) | undefined;
  /**
   * Fork (perf-streaming): the rows are drawn this many px below their place (a growth slide, chat-bottom-slide.ts).
   * The rows that this shows above the view stay drawn, so the slide does not open a blank gap at the top.
   */
  drawnBelowBy?: (() => number) | undefined;
}

export interface ChatVirtualizer<TItemElement extends Element> {
  getVirtualItems: () => VirtualItem[];
  getTotalSize: () => number;
  measureElement: (element: TItemElement | null) => void;
  scrollMargin: () => number;
  itemStart: (index: number) => number | undefined;
  itemOffset: (index: number) => number | undefined;
  scrollToIndex: (index: number, options?: { smooth?: boolean }) => void;
  scrollToOffset: (offset: number) => void;
  /**
   * Fork (hyper-smooth): the chat moved `scrollTop` itself in this layout (a new reply placed at its
   * start). The virtualizer takes that offset as its own, so a kept-view restore in the same frame does
   * not move the chat back before the scroll event arrives.
   */
  noteScrolledTo: (offset: number) => void;
  /**
   * Fork (docs/fork/FEATURES.md, "perf-scroll"): the view is more than `JUMP_FAR_VIEWS` views above the latest
   * and the chat follows the latest again (the caller set it): places the view at the latest now, with the latest
   * rows drawn and measured in this task, instead of a smooth scroll that draws every row on the way. False when
   * the latest is near (the caller scrolls there smoothly).
   */
  jumpToLatest: () => boolean;
  /** Fork (perf-streaming): works out the drawn rows again (a growth slide started: see `drawnBelowBy`). */
  redrawRows: () => void;
  /**
   * Fork (docs/fork/FEATURES.md, "vanishing-text"): the view is more than `JUMP_FAR_VIEWS` views below the start
   * (Home): draws and measures the first rows in this task, then puts the view there, so the next frame shows
   * them. False when the start is near (the browser scrolls there itself).
   */
  jumpToStart: () => boolean;
  noteOpeningScrollWrite: () => void;
}

const INITIAL_VIEW_HEIGHT = 600;
const LATEST_ROWS_FIRST = 10;
const SCROLL_END_THRESHOLD = 80;
const OVERSCAN_ROWS = 1;
/** Fork (vanishing-text): rows this many views above and below the view are drawn ahead (`withRowsNearView`). */
const OVERSCAN_VIEWS = 1;
/** Fork (vanishing-text): a drawn row is let go only this many views away from the view. */
const KEEP_VIEWS = 2;
/** Fork (vanishing-text): an ahead row is built only while the idle period has this much time left. */
const AHEAD_ROW_IDLE_MS = 4;
interface IdleHandle {
  cancel: () => void;
}
const requestIdle = (run: (deadline: IdleDeadline) => void): IdleHandle => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run);
    return { cancel: () => cancelIdleCallback(id) };
  }
  const timer = setTimeout(() => run({ didTimeout: false, timeRemaining: () => 8 }), 16);
  return { cancel: () => clearTimeout(timer) };
};
const ROW_FRAME_BUDGET_MS = 8;
const MAX_SKIPPED_FRAMES = 2;
const MAX_ITEM_SIZE_CACHE = 4096;
const RESIZE_CAUSE_MS = 400;
const JUMP_FAR_VIEWS = 2;

export function createChatVirtualizer<TScrollElement extends Element, TItemElement extends Element>(
  options: ChatVirtualizerOptions<TScrollElement, TItemElement>,
): ChatVirtualizer<TItemElement> {
  const sizeCache = options.sizeCache;
  const estimateCachedSize = (index: number, width: number): number => {
    const cached = sizeCache?.get(options.getItemKey(index), width);
    return cached ?? options.estimateSize(index);
  };
  /**
   * Fork (docs/fork/FEATURES.md, "perf-scroll"): a measured height goes into the chat's size cache after the
   * virtualizer took it. `estimateSize` reads that cache, so a height written before the virtualizer compares
   * it with the row's estimate turned into the estimate itself when a resize earlier in the same
   * ResizeObserver batch recomputed the measurements: the virtualizer then saw no change and did not keep
   * the view, and every row after the first that entered at the top in one frame (a fast scroll up) pushed
   * the chat down by its estimate's error.
   */
  const pendingRowSizes: [VirtualItem["key"], number, number][] = [];
  const rememberRowSize = (key: VirtualItem["key"], width: number, size: number): void => {
    if (!sizeCache) return;
    if (pendingRowSizes.length === 0)
      queueMicrotask(() => {
        for (const [pendingKey, pendingWidth, pendingSize] of pendingRowSizes.splice(0))
          sizeCache.set(pendingKey, pendingWidth, pendingSize);
      });
    pendingRowSizes.push([key, width, size]);
  };
  const initialCount = untrack(options.count);
  const [virtualItems, setVirtualItems] = createSignal<VirtualItem[]>(
    untrack(() =>
      latestItems(initialCount, (index) => estimateCachedSize(index, 0), options.getItemKey, options.scrollMargin()),
    ),
  );
  const [totalSize, setTotalSize] = createSignal(
    untrack(() => estimatedTotalSize(initialCount, (index) => estimateCachedSize(index, 0))),
  );
  const [appliedScrollMargin, setAppliedScrollMargin] = createSignal(untrack(options.scrollMargin));
  const stableItems = new Map<VirtualItem["key"], { item: VirtualItem; update: (next: VirtualItem) => void }>();
  const syncScrollEndThreshold = (instance: Virtualizer<TScrollElement, TItemElement>): void => {
    instance.options.scrollEndThreshold = options.stickToLatest?.() === false ? -1 : SCROLL_END_THRESHOLD;
  };
  let prevKeys: VirtualItem["key"][] = [];
  let keyRevision = 0;
  let appliedKeyRevision = -1;
  let itemKey = options.getItemKey;
  let lastMeasuredWidth = 0;
  /** When the list's width last changed: the rows' next resizes are that re-wrap. */
  let widthChangedAt = Number.NEGATIVE_INFINITY;
  let pendingBottomSnap = false;
  let pendingFollowLatest = false;
  /** Fork (docs/fork/FEATURES.md #165): the scroll position a switched list opens at (`openAt`), set once drawn. */
  let pendingOpenScroll: number | undefined;
  /** A switched list drew its view: `openedAt` runs once its new rows are measured (`noteOpened`). */
  let pendingOpened = false;
  /** Fork (perf-scroll): `jumpToLatest` places the view at the latest in the next refresh. */
  let pendingLatestJump = false;
  /** Rows mounted now are measured now (a jump to the latest), as in an opening list. */
  let measuringNow = false;
  let reportScrollOffset: ((offset: number, isScrolling: boolean) => void) | undefined;
  let virtualizerWriteUnread = false;
  const writeScroll = (
    offset: number,
    scroll: Parameters<typeof elementScroll>[1],
    instance: Virtualizer<TScrollElement, TItemElement>,
  ): void => {
    const element = instance.scrollElement;
    const scrollTopBefore = element?.scrollTop;
    elementScroll(offset, scroll, instance);
    if (element && element.scrollTop !== scrollTopBefore) virtualizerWriteUnread = true;
  };
  const virtualizer: Virtualizer<TScrollElement, TItemElement> = new Virtualizer<TScrollElement, TItemElement>({
    count: 0,
    getScrollElement: options.getScrollElement,
    estimateSize: (index: number) => estimateCachedSize(index, lastMeasuredWidth),
    getItemKey: itemKey,
    observeElementRect: (instance, cb) =>
      observeElementRect(instance, (rect) => {
        // Fork (docs/fork/FEATURES.md, "vanishing-text"; the same change as #183): a width change keeps the
        // heights measured at the old width. The rows drawn re-measure themselves (their resize observer), and rows
        // above the middle of the view keep the view where it is. Clearing the heights gave every row its estimate
        // (128 px) at once: the chat drew the rows those estimates put in view, and a window resize showed the
        // empty chat background around the last row until the new rows were measured.
        if (rect.width > 1 && lastMeasuredWidth > 1 && Math.abs(rect.width - lastMeasuredWidth) > 1)
          widthChangedAt = performance.now();
        if (rect.width > 1) lastMeasuredWidth = rect.width;
        cb(rect);
      }),
    observeElementOffset: (instance, report) => {
      reportScrollOffset = report;
      return observeElementOffset(instance, (offset, isScrolling) => {
        virtualizerWriteUnread = false;
        report(offset, isScrolling);
      });
    },
    measureElement: (element, entry, instance) => {
      syncScrollEndThreshold(instance);
      if (!entry) {
        const index = instance.indexFromElement(element);
        const key = instance.options.getItemKey(index);
        const known = instance.itemSizeCache.get(key) ?? sizeCache?.get(key, lastMeasuredWidth);
        if (known !== undefined) return known;
        // Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): a row of an opening
        // list that was never measured is measured now, so the view is placed with its real height before
        // the first frame instead of with an estimate that the resize observer corrects a frame later.
        const size =
          measuringNow || untrack(() => options.opening?.() === true) ? element.getBoundingClientRect().height : 0;
        if (size > 0) {
          const measured = Math.round(size);
          rememberRowSize(key, instance.scrollRect?.width ?? lastMeasuredWidth, measured);
          return measured;
        }
        return instance.measurementsCache[index]?.size ?? instance.options.estimateSize(index);
      }
      const size = measureRowElement(element, entry, instance);
      const width = instance.scrollRect?.width ?? 0;
      if (width > 1) lastMeasuredWidth = Math.round(width);
      if (sizeCache && size > 0) {
        const index = instance.indexFromElement(element);
        if (index >= 0 && index < instance.options.count) {
          rememberRowSize(instance.options.getItemKey(index), width, size);
        }
      }
      pruneItemSizeCache(instance.itemSizeCache, MAX_ITEM_SIZE_CACHE);
      return size;
    },
    scrollToFn: (offset, scroll, instance) => {
      const element = instance.scrollElement;
      if (element && scroll.adjustments !== undefined && options.stickToLatest?.()) {
        // Wait for `flush(() => refresh())` to update the DOM height and row transforms before
        // pinning `scrollTop` atomically in the same microtask, avoiding stale-height bounces.
        pendingFollowLatest = true;
        scheduleRefresh();
        return;
      }
      writeScroll(offset, scroll, instance);
    },
    overscan: OVERSCAN_ROWS,
    anchorTo: "end",
    followOnAppend: "auto",
    scrollEndThreshold: SCROLL_END_THRESHOLD,
    initialRect: { width: 1, height: INITIAL_VIEW_HEIGHT },
  });
  let viewKeptSinceRefresh = false;
  /**
   * Fork (docs/fork/FEATURES.md, "perf-scroll"): what a row's next resize is known to come from (the older
   * page's former first row, a picture or diagram that loaded). Kept for a time, not two frames: at 120 Hz two
   * frames are 17 ms, and the resize observer of a busy frame often reported the row later, so the view moved.
   */
  let olderPageBoundary: string | undefined;
  let boundaryTimer: ReturnType<typeof setTimeout> | undefined;
  const markOlderPageBoundary = (key: string | undefined): void => {
    olderPageBoundary = key;
    if (boundaryTimer !== undefined) clearTimeout(boundaryTimer);
    boundaryTimer =
      key === undefined
        ? undefined
        : setTimeout(() => {
            boundaryTimer = undefined;
            olderPageBoundary = undefined;
          }, RESIZE_CAUSE_MS);
  };
  const loadedMedia = new Map<number, number>();
  let loadedMediaTimer: ReturnType<typeof setTimeout> | undefined;
  const noteLoadedMedia = (event: Event): void => {
    const media = event.target;
    if (media instanceof HTMLImageElement) keepRecentChatImage(media);
    const element = options.getScrollElement();
    if (!(media instanceof Element) || !element) return;
    const row = media.closest("[data-index]");
    if (!row || !element.contains(row)) return;
    const index = Number(row.getAttribute("data-index"));
    if (!Number.isInteger(index)) return;
    const position = media.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    loadedMedia.set(index, Math.min(position, loadedMedia.get(index) ?? position));
    loadedMediaTimer ??= setTimeout(() => {
      loadedMediaTimer = undefined;
      loadedMedia.clear();
    }, RESIZE_CAUSE_MS);
  };
  const rowResize = (item: VirtualItem, firstMeasure: boolean): RowResize => {
    if (firstMeasure) return { kind: "first" };
    if (String(item.key) === olderPageBoundary) {
      markOlderPageBoundary(undefined);
      return { kind: "at", position: item.start };
    }
    const media = loadedMedia.get(item.index);
    return media === undefined ? { kind: "unknown" } : { kind: "at", position: media };
  };
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    // A chat at its latest message stays there while its rows re-wrap to a new width.
    if (performance.now() - widthChangedAt < RESIZE_CAUSE_MS && options.stickToLatest?.()) return true;
    const keep = keepsViewOnResize(
      item,
      { offset: instance.scrollOffset ?? 0, size: instance.scrollRect?.height ?? 0 },
      rowResize(item, !instance.itemSizeCache.has(item.key)),
    );
    if (keep) viewKeptSinceRefresh = true;
    return keep;
  };
  const finishKeptView = (): void => {
    const shouldFollow = pendingFollowLatest;
    pendingFollowLatest = false;
    const element = options.getScrollElement();
    const openScroll = pendingOpenScroll;
    pendingOpenScroll = undefined;
    if (openScroll !== undefined && element && !options.stickToLatest?.()) {
      // The rows of the view are drawn and the list has its height: the view opens there in this task.
      viewKeptSinceRefresh = false;
      if (Math.abs(element.scrollTop - openScroll) >= 0.5) element.scrollTop = openScroll;
      virtualizer.scrollOffset = element.scrollTop;
      noteOpened();
      return;
    }
    if (shouldFollow && element && options.stickToLatest?.()) {
      viewKeptSinceRefresh = false;
      if (options.followLatest) {
        options.followLatest(element);
      } else {
        const bottom = Math.max(0, element.scrollHeight - element.clientHeight);
        if (Math.abs(element.scrollTop - bottom) >= 0.5) element.scrollTop = bottom;
      }
      virtualizer.scrollOffset = element.scrollTop;
      noteOpened();
      return;
    }
    noteOpened();
    if (!viewKeptSinceRefresh) return;
    viewKeptSinceRefresh = false;
    const target = virtualizer.scrollOffset;
    if (!element || target === null || options.stickToLatest?.()) return;
    if (options.placesView?.(element)) {
      virtualizer.scrollOffset = element.scrollTop;
      return;
    }
    if (Math.abs(element.scrollTop - target) > 1) element.scrollTop = target;
  };
  const reportLiveScrollOffset = (element: TScrollElement): void => {
    if (!virtualizerWriteUnread) reportScrollOffset?.(element.scrollTop, virtualizer.isScrolling);
  };
  let refreshQueued = false;
  const unmeasuredRows = new Set<TItemElement>();
  let measureQueued = false;

  const measureNewRows = (): void => {
    measureQueued = false;
    for (const element of unmeasuredRows) if (element.isConnected) virtualizer.measureElement(element);
    unmeasuredRows.clear();
    noteOpened();
  };
  /**
   * Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the switched list's rows in
   * view are drawn and measured (no refresh or measure left queued in this task): the view is where it stays.
   */
  function noteOpened(): void {
    if (!pendingOpened || refreshQueued || measureQueued) return;
    pendingOpened = false;
    untrack(() => options.openedAt?.());
  }

  const rowsInView = (): RowsInView | undefined => {
    const range = virtualizer.range;
    if (!range || range.endIndex < range.startIndex) return undefined;
    return { first: range.startIndex, last: range.endIndex };
  };

  const budget = createFrameBudget(() => performance.now(), ROW_FRAME_BUDGET_MS, MAX_SKIPPED_FRAMES);
  let waitingRows = 0;
  let waitingFrame: number | undefined;

  const stopDrawingWaitingRows = (): void => {
    if (waitingFrame !== undefined) cancelAnimationFrame(waitingFrame);
    waitingFrame = undefined;
  };

  const drawWaitingRows = (frameStart: number): void => {
    waitingFrame = undefined;
    budget.start(frameStart);
    while (waitingRows > 0 && budget.hasRoom()) flush(() => refresh(1));
    measureNewRows();
    if (waitingRows > 0) waitingFrame = requestAnimationFrame(drawWaitingRows);
    else if (waitingAheadRows > 0) scheduleAheadRows();
  };

  /**
   * Fork (vanishing-text): the rows drawn ahead (`withRowsNearView`) are built in the page's idle time, one at a
   * time while the idle period lasts, never in a frame that is busy: a scroll's frames cost what they did, and the
   * rows next to the view are there by the time the reader scrolls on (or the compositor scrolls ahead of a busy
   * page).
   */
  let waitingAheadRows = 0;
  let aheadCallback: IdleHandle | undefined;
  const stopDrawingAheadRows = (): void => {
    aheadCallback?.cancel();
    aheadCallback = undefined;
  };
  const drawAheadRows = (deadline: IdleDeadline): void => {
    aheadCallback = undefined;
    if (waitingRows > 0) return;
    while (waitingAheadRows > 0 && waitingRows === 0 && deadline.timeRemaining() > AHEAD_ROW_IDLE_MS) {
      flush(() => refresh(0, 1));
      measureNewRows();
    }
    if (waitingAheadRows > 0 && waitingRows === 0) scheduleAheadRows();
  };
  const scheduleAheadRows = (): void => {
    aheadCallback ??= requestIdle(drawAheadRows);
  };

  /** Fork (docs/fork/FEATURES.md #165): the scroll position of `openAt`, from the known row heights. */
  const openingScroll = (count: number): number | undefined => {
    const at = count > 0 ? untrack(() => options.openAt?.()) : undefined;
    if (!at || at.index < 0 || at.index >= count) return undefined;
    virtualizer.getTotalSize();
    const start = virtualizer.measurementsCache[at.index]?.start;
    return start === undefined ? undefined : Math.max(0, start + at.offset);
  };

  const refresh = (room = 0, aheadRoom = 0): void => {
    const count = untrack(options.count);
    if (pendingLatestJump) {
      pendingLatestJump = false;
      pendingBottomSnap = false;
      pendingOpenScroll = undefined;
      const viewHeight = virtualizer.scrollRect?.height ?? INITIAL_VIEW_HEIGHT;
      virtualizer.scrollOffset = Math.max(
        0,
        virtualizer.getTotalSize() + virtualizer.options.scrollMargin - viewHeight,
      );
      pendingFollowLatest = true;
    }
    if (pendingBottomSnap) {
      pendingBottomSnap = false;
      const openScroll = openingScroll(count);
      if (openScroll !== undefined) {
        // Fork (docs/fork/FEATURES.md #165): a chat that opens higher up draws the rows of that view now,
        // at their known heights, instead of its latest rows first and the rows of its place a frame later.
        virtualizer.scrollOffset = openScroll;
        pendingOpenScroll = openScroll;
        pendingOpened = true;
      } else if (count > 0 && untrack(() => options.stickToLatest?.() === true)) {
        const viewHeight = virtualizer.scrollRect?.height ?? INITIAL_VIEW_HEIGHT;
        virtualizer.scrollOffset = Math.max(
          0,
          virtualizer.getTotalSize() + virtualizer.options.scrollMargin - viewHeight,
        );
        // Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the latest rows of the
        // view are drawn in this task too, and the view follows the latest once they are measured.
        pendingFollowLatest = true;
        pendingOpened = true;
      }
    }
    const measured = virtualizer.getVirtualItems();
    const wanted =
      measured.length === 0
        ? latestItems(
            count,
            (index) => estimateCachedSize(index, virtualizer.scrollRect?.width ?? 0),
            options.getItemKey,
            untrack(options.scrollMargin),
          )
        : measured;
    const drawsAll = untrack(() => options.drawsAllRows?.() === true);
    // Rows ahead of the view not drawn yet wait for idle time (`drawAheadRows`); drawn ones stay.
    const ahead = drawsAll ? [] : wanted.filter((item) => aheadIndexes.has(item.index) && !stableItems.has(item.key));
    const core = ahead.length === 0 ? wanted : wanted.filter((item) => !ahead.includes(item));
    const batch: RowBatch<VirtualItem> = drawsAll
      ? { rows: [...wanted], waiting: [] }
      : rowsToDraw(core, stableItems, rowsInView(), room, {
          towardsStart: virtualizer.scrollDirection === "backward",
        });
    waitingRows = batch.waiting.length;
    const aheadNow = new Set(nearestAhead(ahead, rowsInView(), virtualizer.scrollDirection).slice(0, aheadRoom));
    waitingAheadRows = ahead.length - aheadNow.size;
    const items =
      aheadNow.size === 0 ? batch.rows : wanted.filter((item) => aheadNow.has(item) || batch.rows.includes(item));
    const activeKeys = new Set(items.map((item) => item.key));
    const nextItems = items.map((item) => {
      const existing = stableItems.get(item.key);
      if (existing) {
        if (!virtualItemsEqual(existing.item, item)) existing.update(item);
        return existing.item;
      }
      const [stored, setStored] = createStore(Object.assign({}, item));
      stableItems.set(item.key, { item: stored, update: (next) => setStored(() => next) });
      return stored;
    });
    for (const key of stableItems.keys()) {
      if (!activeKeys.has(key)) stableItems.delete(key);
    }
    setAppliedScrollMargin(virtualizer.options.scrollMargin);
    setVirtualItems((current) =>
      current.length === nextItems.length && current.every((item, index) => item === nextItems[index])
        ? current
        : nextItems,
    );
    setTotalSize(
      virtualizer.getTotalSize() ||
        estimatedTotalSize(count, (index) => estimateCachedSize(index, virtualizer.scrollRect?.width ?? 0)),
    );
    if (waitingRows > 0) waitingFrame ??= requestAnimationFrame(drawWaitingRows);
    else stopDrawingWaitingRows();
    if (waitingAheadRows > 0 && waitingRows === 0) scheduleAheadRows();
    else if (waitingAheadRows === 0) stopDrawingAheadRows();
  };

  const scheduleRefresh = (): void => {
    if (refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false;
      flush(() => refresh());
      finishKeptView();
    });
  };

  let keptRows: SelectedRows | undefined;
  let keptKeys: readonly [VirtualItem["key"], VirtualItem["key"]] | undefined;
  let keptPageIndexes: readonly number[] = [];

  const drawnIndexes = (range: Range): number[] =>
    untrack(() => options.drawsAllRows?.() === true)
      ? Array.from({ length: range.count }, (_, index) => index)
      : withKeptIndexes(
          withRowsNearView(withRowsAbove(keptRows ? withSelectedRows(range, keptRows) : defaultRangeExtractor(range))),
          keptPageIndexes,
          range.count,
        );
  /**
   * Fork (docs/fork/FEATURES.md, "vanishing-text"): the rows within `OVERSCAN_VIEWS` views above and below the
   * view are drawn too (a few per frame, `rowsToDraw`), and a drawn row stays drawn until it is `KEEP_VIEWS` views
   * away. One row of overscan was a few dozen px with long replies: the compositor scrolls on its own while the
   * page's thread is busy (a wheel fling, Page Up/Down, Home/End, a busy Mac), so the view slid past the last
   * drawn row and showed the empty chat background until the thread caught up, then the rows popped in one per
   * frame. Rows dropped at once at the view's edge were built again (their Markdown) when the reader came back.
   */
  const withRowsNearView = (drawn: number[]): number[] => {
    const first = drawn[0];
    const last = drawn.at(-1);
    const offset = virtualizer.scrollOffset;
    const view = virtualizer.scrollRect?.height ?? 0;
    const rows = virtualizer.measurementsCache;
    aheadIndexes = new Set();
    if (first === undefined || last === undefined || offset === null || view <= 0 || rows.length === 0) return drawn;
    const near = nearRows(rows, offset, view, OVERSCAN_VIEWS);
    const kept = nearRows(rows, offset, view, KEEP_VIEWS);
    let start = Math.min(first, near.first);
    let end = Math.max(last, near.last);
    // Drawn rows further out, up to the keep band, stay while they are still next to the drawn block.
    while (start > kept.first && isDrawnRow(start - 1)) start -= 1;
    while (end < kept.last && isDrawnRow(end + 1)) end += 1;
    if (start === first && end === last) return drawn;
    const indexes = new Set(drawn);
    for (let index = start; index <= end; index += 1) {
      if (indexes.has(index)) continue;
      indexes.add(index);
      aheadIndexes.add(index);
    }
    return [...indexes].sort((left, right) => left - right);
  };
  /** The indexes `withRowsNearView` added to the drawn rows (drawn ahead, in idle time). */
  let aheadIndexes = new Set<number>();
  const isDrawnRow = (index: number): boolean => {
    if (index < 0 || index >= virtualizer.options.count) return false;
    return stableItems.has(virtualizer.options.getItemKey(index));
  };
  const withRowsAbove = (drawn: number[]): number[] => {
    const below = untrack(() => options.drawnBelowBy?.() ?? 0);
    const first = drawn[0];
    if (!(below > 0.5) || first === undefined) return drawn;
    const top = (virtualizer.scrollOffset ?? 0) - below;
    const rows = virtualizer.measurementsCache;
    let start = first;
    while (start > 0 && (rows[start - 1]?.end ?? Number.NEGATIVE_INFINITY) > top) start -= 1;
    if (start === first) return drawn;
    return [...Array.from({ length: first - start }, (_, offset) => start + offset), ...drawn];
  };

  const keepRows = (rows: SelectedRows | undefined): void => {
    if (rows?.[0] === keptRows?.[0] && rows?.[1] === keptRows?.[1]) return;
    keptRows = rows;
    keptKeys = rows && [options.getItemKey(rows[0]), options.getItemKey(rows[1])];
    virtualizer.setOptions({
      ...virtualizer.options,
      rangeExtractor: (range) => drawnIndexes(range),
    });
    scheduleRefresh();
  };

  const selectedRows = (): SelectedRows | undefined => {
    const selection = document.getSelection();
    if (!selection?.rangeCount) return undefined;
    const range = selection.getRangeAt(0);
    let first = Number.POSITIVE_INFINITY;
    let last = -1;
    for (const element of virtualizer.elementsCache.values()) {
      if (!element.isConnected || !range.intersectsNode(element)) continue;
      const index = virtualizer.indexFromElement(element);
      first = Math.min(first, index);
      last = Math.max(last, index);
    }
    return last < 0 ? undefined : [first, last];
  };

  const rowsWithKeys = (keys: readonly [VirtualItem["key"], VirtualItem["key"]], count: number) => {
    let first = -1;
    let last = -1;
    for (let index = 0; index < count; index += 1) {
      const key = options.getItemKey(index);
      if (key === keys[0]) first = index;
      if (key === keys[1]) last = index;
    }
    return first < 0 || last < first ? undefined : ([first, last] as const);
  };

  createEffect(
    () => {
      const count = options.count();
      const previous = prevKeys;
      let changed = count !== previous.length;
      let nextKeys = previous;
      if (changed) {
        nextKeys = new Array<VirtualItem["key"]>(count);
        for (let index = 0; index < count; index += 1) nextKeys[index] = options.getItemKey(index);
      } else {
        for (let index = 0; index < count; index += 1) {
          const key = options.getItemKey(index);
          if (key !== previous[index]) {
            if (!changed) {
              changed = true;
              nextKeys = previous.slice();
            }
            nextKeys[index] = key;
          }
        }
      }
      const switchedList = changed && isDisjointListSwitch(previous, nextKeys);
      const olderBoundary = changed && !switchedList ? formerFirstKey(previous, nextKeys) : undefined;
      if (changed) {
        prevKeys = nextKeys;
        keyRevision += 1;
      }
      return {
        count,
        keyRevision,
        switchedList,
        olderBoundary,
        scrollMargin: options.scrollMargin(),
        kept: options.keptIndexes?.() ?? [],
        drawsAll: options.drawsAllRows?.() === true,
      };
    },
    ({ count, keyRevision: nextKeyRevision, switchedList, olderBoundary, scrollMargin, kept }) => {
      untrack(() => {
        keptPageIndexes = kept;
        if (nextKeyRevision !== appliedKeyRevision) {
          markOlderPageBoundary(olderBoundary);
          appliedKeyRevision = nextKeyRevision;
          itemKey = (index) => options.getItemKey(index);
        }
        if (switchedList) pendingBottomSnap = true;
        if (keptKeys) keepRows(rowsWithKeys(keptKeys, count));
        syncScrollEndThreshold(virtualizer);
        const element = options.getScrollElement();
        if (element && virtualizer.scrollOffset !== null && !switchedList) virtualizer.scrollOffset = element.scrollTop;
        virtualizer.setOptions({
          ...virtualizer.options,
          followOnAppend: options.followLatest || options.stickToLatest?.() === false ? false : "auto",
          count,
          getScrollElement: options.getScrollElement,
          estimateSize: (index: number) =>
            estimateCachedSize(index, virtualizer.scrollRect?.width ?? lastMeasuredWidth),
          getItemKey: itemKey,
          scrollMargin,
          rangeExtractor: (range) => drawnIndexes(range),
          onChange: (instance) => {
            scheduleRefresh();
            untrack(() => options.onChange?.(instance));
          },
        });
        virtualizer._willUpdate();
      });
      scheduleRefresh();
    },
  );

  onCleanup(() => {
    stopDrawingWaitingRows();
    stopDrawingAheadRows();
    markOlderPageBoundary(undefined);
  });

  onSettled(() => {
    const cleanup = virtualizer._didMount();
    virtualizer._willUpdate();
    scheduleRefresh();
    const keepSelectedRows = () => keepRows(selectedRows());
    document.addEventListener("selectionchange", keepSelectedRows);
    const scrollElement = options.getScrollElement();
    scrollElement?.addEventListener("load", noteLoadedMedia, true);
    scrollElement?.addEventListener(CHAT_ROW_CONTENT_EVENT, noteLoadedMedia, true);
    return () => {
      scrollElement?.removeEventListener("load", noteLoadedMedia, true);
      scrollElement?.removeEventListener(CHAT_ROW_CONTENT_EVENT, noteLoadedMedia, true);
      if (loadedMediaTimer !== undefined) clearTimeout(loadedMediaTimer);
      document.removeEventListener("selectionchange", keepSelectedRows);
      cleanup();
    };
  });

  return {
    getVirtualItems: () => {
      return virtualItems();
    },
    getTotalSize: totalSize,
    measureElement: (element) => {
      if (!element) {
        virtualizer.measureElement(null);
        return;
      }
      unmeasuredRows.add(element);
      if (measureQueued) return;
      measureQueued = true;
      queueMicrotask(measureNewRows);
    },
    scrollMargin: appliedScrollMargin,
    itemStart: (index) => virtualizer.measurementsCache[index]?.start,
    itemOffset: (index) => {
      const start = virtualizer.measurementsCache[index]?.start;
      return start === undefined ? undefined : start - virtualizer.options.scrollMargin;
    },
    scrollToIndex: (index, scroll) => {
      pendingBottomSnap = false;
      pendingFollowLatest = false;
      pendingOpenScroll = undefined;
      virtualizer.scrollToIndex(index, { align: "start", behavior: scroll?.smooth ? "smooth" : "auto" });
    },
    scrollToOffset: (offset) => {
      pendingBottomSnap = false;
      pendingFollowLatest = false;
      pendingOpenScroll = undefined;
      virtualizer.scrollToOffset(offset, { align: "start", behavior: "auto" });
    },
    noteScrolledTo: (offset) => {
      pendingFollowLatest = false;
      viewKeptSinceRefresh = false;
      virtualizer.scrollOffset = offset;
    },
    jumpToLatest: () => {
      const element = options.getScrollElement();
      if (!element || untrack(options.count) === 0 || !untrack(() => options.stickToLatest?.() === true)) return false;
      const distance = element.scrollHeight - element.clientHeight - element.scrollTop;
      if (distance <= element.clientHeight * JUMP_FAR_VIEWS) return false;
      stopDrawingWaitingRows();
      pendingLatestJump = true;
      measuringNow = true;
      try {
        flush(() => refresh());
        measureNewRows();
      } finally {
        measuringNow = false;
      }
      finishKeptView();
      return true;
    },
    jumpToStart: () => {
      const element = options.getScrollElement();
      if (!element || untrack(options.count) === 0 || element.scrollTop <= element.clientHeight * JUMP_FAR_VIEWS)
        return false;
      stopDrawingWaitingRows();
      pendingBottomSnap = false;
      pendingFollowLatest = false;
      pendingOpenScroll = undefined;
      virtualizer.scrollOffset = 0;
      measuringNow = true;
      try {
        flush(() => refresh());
        measureNewRows();
      } finally {
        measuringNow = false;
      }
      element.scrollTop = 0;
      virtualizer.scrollOffset = element.scrollTop;
      return true;
    },
    redrawRows: () => {
      virtualizer.setOptions({ ...virtualizer.options, rangeExtractor: (range) => drawnIndexes(range) });
      scheduleRefresh();
    },
    noteOpeningScrollWrite: () => {
      const element = options.getScrollElement();
      if (element) reportLiveScrollOffset(element);
    },
  };
}

const HISTORY_BOUNDARY_ROWS = 5;
const HISTORY_BOUNDARY_DISTANCE = 80;
/**
 * Fork (docs/fork/FEATURES.md, "perf-scroll"): a reader scrolling back asks for the older page this many views
 * before the top of the loaded rows (and within this many rows of it), not 80 px before it: a fast scroll up
 * reached the top, stopped there (a trackpad's momentum ends at the edge) and waited for the page. Not while the
 * reader drags the scrollbar (`ahead` false).
 */
const HISTORY_PREFETCH_VIEWS = 3;
const HISTORY_PREFETCH_ROWS = 24;

export function chatHistoryBoundaryReached(
  scrollElement: HTMLElement | undefined,
  firstRenderedIndex: number,
  followsLatest = false,
  ahead = true,
  /** The scroll position and view height when the caller knows them (the virtualizer's): no layout read then. */
  view?: { top: number; height: number },
): boolean {
  if (!scrollElement) return false;
  // A reader dragging the scrollbar's thumb: a page added above would move the thumb under the pointer.
  if (followsLatest || !ahead) {
    if (firstRenderedIndex > HISTORY_BOUNDARY_ROWS) return false;
    const readerTop = followsLatest ? scrollElement.scrollHeight - scrollElement.clientHeight : scrollElement.scrollTop;
    return readerTop <= HISTORY_BOUNDARY_DISTANCE;
  }
  if (firstRenderedIndex > HISTORY_PREFETCH_ROWS) return false;
  const top = view?.top ?? scrollElement.scrollTop;
  const height = view?.height ?? scrollElement.clientHeight;
  return top <= Math.max(HISTORY_BOUNDARY_DISTANCE, height * HISTORY_PREFETCH_VIEWS);
}

export function calculateChatScrollMargin(
  scrollElement: HTMLElement | undefined,
  virtualRoot: HTMLElement | undefined,
): number {
  if (!scrollElement || !virtualRoot) return 0;
  return Math.max(
    0,
    virtualRoot.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top + scrollElement.scrollTop,
  );
}

function pruneItemSizeCache(cache: Map<VirtualItem["key"], number>, maxEntries: number): void {
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * A list that replaced another one (a chat switch): none of the old list's last rows, nor its first, is in the new
 * one. Fork (vanishing-text): an older page loaded at the top in the same task as the last row changed (a live
 * row that left, a sent message stored under its own id) made the first and last keys differ and the old last
 * key missing at the end; that was taken for a chat switch, so the chat skipped its scroll sync and its older-page
 * anchor and drew the rows of a stale place until the next scroll.
 */
export function isDisjointListSwitch(
  prevKeys: readonly VirtualItem["key"][],
  nextKeys: readonly VirtualItem["key"][],
): boolean {
  const prevCount = prevKeys.length;
  const nextCount = nextKeys.length;
  if (nextCount === 0) return false;
  if (prevCount === 0) return true;
  if (nextKeys[0] === prevKeys[0] || nextKeys[nextCount - 1] === prevKeys[prevCount - 1]) return false;
  const next = new Set(nextKeys);
  const kept = [prevKeys[0], ...prevKeys.slice(Math.max(0, prevCount - 8))];
  return !kept.some((key) => key !== undefined && next.has(key));
}

function estimatedTotalSize(count: number, estimateSize: (index: number) => number): number {
  let total = 0;
  for (let index = 0; index < count; index += 1) total += estimateSize(index);
  return total;
}

/** Rows ahead of the view, nearest first; on a tie the one in the scroll's direction. */
function nearestAhead<Row extends { index: number }>(
  rows: readonly Row[],
  view: { first: number; last: number } | undefined,
  direction: "forward" | "backward" | null,
): Row[] {
  if (!view || rows.length < 2) return [...rows];
  const distance = (row: Row) => (row.index < view.first ? view.first - row.index : Math.max(0, row.index - view.last));
  const order = direction === "backward" ? 1 : -1;
  return [...rows].sort((left, right) => distance(left) - distance(right) || order * (left.index - right.index));
}

/** The first and last row that reach into `views` view heights above and below the view (binary search). */
export function nearRows(
  rows: readonly Pick<VirtualItem, "start" | "end">[],
  offset: number,
  view: number,
  views: number,
): { first: number; last: number } {
  const top = offset - view * views;
  const bottom = offset + view * (1 + views);
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((rows[middle]?.end ?? 0) <= top) low = middle + 1;
    else high = middle;
  }
  const first = low;
  high = rows.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((rows[middle]?.start ?? 0) < bottom) low = middle;
    else high = middle - 1;
  }
  return { first, last: Math.max(first, low) };
}

function withKeptIndexes(drawn: number[], kept: readonly number[], count: number): number[] {
  const added = kept.filter((index) => index >= 0 && index < count && !drawn.includes(index));
  return added.length === 0 ? drawn : [...drawn, ...added].sort((left, right) => left - right);
}

function virtualItemsEqual(left: VirtualItem, right: VirtualItem): boolean {
  return (
    left.key === right.key &&
    left.index === right.index &&
    left.start === right.start &&
    left.end === right.end &&
    left.size === right.size &&
    left.lane === right.lane
  );
}

type SelectedRows = readonly [first: number, last: number];

function withSelectedRows(range: Range, [first, last]: SelectedRows): number[] {
  const indexes = new Set(defaultRangeExtractor(range));
  for (let index = first; index <= Math.min(last, range.count - 1); index += 1) indexes.add(index);
  return [...indexes].sort((left, right) => left - right);
}

function latestItems(
  count: number,
  estimateSize: (index: number) => number,
  getItemKey: (index: number) => string | number,
  scrollMargin: number,
): VirtualItem[] {
  const startIndex = Math.max(0, count - LATEST_ROWS_FIRST);
  let start = scrollMargin;
  for (let index = 0; index < startIndex; index += 1) start += estimateSize(index);
  return Array.from({ length: count - startIndex }, (_, offset): VirtualItem => {
    const index = startIndex + offset;
    const size = estimateSize(index);
    const item = { key: getItemKey(index), index, start, end: start + size, size, lane: 0 };
    start += size;
    return item;
  });
}
