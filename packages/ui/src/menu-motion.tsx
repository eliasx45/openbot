import type { JSX } from "@solidjs/web";
import { onCleanup, onSettled } from "solid-js";
import { prefersReducedMotion } from "./utils";

const SWAP_MS = 200;
const SWAP_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const SWAP_BLUR = "blur(2px)";
const LARGE_RESIZE = 1.5;
const LARGE_RESIZE_OUT_END = 0.3;
const LARGE_RESIZE_IN_START = 0.75;
const HANDOFF_WAIT_MS = 180;
const LATE_HANDOFF_MS = 50;
const EXIT_FALLBACK_MS = 400;
const PLACEMENT_FRAMES = 6;
const NEAR_GROUP_PX = 24;

interface HeldSubmenu {
  copy: HTMLElement;
  panel: HTMLElement;
  group: Element;
  own: boolean;
  moving?: MovingState | undefined;
  natural?: DOMRect;
  itemWidths?: string[];
  timer: ReturnType<typeof setTimeout>;
}

export interface MotionPlace {
  trigger: Element;
  group: Element;
}

let held: HeldSubmenu | undefined;

let unmatched: { panel: HTMLElement; group: Element; until: number } | undefined;

const openInGroup = new Map<HTMLElement, Element>();

const claimedPanels = new WeakSet<HTMLElement>();

let pointer: { x: number; y: number } | undefined;

let pointerTracked = false;

function trackPointer(): void {
  if (pointerTracked) return;
  pointerTracked = true;
  document.addEventListener(
    "pointermove",
    (event) => {
      pointer = { x: event.clientX, y: event.clientY };
    },
    { capture: true, passive: true },
  );
}

function pointerNear(element: Element): boolean {
  if (element.matches(":hover")) return true;
  if (!pointer) return false;
  const rect = element.getBoundingClientRect();
  return (
    pointer.x >= rect.left - NEAR_GROUP_PX &&
    pointer.x <= rect.right + NEAR_GROUP_PX &&
    pointer.y >= rect.top - NEAR_GROUP_PX &&
    pointer.y <= rect.bottom + NEAR_GROUP_PX
  );
}

interface MovingState {
  rect: DOMRect;
  itemOpacity: number;
  surface: Keyframe;
}

const moves = new WeakMap<
  HTMLElement,
  { from: DOMRect; to: DOMRect; animation: Animation; large: boolean; surfaces: [Keyframe, Keyframe] }
>();

function movingState(panel: HTMLElement): MovingState | undefined {
  const move = moves.get(panel);
  const progress = move?.animation.effect?.getComputedTiming().progress;
  if (!move || move.animation.playState === "finished" || progress == null) return undefined;
  const mix = (from: number, to: number) => from + (to - from) * progress;
  return {
    rect: new DOMRect(
      mix(move.from.left, move.to.left),
      mix(move.from.top, move.to.top),
      mix(move.from.width, move.to.width),
      mix(move.from.height, move.to.height),
    ),
    itemOpacity: move.large ? Math.max(0, (progress - LARGE_RESIZE_IN_START) / (1 - LARGE_RESIZE_IN_START)) : progress,
    surface: move.surfaces[progress < 0.5 ? 0 : 1],
  };
}

const scrollOffsets = new WeakMap<HTMLElement, Array<[index: number, top: number, left: number]>>();

function insertCopy(copy: HTMLElement, parent: Node): void {
  parent.appendChild(copy);
  const offsets = scrollOffsets.get(copy);
  if (!offsets) return;
  const elements = copy.querySelectorAll("*");
  for (const [index, top, left] of offsets) {
    const element = elements[index];
    if (!element) continue;
    element.scrollTop = top;
    element.scrollLeft = left;
  }
}

function motionAllowed(element: HTMLElement): boolean {
  return typeof element.animate === "function" && !prefersReducedMotion();
}

function positionerOf(panel: HTMLElement): HTMLElement | null {
  return panel.closest<HTMLElement>("[data-popper-positioner]");
}

function triggerOf(panel: HTMLElement): HTMLElement | null {
  const id = panel.getAttribute("aria-labelledby");
  return id ? document.getElementById(id) : null;
}

function parentMenuOf(trigger: HTMLElement | null): Element | null {
  return trigger?.closest(".ui-action-menu") ?? null;
}

