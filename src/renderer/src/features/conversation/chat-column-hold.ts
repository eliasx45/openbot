// Fork (docs/fork/FEATURES.md, "Sidebar and side panel slides keep the chat still"): while the sidebar or
// the docked side panel slides, the chat's text column keeps one width, so its lines, tables and diagrams
// never re-wrap mid-slide. Where the column's width really changes (once per toggle):
// - as a slide starts (sidebar opening, side panel closing), it re-wraps in the click's frame, as everything
//   starts to move. A cross-fade there showed both wraps moving for 150 ms (a double image), and by then the
//   click's own render has often laid the chat out anew, so the wrap that was on screen can't be copied;
// - when a slide has ended (sidebar closed, side panel open), nothing moves: the change is cross-faded. A
//   picture of the rows in view (a visual-only copy) fades out over the re-wrapped rows.
import { MOTION } from "@openbot/ui/motion-tokens";

const LISTS = ":scope > .conversation-scroll > :is(.virtual-chat-list, .conversation-live)";
const PANELS = ".conversation-panel";
/** The copy's fade: short, so a reader never waits on it. */
const CHAT_CROSSFADE_MS = MOTION.inFastMs;

interface Hold {
  width: number;
  count: number;
}

const holds = new WeakMap<HTMLElement, Map<string, Hold>>();

/** Which of the two widths the column keeps while it slides. */
export type HeldWidth = "narrower" | "wider";

function chatLists(scope: Element): HTMLElement[] {
  const panels = scope.matches(PANELS) ? [scope] : [...scope.querySelectorAll(PANELS)];
  return panels.flatMap((panel) => [...panel.querySelectorAll<HTMLElement>(LISTS)]);
}

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The scroll's content width and the column's widest width (`--conversation-column-width`). */
function columnRoom(list: HTMLElement): { content: number; max: number } | null {
  const scroll = list.parentElement;
  if (!scroll) return null;
  const style = getComputedStyle(scroll);
  const content = scroll.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
  const max = px(getComputedStyle(list.closest(PANELS) ?? list).getPropertyValue("--conversation-column-width"));
  return { content, max: max > 0 ? max : Number.POSITIVE_INFINITY };
}

function applyWidth(list: HTMLElement, width: number): void {
  list.style.width = `${width}px`;
  list.style.maxWidth = "none";
  // Where the column is centred (a window wider than the column), it stays centred as the room changes.
  list.style.marginInlineStart = "max(0px, calc((100% - var(--conversation-column-width)) / 2))";
  list.style.marginInlineEnd = "auto";
}

function clearWidth(list: HTMLElement): void {
  for (const property of ["width", "max-width", "margin-inline-start", "margin-inline-end"])
    list.style.removeProperty(property);
}

/** Where a reader scrolled up is reading: the text block at the middle of the view (none at the latest). */
function readerAnchor(list: HTMLElement): Element | null {
  const scroll = list.parentElement;
  if (!scroll || typeof document.elementFromPoint !== "function") return null;
  if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 2) return null;
  const view = scroll.getBoundingClientRect();
  const box = list.getBoundingClientRect();
  const y = view.top + view.height / 2;
  for (const x of [box.left + 48, box.left + Math.min(box.width, view.right - box.left) / 2]) {
    // The innermost element there that is a line or a block, not a whole message: a paragraph, a table
    // row, a diagram's label. Its top moves with what re-wraps above it.
    for (
      let node = document.elementFromPoint(x, y);
      node && node !== list && list.contains(node);
      node = node.parentElement
    ) {
      const height = node.getBoundingClientRect().height;
      if (height >= 8 && height <= view.height / 2) return node;
    }
  }
  return null;
}

/**
 * Changes the column's width (`change`) and keeps a reader scrolled up where they read: the virtualizer
 * keeps the view for rows above the middle of the view, but the row at the middle re-wraps around the
 * block being read, which moved by what re-wrapped above it in that row. `painted`: the column's width on
 * screen now, when this task's render has already laid it out at another one.
 */
function changeWidth(list: HTMLElement, change: () => void, painted?: number): void {
  if (painted !== undefined && Math.abs(painted - list.getBoundingClientRect().width) > 0.5) applyWidth(list, painted);
  const anchor = readerAnchor(list);
  const before = anchor?.getBoundingClientRect().top;
  change();
  const scroll = list.parentElement;
  if (!anchor || before === undefined || !scroll) return;
  pinReaderLine(scroll, list, anchor, before);
}

