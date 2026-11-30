import { describe, expect, it } from "vitest";
import { chatOpeningLook } from "./chat-opening-look";

// Fork (docs/fork/FEATURES.md #144, ux sweep): an opening chat waits for diagrams still drawing in view, but not
// for the lasting note of a diagram that remote content keeps from drawing.
function chatWith(html: string) {
  const scroller = document.createElement("div");
  const row = document.createElement("div");
  row.innerHTML = html;
  scroller.append(row);
  document.body.append(scroller);
  scroller.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 0, width: 400, height: 300 });
  row.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 20, width: 400, height: 120 });
  return { scroller, rows: scroller.children };
}

describe("chatOpeningLook", () => {
  it("waits while a diagram in view is still drawing", () => {
    const { scroller, rows } = chatWith(
      '<div class="message-preview-placeholder"><p class="message-preview-status" role="status">Drawing diagram…</p></div>',
    );
    expect(chatOpeningLook(scroller, rows)).toBeUndefined();
  });

  it("does not wait for a diagram that remote content keeps from drawing", () => {
    const { scroller, rows } = chatWith(
      '<div class="message-preview-remote"><p class="message-preview-status">This diagram was not drawn.</p><button type="button">Load diagram</button></div>',
    );
    expect(chatOpeningLook(scroller, rows)).toBe("0,20:120,h0");
  });

  it("waits for an incomplete image in view, but ignores placeholders outside the viewport", () => {
    const { scroller, rows } = chatWith("");
    const img = document.createElement("img");
    Object.defineProperty(img, "complete", { value: false });
    rows[0]?.append(img);
    expect(chatOpeningLook(scroller, rows)).toBeUndefined();

    const offscreen = document.createElement("div");
    offscreen.innerHTML = '<div class="message-preview-placeholder"></div>';
    offscreen.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: -200, width: 400, height: 120 });
    const visible = document.createElement("div");
    visible.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: 20, width: 400, height: 120 });
    expect(chatOpeningLook(scroller, [offscreen, visible])).toBe("0,20:120,h0");
  });
});
