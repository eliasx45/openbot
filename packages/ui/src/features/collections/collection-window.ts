import { type Accessor, createMemo, createSignal, onSettled } from "solid-js";

export interface RowWindow {
  slots: Accessor<number[]>;
  totalHeight: Accessor<number>;
  setScroller: (element: HTMLElement) => void;
  scrollToIndex: (index: number) => void;
}

const OVERSCAN = 10;

export function createRowWindow(options: {
  count: Accessor<number>;
  rowHeight: number;
  offset?: Accessor<number>;
}): RowWindow {
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewport, setViewport] = createSignal(800);
  let scroller: HTMLElement | undefined;
  let frame: number | undefined;

  const read = () => {
    frame = undefined;
    if (!scroller) return;
    setScrollTop(scroller.scrollTop);
    setViewport(scroller.clientHeight || 800);
  };
  const schedule = () => {
    if (frame === undefined) frame = window.requestAnimationFrame(read);
  };

  onSettled(() => {
    const element = scroller;
    if (!element) return;
    read();
    element.addEventListener("scroll", read, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", read);
      observer.disconnect();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  });

  const range = createMemo(
    () => {
      const offset = options.offset?.() ?? 0;
      const top = Math.max(0, scrollTop() - offset);
      const first = Math.max(0, Math.floor(top / options.rowHeight) - OVERSCAN);
      const last = Math.min(options.count(), Math.ceil((top + viewport()) / options.rowHeight) + OVERSCAN);
      return { first, last };
    },
    { equals: (a, b) => a.first === b.first && a.last === b.last },
  );

  const slots = createMemo(() => {
    const { first, last } = range();
    const indexes: number[] = [];
    for (let index = first; index < last; index += 1) indexes.push(index);
    return indexes;
  });

  return {
    slots,
    totalHeight: () => options.count() * options.rowHeight,
    setScroller: (element) => {
      scroller = element;
    },
    scrollToIndex: (index) => {
      if (!scroller) return;
      const top = index * options.rowHeight + (options.offset?.() ?? 0);
      if (top < scroller.scrollTop) scroller.scrollTop = top;
      else if (top + options.rowHeight > scroller.scrollTop + scroller.clientHeight)
        scroller.scrollTop = top + options.rowHeight - scroller.clientHeight;
    },
  };
}
