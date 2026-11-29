import { afterEach, describe, expect, it, vi } from "vitest";
import { fadeInSwitchedContent, SWITCH_LOAD_WAIT_MS } from "./file-preview-switch";

interface Played {
  element: Element;
  keyframes: Keyframe[];
}

function recordAnimations() {
  const played: Played[] = [];
  const animate = vi.fn(function (this: Element, keyframes: Keyframe[]) {
    played.push({ element: this, keyframes });
    return { cancel: vi.fn(), finished: new Promise<Animation>(() => {}) };
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
  return played;
}

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "animate");
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("file tab switch", () => {
  it("fades the next file in on the next frame", () => {
    vi.useFakeTimers();
    const played = recordAnimations();
    const content = document.createElement("div");
    document.body.append(content);
    fadeInSwitchedContent(content);
    expect(content.style.opacity).toBe("0");
    vi.advanceTimersByTime(20);
    expect(content.style.opacity).toBe("");
    expect(played[0]?.keyframes.map((frame) => frame.opacity)).toEqual([0, 1]);
  });

  it("keeps an HTML page hidden until it has loaded", () => {
    vi.useFakeTimers();
    const played = recordAnimations();
    const content = document.createElement("div");
    const page = document.createElement("iframe");
    page.className = "chat-visual-frame";
    content.append(page);
    document.body.append(content);
    fadeInSwitchedContent(content);
    vi.advanceTimersByTime(20);
    expect(played).toHaveLength(0);
    page.dispatchEvent(new Event("load"));
    expect(played).toHaveLength(1);
    const late = document.createElement("div");
    late.append(Object.assign(document.createElement("iframe"), { className: "chat-visual-frame" }));
    document.body.append(late);
    fadeInSwitchedContent(late);
    vi.advanceTimersByTime(SWITCH_LOAD_WAIT_MS + 20);
    expect(played).toHaveLength(2);
  });
});
