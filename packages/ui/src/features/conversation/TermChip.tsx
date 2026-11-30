// Fork (docs/fork/FEATURES.md #166): term chips. `[label](term:id)` shows as an inline chip; hovering, focusing or
// clicking it shows the message's ```term id block, rendered like the message itself, in a popover above the chat.

import { chatTermDefinitions } from "@openbot/contracts/chat-terms";
import { type JSX, Portal } from "@solidjs/web";
import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onSettled,
  Show,
  useContext,
} from "solid-js";
import { createPresence } from "../../presence";

export interface ChatTerms {
  /** The definition of a term id, as Markdown. */
  definition: (id: string) => string | undefined;
}

export const ChatTermsContext = createContext<ChatTerms | null>(null);

export function useChatTerms(): ChatTerms | null {
  return useContext(ChatTermsContext);
}

/** No chip inside a definition: a term there is plain text, so popovers never stack. */
const NESTED_TERMS: ChatTerms = { definition: () => undefined };

function sameDefinitions(previous: ReadonlyMap<string, string>, next: ReadonlyMap<string, string>): boolean {
  if (previous.size !== next.size) return false;
  for (const [id, definition] of next) if (previous.get(id) !== definition) return false;
  return true;
}

/**
 * The term definitions of a message body. While it streams, only the blocks that closed count; a chip without its
 * definition yet shows as plain text.
 */
export function createChatTerms(body: Accessor<string>, finished: Accessor<boolean>): ChatTerms {
  const definitions = createMemo(() => chatTermDefinitions(body(), { open: finished() }), { equals: sameDefinitions });
  return { definition: (id) => definitions().get(id) };
}

/** Hover time before a popover opens; moving from an open chip to another one opens it at once. */
const OPEN_DELAY = 220;
/** Time that a popover stays after the pointer leaves, so the pointer can cross the gap onto it. */
const CLOSE_DELAY = 200;
/** After a popover closes, a chip hovered within this time opens without the delay. */
const HANDOFF_WINDOW = 400;
const GAP = 6;
const VIEWPORT_MARGIN = 8;
const MAX_HEIGHT = 440;

interface OpenChip {
  close: () => void;
}

let openChip: OpenChip | undefined;
let lastClosedAt = Number.NEGATIVE_INFINITY;

function selectionInside(element: Element | undefined): boolean {
  const selection = element?.ownerDocument.getSelection();
  if (!element || !selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  try {
    return selection.getRangeAt(0).intersectsNode(element);
  } catch {
    return false;
  }
}

/** The ancestors that clip the chip: a scrolled chat, a table that scrolls sideways. */
function clippingAncestors(element: Element): Element[] {
  const ancestors: Element[] = [];
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === "contents") continue;
    if (style.overflowX !== "visible" || style.overflowY !== "visible") ancestors.push(node);
  }
  return ancestors;
}

function hiddenBy(ancestors: readonly Element[], first: Box, last: Box): boolean {
  for (const ancestor of ancestors) {
    const clip = ancestor.getBoundingClientRect();
    if (clip.width === 0 || clip.height === 0) continue;
    if (last.bottom <= clip.top || first.top >= clip.bottom) return true;
    if (Math.max(first.right, last.right) <= clip.left || Math.min(first.left, last.left) >= clip.right) return true;
  }
  return false;
}

export interface TermPlacement {
  top: number;
  left: number;
  maxHeight: number;
  placement: "top" | "bottom";
}

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Where the popover goes: below the chip's last line, or above its first line when there is more room there,
 * starting at the chip and kept inside the viewport. A tall definition gets the room of its side and scrolls.
 */
