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

interface ChatVirtualizerOptions<TScrollElement extends Element, TItemElement extends Element> {
  count: () => number;
  getScrollElement: () => TScrollElement | null;
  estimateSize: (index: number) => number;
  getItemKey: (index: number) => string | number;
  scrollMargin: () => number;
  keptIndexes?: () => readonly number[];
  stickToLatest?: () => boolean;
  followLatest?: (element: TScrollElement) => void;
  onChange?: (virtualizer: Virtualizer<TScrollElement, TItemElement>) => void;
  drawsAllRows?: () => boolean;
  drawsRowsInViewGradually?: () => boolean;
}

export interface ChatVirtualizer<TItemElement extends Element> {
  getVirtualItems: () => VirtualItem[];
  getTotalSize: () => number;
  measureElement: (element: TItemElement | null) => void;
  scrollMargin: () => number;
  itemStart: (index: number) => number | undefined;
  scrollToIndex: (index: number, options?: { smooth?: boolean }) => void;
  scrollToOffset: (offset: number) => void;
}

const LATEST_ROWS_FIRST = 10;
const SCROLL_END_THRESHOLD = 80;
const OVERSCAN_ROWS = 1;
const ROW_FRAME_BUDGET_MS = 8;
const MAX_SKIPPED_FRAMES = 2;