function playExit(copy: HTMLElement, panel: HTMLElement): void {
  delete panel.dataset.menuHold;
  if (panel.getAnimations().length === 0) {
    copy.remove();
    return;
  }
  const fallback = setTimeout(() => copy.remove(), EXIT_FALLBACK_MS);
  panel.addEventListener(
    "animationend",
    () => {
      clearTimeout(fallback);
      copy.remove();
    },
    { once: true },
  );
}

function releaseHeld(): void {
  if (!held) return;
  clearTimeout(held.timer);
  playExit(held.copy, held.panel);
  held = undefined;
}

function nextPanelExpected(panel: HTMLElement, own: MotionPlace | undefined): Element | null {
  if (own) {
    const waits = own.group.isConnected && pointerNear(own.group) && !own.trigger.matches(":hover");
    return waits ? own.group : null;
  }
  const trigger = triggerOf(panel);
  const parentMenu = parentMenuOf(trigger);
  const nextTriggerHovered =
    trigger !== null &&
    parentMenu?.isConnected === true &&
    Array.from(parentMenu.querySelectorAll("[aria-expanded]")).some(
      (element) => element !== trigger && element.matches(":hover"),
    );
  return nextTriggerHovered ? parentMenu : null;
}

/** The properties a panel's enter animates: a closing panel's exit starts from their values on screen. */
const ENTER_PROPERTIES = ["opacity", "transform", "translate", "scale"] as const;

type ShownStyle = Partial<Record<(typeof ENTER_PROPERTIES)[number], string>>;

function cssAnimations(element: HTMLElement): CSSAnimation[] {
  if (typeof CSSAnimation === "undefined") return [];
  return element.getAnimations().filter((animation): animation is CSSAnimation => animation instanceof CSSAnimation);
}

/**
 * What a panel shows now while its enter still runs (a menu closed right after it opened), so its exit goes on
 * from there instead of jumping back to full strength. Undefined once the enter has played.
 */
function enterInProgress(panel: HTMLElement): ShownStyle | undefined {
  if (!cssAnimations(panel).some((animation) => animation.pending || animation.playState === "running"))
    return undefined;
  const style = getComputedStyle(panel);
  return Object.fromEntries(ENTER_PROPERTIES.map((property) => [property, style.getPropertyValue(property)]));
}

interface ClosingExit {
  /** The exit's start on the document timeline, or how far it has played (and when that was read). */
  startTime: CSSNumberish | null;
  time: number;
  at: number;
  finished: boolean;
}

interface Closing {
  startTime: CSSNumberish | null;
  start: number;
  ended: boolean;
}

/** When the exit of a closed, still mounted panel started and whether it ended (it is read after the unmount). */
const closings = new WeakMap<HTMLElement, Closing>();

/** The exit a closed panel played before it unmounted. */
function closingExit(panel: HTMLElement): ClosingExit | undefined {
  const closing = closings.get(panel);
  if (!closing) return undefined;
  const at = performance.now();
  return {
    startTime: closing.startTime,
    time: at - closing.start,
    at,
    finished: closing.ended,
  };
}

/**
 * The copy goes on with the exit from the point the live panel reached: one exit, never a restart. It takes the live
 * exit's start time, so it does not wait a frame for its own start either.
 */
function continueExit(copyPanel: HTMLElement, exit: ClosingExit | undefined): void {
  if (!exit) return;
  for (const animation of cssAnimations(copyPanel)) {
    if (exit.startTime !== null) animation.startTime = exit.startTime;
    else animation.currentTime = exit.time + (performance.now() - exit.at);
  }
}

/** The panel's copy inside the positioner's copy (a select's content has no id: found by its place). */
function counterpart(copy: HTMLElement, positioner: HTMLElement, panel: HTMLElement): HTMLElement | null {
  if (panel.id) return copy.querySelector<HTMLElement>(`#${CSS.escape(panel.id)}`);
  const path: number[] = [];
  for (let node: Element = panel; node !== positioner; ) {
    const parent = node.parentElement;
    if (!parent) return null;
    path.unshift(Array.prototype.indexOf.call(parent.children, node));
    node = parent;
  }
  let found: Element | undefined = copy;
  for (const index of path) found = found?.children[index];
  return found instanceof HTMLElement ? found : null;
}