export function termPopoverPlacement(
  first: Box,
  last: Box,
  popover: { width: number; height: number },
  viewport: { width: number; height: number },
): TermPlacement {
  const below = viewport.height - last.bottom - GAP - VIEWPORT_MARGIN;
  const above = first.top - GAP - VIEWPORT_MARGIN;
  const height = Math.min(popover.height, MAX_HEIGHT, viewport.height - 2 * VIEWPORT_MARGIN);
  const placement = height <= below || below >= above ? "bottom" : "top";
  const room = Math.max(0, placement === "bottom" ? below : above);
  const maxHeight = Math.max(Math.min(MAX_HEIGHT, room), Math.min(height, 120));
  const shown = Math.min(height, maxHeight);
  const anchor = placement === "bottom" ? last : first;
  const maximumLeft = Math.max(VIEWPORT_MARGIN, viewport.width - popover.width - VIEWPORT_MARGIN);
  const left = Math.min(Math.max(anchor.left - VIEWPORT_MARGIN, VIEWPORT_MARGIN), maximumLeft);
  const preferredTop = placement === "bottom" ? last.bottom + GAP : first.top - GAP - shown;
  const maximumTop = Math.max(VIEWPORT_MARGIN, viewport.height - shown - VIEWPORT_MARGIN);
  return { top: Math.min(Math.max(preferredTop, VIEWPORT_MARGIN), maximumTop), left, maxHeight, placement };
}

/**
 * A term in a message. With a definition it is a chip that shows it in a popover: hover opens it after a moment,
 * a click or Enter pins it, a click outside or Escape closes it. Without one (still streaming, or never written)
 * it is plain text.
 */
export function TermChip(props: {
  id: string;
  children: JSX.Element;
  renderDefinition: (markdown: string) => JSX.Element;
}): JSX.Element {
  const terms = useChatTerms();
  const definition = createMemo(() => terms?.definition(props.id));
  return (
    <Show
      when={definition()}
      fallback={
        <span class="message-term" data-term-state="pending">
          {props.children}
        </span>
      }
    >
      {(markdown) => (
        <DefinedTermChip id={props.id} markdown={markdown} renderDefinition={props.renderDefinition}>
          {props.children}
        </DefinedTermChip>
      )}
    </Show>
  );
}

