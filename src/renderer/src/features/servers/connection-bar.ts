import { createEffect, createSignal } from "solid-js";

const TOAST_GAP = 8;

const [barBottom, setBarBottom] = createSignal<number | null>(null);

export const connectionBarToastOffset = (): { top?: number } => {
  const bottom = barBottom();
  return bottom === null ? {} : { top: bottom + TOAST_GAP };
};

export function trackConnectionBar(visible: () => boolean): (element: HTMLElement) => void {
  const [bar, setBar] = createSignal<HTMLElement | null>(null);
  createEffect(
    () => (visible() ? bar() : null),
    (element) => {
      if (!element) return;
      const observer = new ResizeObserver(() => {
        const bottom = Math.ceil(element.getBoundingClientRect().bottom);
        setBarBottom((current) => Math.max(current ?? 0, bottom));
      });
      observer.observe(element);
      return () => {
        observer.disconnect();
        setBarBottom(null);
      };
    },
  );
  return (element) => {
    setBar(element);
  };
}
