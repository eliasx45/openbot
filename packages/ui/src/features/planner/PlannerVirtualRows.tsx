import { Dynamic, type JSX } from "@solidjs/web";
import { type Accessor, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { createListVirtualizer } from "../../components/createListVirtualizer";

interface PlannerVirtualRowProps {
  readonly "data-index": number;
  readonly style: JSX.CSSProperties;
  ref: (element: HTMLElement) => void;
}

interface PlannerVirtualRowsProps<Row extends { key: string }> {
  rows: readonly Row[];
  size: (row: Row) => number;
  scrollElement: () => HTMLElement | undefined;
  class?: string;
  ref?: (element: HTMLDivElement) => void;
  as?: "div" | "ul";
  renderRow: (row: Accessor<Row>, props: PlannerVirtualRowProps) => JSX.Element;
}

const OVERSCAN = 10;

export function PlannerVirtualRows<Row extends { key: string }>(props: PlannerVirtualRowsProps<Row>) {
  let container: HTMLDivElement | undefined;
  const [margin, setMargin] = createSignal(0);
  const indexByKey = createMemo(() => new Map(props.rows.map((row, index) => [row.key, index])));
  const virtualizer = createListVirtualizer({
    rows: createMemo(() => props.rows.map((row) => ({ key: row.key, size: props.size(row) }))),
    getScrollElement: () => props.scrollElement(),
    scrollMargin: margin,
    pinnedIndex: () => -1,
    overscan: OVERSCAN,
  });
  onSettled(() => {
    const scroller = props.scrollElement();
    if (!container || !scroller) return;
    const measure = () => {
      if (!container) return;
      const top = container.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      setMargin(Math.max(0, Math.round(top)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    for (const child of scroller.children) if (child !== container) observer.observe(child);
    return () => observer.disconnect();
  });
  return (
    <Dynamic
      component={props.as ?? "div"}
      ref={(element: HTMLDivElement) => {
        container = element;
        props.ref?.(element);
      }}
      class={props.class}
      style={{ height: `${virtualizer.totalSize()}px` }}
    >
      <For each={virtualizer.items()} keyed={(item) => item.key}>
        {(item) => {
          const row = () => {
            const index = indexByKey().get(String(item().key));
            return index === undefined ? undefined : props.rows[index];
          };
          return (
            <Show when={row()}>
              {(current) =>
                props.renderRow(current, {
                  get "data-index"() {
                    return item().index;
                  },
                  get style() {
                    return { top: `${item().start - margin()}px` };
                  },
                  ref: virtualizer.measureElement,
                })
              }
            </Show>
          );
        }}
      </For>
    </Dynamic>
  );
}
