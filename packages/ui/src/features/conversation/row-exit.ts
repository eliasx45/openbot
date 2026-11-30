import { MOTION } from "../../motion-tokens";
import { prefersReducedMotion } from "../../utils";

/**
 * Fork (perf F9): a chat row that leaves the chat (a message the host removed, a quiet routine run) fades
 * out instead of vanishing, and the rows in view that its removal moves slide to their new places.
 *
 * Call it while the row is still in the DOM (the row's cleanup runs before its nodes are removed). It
 * notes where the row and the rows in view are, draws a copy of the row in a layer over the chat (fixed,
 * so the copy never adds to the chat's scroll height and the follow of the latest row is not held back),
 * and in the next frame, when the row is gone, fades the copy out and slides every row in view that moved
 * by the moved distance back to its place (transform only, `composite: "add"`, as the chat's push does).
 * Positions are screen positions: whether the chat's scroll anchor or its follow of the latest row moved
 * the rows, the reader sees them slide, not jump.
 *
 * A row that another row takes the place of (a sending message that the host stored, markers that merged
 * into a group) is not leaving: when a new row covers the old place in that frame, the copy is dropped
 * before it is painted and nothing moves.
 *
 * Does nothing under reduced motion, for a row out of view, or without the Web Animations API.
 */
const ROW_EXIT_GHOST_CLASS = "chat-row-exit-ghost";
const ROW_EXIT_LAYER_CLASS = "chat-row-exit-layer";

const MAX_MOVED_ROWS = 40;
const MIN_MOVE_PX = 0.5;
const activeRowSlides = new WeakMap<HTMLElement, Animation>();

export function playRowExit(row: HTMLElement, scroller: HTMLElement, list: Element): boolean {
  if (prefersReducedMotion() || typeof row.animate !== "function" || !row.isConnected) return false;
  const view = scroller.getBoundingClientRect();
  const from = row.getBoundingClientRect();
  if (from.height <= 0 || from.bottom <= view.top || from.top >= view.bottom) return false;
  const scrollTopBefore = scroller.scrollTop;

  const known = new Set<Element>(list.children);
  const before: { element: HTMLElement; top: number }[] = [];
  for (const candidate of list.children) {
    if (!(candidate instanceof HTMLElement) || candidate === row) continue;
    const rect = candidate.getBoundingClientRect();
    if (rect.bottom <= view.top || rect.top >= view.bottom) continue;
    before.push({ element: candidate, top: rect.top });
    if (before.length >= MAX_MOVED_ROWS) break;
  }

  const layer = row.ownerDocument.createElement("div");
  layer.className = ROW_EXIT_LAYER_CLASS;
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute("inert", "");
  Object.assign(layer.style, {
    position: "fixed",
    left: `${view.left}px`,
    top: `${view.top}px`,
    width: `${view.width}px`,
    height: `${view.height}px`,
    overflow: "hidden",
    pointerEvents: "none",
    contain: "strict",
  });
  const ghost = row.cloneNode(true);
  if (!(ghost instanceof HTMLElement)) return false;
  ghost.classList.add(ROW_EXIT_GHOST_CLASS);
  ghost.removeAttribute("data-index");
  for (const element of [ghost, ...ghost.querySelectorAll("[id]")]) element.removeAttribute("id");
  Object.assign(ghost.style, {
    position: "absolute",
    inset: "auto",
    left: `${from.left - view.left}px`,
    top: `${from.top - view.top}px`,
    width: `${from.width}px`,
    margin: "0",
    transform: "none",
    transformOrigin: "center top",
  });
  layer.append(ghost);
  scroller.append(layer);
  // A transformed ancestor makes `fixed` relative to it: move the layer onto the chat's rect.
  const placed = layer.getBoundingClientRect();
  if (Math.abs(placed.top - view.top) > MIN_MOVE_PX || Math.abs(placed.left - view.left) > MIN_MOVE_PX) {
    layer.style.left = `${view.left * 2 - placed.left}px`;
    layer.style.top = `${view.top * 2 - placed.top}px`;
  }

  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    layer.remove();
  };
  setTimeout(remove, MOTION.outMs + 300);
  requestAnimationFrame(() => {
    const scrollDelta = scroller.scrollTop - scrollTopBefore;
    const expectedTop = from.top - scrollDelta;
    const expectedBottom = from.bottom - scrollDelta;
    for (const candidate of list.children) {
      if (known.has(candidate) || !(candidate instanceof HTMLElement)) continue;
      const rect = candidate.getBoundingClientRect();
      const directOverlap = Math.min(rect.bottom, from.bottom) - Math.max(rect.top, from.top);
      const scrolledOverlap = Math.min(rect.bottom, expectedBottom) - Math.max(rect.top, expectedTop);
      if (Math.max(directOverlap, scrolledOverlap) > Math.min(from.height, rect.height) / 2) {
        remove();
        return;
      }
    }
    const fade = ghost.animate(
      [
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: `scale(${(1 + MOTION.scaleFrom) / 2})` },
      ],
      { duration: MOTION.outMs, easing: MOTION.easeExit, fill: "forwards" },
    );
    fade.finished.then(remove, remove);
    for (const { element, top } of before) {
      if (!element.isConnected) continue;
      // Cancel any prior exit-slide on this row before measuring so rapid removals never stack or bounce.
      const previous = activeRowSlides.get(element);
      if (previous) {
        previous.cancel?.();
        activeRowSlides.delete(element);
      }
      const moved = top - element.getBoundingClientRect().top;
      if (Math.abs(moved) < MIN_MOVE_PX || Math.abs(moved) > view.height) continue;
      const slide = element.animate([{ transform: `translateY(${moved}px)` }, { transform: "translateY(0)" }], {
        duration: MOTION.inMs,
        easing: MOTION.easeMove,
        composite: "add",
      });
      activeRowSlides.set(element, slide);
      const clear = () => {
        if (activeRowSlides.get(element) === slide) activeRowSlides.delete(element);
      };
      slide.finished.then(clear, clear);
    }
  });
  return true;
}
