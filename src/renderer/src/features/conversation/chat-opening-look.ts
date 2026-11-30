/**
 * Fork (docs/fork/FEATURES.md #144): where the rows in view of an opening chat are and how tall, or
 * `undefined` while something in view still loads (an image, a diagram still drawing). The chat stays hidden
 * until this keeps the same value for a few frames.
 */
export function chatOpeningLook(element: HTMLElement, rows: Iterable<Element> | undefined): string | undefined {
  const view = element.getBoundingClientRect();
  const parts = [String(Math.round(element.scrollHeight - element.scrollTop))];
  for (const row of rows ?? []) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= view.top || rect.top >= view.bottom) continue;
    parts.push(`${Math.round(rect.top - view.top)}:${Math.round(rect.height)}`);
    const images = row.getElementsByTagName("img");
    for (let index = 0; index < images.length; index += 1) if (!images[index]?.complete) return undefined;
    // A diagram still drawing. Fork (ux sweep): not the lasting "not drawn, remote content is off" note, which
    // also uses `.message-preview-status` and kept every chat that shows one hidden for the full hold (500 ms).
    if (row.getElementsByClassName("message-preview-placeholder").length > 0) return undefined;
  }
  // Fork (docs/fork/FEATURES.md #165): the height of the view too: a queue panel, live work or a waiting line
  // that comes above the composer makes the chat shorter, and the latest rows then move up.
  parts.push(`h${element.clientHeight}`);
  return parts.join(",");
}
