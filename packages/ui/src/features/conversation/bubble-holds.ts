const HELD_PARTS = [
  ".message-markdown",
  ".image-generation",
  ".media-generation",
  ".image-gallery",
  ".message-code-block",
  ".message-data-table-scroll",
  ".message-markdown-table-scroll",
  ".message-markdown-image",
  '.message-attachment[data-media="video"]',
  '.message-attachment[data-player="video"]',
].join(", ");

export const BUBBLE_HOLD_ATTRIBUTES = [
  "data-holds-markdown",
  "data-holds-image-generation",
  "data-holds-media-generation",
  "data-holds-image-gallery",
  "data-holds-code",
  "data-holds-data-table",
  "data-holds-markdown-table",
  "data-holds-block-table",
  "data-holds-block-image",
  "data-holds-video",
  "data-holds-video-player",
  "data-wide-block",
] as const;

export type BubbleHoldAttribute = (typeof BUBBLE_HOLD_ATTRIBUTES)[number];

function insideContentBlocks(part: Element, bubble: Element): boolean {
  const blocks = part.parentElement?.closest(".message-content-blocks");
  return blocks !== null && blocks !== undefined && blocks !== bubble && bubble.contains(blocks);
}

export function bubbleHolds(bubble: Element): Set<BubbleHoldAttribute> {
  const holds = new Set<BubbleHoldAttribute>();
  for (const part of bubble.querySelectorAll(HELD_PARTS)) {
    const classes = part.classList;
    if (classes.contains("message-markdown")) holds.add("data-holds-markdown");
    if (classes.contains("image-generation")) holds.add("data-holds-image-generation");
    if (classes.contains("media-generation")) holds.add("data-holds-media-generation");
    if (classes.contains("image-gallery")) holds.add("data-holds-image-gallery");
    if (classes.contains("message-code-block")) holds.add("data-holds-code");
    const dataTable = classes.contains("message-data-table-scroll");
    const markdownTable = classes.contains("message-markdown-table-scroll");
    if (dataTable) holds.add("data-holds-data-table");
    if (markdownTable) holds.add("data-holds-markdown-table");
    if ((dataTable || markdownTable) && insideContentBlocks(part, bubble)) holds.add("data-holds-block-table");
    if (classes.contains("message-markdown-image") && insideContentBlocks(part, bubble))
      holds.add("data-holds-block-image");
    if (classes.contains("message-attachment")) {
      if (part.getAttribute("data-media") === "video") holds.add("data-holds-video");
      if (part.getAttribute("data-player") === "video") holds.add("data-holds-video-player");
    }
  }
  if (holds.has("data-holds-block-table") || holds.has("data-holds-block-image")) holds.add("data-wide-block");
  return holds;
}

export function markBubbleHolds(bubble: Element, targets: readonly Element[] = [bubble]): void {
  const holds = bubbleHolds(bubble);
  for (const target of targets)
    for (const attribute of BUBBLE_HOLD_ATTRIBUTES) {
      const held = holds.has(attribute);
      if (target.hasAttribute(attribute) !== held) target.toggleAttribute(attribute, held);
    }
}

function changesElements(records: readonly MutationRecord[]): boolean {
  for (const record of records) {
    if (record.type === "attributes") return true;
    for (const node of record.addedNodes) if (node.nodeType === Node.ELEMENT_NODE) return true;
    for (const node of record.removedNodes) if (node.nodeType === Node.ELEMENT_NODE) return true;
  }
  return false;
}

export function watchBubbleHolds(bubble: Element, targets: () => readonly Element[] = () => [bubble]): () => void {
  const mark = () => markBubbleHolds(bubble, targets());
  const observer = new MutationObserver((records) => {
    if (changesElements(records)) mark();
  });
  observer.observe(bubble, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-media", "data-player"],
  });
  queueMicrotask(mark);
  return () => observer.disconnect();
}

const MOST_COUNTED_BUTTONS = 6;

export function childButtonCount(parent: Element): number {
  let count = 0;
  for (const child of parent.children) if (child.localName === "button") count += 1;
  return Math.min(count, MOST_COUNTED_BUTTONS);
}

const WIDE_FILE_CARD_BUTTONS = 5;

export function watchChildButtons(parent: Element): () => void {
  const mark = () => {
    const count = childButtonCount(parent);
    if (parent.getAttribute("data-buttons") !== String(count)) parent.setAttribute("data-buttons", String(count));
    const wide = count >= WIDE_FILE_CARD_BUTTONS && !parent.hasAttribute("data-media");
    if (parent.hasAttribute("data-wide-file") !== wide) parent.toggleAttribute("data-wide-file", wide);
  };
  const observer = new MutationObserver(mark);
  observer.observe(parent, { childList: true, attributes: true, attributeFilter: ["data-media"] });
  queueMicrotask(mark);
  return () => observer.disconnect();
}

export function watchChildHold(parent: Element, childClass: string, attribute: string): () => void {
  const mark = () => {
    let held = false;
    for (const child of parent.children)
      if (child.classList.contains(childClass)) {
        held = true;
        break;
      }
    if (parent.hasAttribute(attribute) !== held) parent.toggleAttribute(attribute, held);
  };
  const observer = new MutationObserver(mark);
  observer.observe(parent, { childList: true });
  queueMicrotask(mark);
  return () => observer.disconnect();
}
