import { MOTION, PLANNER_MOTION } from "../../motion-tokens";
import { plannerMotionAllowed } from "../../planner-motion/motion";

const COLLAPSE_MAX_SHIFT_PX = 180;

interface RowSnapshot {
  top: number;
  height: number;
  group: string;
  element: HTMLElement;
}

export function captureRows(container: HTMLElement | undefined): Map<string, RowSnapshot> {
  const rows = new Map<string, RowSnapshot>();
  if (!container || !plannerMotionAllowed(container)) return rows;
  for (const element of container.querySelectorAll<HTMLElement>(":scope > [data-row-key]")) {
    const key = element.dataset.rowKey;
    if (key)
      rows.set(key, {
        top: element.offsetTop,
        height: element.offsetHeight,
        group: element.dataset.rowGroup ?? "",
        element,
      });
  }
  return rows;
}

function ghost(container: HTMLElement, element: HTMLElement): void {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) return;
  copy.removeAttribute("data-row-key");
  copy.removeAttribute("data-index");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.classList.add("planner-row-ghost");
  container.append(copy);
  const fade = copy.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: PLANNER_MOTION.collapseFadeMs,
    easing: MOTION.easeEnter,
    fill: "forwards",
  });
  fade.onfinish = () => copy.remove();
  fade.oncancel = () => copy.remove();
}

export function playCollapse(
  container: HTMLElement | undefined,
  before: Map<string, RowSnapshot>,
  group: string,
): void {
  if (!container || before.size === 0) return;
  const after = captureRows(container);
  const groupTop = before.get(`group|${group}`)?.top ?? 0;
  let shift: number | null = null;
  for (const [key, row] of after) {
    const old = before.get(key);
    if (old && row.group !== group && old.top !== row.top) {
      shift = old.top - row.top;
      break;
    }
  }
  if (shift === null) {
    const header = before.get(`group|${group}`);
    let bottom = header ? header.top + header.height : 0;
    for (const [key, row] of before)
      if (!after.has(key) && row.group === group) bottom = Math.max(bottom, row.top + row.height);
    if (header && bottom > header.top + header.height)
      shift = Math.min(bottom - (header.top + header.height), COLLAPSE_MAX_SHIFT_PX);
  }
  for (const [key, row] of after) {
    const old = before.get(key);
    const from = old ? old.top - row.top : row.group === group || row.top < groupTop ? 0 : (shift ?? 0);
    if (from !== 0)
      row.element.animate([{ translate: `0 ${from}px` }, { translate: "0 0" }], {
        duration: PLANNER_MOTION.collapseMs,
        easing: PLANNER_MOTION.easeCollapse,
      });
    if (!old && (row.group === group ? !key.startsWith("group|") : from !== 0))
      row.element.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: PLANNER_MOTION.collapseFadeMs,
        easing: MOTION.easeEnter,
      });
  }
  for (const [key, row] of before)
    if (!after.has(key) && row.group === group && !key.startsWith("group|")) ghost(container, row.element);
}