/**
 * Starts a panel's exit the moment it closes (Kobalte drops data-expanded and unmounts the panel a task later,
 * which can be frames later on a busy app). The live panel plays it (data-menu-closing); the copy that leave()
 * makes at the unmount goes on from the same point. Returns how to undo it if the panel opens again first.
 */
function startClosing(panel: HTMLElement, own: MotionPlace | undefined): (() => void) | undefined {
  // A panel that the next one may take over from stays as it is: leave() holds it in place for the hand-off.
  if (nextPanelExpected(panel, own)) return undefined;
  const shown = enterInProgress(panel);
  const before: ShownStyle = {};
  for (const property of ENTER_PROPERTIES) {
    const value = shown?.[property];
    if (value === undefined) continue;
    before[property] = panel.style.getPropertyValue(property);
    panel.style.setProperty(property, value);
  }
  // Until its animationstart arrives (late on a busy main thread), the exit counts as started at the close: the copy
  // may then run a little ahead of the live panel, never behind it, so it never shows more than the panel did.
  const closing: Closing = {
    startTime: document.timeline?.currentTime ?? null,
    start: performance.now(),
    ended: false,
  };
  const started = (event: Event) => {
    if (event.target !== panel) return;
    const elapsed =
      typeof AnimationEvent !== "undefined" && event instanceof AnimationEvent ? event.elapsedTime * 1000 : 0;
    closing.start = performance.now() - elapsed;
    closing.startTime = cssAnimations(panel)[0]?.startTime ?? null;
  };
  const ended = (event: Event) => {
    if (event.target === panel) closing.ended = true;
  };
  panel.addEventListener("animationstart", started);
  panel.addEventListener("animationend", ended);
  closings.set(panel, closing);
  panel.dataset.menuClosing = "";
  return () => {
    panel.removeEventListener("animationstart", started);
    panel.removeEventListener("animationend", ended);
    closings.delete(panel);
    delete panel.dataset.menuClosing;
    for (const [property, value] of Object.entries(before)) panel.style.setProperty(property, value);
  };
}

/** Plays a closed panel's exit on an inert copy of it once the panel unmounts. */
function leave(panel: HTMLElement, place: Node | null, own: MotionPlace | undefined): void {
  const positioner = positionerOf(panel);
  if (!positioner) return;
  const exit = closingExit(panel);
  // The live panel already played its whole exit before it unmounted: nothing is left to show.
  if (exit?.finished) return;
  const startFrom = exit ? undefined : enterInProgress(panel);
  const copy = positioner.cloneNode(true);
  if (!(copy instanceof HTMLElement)) return;
  const offsets: Array<[number, number, number]> = [];
  for (const [index, element] of Array.from(positioner.querySelectorAll("*")).entries()) {
    if (element.scrollTop !== 0 || element.scrollLeft !== 0)
      offsets.push([index, element.scrollTop, element.scrollLeft]);
  }
  if (offsets.length > 0) scrollOffsets.set(copy, offsets);
  const copyPanel = counterpart(copy, positioner, panel);
  if (!copyPanel) return;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.style.pointerEvents = "none";
  for (const element of copy.querySelectorAll("[id]"))
    if (!(element instanceof SVGElement)) element.removeAttribute("id");
  copyPanel.removeAttribute("data-expanded");
  delete copyPanel.dataset.menuSwapIn;
  delete copyPanel.dataset.menuClosing;
  if (startFrom)
    for (const [property, value] of Object.entries(startFrom)) copyPanel.style.setProperty(property, value);

  // A panel that already plays its exit goes on fading: holding its copy for a hand-off would show it again.
  const group = exit ? null : nextPanelExpected(panel, own);
  if (group) {
    releaseHeld();
    copyPanel.dataset.menuHold = "";
    held = {
      copy,
      panel: copyPanel,
      group,
      own: own !== undefined,
      moving: movingState(panel),
      timer: setTimeout(releaseHeld, HANDOFF_WAIT_MS),
    };
  }

  queueMicrotask(() => {
    if (positioner.isConnected) {
      if (held?.copy === copy) releaseHeld();
      return;
    }
    if (held?.copy === copy) {
      insertCopy(copy, document.body);
      holdInPlace(held);
      const next = unmatched;
      if (next?.group === held.group && next.panel.isConnected && performance.now() < next.until) {
        unmatched = undefined;
        handOff(held, next.panel);
      }
      return;
    }
    insertCopy(copy, place?.isConnected ? place : document.body);
    continueExit(copyPanel, exit);
    playExit(copy, copyPanel);
  });
}

