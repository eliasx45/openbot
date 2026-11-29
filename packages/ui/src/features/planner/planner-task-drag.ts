import { createSignal } from "solid-js";

export type PlannerDropTarget =
  | { kind: "group"; key: string; index: number | null }
  | { kind: "task"; id: string; groupKey: string };

export interface PlannerDragState {
  taskId: string;
  fromGroup: string;
  over: PlannerDropTarget | null;
}

interface DragStart {
  taskId: string;
  fromGroup: string;
  element: HTMLElement;
  event: PointerEvent;
  allowTaskTargets: boolean;
}

const THRESHOLD_PX = 4;
let layer: HTMLElement | undefined;

function dragLayer(): HTMLElement {
  if (layer?.isConnected) return layer;
  layer = document.createElement("div");
  layer.className = "planner-drag-layer";
  layer.setAttribute("aria-hidden", "true");
  document.body.prepend(layer);
  return layer;
}
const EDGE_PX = 48;
const EDGE_SPEED = 18;

const SCROLLERS = ".planner-column-scroll, .planner-scroll, .planner-board";

function scrollParents(element: Element | null): HTMLElement[] {
  const parents: HTMLElement[] = [];
  for (let node = element?.closest<HTMLElement>(SCROLLERS); node; node = node.parentElement?.closest(SCROLLERS))
    parents.push(node);
  return parents;
}

function autoScroll(x: number, y: number, under: Element | null): void {
  for (const parent of scrollParents(under)) {
    const rect = parent.getBoundingClientRect();
    if (parent.scrollHeight > parent.clientHeight) {
      if (y < rect.top + EDGE_PX) parent.scrollTop -= EDGE_SPEED;
      else if (y > rect.bottom - EDGE_PX) parent.scrollTop += EDGE_SPEED;
    }
    if (parent.scrollWidth > parent.clientWidth) {
      if (x < rect.left + EDGE_PX) parent.scrollLeft -= EDGE_SPEED;
      else if (x > rect.right - EDGE_PX) parent.scrollLeft += EDGE_SPEED;
    }
  }
}

function dropIndex(column: HTMLElement, y: number, taskId: string): number | null {
  const cards = [...column.querySelectorAll<HTMLElement>("[data-drop-card]")].filter(
    (card) => card.dataset.dropCard !== taskId,
  );
  if (cards.length === 0) return null;
  let index = 0;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (y > rect.top + rect.height / 2) index = Number(card.dataset.cardIndex ?? index) + 1;
  }
  return index;
}

function targetAt(x: number, y: number, start: DragStart, hit?: Element | null): PlannerDropTarget | null {
  const under = hit === undefined ? document.elementFromPoint(x, y) : hit;
  if (!(under instanceof Element)) return null;
  if (start.allowTaskTargets) {
    const row = under.closest<HTMLElement>("[data-drop-task]");
    const id = row?.dataset.dropTask;
    if (row && id && id !== start.taskId) {
      const rect = row.getBoundingClientRect();
      const middle = y > rect.top + rect.height * 0.25 && y < rect.bottom - rect.height * 0.25;
      if (middle) return { kind: "task", id, groupKey: row.dataset.rowGroup ?? "" };
    }
  }
  const group = under.closest<HTMLElement>("[data-drop-group]");
  const key = group?.dataset.dropGroup;
  if (!group || !key) return null;
  return { kind: "group", key, index: group.dataset.dropOrdered === "" ? dropIndex(group, y, start.taskId) : null };
}

export function createPlannerTaskDrag(onDrop: (taskId: string, fromGroup: string, target: PlannerDropTarget) => void) {
  const [drag, setDrag] = createSignal<PlannerDragState | null>(null);
  let cleanup: (() => void) | undefined;

  const begin = (start: DragStart) => {
    if (start.event.button !== 0) return;
    start.event.preventDefault();
    const originX = start.event.clientX;
    const originY = start.event.clientY;
    let preview: HTMLElement | undefined;
    let offsetX = 0;
    let offsetY = 0;
    let frame = 0;
    let lastX = originX;
    let lastY = originY;
    let over: PlannerDropTarget | null = null;

    const place = () => {
      if (preview) preview.style.translate = `${lastX - offsetX}px ${lastY - offsetY}px`;
    };
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const under = document.elementFromPoint(lastX, lastY);
      autoScroll(lastX, lastY, under);
      const next = targetAt(lastX, lastY, start, under);
      if (JSON.stringify(next) !== JSON.stringify(over)) {
        over = next;
        setDrag({ taskId: start.taskId, fromGroup: start.fromGroup, over });
      }
    };
    const startDragging = () => {
      const rect = start.element.getBoundingClientRect();
      offsetX = originX - rect.left;
      offsetY = originY - rect.top;
      const copy = start.element.cloneNode(true);
      if (!(copy instanceof HTMLElement)) return;
      copy.removeAttribute("data-drop-task");
      copy.removeAttribute("data-drop-card");
      copy.removeAttribute("data-row-key");
      copy.classList.add("planner-drag-preview");
      copy.style.width = `${rect.width}px`;
      copy.style.height = `${rect.height}px`;
      copy.setAttribute("aria-hidden", "true");
      dragLayer().append(copy);
      preview = copy;
      place();
      setDrag({ taskId: start.taskId, fromGroup: start.fromGroup, over: null });
      frame = requestAnimationFrame(tick);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== start.event.pointerId) return;
      lastX = event.clientX;
      lastY = event.clientY;
      if (!preview && Math.hypot(lastX - originX, lastY - originY) >= THRESHOLD_PX) startDragging();
      place();
    };
    const finish = (drop: boolean) => {
      const target = drop && preview !== undefined ? targetAt(lastX, lastY, start) : null;
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", cancel);
      cancelAnimationFrame(frame);
      const dragged = preview !== undefined;
      preview?.remove();
      setDrag(null);
      cleanup = undefined;
      if (target) onDrop(start.taskId, start.fromGroup, target);
      if (dragged) {
        const swallow = (event: MouseEvent) => {
          event.stopPropagation();
          event.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", swallow, true), 0);
      }
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== start.event.pointerId) return;
      lastX = event.clientX;
      lastY = event.clientY;
      finish(true);
    };
    const cancel = () => finish(false);
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !preview) return;
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    };
    cleanup?.();
    cleanup = cancel;
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", cancel);
  };

  return { drag, begin, cancel: () => cleanup?.() };
}