export function createChatVirtualizer<TScrollElement extends Element, TItemElement extends Element>(
  options: ChatVirtualizerOptions<TScrollElement, TItemElement>,
): ChatVirtualizer<TItemElement> {
  const initialCount = untrack(options.count);
  const [virtualItems, setVirtualItems] = createSignal<VirtualItem[]>(
    untrack(() => latestItems(initialCount, options.estimateSize, options.getItemKey, options.scrollMargin())),
  );
  const [totalSize, setTotalSize] = createSignal(initialCount * options.estimateSize(0));
  const stableItems = new Map<VirtualItem["key"], { item: VirtualItem; update: (next: VirtualItem) => void }>();
  const syncScrollEndThreshold = (instance: Virtualizer<TScrollElement, TItemElement>): void => {
    instance.options.scrollEndThreshold = options.stickToLatest?.() === false ? -1 : SCROLL_END_THRESHOLD;
  };
  let itemKeys = "";
  let itemKey = options.getItemKey;
  const virtualizer = new Virtualizer<TScrollElement, TItemElement>({
    count: 0,
    getScrollElement: options.getScrollElement,
    estimateSize: options.estimateSize,
    getItemKey: itemKey,
    observeElementRect,
    observeElementOffset,
    measureElement: (element, entry, instance) => {
      syncScrollEndThreshold(instance);
      if (!entry) {
        const index = instance.indexFromElement(element);
        return (
          instance.itemSizeCache.get(instance.options.getItemKey(index)) ??
          instance.measurementsCache[index]?.size ??
          instance.options.estimateSize(index)
        );
      }
      return measureRowElement(element, entry, instance);
    },
    scrollToFn: (offset, scroll, instance) => {
      const element = instance.scrollElement;
      if (element && scroll.adjustments !== undefined && options.stickToLatest?.()) {
        if (options.followLatest) {
          options.followLatest(element);
          return;
        }
        elementScroll(element.scrollHeight - element.clientHeight, { ...scroll, adjustments: 0 }, instance);
        return;
      }
      elementScroll(offset, scroll, instance);
    },
    overscan: OVERSCAN_ROWS,
    anchorTo: "end",
    followOnAppend: "auto",
    scrollEndThreshold: SCROLL_END_THRESHOLD,
    initialRect: { width: 1, height: 600 },
  });
  let viewKeptSinceRefresh = false;
  let olderPageBoundary: string | undefined;
  let boundaryFrame: number | undefined;
  const markOlderPageBoundary = (key: string | undefined): void => {
    olderPageBoundary = key;
    if (boundaryFrame !== undefined) cancelAnimationFrame(boundaryFrame);
    boundaryFrame =
      key === undefined
        ? undefined
        : requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              boundaryFrame = undefined;
              olderPageBoundary = undefined;
            }),
          );
  };
  const loadedMedia = new Map<number, number>();
  let loadedMediaFrame: number | undefined;
  const noteLoadedMedia = (event: Event): void => {
    const media = event.target;
    const element = options.getScrollElement();
    if (!(media instanceof Element) || !element) return;
    const row = media.closest("[data-index]");
    if (!row || !element.contains(row)) return;
    const index = Number(row.getAttribute("data-index"));
    if (!Number.isInteger(index)) return;
    const position = media.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    loadedMedia.set(index, Math.min(position, loadedMedia.get(index) ?? position));
    loadedMediaFrame ??= requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        loadedMediaFrame = undefined;
        loadedMedia.clear();
      }),
    );
  };
  const rowResize = (item: VirtualItem, firstMeasure: boolean): RowResize => {
    if (firstMeasure) return { kind: "first" };
    if (String(item.key) === olderPageBoundary) return { kind: "at", position: item.start };
    const media = loadedMedia.get(item.index);
    return media === undefined ? { kind: "unknown" } : { kind: "at", position: media };
  };
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const keep = keepsViewOnResize(
      item,
      { offset: instance.scrollOffset ?? 0, size: instance.scrollRect?.height ?? 0 },
      rowResize(item, !instance.itemSizeCache.has(item.key)),
    );
    if (keep) viewKeptSinceRefresh = true;
    return keep;
  };
  const finishKeptView = (): void => {
    if (!viewKeptSinceRefresh) return;
    viewKeptSinceRefresh = false;
    const element = options.getScrollElement();
    const target = virtualizer.scrollOffset;
    if (!element || target === null || options.stickToLatest?.()) return;
    if (Math.abs(element.scrollTop - target) > 1) element.scrollTop = target;
  };
  let refreshQueued = false;
  const unmeasuredRows = new Set<TItemElement>();
  let measureQueued = false;

  const measureNewRows = (): void => {
    measureQueued = false;
    for (const element of unmeasuredRows) if (element.isConnected) virtualizer.measureElement(element);
    unmeasuredRows.clear();
  };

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
    while (waitingRows > 0 && budget.hasRoom()) {
      flush(() => refresh(1));
      measureNewRows();
    }
    if (waitingRows > 0) waitingFrame = requestAnimationFrame(drawWaitingRows);
  };

  const refresh = (room = 0): void => {
    const measured = [...virtualizer.getVirtualItems()];
    const count = options.count();
    const wanted =
      measured.length === 0
        ? latestItems(count, options.estimateSize, options.getItemKey, options.scrollMargin())
        : measured;
    const drawsAll = untrack(() => options.drawsAllRows?.() === true);
    const batch: RowBatch<VirtualItem> = drawsAll
      ? { rows: wanted, waiting: [] }
      : rowsToDraw(wanted, new Set(stableItems.keys()), rowsInView(), room, {
          viewWaits: untrack(() => options.drawsRowsInViewGradually?.() === true),
          towardsStart: virtualizer.scrollDirection === "backward",
        });
    waitingRows = batch.waiting.length;
    const items = batch.rows;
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
    setVirtualItems((current) =>
      current.length === nextItems.length && current.every((item, index) => item === nextItems[index])
        ? current
        : nextItems,
    );
    setTotalSize(virtualizer.getTotalSize() || count * options.estimateSize(0));
    if (waitingRows > 0) waitingFrame ??= requestAnimationFrame(drawWaitingRows);
    else stopDrawingWaitingRows();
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
          keptRows ? withSelectedRows(range, keptRows) : defaultRangeExtractor(range),
          keptPageIndexes,
          range.count,
        );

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
      return {
        count,
        keys: Array.from({ length: count }, (_, index) => String(options.getItemKey(index))).join("\n"),
        scrollMargin: options.scrollMargin(),
        kept: options.keptIndexes?.() ?? [],
        drawsAll: options.drawsAllRows?.() === true,
      };
    },
    ({ count, keys, scrollMargin, kept }) => {
      untrack(() => {
        keptPageIndexes = kept;
        if (keys !== itemKeys) {
          markOlderPageBoundary(formerFirstKey(itemKeys, keys));
          itemKeys = keys;
          itemKey = (index) => options.getItemKey(index);
        }
        if (keptKeys) keepRows(rowsWithKeys(keptKeys, count));
        syncScrollEndThreshold(virtualizer);
        const element = options.getScrollElement();
        if (element && virtualizer.scrollOffset !== null) virtualizer.scrollOffset = element.scrollTop;
        virtualizer.setOptions({
          ...virtualizer.options,
          followOnAppend: options.followLatest || options.stickToLatest?.() === false ? false : "auto",
          count,
          getScrollElement: options.getScrollElement,
          estimateSize: options.estimateSize,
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
    return () => {
      scrollElement?.removeEventListener("load", noteLoadedMedia, true);
      if (loadedMediaFrame !== undefined) cancelAnimationFrame(loadedMediaFrame);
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
    scrollMargin: options.scrollMargin,
    itemStart: (index) => virtualizer.measurementsCache[index]?.start,
    scrollToIndex: (index, scroll) =>
      virtualizer.scrollToIndex(index, { align: "start", behavior: scroll?.smooth ? "smooth" : "auto" }),
    scrollToOffset: (offset) => virtualizer.scrollToOffset(offset, { align: "start", behavior: "auto" }),
  };
}

const HISTORY_BOUNDARY_ROWS = 5;
const HISTORY_BOUNDARY_DISTANCE = 80;

export function chatHistoryBoundaryReached(
  scrollElement: HTMLElement | undefined,
  firstRenderedIndex: number,
  followsLatest = false,
): boolean {
  if (!scrollElement) return false;
  const readerTop = followsLatest ? scrollElement.scrollHeight - scrollElement.clientHeight : scrollElement.scrollTop;
  return readerTop <= HISTORY_BOUNDARY_DISTANCE && firstRenderedIndex <= HISTORY_BOUNDARY_ROWS;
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
  return Array.from({ length: count - startIndex }, (_, offset): VirtualItem => {
    const index = startIndex + offset;
    const size = estimateSize(index);
    const start = scrollMargin + index * size;
    return { key: getItemKey(index), index, start, end: start + size, size, lane: 0 };
  });
}