const translate = (to: DOMRect, from: DOMRect) => `translate(${to.left - from.left}px, ${to.top - from.top}px)`;
const size = (rect: DOMRect) => ({ width: `${rect.width}px`, height: `${rect.height}px` });

const itemWidths = (panel: HTMLElement) =>
  Array.from(panel.children, (item) => `${item.getBoundingClientRect().width}px`);

const itemWidth = (from: HeldSubmenu, width: string | undefined): Keyframe => (from.own ? { width } : {});

function holdInPlace(from: HeldSubmenu): void {
  const natural = from.panel.getBoundingClientRect();
  from.natural = natural;
  const widths = itemWidths(from.panel);
  from.itemWidths = widths;
  const moving = from.moving;
  if (!moving) {
    // The pointer has left the trigger of this tooltip. Its content starts to fade now, not when the
    // next panel is placed: on a busy computer that took some frames, and the old name stayed on
    // screen at full strength next to the button the pointer had left.
    if (from.own)
      for (const [index, item] of Array.from(from.panel.children).entries())
        item.animate(
          [
            { opacity: 1, ...itemWidth(from, widths[index]) },
            { opacity: 0, ...itemWidth(from, widths[index]) },
          ],
          { duration: SWAP_MS, easing: SWAP_EASE, fill: "forwards" },
        );
    return;
  }
  const hold: KeyframeAnimationOptions = { duration: 0, fill: "forwards" };
  from.panel.animate([{ transform: translate(moving.rect, natural), ...size(moving.rect), ...moving.surface }], hold);
  for (const [index, item] of Array.from(from.panel.children).entries())
    item.animate([{ opacity: moving.itemOpacity, ...itemWidth(from, widths[index]) }], hold);
}

function largeResize(before: DOMRect, after: DOMRect): boolean {
  const factor = (a: number, b: number) => (a > 0 && b > 0 ? Math.max(a / b, b / a) : Number.POSITIVE_INFINITY);
  return Math.max(factor(before.width, after.width), factor(before.height, after.height)) > LARGE_RESIZE;
}

function surfaceOf(panel: HTMLElement): Keyframe {
  const style = getComputedStyle(panel);
  return { backgroundColor: style.backgroundColor, boxShadow: style.boxShadow, borderRadius: style.borderRadius };
}

function whenPlaced(panel: HTMLElement, then: () => void, frame = 0): void {
  const positioner = positionerOf(panel);
  if ((positioner && positioner.style.transform !== "") || frame >= PLACEMENT_FRAMES) {
    then();
    return;
  }
  requestAnimationFrame(() => whenPlaced(panel, then, frame + 1));
}

/** The opacity that an element shows now, with its running animations. */
function currentOpacity(element: Element): number {
  const value = Number.parseFloat(getComputedStyle(element).opacity);
  return Number.isFinite(value) ? value : 1;
}

