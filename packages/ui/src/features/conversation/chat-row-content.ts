/**
 * Fork (docs/fork/FEATURES.md, "perf-scroll"): content in a chat row that replaced a placeholder of another
 * height (a drawn diagram) announces itself, bubbling, before the row is measured. The chat virtualizer
 * (`createChatVirtualizer.ts`) then knows where in the row the height changed, as for a loaded picture, and
 * keeps the view still when that place is above the view's middle (a row reaching above the view).
 */
export const CHAT_ROW_CONTENT_EVENT = "openbot-chat-row-content";

/** Call from the new element's ref: it is announced once it is in the document, before the next layout. */
export function noteChatRowContent(element: Element): void {
  queueMicrotask(() => {
    if (element.isConnected) element.dispatchEvent(new Event(CHAT_ROW_CONTENT_EVENT, { bubbles: true }));
  });
}