function DefinedTermChip(props: {
  id: string;
  markdown: Accessor<string>;
  children: JSX.Element;
  renderDefinition: (markdown: string) => JSX.Element;
}): JSX.Element {
  const popoverId = `message-term-${createUniqueId()}`;
  const [open, setOpen] = createSignal(false);
  const [pinned, setPinned] = createSignal(false);
  const presence = createPresence(open);
  let chip: HTMLSpanElement | undefined;
  let popover: HTMLDivElement | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  let popoverObserver: ResizeObserver | undefined;
  let clippers: Element[] = [];
  /** The chip took the focus from a click or tap, not from the keyboard. */
  let pointerFocus = false;
  const self: OpenChip = { close: () => close() };

  const clearTimers = () => {
    if (openTimer !== undefined) clearTimeout(openTimer);
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    openTimer = undefined;
    closeTimer = undefined;
  };
  const close = () => {
    clearTimers();
    setPinned(false);
    setOpen(false);
    if (openChip === self) {
      openChip = undefined;
      lastClosedAt = performance.now();
    }
  };
  const openNow = () => {
    clearTimers();
    if (openChip && openChip !== self) openChip.close();
    openChip = self;
    setOpen(true);
  };
  const scheduleOpen = () => {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    closeTimer = undefined;
    if (open() || openTimer !== undefined) return;
    const handoff = openChip !== undefined || performance.now() - lastClosedAt < HANDOFF_WINDOW;
    if (handoff) openNow();
    else openTimer = setTimeout(openNow, OPEN_DELAY);
  };
  const scheduleClose = () => {
    if (openTimer !== undefined) clearTimeout(openTimer);
    openTimer = undefined;
    if (!open() || pinned() || closeTimer !== undefined) return;
    // Text selected in the definition stays until a click outside or Escape.
    if (selectionInside(popover)) return;
    closeTimer = setTimeout(close, CLOSE_DELAY);
  };
  const toggle = () => {
    if (open() && pinned()) {
      close();
      return;
    }
    openNow();
    setPinned(true);
  };

  const place = () => {
    frame = undefined;
    if (!chip?.isConnected || !popover?.isConnected) return;
    const rects = chip.getClientRects();
    const whole = chip.getBoundingClientRect();
    const first = rects[0] ?? whole;
    const last = rects[rects.length - 1] ?? whole;
    const viewport = { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight };
    if (last.bottom < 0 || first.top > viewport.height || hiddenBy(clippers, first, last)) {
      // The chip scrolled away.
      if (open()) close();
      return;
    }
    popover.style.maxHeight = `${Math.min(MAX_HEIGHT, viewport.height - 2 * VIEWPORT_MARGIN)}px`;
    const size = { width: popover.offsetWidth, height: popover.offsetHeight };
    const next = termPopoverPlacement(first, last, size, viewport);
    popover.style.left = `${Math.round(next.left)}px`;
    popover.style.top = `${Math.round(next.top)}px`;
    popover.style.maxHeight = `${Math.round(next.maxHeight)}px`;
    popover.dataset.placement = next.placement;
    popover.dataset.ready = "";
  };
  const schedulePlace = () => {
    if (frame === undefined) frame = requestAnimationFrame(place);
  };

  createEffect(open, (isOpen) => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const focusInside = popover?.contains(document.activeElement) === true;
      event.preventDefault();
      close();
      if (focusInside) chip?.focus({ preventScroll: true });
      // Escape after a click would otherwise show the keyboard focus ring on the chip.
      else if (pointerFocus && document.activeElement === chip) chip?.blur();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && (chip?.contains(target) || popover?.contains(target))) return;
      close();
    };
    clippers = chip ? clippingAncestors(chip) : [];
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(schedulePlace) : undefined;
    if (chip) observer?.observe(chip);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", schedulePlace, { capture: true, passive: true });
    window.addEventListener("resize", schedulePlace);
    return () => {
      observer?.disconnect();
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", schedulePlace, true);
      window.removeEventListener("resize", schedulePlace);
    };
  });

  onSettled(() => () => {
    clearTimers();
    if (frame !== undefined) cancelAnimationFrame(frame);
    popoverObserver?.disconnect();
    if (openChip === self) openChip = undefined;
  });

  return (
    <>
      {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2 uses the lowercase tabindex DOM attribute. */}
      {/* biome-ignore lint/a11y/useSemanticElements: a term is a word in running text; a button element would not wrap across lines with it. */}
      <span
        ref={(element) => (chip = element)}
        class="message-term"
        data-term-state={pinned() ? "pinned" : open() ? "open" : "ready"}
        role="button"
        tabindex="0"
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? popoverId : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") scheduleOpen();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType !== "touch") scheduleClose();
        }}
        onPointerDown={() => {
          pointerFocus = true;
        }}
        onClick={(event) => {
          // A drag that selects text and ends on the chip also clicks it; that selection is for copying.
          if (selectionInside(event.currentTarget) && !open()) return;
          toggle();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          toggle();
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) scheduleOpen();
        }}
        onBlur={(event) => {
          pointerFocus = false;
          const next = event.relatedTarget;
          if (next instanceof Node && popover?.contains(next)) return;
          if (!pinned()) close();
        }}
      >
        {props.children}
      </span>
      <Show when={presence.present()}>
        <Portal>
          <div
            ref={(element) => {
              popover = element;
              presence.ref(element);
              // The definition's formulas typeset after it mounts, so a size change places it again.
              popoverObserver?.disconnect();
              popoverObserver = typeof ResizeObserver === "function" ? new ResizeObserver(schedulePlace) : undefined;
              popoverObserver?.observe(element);
              schedulePlace();
            }}
            id={popoverId}
            class="message-term-popover"
            role="tooltip"
            onPointerEnter={() => {
              if (closeTimer !== undefined) clearTimeout(closeTimer);
              closeTimer = undefined;
            }}
            onPointerLeave={(event) => {
              if (event.pointerType !== "touch" && event.buttons === 0) scheduleClose();
            }}
            onPointerDown={() => {
              // Working in the definition, such as selecting text, keeps it open.
              if (open()) setPinned(true);
            }}
            onFocusOut={(event) => {
              const next = event.relatedTarget;
              if (next instanceof Node && (popover?.contains(next) || chip?.contains(next))) return;
              if (next !== null) close();
            }}
          >
            <ChatTermsContext value={NESTED_TERMS}>
              <div class="message-term-definition message-copy message-markdown">
                {props.renderDefinition(props.markdown())}
              </div>
            </ChatTermsContext>
          </div>
        </Portal>
      </Show>
    </>
  );
}