function handOff(from: HeldSubmenu, panel: HTMLElement): void {
  clearTimeout(from.timer);
  held = undefined;
  panel.dataset.menuHandoff = "";
  whenPlaced(panel, () => {
    if (!panel.isConnected) {
      playExit(from.copy, from.panel);
      return;
    }
    panel.dataset.menuSwapIn = "";
    delete panel.dataset.menuHandoff;
    const natural = from.natural ?? from.panel.getBoundingClientRect();
    const before = from.moving?.rect ?? natural;
    const after = panel.getBoundingClientRect();
    const widths = itemWidths(panel);
    const oldWidths = from.itemWidths ?? itemWidths(from.panel);
    const timing: KeyframeAnimationOptions = { duration: SWAP_MS, easing: SWAP_EASE };

    insertCopy(from.copy, document.body);
    const oldSurface = surfaceOf(from.panel);
    const newSurface = surfaceOf(panel);
    for (const animation of from.panel.getAnimations()) animation.cancel();
    from.panel.dataset.menuSwapOut = "";
    const large = from.own && largeResize(before, after);

    const move = panel.animate(
      [
        { transform: translate(before, after), ...size(before), ...oldSurface },
        { transform: "none", ...size(after), ...newSurface },
      ],
      timing,
    );
    moves.set(panel, { from: before, to: after, animation: move, large, surfaces: [oldSurface, newSurface] });
    panel.dataset.menuMoving = "";
    const moved = () => delete panel.dataset.menuMoving;
    move.onfinish = moved;
    move.oncancel = moved;
    const height = `${after.height}px`;
    positionerOf(panel)?.animate([{ height }, { height }], timing);
    for (const [index, item] of Array.from(panel.children).entries()) {
      const width = itemWidth(from, widths[index]);
      const hidden = { opacity: 0, filter: SWAP_BLUR, ...width };
      item.animate(
        [
          hidden,
          ...(large ? [{ ...hidden, offset: LARGE_RESIZE_IN_START }] : []),
          { opacity: 1, filter: "blur(0px)", ...width },
        ],
        timing,
      );
    }

    from.panel.animate(
      [
        { transform: translate(before, natural), ...size(before) },
        { transform: translate(after, natural), ...size(after) },
      ],
      { ...timing, fill: "forwards" },
    ).onfinish = () => from.copy.remove();
    for (const [index, item] of Array.from(from.panel.children).entries()) {
      const width = itemWidth(from, oldWidths[index]);
      // A tooltip's items started to fade while the copy waited. They go on from where they are.
      const opacity = from.own ? currentOpacity(item) : (from.moving?.itemOpacity ?? 1);
      if (from.own) for (const animation of item.getAnimations()) animation.cancel();
      item.animate(
        [
          { opacity, filter: "blur(0px)", ...width },
          { opacity: 0, filter: SWAP_BLUR, ...width, ...(large ? { offset: LARGE_RESIZE_OUT_END } : {}) },
          ...(large ? [{ opacity: 0, filter: SWAP_BLUR, ...width }] : []),
        ],
        { ...timing, fill: "forwards" },
      );
    }
  });
}

export function panelShownInGroup(group: Element): boolean {
  return held?.group === group || Array.from(openInGroup.values()).includes(group);
}

export function useMenuMotion(own?: () => MotionPlace | undefined): (element: HTMLElement) => void {
  let panel: HTMLElement | undefined;
  let place: Node | null = null;
  let undoClosing: (() => void) | undefined;
  let watch: MutationObserver | undefined;
  onCleanup(() => {
    watch?.disconnect();
    if (panel) openInGroup.delete(panel);
    if (panel && motionAllowed(panel)) leave(panel, place, own?.());
  });
  return (element) => {
    if (claimedPanels.has(element)) return;
    claimedPanels.add(element);
    panel = element;
    if (!motionAllowed(element)) return;
    // The exit starts when the panel closes (Kobalte drops data-expanded), not when it unmounts a task later.
    if (typeof MutationObserver === "function") {
      watch = new MutationObserver(() => {
        if (!element.isConnected) return;
        if (element.hasAttribute("data-expanded")) {
          // Opened again before it unmounted: it shows again and plays its enter.
          undoClosing?.();
          undoClosing = undefined;
          return;
        }
        if (undoClosing || "menuClosing" in element.dataset || !motionAllowed(element)) return;
        undoClosing = startClosing(element, own?.());
      });
      watch.observe(element, { attributes: true, attributeFilter: ["data-expanded"] });
    }
    const ownGroup = own?.()?.group;
    if (ownGroup) {
      trackPointer();
      if (Array.from(openInGroup.values()).includes(ownGroup)) element.dataset.menuHandoff = "";
      openInGroup.set(element, ownGroup);
    }
    requestAnimationFrame(() => {
      if (!element.isConnected) return;
      place = positionerOf(element)?.parentNode ?? null;
      const from = held;
      const group = own ? own()?.group : parentMenuOf(triggerOf(element));
      if (from && group === from.group) {
        handOff(from, element);
        return;
      }
      if (!group) return;
      const wait = "menuHandoff" in element.dataset ? HANDOFF_WAIT_MS : LATE_HANDOFF_MS;
      unmatched = { panel: element, group, until: performance.now() + wait };
      setTimeout(() => {
        if (unmatched?.panel !== element) return;
        unmatched = undefined;
        delete element.dataset.menuHandoff;
      }, wait);
    });
  };
}

export function ContentExitMotion(props: { panel: () => HTMLElement | undefined }): JSX.Element {
  const attach = useMenuMotion();
  onSettled(() => {
    const panel = props.panel();
    if (panel) attach(panel);
  });
  return undefined;
}
