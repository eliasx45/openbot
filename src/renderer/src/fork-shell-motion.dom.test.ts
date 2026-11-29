import { afterEach, describe, expect, it, vi } from "vitest";
import { slideSidebar } from "./sidebar-slide";

interface Played {
  element: Element;
  keyframes: Keyframe[];
  cancel: () => void;
}

function recordAnimations() {
  const played: Played[] = [];
  const animate = vi.fn(function (this: Element, keyframes: Keyframe[]) {
    const cancel = vi.fn();
    played.push({ element: this, keyframes, cancel });
    return { cancel, finished: new Promise<Animation>(() => {}) };
  });
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
  return played;
}

function frameWithSidebar(sidebarWidth: number) {
  const frame = document.createElement("div");
  frame.innerHTML =
    '<aside class="sidebar"><div class="sidebar-topbar"></div><div class="sidebar-list"></div></aside><div class="app-frame-panes"></div>';
  document.body.append(frame);
  const sidebar = frame.querySelector<HTMLElement>(".sidebar");
  if (!sidebar) throw new Error("no sidebar");
  sidebar.getBoundingClientRect = () => DOMRect.fromRect({ width: sidebarWidth, height: 100 });
  const panes = frame.querySelector<HTMLElement>(".app-frame-panes");
  if (!panes) throw new Error("no panes");
  return { frame, panes };
}

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "animate");
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("sidebar slide", () => {
  it("slides the chat in from where it was when the sidebar closes", () => {
    const played = recordAnimations();
    const { frame, panes } = frameWithSidebar(0);
    slideSidebar(frame, true, 280);
    expect(played).toHaveLength(1);
    expect(played[0]?.element).toBe(panes);
    expect(played[0]?.keyframes[0]?.transform).toBe("translateX(280px)");
  });

  it("keeps the chat wide while it slides when the sidebar opens, then lets it narrow", () => {
    const played = recordAnimations();
    const { frame, panes } = frameWithSidebar(280);
    const stop = slideSidebar(frame, false, 280);
    expect(panes.style.marginInlineEnd).toBe("-280px");
    expect(played[0]?.keyframes[0]?.transform).toBe("translateX(-280px)");
    expect(played.some((item) => item.element.classList.contains("sidebar-topbar"))).toBe(false);
    stop();
    expect(panes.style.marginInlineEnd).toBe("");
  });

  it("does nothing when the sidebar did not move", () => {
    const played = recordAnimations();
    const { frame } = frameWithSidebar(280);
    slideSidebar(frame, true, 280);
    expect(played).toHaveLength(0);
  });
});
