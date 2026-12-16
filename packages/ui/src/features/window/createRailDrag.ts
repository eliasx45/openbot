/**
 * Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): drags a rail button to
 * another place on the rail or into the server menu, and a row of the server menu back out.
 *
 * It moves like a chat dragged in the sidebar: the same bounded preview follows the pointer
 * (`createBoundedDragPreview`), the buttons it passes slide aside on the compositor with the sidebar's
 * offset transition, and on drop every button that moved plays FLIP from where it showed to its new
 * place in the sidebar's slide time and curve (`sidebar-row-motion.ts`), the dropped one from under the
 * pointer. The drag uses pointer events rather than native drag and drop: the drop target is in a
 * popup (Kobalte blocks pointer events outside it while it is open) and a press on Help opens its menu.
 */
import { createSignal, flush } from "solid-js";
import { suppressAllTooltips } from "../../motion-tooltip";
import { prefersReducedMotion } from "../../utils";
import { SIDEBAR_ROW_SLIDE_MS } from "../sidebar/sidebar-row-motion";
import {
  RAIL_MORE_SLOT,
  type RailDragGeometry,
  type RailDragSourceKind,
  type RailDropTarget,
  type RailSlot,
  railDragOffsets,
  railDropIsNoop,
  railDropTargetAt,
  railRowOffsets,
} from "./rail-drag-geometry";
import type { ResolvedRail } from "./rail-layout";
import type { RailOverflowHost } from "./rail-overflow";

/** The pointer moves this far before a press becomes a drag. */
const DRAG_START_PX = 5;
const SLIDE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const INTO_SERVER_MS = 180;

export interface RailDragDeps {
  nav: () => HTMLElement | undefined;
  resolved: () => ResolvedRail;
  host: () => RailOverflowHost | undefined;
  overflow: () => boolean;
  /** A press on this button opens a menu (Help): the press waits until it is clearly not a drag. */
  opensOnPress: (id: string) => boolean;
  commit: (id: string, target: RailDropTarget, source: RailDragSourceKind) => void;
}

interface Pending {
  id: string;
  kind: RailDragSourceKind;
  element: HTMLElement;
  pressTarget: EventTarget | null;
  heldPress: boolean;
  pointerId: number;
  x: number;
  y: number;
}

let replayingPress = false;

/**
 * Where an element is laid out, without its transform: a drag can start while the last drop's slides
 * still run, and the drop places must be the layout's, not where a slide shows the button for a moment.
 */
function slotOf(element: Element): RailSlot {
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const matrix = style.transform && style.transform !== "none" ? new DOMMatrixReadOnly(style.transform) : null;
  // The drop slides move the `translate` property (see `settle`); the drag offsets move `transform`.
  const [slideX = 0, slideY = 0] =
    style.translate && style.translate !== "none" ? style.translate.split(" ").map(Number.parseFloat) : [];
  const x = (matrix?.e ?? 0) + (Number.isFinite(slideX) ? slideX : 0);
  const y = (matrix?.f ?? 0) + (Number.isFinite(slideY) ? slideY : 0);
  return { top: rect.top - y, bottom: rect.bottom - y, left: rect.left - x, right: rect.right - x };
}

function gapOf(element: Element): number {
  const value = Number.parseFloat(getComputedStyle(element).rowGap);
  return Number.isFinite(value) ? value : 0;
}

/**
 * One element in the body, made when the rail first shows, holds the preview, the sheet and the ghost.
 * In this app, taking a child out of the body while other children follow it restyles the whole window
 * (about 40 ms on a busy one); tooltips and menus add and take out their copies there all the time. In
 * their own layer, ours never have a body sibling after them, and theirs never have ours after them.
 */
function dragLayer(): HTMLElement {
  const existing = document.querySelector<HTMLElement>("body > .window-rail-drag-layer");
  if (existing) return existing;
  const layer = document.createElement("div");
  layer.className = "window-rail-drag-layer";
  document.body.prepend(layer);
  return layer;
}

