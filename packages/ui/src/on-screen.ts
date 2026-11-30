const onScreenListeners = new WeakMap<Element, (onScreen: boolean) => void>();
let onScreenObserver: IntersectionObserver | undefined;

// Fork (perf-idle): module-level, so the shared observer's callback does not keep the first observed
// element and its listener (a closure made inside `observeOnScreen` held that scope for the whole session).
function notifyOnScreen(entries: IntersectionObserverEntry[]): void {
  for (const entry of entries) onScreenListeners.get(entry.target)?.(entry.isIntersecting);
}

export function observeOnScreen(element: Element, onChange: (onScreen: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  onScreenObserver ??= new IntersectionObserver(notifyOnScreen);
  onScreenListeners.set(element, onChange);
  onScreenObserver.observe(element);
  return () => {
    onScreenObserver?.unobserve(element);
    onScreenListeners.delete(element);
  };
}