/** How long a reader's line is kept in place after a re-wrap: rows re-measure and diagrams redraw. */
const PIN_READER_MS = 400;

/**
 * Keeps `anchor` at `top` (viewport px) now and while the rows around it settle: the rows in view are
 * measured again a frame later and a diagram redraws at the new width after that, and the virtualizer keeps
 * the view for those resizes by its own rule (rows above the middle), which can move the line being read.
 * This observer is created after the virtualizer's, so in each frame it runs after it, before the paint.
 * A reader who scrolls, clicks or types ends it.
 */
function pinReaderLine(scroll: HTMLElement, list: HTMLElement, anchor: Element, top: number): void {
  const events = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
  let rows: ResizeObserver | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    rows?.disconnect();
    if (timer !== undefined) clearTimeout(timer);
    for (const name of events) scroll.removeEventListener(name, stop);
  };
  const pin = () => {
    if (!anchor.isConnected) return stop();
    const moved = anchor.getBoundingClientRect().top - top;
    if (Math.abs(moved) >= 1) scroll.scrollTop += moved;
  };
  pin();
  if (typeof ResizeObserver !== "function" || !anchor.isConnected) return;
  rows = new ResizeObserver(pin);
  rows.observe(list);
  const row = [...list.children].find((child) => child.contains(anchor));
  if (row) rows.observe(row);
  timer = setTimeout(stop, PIN_READER_MS);
  for (const name of events) scroll.addEventListener(name, stop, { passive: true, once: true });
}

/**
 * Keeps the chat columns in `scope` (a conversation panel, or the panes holding them) at one width while
 * a slide changes their room: the narrower or the wider of their widths now and in the other state. The
 * other state's room is `other`: a change in px (negative: narrower), or the room computed from the room
 * now. A column that takes that width now re-wraps now. Holds by the same `owner` nest (a slide reversed
 * mid-way keeps the width it held). `painted` gives the column's width on screen from the room now, when
 * the caller's render has already laid the chat out anew. Returns the release: the column takes its own
 * width again, cross-faded when that re-wraps it. A reader scrolled up keeps their place across both.
 */
export function holdChatColumns(
  scope: Element,
  owner: string,
  other: number | ((content: number, list: HTMLElement) => number),
  keep: HeldWidth,
  painted?: (content: number) => number,
): () => void {
  const released: Array<() => void> = [];
  for (const list of chatLists(scope)) {
    let byOwner = holds.get(list);
    const held = byOwner?.get(owner);
    if (held) {
      held.count += 1;
      released.push(() => releaseOne(list, owner));
      continue;
    }
    const room = columnRoom(list);
    if (!room || room.content <= 1) continue;
    const now = list.getBoundingClientRect().width;
    const then = Math.min(room.max, typeof other === "number" ? room.content + other : other(room.content, list));
    if (then <= 1) continue;
    const width = keep === "narrower" ? Math.min(now, then) : Math.max(now, then);
    if (!byOwner) {
      byOwner = new Map();
      holds.set(list, byOwner);
    }
    byOwner.set(owner, { width, count: 1 });
    const owners = byOwner;
    changeWidth(
      list,
      () => applyWidth(list, heldWidth(owners)),
      painted ? Math.min(room.max, painted(room.content)) : undefined,
    );
    released.push(() => releaseOne(list, owner));
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    for (const release of released) release();
  };
}

function heldWidth(byOwner: Map<string, Hold>): number {
  return Math.min(...[...byOwner.values()].map((hold) => hold.width));
}

function releaseOne(list: HTMLElement, owner: string): void {
  const byOwner = holds.get(list);
  const held = byOwner?.get(owner);
  if (!byOwner || !held) return;
  held.count -= 1;
  if (held.count > 0) return;
  byOwner.delete(owner);
  if (!list.isConnected) {
    holds.delete(list);
    return;
  }
  if (byOwner.size > 0) {
    applyWidth(list, heldWidth(byOwner));
    return;
  }
  holds.delete(list);
  const room = columnRoom(list);
  const natural = room ? Math.min(room.max, room.content) : null;
  if (natural === null || Math.abs(natural - list.getBoundingClientRect().width) <= 0.5) {
    clearWidth(list);
    return;
  }
  crossfadeChat(list);
  changeWidth(list, () => clearWidth(list));
}

