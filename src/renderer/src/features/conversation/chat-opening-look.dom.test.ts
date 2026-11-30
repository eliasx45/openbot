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

function at(element: Element | null | undefined, y: number, height: number): void {
  if (element) element.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y, width: 400, height });
}

describe("chatOpeningLook", () => {
  it("waits while a diagram in view is still drawing", () => {
    const { scroller, rows } = chatWith(
      '<div class="message-preview-placeholder"><p class="message-preview-status" role="status">Drawing diagram…</p></div>',
    );
    at(scroller.querySelector(".message-preview-placeholder"), 40, 80);
    expect(chatOpeningLook(scroller, rows)).toBeUndefined();
  });

  // Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame").
  it("does not wait for a diagram drawing above the view in a row that reaches into it", () => {
    const { scroller, rows } = chatWith('<div class="message-preview-placeholder"></div>');
    at(rows[0], -400, 500);
    at(scroller.querySelector(".message-preview-placeholder"), -380, 300);
    expect(chatOpeningLook(scroller, rows)).toBe("0,-400:500,h0");
  });

  it("does not wait for a diagram or an image in view that keeps its box when it finishes", () => {
    const { scroller, rows } = chatWith(
      '<div class="message-preview-placeholder" data-reserved-size=""></div><img width="600" height="400" alt="">',
    );
    at(scroller.querySelector(".message-preview-placeholder"), 40, 80);
    const image = rows[0]?.lastElementChild;
    if (!(image instanceof HTMLImageElement)) throw new Error("The row has no picture.");
    Object.defineProperty(image, "complete", { value: false });
    at(image, 60, 40);
    expect(chatOpeningLook(scroller, rows)).toBe("0,20:120,h0");
    image.removeAttribute("height");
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
    at(img, 30, 50);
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
