/**
 * How the sidebar rows move when the list changes under them (fork FEATURES #73).
 *
 * Two cases, one technique (FLIP: measure where a row was, let the DOM change, measure where it is,
 * and play the difference back to zero on the compositor):
 *
 * - A row that is removed, added or moved by anything but a drag (archive, delete, a new chat, a
 *   menu move): the rows that stay slide to their new places instead of jumping.
 * - A drag that drops: when the drag ends, the rows lose their drag offsets at once, but the new
 *   order arrives only when the host has saved it, a few hundred milliseconds later. In between, the
 *   rows jumped back to the old order and then jumped again to the new one. The rows now stay where
 *   the drop left them (the dropped row under the pointer) until the new order is in the DOM, and
 *   then slide to it.
 *
 * Positions are measured with the row's own animations cancelled and, while a drop settles, with
 * the CSS offset transition off (`data-sidebar-settling` in `app-shell.css`), so a measurement is
 * always the layout position.
 *
 * Fork (docs/fork/FEATURES.md #94): sections and folders are rows here too, so a dropped folder
 * settles as a dropped chat does. A row in a section moves with it, so it plays only the part of its
 * move that its section does not.
 */

import { cancelFrameBatch, type FrameBatchJob, queueFrameBatch } from "../../frame-batch";
import { prefersReducedMotion } from "../../utils";

/**
 * Fork (docs/fork/FEATURES.md, "Sidebar rows slide between groups"): chat rows carry
 * `data-sidebar-motion-id` in every group, the Unread and Waiting groups too. Those rows have no
 * `data-chat-id` (it makes a row a drag target), so a chat that left the Unread group used to teleport
 * to its folder; now it slides there like any other move.
 */
const CHAT_ROW_SELECTOR = "[data-sidebar-motion-id], [data-chat-id]";
const ROW_SELECTOR = `${CHAT_ROW_SELECTOR}, [data-section-id]`;

function isInsideChatRow(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(CHAT_ROW_SELECTOR) !== null;
}

/** The key of a chat row or a section, unique across both kinds. */
export function sidebarRowKey(kind: "chat" | "section", id: string): string {
  return `${kind}:${id}`;
}

function rowKey(row: HTMLElement): string {
  const chatId = row.dataset.sidebarMotionId ?? row.dataset.chatId;
  return chatId !== undefined ? sidebarRowKey("chat", chatId) : sidebarRowKey("section", row.dataset.sectionId ?? "");
}
/** How long a row takes to slide to its new place. */
export const SIDEBAR_ROW_SLIDE_MS = 200;
/** The longest a drop holds the rows before it settles on whatever order the list has then. */
export const SIDEBAR_DROP_HOLD_MS = 900;
const SLIDE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
/** Transitions that change how a row looks but never where any row is. */
const PAINT_ONLY_TRANSITIONS: ReadonlySet<string> = new Set([
  "color",
  "background-color",
  "border-color",
  "outline-color",
  "text-decoration-color",
  "fill",
  "stroke",
  "box-shadow",
  "opacity",
  "filter",
  "visibility",
]);

/**
 * The vertical distance each element must be drawn back by so that it shows where it was. Elements
 * that were not there before, or that did not move by at least half a pixel, are left out.
 */
export function rowSlideDeltas<K>(before: Map<K, number>, after: Map<K, number>): Map<K, number> {
  const deltas = new Map<K, number>();
  for (const [key, top] of after) {
    const previous = before.get(key);
    if (previous === undefined) continue;
    const delta = previous - top;
    if (Math.abs(delta) >= 0.5) deltas.set(key, delta);
  }
  return deltas;
}

/** Whether two id orders differ. */
export function rowOrderChanged(before: readonly string[], after: readonly string[]): boolean {
  if (before.length !== after.length) return true;
  return before.some((id, index) => after[index] !== id);
}

/**
 * A row that moves to another section is a new element there. It takes the place of the element
 * with its key that left the list, so it slides from where that one was.
 */
function carryOver(before: Map<HTMLElement, number>, now: Map<HTMLElement, number>): Map<HTMLElement, number> {
  const gone = new Map<string, number>();
  for (const [row, top] of before) {
    const key = rowKey(row);
    if (!row.isConnected && !gone.has(key)) gone.set(key, top);
  }
  if (gone.size === 0) return before;
  const merged = new Map(before);
  for (const row of now.keys()) {
    const top = gone.get(rowKey(row));
    if (!merged.has(row) && top !== undefined) merged.set(row, top);
  }
  return merged;
}

/**
 * `rowSlideDeltas` for rows in sections that move too: each row's move less the move of the section it
 * is in, because the section's transform already carries the rows in it.
 */
