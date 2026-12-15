import { onSettled } from "solid-js";

const WATCHED_ATTRIBUTES = [
  "aria-selected",
  "data-selected",
  "data-fold",
  "data-mode",
  "data-model-fit",
  "data-dragged",
  "style",
  "hidden",
];

const FIT_ATTRIBUTES = new Set(["data-fold", "data-mode", "data-model-fit"]);

const TRAILING_EDGE_DELAY = "70ms";

function slideTime(element: HTMLElement) {
  const style = getComputedStyle(element);
  const durations = style.transitionDuration.split(",").map((value) => Number.parseFloat(value) * 1000);
  const delays = style.transitionDelay.split(",").map((value) => Number.parseFloat(value) * 1000);
  return Math.max(0, ...durations.map((duration, index) => duration + (delays[index % delays.length] ?? 0)));
}

function isAvatarNode(node: Node | null): boolean {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest(".agent-avatar") !== null && element !== undefined;
}

function isAvatarMutation(record: MutationRecord): boolean {
  if (isAvatarNode(record.target)) return true;
  if (record.type === "childList") {
    const nodes = [...record.addedNodes, ...record.removedNodes];
    if (nodes.length > 0 && nodes.every((node) => node instanceof Element && node.classList.contains("agent-avatar"))) {
      return true;
    }
  }
  return false;
}

export function TabShape(props: { selected: string; sized: string; scroller?: string | undefined }) {
  let shape: HTMLSpanElement | undefined;
  onSettled(() => {
    const element = shape;
    const row = element?.parentElement;
    if (!element || !row) return;
    const { selected, sized, scroller } = props;
    let frame = 0;
    let lastTab: Element | null = null;
    let lastLeft: number | null = null;
    let lastRight = 0;
    let lastRightOffset: number | null = null;
    let lastTop: number | null = null;
    let lastHeight: number | null = null;
    let slideEnd = 0;
    let list: HTMLElement | null = null;
    const schedule = () => {
      if (frame === 0)
        frame = requestAnimationFrame(() => {
          frame = 0;
          place();
        });
    };
    const scheduleMotionEnd = (event: Event) => {
      if (event.target instanceof Node && isAvatarNode(event.target)) return;
      schedule();
    };
    const changed = (records: MutationRecord[]) => {
      const rowRecords = records.filter((record) => {
        const { target, attributeName } = record;
        if (target === element || isAvatarMutation(record)) return false;
        return (
          attributeName !== "style" || !(target instanceof Element && target.classList.contains("ui-sliding-tabs-pill"))
        );
      });
      if (rowRecords.length === 0) return;
      if (rowRecords.some((record) => FIT_ATTRIBUTES.has(record.attributeName ?? ""))) {
        place();
        return;
      }
      sizes.unobserve(row);
      sizes.observe(row);
    };
    const watchList = () => {
      const next = scroller ? row.querySelector<HTMLElement>(scroller) : null;
      if (next === list) return;
      list?.removeEventListener("scroll", place);
      list = next;
      list?.addEventListener("scroll", place, { passive: true });
      lastLeft = null;
    };
    const hide = () => {
      if (element.dataset.hidden === undefined) element.dataset.hidden = "";
      if (row.dataset.tabShape !== undefined) delete row.dataset.tabShape;
      lastTab = null;
      lastLeft = null;
      lastRightOffset = null;
      lastTop = null;
      lastHeight = null;
    };
    const place = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (getComputedStyle(element).display === "none") {
        hide();
        return;
      }
      watchList();
      for (const part of observed) {
        if (!part.isConnected) {
          sizes.unobserve(part);
          observed.delete(part);
        }
      }
      for (const part of row.querySelectorAll(sized)) {
        if (observed.has(part)) continue;
        sizes.observe(part);
        observed.add(part);
      }
      const tab = row.querySelector<HTMLElement>(selected);
      const parent = element.offsetParent;
      if (!tab || !(parent instanceof HTMLElement) || !tab.checkVisibility({ visibilityProperty: true })) {
        hide();
        return;
      }
      const area = parent.getBoundingClientRect();
      const scale = parent.offsetWidth > 0 ? area.width / parent.offsetWidth : 1;
      const box = tab.getBoundingClientRect();
      let start = box.left;
      let end = box.right;
      if (list?.contains(tab)) {
        const view = list.getBoundingClientRect();
        start = Math.max(start, view.left);
        end = Math.min(end, view.right);
      }
      if (end - start < 1) {
        hide();
        return;
      }
      const left = (start - area.left) / scale - parent.clientLeft;
      const width = (end - start) / scale;
      const right = parent.clientWidth - left - width;
      const top = (box.top - area.top) / scale - parent.clientTop;
      const rowBottom = row === parent ? area.bottom : row.getBoundingClientRect().bottom;
      const height = Math.max(0, (rowBottom - area.top) / scale - parent.clientTop - top);
      const shown = lastLeft !== null && element.dataset.hidden === undefined;
      const towardEnd = lastLeft !== null && left > lastLeft;
      const now = performance.now();
      if (tab !== lastTab) {
        const moved =
          shown &&
          lastTab !== null &&
          lastLeft !== null &&
          (row.contains(lastTab) ? !lastTab.matches(selected) : left >= lastRight || left + width <= lastLeft);
        element.style.setProperty("--tab-shape-start-delay", towardEnd ? TRAILING_EDGE_DELAY : "0ms");
        element.style.setProperty("--tab-shape-end-delay", towardEnd ? "0ms" : TRAILING_EDGE_DELAY);
        slideEnd = moved ? now + slideTime(element) : 0;
      }
      lastTab = tab;
      const horizontalChanged = !shown || left !== lastLeft || right !== lastRightOffset;
      const verticalChanged = !shown || top !== lastTop || height !== lastHeight;
      if (!horizontalChanged && !verticalChanged) return;
      const instant = !shown || now >= slideEnd;
      if (instant && horizontalChanged) element.dataset.instant = "";
      if (element.dataset.hidden !== undefined) delete element.dataset.hidden;
      if (row.dataset.tabShape === undefined) row.dataset.tabShape = "";
      if (!shown || left !== lastLeft) element.style.setProperty("--tab-shape-left", `${left}px`);
      if (!shown || right !== lastRightOffset) element.style.setProperty("--tab-shape-right", `${right}px`);
      if (!shown || top !== lastTop) element.style.setProperty("--tab-shape-top", `${top}px`);
      if (!shown || height !== lastHeight) element.style.setProperty("--tab-shape-height", `${height}px`);
      if (instant && horizontalChanged) {
        element.getBoundingClientRect();
        delete element.dataset.instant;
      }
      lastLeft = left;
      lastRight = left + width;
      lastRightOffset = right;
      lastTop = top;
      lastHeight = height;
    };
    const sizes = new ResizeObserver(place);
    const observed = new Set<Element>();
    const changes = new MutationObserver(changed);
    changes.observe(row, { subtree: true, childList: true, attributes: true, attributeFilter: WATCHED_ATTRIBUTES });
    const appearance = new MutationObserver(schedule);
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ["data-openbot-window-glass"] });
    sizes.observe(row);
    row.addEventListener("transitionend", scheduleMotionEnd);
    row.addEventListener("animationend", scheduleMotionEnd);
    place();
    return () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
      appearance.disconnect();
      sizes.disconnect();
      list?.removeEventListener("scroll", place);
      row.removeEventListener("transitionend", scheduleMotionEnd);
      row.removeEventListener("animationend", scheduleMotionEnd);
    };
  });
  return <span ref={shape} class="tab-shape" aria-hidden="true" data-hidden="" />;
}
