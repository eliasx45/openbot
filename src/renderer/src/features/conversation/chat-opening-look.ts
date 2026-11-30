/**
 * Fork (docs/fork/FEATURES.md #144): where the rows in view of an opening chat are and how tall, or
 * `undefined` while something in view still loads (an image, a diagram still drawing). The chat stays hidden
 * until this keeps the same value for a few frames.
 *
 * Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): only what loads inside the view
 * and can still change size counts. A diagram drawing above the view's edge, in a row that reaches into the
 * view, kept the chat hidden for the full hold (up to 1 s); a diagram whose drawn size is remembered and an
 * image whose box is known keep their box when they finish, so nothing moves.
 */
export function chatOpeningLook(element: HTMLElement, rows: Iterable<Element> | undefined): string | undefined {
  const view = element.getBoundingClientRect();
  const parts = [String(Math.round(element.scrollHeight - element.scrollTop))];
  const inView = (box: Element) => {
    const rect = box.getBoundingClientRect();
    return rect.bottom > view.top && rect.top < view.bottom;
  };
  for (const row of rows ?? []) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= view.top || rect.top >= view.bottom) continue;
    parts.push(`${Math.round(rect.top - view.top)}:${Math.round(rect.height)}`);
    const images = row.getElementsByTagName("img");
    for (let index = 0; index < images.length; index += 1) {
      const image = images[index];
      if (image && !image.complete && !keepsBox(image) && inView(image)) return undefined;
    }
    // A diagram still drawing. Fork (ux sweep): not the lasting "not drawn, remote content is off" note, which
    // also uses `.message-preview-status` and kept every chat that shows one hidden for the full hold (500 ms).
    const drawing = row.getElementsByClassName("message-preview-placeholder");
    for (let index = 0; index < drawing.length; index += 1) {
      const placeholder = drawing[index];
      if (placeholder && !placeholder.hasAttribute("data-reserved-size") && inView(placeholder)) return undefined;
    }
  }
  // Fork (docs/fork/FEATURES.md #165): the height of the view too: a queue panel, live work or a waiting line
  // that comes above the composer makes the chat shorter, and the latest rows then move up.
  parts.push(`h${element.clientHeight}`);
  return parts.join(",");
}

/**
 * An image that has its final box already, so loading only fills it in: its width and height are set, or its
 * component lays it out from a size it knows (`data-keeps-box`: a picture's remembered or sent size).
 */
function keepsBox(image: HTMLImageElement): boolean {
  return image.hasAttribute("data-keeps-box") || (image.hasAttribute("width") && image.hasAttribute("height"));
}