function ownSlideDeltas(before: Map<HTMLElement, number>, after: Map<HTMLElement, number>): Map<HTMLElement, number> {
  const deltas = rowSlideDeltas(before, after);
  const moved = (row: HTMLElement) => deltas.get(row) ?? 0;
  const own = new Map<HTMLElement, number>();
  for (const row of after.keys()) {
    if (!before.has(row)) continue;
    const section = row.parentElement?.closest<HTMLElement>(ROW_SELECTOR);
    const delta = moved(row) - (section ? moved(section) : 0);
    if (Math.abs(delta) >= 0.5) own.set(row, delta);
  }
  return own;
}

export interface SidebarDropSettle {
  /** The row that was dropped (`sidebarRowKey`). It starts under the pointer. */
  key: string;
  /** The pointer's vertical position at the drop, in the viewport. */
  clientY: number;
  /** False when the drop leaves the order as it is: the rows settle at once. */
  expectsChange: boolean;
}

export function createSidebarRowMotion() {
  let list: HTMLElement | undefined;
  let observer: MutationObserver | undefined;
  /** Where each row was at the last measurement, in list content coordinates. */
  let tops = new Map<HTMLElement, number>();
  const animations = new Map<HTMLElement, Animation>();
  let settle: {
    from: Map<HTMLElement, number>;
    order: string[];
    expectsChange: boolean;
    timer: number;
  } | null = null;
  let settleEndTimer: number | null = null;

  function rows(): HTMLElement[] {
    return list ? [...list.querySelectorAll<HTMLElement>(ROW_SELECTOR)] : [];
  }

  function order(): string[] {
    return rows().map(rowKey);
  }

  function stopAnimation(row: HTMLElement): void {
    animations.get(row)?.cancel();
    animations.delete(row);
  }

  /** Layout positions: each row's running slide is cancelled first, then all rects are read in one pass. */
  function measure(): Map<HTMLElement, number> {
    const next = new Map<HTMLElement, number>();
    if (!list) return next;
    const current = rows();
    for (const row of current) stopAnimation(row);
    const offset = list.scrollTop - list.getBoundingClientRect().top;
    for (const row of current) next.set(row, row.getBoundingClientRect().top + offset);
    return next;
  }

  /** Visual positions: drag offsets and running slides included. */
  function measureVisual(): Map<HTMLElement, number> {
    const next = new Map<HTMLElement, number>();
    if (!list) return next;
    const offset = list.scrollTop - list.getBoundingClientRect().top;
    for (const row of rows()) next.set(row, row.getBoundingClientRect().top + offset);
    return next;
  }

  const deferredRemeasureJob: FrameBatchJob = {
    read() {
      if (!list || settle || animations.size > 0) return undefined;
      tops = measure();
      return undefined;
    },
  };

  function slide(deltas: Map<HTMLElement, number>): void {
    if (prefersReducedMotion()) return;
    for (const [row, delta] of deltas) {
      if (typeof row.animate !== "function") continue;
      const animation = row.animate([{ transform: `translate3d(0, ${delta}px, 0)` }, { transform: "none" }], {
        duration: SIDEBAR_ROW_SLIDE_MS,
        easing: SLIDE_EASING,
      });
      animations.set(row, animation);
      animation.onfinish = () => {
        if (animations.get(row) !== animation) return;
        animations.delete(row);
        // The last slide is done: measure again what changed while the rows moved.
        if (animations.size === 0 && !settle && list) tops = measure();
      };
    }
  }

  function hold(deltas: Map<HTMLElement, number>): void {
    for (const [row, delta] of deltas) {
      if (typeof row.animate !== "function") continue;
      const transform = `translate3d(0, ${delta}px, 0)`;
      animations.set(
        row,
        row.animate([{ transform }, { transform }], { duration: SIDEBAR_DROP_HOLD_MS * 2, fill: "forwards" }),
      );
    }
  }

  function observe(withAttributes: boolean): void {
    if (!list || !observer) return;
    observer.disconnect();
    observer.observe(
      list,
      withAttributes
        ? { attributes: true, attributeFilter: ["class", "style"], childList: true, subtree: true }
        : { childList: true, subtree: true },
    );
  }

  function finishSettle(): void {
    if (!settle) return;
    const from = settle.from;
    clearTimeout(settle.timer);
    settle = null;
    const now = measure();
    slide(ownSlideDeltas(carryOver(from, now), now));
    tops = now;
    observe(false);
    if (settleEndTimer !== null) clearTimeout(settleEndTimer);
    // The offset transition comes back once the rows are in place.
    settleEndTimer = window.setTimeout(() => {
      settleEndTimer = null;
      list?.removeAttribute("data-sidebar-settling");
    }, SIDEBAR_ROW_SLIDE_MS);
  }

  function onMutations(records: MutationRecord[]): void {
    if (!list) return;
    if (settle) {
      if (!settle.expectsChange || rowOrderChanged(settle.order, order())) {
        finishSettle();
        return;
      }
      // The drag offsets are gone but the new order is not in yet: keep every row where it was.
      const now = measure();
      hold(ownSlideDeltas(settle.from, now));
      return;
    }
    const rowsChanged = records.some((record) =>
      [...record.addedNodes, ...record.removedNodes].some(
        (node) => node instanceof HTMLElement && (node.matches(ROW_SELECTOR) || node.querySelector(ROW_SELECTOR)),
      ),
    );
    // Fork (docs/fork/FEATURES.md, "Sidebar rows slide between groups"): a change that adds or removes no
    // row (a badge, a time, a preview) must not stop the rows that are sliding. Measuring cancels the
    // slides, and such a change follows nearly every reorder, so the rows used to jump after all.
    // Fork (sw2x layout-tabs): skip re-measuring on mutations contained inside chat rows (e.g. active
    // highlight or unread badge changes during a chat switch), and defer non-row structural mutations to
    // the shared frame batch so MutationObserver never forces a synchronous layout mid-switch.
    if (!rowsChanged) {
      if (animations.size === 0 && !records.every((record) => isInsideChatRow(record.target))) {
        queueFrameBatch(deferredRemeasureJob);
      }
      return;
    }
    cancelFrameBatch(deferredRemeasureJob);
    const now = measure();
    slide(ownSlideDeltas(carryOver(tops, now), now));
    tops = now;
  }

  /**
   * Fork (docs/fork/FEATURES.md, "Sidebar updates cost near zero while bots stream"): only a transition
   * that can move rows asks for a new measurement. A row's hover fill, a badge's color or a fade ending
   * measured every row of the list, a forced layout per hovered row and per scroll frame.
   */
  function onTransitionEnd(event: TransitionEvent): void {
    if (!PAINT_ONLY_TRANSITIONS.has(event.propertyName)) remember();
  }

  /** Measures again after something that moves rows without adding or removing one (a folder opening). */
  function remember(): void {
    if (!list || settle || animations.size > 0) return;
    cancelFrameBatch(deferredRemeasureJob);
    tops = measure();
  }

  function attach(element: HTMLElement): () => void {
    detach();
    list = element;
    if (typeof MutationObserver === "undefined") return detach;
    observer = new MutationObserver(onMutations);
    observe(false);
    tops = measure();
    element.addEventListener("transitionend", onTransitionEnd);
    element.addEventListener("pointerdown", remember, true);
    element.addEventListener("contextmenu", remember, true);
    return detach;
  }

  function detach(): void {
    cancelFrameBatch(deferredRemeasureJob);
    observer?.disconnect();
    observer = undefined;
    if (settle) clearTimeout(settle.timer);
    settle = null;
    if (settleEndTimer !== null) clearTimeout(settleEndTimer);
    settleEndTimer = null;
    for (const row of [...animations.keys()]) stopAnimation(row);
    if (list) {
      list.removeEventListener("transitionend", onTransitionEnd);
      list.removeEventListener("pointerdown", remember, true);
      list.removeEventListener("contextmenu", remember, true);
      list.removeAttribute("data-sidebar-settling");
    }
    list = undefined;
  }

  /**
   * Call on drop, before the drag state is reset and before the drop is committed: it reads the
   * rows where the drag shows them.
   */
  function beginDropSettle(drop: SidebarDropSettle): void {
    if (!list || !observer || prefersReducedMotion()) return;
    const from = measureVisual();
    const dropped = rows().find(
      (row) => rowKey(row) === drop.key && (row.dataset.sectionId !== undefined || row.closest("[data-section-id]")),
    );
    if (dropped) {
      // A folder is held by its header, so the header comes to rest under the pointer.
      const header = dropped.dataset.sectionId !== undefined ? dropped.querySelector(":scope > header") : null;
      const height = (header ?? dropped).getBoundingClientRect().height;
      const bounds = list.getBoundingClientRect();
      const top = Math.min(Math.max(drop.clientY - height / 2, bounds.top), bounds.bottom - height);
      const next = top - bounds.top + list.scrollTop;
      // The rows in a dropped folder come along with it.
      const shift = next - (from.get(dropped) ?? next);
      for (const [row, rowTop] of from) if (row !== dropped && dropped.contains(row)) from.set(row, rowTop + shift);
      from.set(dropped, next);
    }
    if (settle) clearTimeout(settle.timer);
    if (settleEndTimer !== null) clearTimeout(settleEndTimer);
    settleEndTimer = null;
    list.setAttribute("data-sidebar-settling", "");
    settle = {
      from,
      order: order(),
      expectsChange: drop.expectsChange,
      timer: window.setTimeout(finishSettle, SIDEBAR_DROP_HOLD_MS),
    };
    observe(true);
  }

  return { attach, beginDropSettle, detach };
}