/**
 * The lifted button that follows the pointer: a copy of the button on its own layer, moved with a
 * transform only, kept inside the window (as `createBoundedDragPreview` keeps the sidebar's).
 */
function createRailPreview() {
  let element: HTMLElement | undefined;
  let box = { width: 0, height: 0, offsetX: 0, offsetY: 0 };

  function move(clientX: number, clientY: number): void {
    if (!element) return;
    const left = Math.min(Math.max(clientX - box.offsetX, 0), Math.max(0, window.innerWidth - box.width));
    const top = Math.min(Math.max(clientY - box.offsetY, 0), Math.max(0, window.innerHeight - box.height));
    // Use CSS `translate` (applied outside `scale`), not `transform`: `@keyframes window-rail-drag-lift`
    // animates `scale: 1.08`, which per CSS Transforms Level 2 would otherwise multiply `transform`'s
    // translation by 1.08 and shift bottom-rail previews ~55–65px below the pointer.
    element.style.translate = `${left}px ${top}px`;
  }

  function start(next: HTMLElement, size: typeof box): void {
    stop();
    element = next;
    box = size;
    next.setAttribute("aria-hidden", "true");
    next.setAttribute("inert", "");
    next.removeAttribute("tabindex");
    next.style.left = "0px";
    next.style.top = "0px";
    next.style.width = `${size.width}px`;
    next.style.height = `${size.height}px`;
    next.style.contain = "layout paint style";
    next.style.willChange = "translate, scale";
    dragLayer().append(next);
  }

  /** Lets go of the element without taking it out (it flies into the server button first). */
  function release(): void {
    element = undefined;
  }

  function stop(): void {
    element?.remove();
    element = undefined;
  }

  return { move, start, release, stop };
}

