export interface DiagramViewportState {
  near: boolean;
  visible: boolean;
}

type Listener = (state: DiagramViewportState) => void;

interface Watch {
  state: DiagramViewportState;
  listener: Listener;
}

type ScrollMarginInit = IntersectionObserverInit & { scrollMargin?: string };

const watches = new Map<Element, Watch>();
let nearObserver: IntersectionObserver | undefined;
let visibleObserver: IntersectionObserver | undefined;

function observers(): { near: IntersectionObserver; visible: IntersectionObserver } | undefined {
  if (typeof IntersectionObserver !== "function") return undefined;
  if (!nearObserver || !visibleObserver) {
    const margin = `${Math.max(600, Math.round(window.innerHeight))}px 0px`;
    const nearInit: ScrollMarginInit = { rootMargin: margin, scrollMargin: margin };
    // Register visible before near so IntersectionObserver delivers on-screen diagrams first.
    visibleObserver = new IntersectionObserver((records) => update(records, "visible"));
    nearObserver = new IntersectionObserver((records) => update(records, "near"), nearInit);
  }
  return { near: nearObserver, visible: visibleObserver };
}

function update(records: IntersectionObserverEntry[], field: keyof DiagramViewportState): void {
  const changed = new Set<Watch>();
  for (const record of records) {
    const watch = watches.get(record.target);
    if (!watch) continue;
    const nextNear =
      field === "visible" && record.isIntersecting ? true : field === "near" ? record.isIntersecting : watch.state.near;
    const nextVisible =
      field === "near" && !record.isIntersecting
        ? false
        : field === "visible"
          ? record.isIntersecting
          : watch.state.visible;
    if (watch.state.near === nextNear && watch.state.visible === nextVisible) continue;
    watch.state = { near: nextNear, visible: nextVisible };
    changed.add(watch);
  }
  for (const watch of changed) watch.listener(watch.state);
}

export function watchDiagramViewport(element: Element, listener: Listener): () => void {
  const shared = observers();
  if (!shared) {
    listener({ near: true, visible: true });
    return () => undefined;
  }
  watches.set(element, { state: { near: false, visible: false }, listener });
  shared.visible.observe(element);
  shared.near.observe(element);
  return () => {
    watches.delete(element);
    shared.visible.unobserve(element);
    shared.near.unobserve(element);
  };
}