/** Whether a column is held now (tests, and the slides' own bookkeeping). */
export function chatColumnHeld(list: HTMLElement): boolean {
  return (holds.get(list)?.size ?? 0) > 0;
}

const crossfades = new WeakMap<HTMLElement, () => void>();

/**
 * Lays a visual-only copy of the rows in view over the chat and cross-fades it with the live rows: whatever
 * changes under it in the next frames (a re-wrap, rows measured again) blends instead of jumping. As in a
 * view transition, the two are added (`plus-lighter`) inside the isolated chat, so what is the same in both
 * keeps its exact colour throughout and a window backdrop behind the chat still shows. Canvases are copied
 * with their pixels; a view holding a frame or a video is not copied (its copy would be blank).
 */
function crossfadeChat(list: HTMLElement): void {
  const scroll = list.parentElement;
  const panel = scroll?.parentElement;
  if (!scroll || !panel || typeof scroll.animate !== "function") return;
  const view = scroll.getBoundingClientRect();
  if (view.width < 1 || view.height < 1) return;
  const rows = [...list.children].filter((row): row is HTMLElement => {
    if (!(row instanceof HTMLElement)) return false;
    const box = row.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom && box.height > 0;
  });
  if (rows.length === 0 || rows.some((row) => row.querySelector("iframe, video, webview"))) return;
  const copy = scroll.cloneNode(false);
  const copiedList = list.cloneNode(false);
  if (!(copy instanceof HTMLElement) || !(copiedList instanceof HTMLElement)) return;
  copy.removeAttribute("id");
  copy.setAttribute("aria-hidden", "true");
  copy.setAttribute("data-chat-crossfade", "");
  copy.inert = true;
  for (const row of rows) {
    const copiedRow = row.cloneNode(true);
    if (!(copiedRow instanceof HTMLElement)) continue;
    const sources = row.querySelectorAll("canvas");
    copiedRow.querySelectorAll("canvas").forEach((canvas, index) => {
      const source = sources[index];
      if (source && source.width > 0 && source.height > 0)
        canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
    });
    copiedList.append(copiedRow);
  }
  copy.append(copiedList);
  crossfades.get(list)?.();
  const panelBox = panel.getBoundingClientRect();
  const listBox = list.getBoundingClientRect();
  Object.assign(copy.style, {
    position: "absolute",
    insetInlineStart: "auto",
    left: `${view.left - panelBox.left}px`,
    top: `${view.top - panelBox.top}px`,
    width: `${view.width}px`,
    height: `${view.height}px`,
    margin: "0",
    overflow: "hidden",
    pointerEvents: "none",
    background: "none",
    mixBlendMode: "plus-lighter",
    contain: "strict",
  });
  // The copy shows the rows where they are now: the list's place in the view, its width and its scroll.
  Object.assign(copiedList.style, {
    position: "absolute",
    left: `${listBox.left - view.left}px`,
    top: `${listBox.top - view.top}px`,
    width: `${listBox.width}px`,
    maxWidth: "none",
    margin: "0",
    transition: "none",
    opacity: "1",
  });
  // After the scroll and before what is drawn over the chat (composer, docks, side panel).
  scroll.after(copy);
  const isolation = panel.style.isolation;
  panel.style.isolation = "isolate";
  const timing: KeyframeAnimationOptions = { duration: CHAT_CROSSFADE_MS, easing: "linear", fill: "forwards" };
  const fades = [
    copy.animate([{ opacity: 1 }, { opacity: 0 }], timing),
    list.animate([{ opacity: 0 }, { opacity: 1 }], timing),
  ];
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    for (const fade of fades) fade.cancel();
    copy.remove();
    panel.style.isolation = isolation;
    scroll.removeEventListener("wheel", finish);
    panel.removeEventListener("pointerdown", finish);
    if (crossfades.get(list) === finish) crossfades.delete(list);
  };
  crossfades.set(list, finish);
  // A reader who scrolls or clicks gets the live chat at once.
  scroll.addEventListener("wheel", finish, { passive: true, once: true });
  panel.addEventListener("pointerdown", finish, { once: true });
  fades[0]?.finished.then(finish, finish);
}