export function createRailDrag(deps: RailDragDeps) {
  const [draggingId, setDraggingId] = createSignal<string | null>(null);
  const [draggingKind, setDraggingKind] = createSignal<RailDragSourceKind | null>(null);
  const [offsets, setOffsets] = createSignal<Record<string, number>>({});
  const [rowOffsets, setRowOffsets] = createSignal<Record<string, number>>({});
  const [dropOnServer, setDropOnServer] = createSignal(false);
  const [received, setReceived] = createSignal(0);
  const preview = createRailPreview();
  const animations = new Map<string, Animation>();
  let previewElement: HTMLElement | undefined;
  let pending: Pending | null = null;
  let dragging = false;
  let geometry: RailDragGeometry | null = null;
  let target: RailDropTarget | null = null;
  let point = { x: 0, y: 0 };
  let frame: number | null = null;
  let suppressClickUntil = 0;
  let settleTimer: number | undefined;
  let shield: HTMLElement | undefined;

  function items(): HTMLElement[] {
    const nav = deps.nav();
    return nav ? [...nav.querySelectorAll<HTMLElement>("[data-rail-item], [data-rail-fixed]")] : [];
  }

  function rows(): HTMLElement[] {
    const list = deps.host()?.list();
    return list ? [...list.querySelectorAll<HTMLElement>("[data-rail-row]")] : [];
  }

  function keyOf(element: HTMLElement): string {
    if (element.dataset.railRow !== undefined) return `row:${element.dataset.railRow}`;
    return element.dataset.railItem ?? element.dataset.railFixed ?? "";
  }

  function measure(): RailDragGeometry | null {
    const nav = deps.nav();
    if (!nav) return null;
    const groups = nav.querySelectorAll<HTMLElement>(
      ":scope > .window-rail-group, :scope > .window-rail-end > .window-rail-group",
    );
    const top = groups[0];
    const bottom = groups[1];
    if (!top || !bottom) return null;
    const slots = new Map<string, RailSlot>();
    for (const element of items())
      slots.set(element.dataset.railItem ?? element.dataset.railFixed ?? "", slotOf(element));
    const rowSlots = new Map<string, RailSlot>();
    const rowElements = rows();
    for (const row of rowElements) rowSlots.set(row.dataset.railRow ?? "", slotOf(row));
    const list = deps.host()?.list();
    const firstRow = rowElements[0];
    const secondRow = rowElements[1];
    const button = nav.querySelector(".window-rail-button");
    const server = deps.host()?.trigger();
    return {
      nav: slotOf(nav),
      top: slotOf(top),
      bottom: slotOf(bottom),
      server: server?.isConnected ? slotOf(server) : null,
      menu: list?.isConnected ? slotOf(list.closest("[role='menu']") ?? list) : null,
      slots,
      rows: rowSlots,
      gap: gapOf(top),
      rowGap:
        firstRow && secondRow ? secondRow.getBoundingClientRect().top - firstRow.getBoundingClientRect().bottom : 0,
      buttonHeight: button ? button.getBoundingClientRect().height : 36,
    };
  }

  function createPreview(source: HTMLElement): HTMLElement {
    const button = source.matches(".window-rail-button") ? source : source.querySelector(".window-rail-button");
    let element: HTMLElement;
    if (button) {
      const clone = button.cloneNode(true);
      element = clone instanceof HTMLElement ? clone : document.createElement("div");
    } else {
      // A row of the server menu lifts as the rail button it becomes.
      element = document.createElement("div");
      element.className = "window-rail-button";
      const icon = source.querySelector("svg");
      if (icon) element.append(icon.cloneNode(true));
    }
    element.removeAttribute("aria-current");
    element.removeAttribute("id");
    element.classList.add("window-rail-drag-preview");
    if (prefersReducedMotion()) element.dataset.reducedMotion = "";
    previewElement = element;
    return element;
  }

  function apply(next: RailDropTarget | null): void {
    target = next;
    const session = pending;
    const measured = geometry;
    if (!session || !measured) return;
    const source = { id: session.id, kind: session.kind };
    setOffsets(railDragOffsets(measured, deps.resolved(), source, next));
    setRowOffsets(railRowOffsets(measured, deps.resolved(), source, next));
    setDropOnServer(next?.button === true);
  }

  function resolveTarget(): RailDropTarget | null {
    const session = pending;
    if (!session || !geometry) return null;
    return railDropTargetAt(geometry, deps.resolved(), { id: session.id, kind: session.kind }, point, {
      overflow: deps.overflow(),
    });
  }

  function sameTarget(left: RailDropTarget | null, right: RailDropTarget | null): boolean {
    if (left === null || right === null) return left === right;
    return left.place === right.place && left.index === right.index && left.button === right.button;
  }

  function runFrame(): void {
    frame = null;
    if (!dragging) return;
    const next = resolveTarget();
    if (!sameTarget(next, target)) apply(next);
  }

  function begin(event: PointerEvent): void {
    const session = pending;
    if (!session) return;
    // The last drop may still settle: its offsets must slide again from now on.
    window.clearTimeout(settleTimer);
    deps.nav()?.removeAttribute("data-rail-settling");
    deps.host()?.list()?.removeAttribute("data-rail-settling");
    geometry = measure();
    if (!geometry) {
      reset();
      return;
    }
    dragging = true;
    // On the rail, not the root: an attribute on the root restyles the whole window.
    deps.nav()?.setAttribute("data-rail-drag-active", "");
    const source = session.element.getBoundingClientRect();
    const size = session.kind === "menu" ? geometry.buttonHeight : null;
    preview.start(createPreview(session.element), {
      width: size ?? source.width,
      height: size ?? source.height,
      // The pointer keeps its place on the button; on a wide menu row, the icon's place.
      offsetX: Math.min(Math.max(session.x - source.left, 0), size ?? source.width),
      offsetY: Math.min(Math.max(session.y - source.top, 0), size ?? source.height),
    });
    // The sheet goes in last, after the preview: taking a last child out restyles nothing else, while
    // taking out a child with siblings after it restyles the whole window (about 40 ms on a busy one).
    shield?.remove();
    shield = document.createElement("div");
    shield.className = "window-rail-drag-shield";
    shield.setAttribute("aria-hidden", "true");
    dragLayer().append(shield);
    preview.move(event.clientX, event.clientY);
    setDraggingId(session.id);
    setDraggingKind(session.kind);
    point = { x: event.clientX, y: event.clientY };
    apply(resolveTarget());
  }

  function onPointerMove(event: PointerEvent): void {
    const session = pending;
    if (!session || event.pointerId !== session.pointerId) return;
    if (!dragging) {
      if (Math.hypot(event.clientX - session.x, event.clientY - session.y) < DRAG_START_PX) return;
      begin(event);
      if (!dragging) return;
    }
    event.preventDefault();
    point = { x: event.clientX, y: event.clientY };
    preview.move(event.clientX, event.clientY);
    if (frame === null) frame = requestAnimationFrame(runFrame);
  }

  function swallowClick(event: MouseEvent): void {
    if (Date.now() > suppressClickUntil) return;
    suppressClickUntil = 0;
    event.stopPropagation();
    event.preventDefault();
  }

  function onPointerUp(event: PointerEvent): void {
    const session = pending;
    if (!session || event.pointerId !== session.pointerId) return;
    if (dragging) {
      // Kobalte chooses the menu row under a release; the drop takes the release first.
      event.stopPropagation();
      event.preventDefault();
      point = { x: event.clientX, y: event.clientY };
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      drop(resolveTarget());
      return;
    }
    const held = session.heldPress ? session.pressTarget : null;
    reset();
    // A press held back from a button that opens its menu on press: it was a click, so press it now.
    if (held instanceof HTMLElement && held.isConnected) {
      replayingPress = true;
      try {
        held.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            cancelable: true,
            composed: true,
            button: 0,
            buttons: 1,
            isPrimary: true,
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            clientX: event.clientX,
            clientY: event.clientY,
          }),
        );
      } finally {
        replayingPress = false;
      }
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !dragging) return;
    event.preventDefault();
    event.stopPropagation();
    drop(null);
  }

  function onBlur(): void {
    if (dragging) drop(null);
    else reset();
  }

  /** A press that may become a drag selects no text on its way across the window. */
  function noSelection(event: Event): void {
    event.preventDefault();
  }

  function listen(on: boolean): void {
    if (on) {
      document.addEventListener("selectstart", noSelection, true);
      window.addEventListener("pointermove", onPointerMove, { capture: true, passive: false });
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("pointercancel", onBlur, true);
      window.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("blur", onBlur);
      return;
    }
    document.removeEventListener("selectstart", noSelection, true);
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("pointercancel", onBlur, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", onBlur);
  }

  function reset(): void {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (pending) {
      listen(false);
      suppressAllTooltips(false);
    }
    pending = null;
    dragging = false;
    geometry = null;
    target = null;
    deps.nav()?.removeAttribute("data-rail-drag-active");
    shield?.remove();
    shield = undefined;
    setDraggingId(null);
    setDraggingKind(null);
    setOffsets({});
    setRowOffsets({});
    setDropOnServer(false);
  }

  function visualRects(): Map<string, DOMRect> {
    const rects = new Map<string, DOMRect>();
    for (const element of [...items(), ...rows()]) rects.set(keyOf(element), element.getBoundingClientRect());
    return rects;
  }

  function stopAnimation(key: string): void {
    animations.get(key)?.cancel();
    animations.delete(key);
  }

  function play(element: HTMLElement, key: string, keyframes: Keyframe[], duration: number): void {
    if (typeof element.animate !== "function") return;
    // The slides animate `translate` and `scale`, not `transform`: the drag offsets live on `transform`
    // with their own transition, and a new drag can start while these still run.
    const animation = element.animate(keyframes, { duration, easing: SLIDE_EASING });
    animations.set(key, animation);
    animation.onfinish = animation.oncancel = () => {
      if (animations.get(key) === animation) animations.delete(key);
      element.classList.remove("window-rail-item-landing");
    };
  }

  /** FLIP: every button and row that moved slides from where it showed to its new place. */
  function settle(
    before: Map<string, DOMRect>,
    droppedKey: string | null,
    from: DOMRect | null,
    enteringKey: string | null = null,
  ): void {
    if (prefersReducedMotion()) return;
    const elements = [...items(), ...rows()];
    for (const element of elements) stopAnimation(keyOf(element));
    for (const element of elements) {
      const key = keyOf(element);
      const now = element.getBoundingClientRect();
      if (key === droppedKey && from) {
        const row = element.dataset.railRow !== undefined;
        const dx = row ? from.left - now.left : from.left + from.width / 2 - (now.left + now.width / 2);
        const dy = from.top + from.height / 2 - (now.top + now.height / 2);
        const scale = row ? 1 : from.width / Math.max(1, now.width);
        element.classList.add("window-rail-item-landing");
        play(
          element,
          key,
          [
            { translate: `${dx}px ${dy}px`, scale: `${scale}` },
            { translate: "0px 0px", scale: "1" },
          ],
          SIDEBAR_ROW_SLIDE_MS,
        );
        continue;
      }
      const was = before.get(key);
      if (!was) {
        // A button that comes back from the server menu by its command grows in at its place.
        if (enteringKey === "*" || key === enteringKey)
          play(
            element,
            key,
            [
              { scale: "0.6", opacity: 0 },
              { scale: "1", opacity: 1 },
            ],
            SIDEBAR_ROW_SLIDE_MS,
          );
        continue;
      }
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      play(element, key, [{ translate: `${dx}px ${dy}px` }, { translate: "0px 0px" }], SIDEBAR_ROW_SLIDE_MS);
    }
  }

  /** The preview flies into the server button and fades, then the button takes it with a pulse. */
  function flyIntoServer(element: HTMLElement): void {
    const server = deps.host()?.trigger();
    if (!server || prefersReducedMotion() || typeof element.animate !== "function") {
      element.remove();
      return;
    }
    const from = element.getBoundingClientRect();
    const to = server.getBoundingClientRect();
    const dx = to.left + to.width / 2 - (from.left + from.width / 2);
    const dy = to.top + to.height / 2 - (from.top + from.height / 2);
    const [rawX, rawY] = element.style.translate ? element.style.translate.split(" ").map(Number.parseFloat) : [];
    const startX = rawX !== undefined && Number.isFinite(rawX) ? rawX : from.left;
    const startY = rawY !== undefined && Number.isFinite(rawY) ? rawY : from.top;
    const computedScale = getComputedStyle(element).scale;
    const startScale = computedScale && computedScale !== "none" ? computedScale : "1";
    const animation = element.animate(
      [
        { translate: `${startX}px ${startY}px`, scale: startScale, opacity: 1 },
        { translate: `${startX + dx}px ${startY + dy}px`, scale: "0.4", opacity: 0 },
      ],
      { duration: INTO_SERVER_MS, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
    );
    animation.onfinish = animation.oncancel = () => element.remove();
  }

  function drop(next: RailDropTarget | null): void {
    const session = pending;
    if (!session) return;
    const before = visualRects();
    const lifted = previewElement;
    const from = lifted?.isConnected ? lifted.getBoundingClientRect() : null;
    const nav = deps.nav();
    nav?.setAttribute("data-rail-settling", "");
    deps.host()?.list()?.setAttribute("data-rail-settling", "");
    const change = next !== null && !railDropIsNoop(deps.resolved(), session.id, next);
    const intoServer = change && next?.place === "server" && session.kind === "rail";
    const outOfMenu = change && session.kind === "menu" && next?.place !== "server";
    if (outOfMenu) {
      // The menu closes first, with the dragged row still hidden and every row in place: its exit
      // animation plays a copy of it as it is now, so no row moves up into the gap while it fades.
      deps.host()?.list()?.removeAttribute("data-rail-settling");
      deps.host()?.close();
      flush();
    }
    // The sheet first, then the preview: each is the last child of the body when it goes.
    shield?.remove();
    shield = undefined;
    // Keep the preview: it flies into the server button, then takes itself out.
    previewElement = undefined;
    if (intoServer) preview.release();
    else preview.stop();
    reset();
    suppressClickUntil = Date.now() + 400;
    if (change && next) deps.commit(session.id, next, session.kind);
    if (intoServer) setReceived((count) => count + 1);
    flush();
    const droppedKey = intoServer ? null : session.kind === "menu" && !outOfMenu ? `row:${session.id}` : session.id;
    settle(before, droppedKey, intoServer ? null : from);
    if (intoServer && lifted) flyIntoServer(lifted);
    window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(() => {
      nav?.removeAttribute("data-rail-settling");
      deps.host()?.list()?.removeAttribute("data-rail-settling");
    }, SIDEBAR_ROW_SLIDE_MS);
  }

  /** A ghost of a rail button where it shows now, to fly into the server button. */
  function ghostOf(id: string): HTMLElement | undefined {
    const frameElement = items().find((element) => element.dataset.railItem === id);
    const button = frameElement?.querySelector<HTMLElement>(".window-rail-button");
    if (!button) return undefined;
    const rect = button.getBoundingClientRect();
    const clone = button.cloneNode(true);
    if (!(clone instanceof HTMLElement)) return undefined;
    clone.removeAttribute("aria-current");
    clone.removeAttribute("id");
    clone.classList.add("window-rail-drag-preview", "window-rail-drag-ghost");
    clone.setAttribute("aria-hidden", "true");
    clone.setAttribute("inert", "");
    clone.style.left = "0px";
    clone.style.top = "0px";
    clone.style.width = `${rect.width}px`;
    clone.style.height = `${rect.height}px`;
    clone.style.translate = `${rect.left}px ${rect.top}px`;
    dragLayer().append(clone);
    return clone;
  }

  /**
   * A move by a command (right-click "Move to server menu", the row's "Move to rail", "Reset rail"):
   * the buttons slide to their new places as after a drop; a button that leaves flies into the server
   * button, one that comes back grows in.
   */
  function animateChange(
    change: () => void,
    /** `entering: "*"`: every button that was not on the rail grows in (a reset). */
    options: { leaving?: string; entering?: string } = {},
  ): void {
    if (pending) reset();
    const reduced = prefersReducedMotion();
    const before = visualRects();
    const ghost = options.leaving && !reduced ? ghostOf(options.leaving) : undefined;
    change();
    flush();
    settle(before, null, null, options.entering ?? null);
    if (options.leaving) setReceived((count) => count + 1);
    if (ghost) flyIntoServer(ghost);
  }

  /** On a rail button's pointerdown (capture): starts watching for a drag. */
  function pointerDown(event: PointerEvent, id: string, kind: RailDragSourceKind, element: HTMLElement): void {
    if (replayingPress) return;
    if (event.button !== 0 || event.pointerType === "touch" || !event.isPrimary) return;
    if (pending) reset();
    const heldPress = kind === "rail" && deps.opensOnPress(id);
    // A press on Help would open its menu at once; it waits for the release (see `onPointerUp`).
    if (heldPress) event.stopPropagation();
    suppressAllTooltips(true);
    pending = {
      id,
      kind,
      element,
      pressTarget: event.target,
      heldPress,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
    listen(true);
  }

  function dispose(): void {
    reset();
    preview.stop();
    window.clearTimeout(settleTimer);
    for (const key of [...animations.keys()]) stopAnimation(key);
    window.removeEventListener("click", swallowClick, true);
  }

  window.addEventListener("click", swallowClick, true);
  dragLayer();

  return {
    draggingId,
    draggingKind,
    dropOnServer,
    received,
    offset: (id: string) => offsets()[id] ?? 0,
    moreOffset: () => offsets()[RAIL_MORE_SLOT] ?? 0,
    rowOffset: (id: string) => rowOffsets()[id] ?? 0,
    pointerDown,
    dispose,
    animateChange,
  };
}
