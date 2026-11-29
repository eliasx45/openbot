/**
 * Fork (docs/fork/FEATURES.md #143): the one scroll anchor of the chat. Before a layout change it notes the
 * row that holds the top edge of the view and where that row is; after the change, a row above it that got
 * taller or shorter (a diagram that drew, an image that loaded, a page of rows drawn above) has moved it,
 * and the chat scrolls by the same amount in the same frame, so the reader sees nothing move. A change
 * below the anchor (new output at the end) does not move it and is left to the follow of the latest.
 *
 * Positions are layout positions in the scrolled content (`contentTop`), not screen positions: a row that a
 * slide animation moves for a moment has not moved for the anchor.
 *
 * The browser's own scroll anchoring is off for the chat (`overflow-anchor: none` in timeline.css):
 * it does not see rows that the virtualizer places with transforms, and it fought the follow of the
 * latest.
 */
export interface ScrollAnchor {
  element: Element;
  /** The top of the row in the scrolled content. */
  top: number;
  /**
   * In a tall row, the block in it at the top edge of the view and its distance from the top of the row:
   * a diagram that draws higher up in the same row moves it too.
   */
  inner?: { element: Element; offset: number } | undefined;
  /** The scroll position when the anchor was noted. Another scroll since then makes the anchor stale. */
  scrollTop: number;
}

/** The top of a row in the scrolled content, without transforms. */
export type RowContentTop = (row: HTMLElement) => number;

/** The row that holds the top edge of the view, found by halving: rows are in order from top to bottom. */
export function captureScrollAnchor(
  scroller: HTMLElement,
  rows: ArrayLike<Element> | undefined,
  contentTop: RowContentTop,
): ScrollAnchor | undefined {
  if (!rows || rows.length === 0) return undefined;
  const viewTop = scroller.scrollTop;
  let low = 0;
  let high = rows.length - 1;
  let found: { element: Element; top: number } | undefined;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const element = rows[middle];
    if (!(element instanceof HTMLElement)) break;
    const top = contentTop(element);
    if (top + element.offsetHeight <= viewTop) {
      low = middle + 1;
      continue;
    }
    found = { element, top };
    if (top <= viewTop) break;
    high = middle - 1;
  }
  if (!found) return undefined;
  return { ...found, inner: innerAnchor(found.element, viewTop - found.top), scrollTop: viewTop };
}

const INNER_DEPTH = 8;

/** The deepest block of a row that holds `edge` (a distance from the top of the row), or the first after it. */
function innerAnchor(row: Element, edge: number): ScrollAnchor["inner"] {
  if (edge <= 0) return undefined;
  const rowTop = row.getBoundingClientRect().top;
  let parent: Element = row;
  let found: ScrollAnchor["inner"];
  for (let depth = 0; depth < INNER_DEPTH; depth += 1) {
    let next: { element: Element; offset: number } | undefined;
    for (const child of parent.children) {
      const rect = child.getBoundingClientRect();
      if (rect.height === 0) continue;
      const offset = rect.top - rowTop;
      if (offset + rect.height <= edge) continue;
      next = { element: child, offset };
      break;
    }
    if (!next) break;
    found = next;
    if (next.offset >= edge) break;
    parent = next.element;
  }
  return found;
}

function innerOffset(row: Element, inner: Element): number {
  return inner.getBoundingClientRect().top - row.getBoundingClientRect().top;
}

/**
 * How far to scroll to keep the anchor row where it was in the view.
 *
 * `"content"`: the anchor row moved in the content (rows above it changed size); any scroll since the
 * anchor was noted makes it stale (0), so a scroll by the reader or a jump is never undone.
 *
 * `"view"`, while the chat follows the latest: the caller moves the anchor's `scrollTop` along with each
 * scroll it makes itself (`followAnchorScroll`), so a scroll since then came from the browser, such as the
 * clamp to the new end when rows above got shorter. That scroll already moved the view and counts against
 * the row's move. A scroll of a screen or more is a jump: 0.
 */
export function scrollAnchorShift(
  scroller: HTMLElement,
  anchor: ScrollAnchor | undefined,
  contentTop: RowContentTop,
  mode: "content" | "view" = "content",
): number {
  if (!(anchor?.element instanceof HTMLElement) || !anchor.element.isConnected) return 0;
  const scrolled = scroller.scrollTop - anchor.scrollTop;
  if (mode === "content" ? Math.abs(scrolled) >= 1 : Math.abs(scrolled) >= scroller.clientHeight) return 0;
  const inner =
    anchor.inner?.element.isConnected && anchor.element.contains(anchor.inner.element) ? anchor.inner : undefined;
  const moved =
    contentTop(anchor.element) - anchor.top + (inner ? innerOffset(anchor.element, inner.element) - inner.offset : 0);
  const shift = mode === "view" ? moved - scrolled : moved;
  return Math.abs(shift) >= 0.5 ? shift : 0;
}

/** The caller scrolled by itself: the anchor's baseline moves with it, so the scroll is not taken back. */
export function followAnchorScroll(anchor: ScrollAnchor | undefined, scroller: HTMLElement): void {
  if (anchor) anchor.scrollTop = scroller.scrollTop;
}
