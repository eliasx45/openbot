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
    nearObserver = new IntersectionObserver((records) => update(records, "near"), nearInit);
    visibleObserver = new IntersectionObserver((records) => update(records, "visible"));
  }
  return { near: nearObserver, visible: visibleObserver };
}

function update(records: IntersectionObserverEntry[], field: keyof DiagramViewportState): void {
  const changed = new Set<Watch>();
  for (const record of records) {
    const watch = watches.get(record.target);
    if (!watch || watch.state[field] === record.isIntersecting) continue;
    watch.state = { ...watch.state, [field]: record.isIntersecting };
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
  shared.near.observe(element);
  shared.visible.observe(element);
  return () => {
    watches.delete(element);
    shared.near.unobserve(element);
    shared.visible.unobserve(element);
  };
}
