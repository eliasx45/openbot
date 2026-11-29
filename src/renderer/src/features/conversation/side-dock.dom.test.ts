import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RightPanelMode } from "./conversation-types";
import {
  createSideDock,
  cubicBezier,
  nextSideDockState,
  SIDE_DOCK_IN_MS,
  SIDE_DOCK_OUT_MS,
  type SideDockState,
  settledSideDockState,
  shownSidePanelMode,
  sideDockShown,
  sideDockStartMs,
} from "./side-dock";

function mount(open = false, owner = "a") {
  const [isOpen, setOpen] = createSignal(open);
  const [chat, setChat] = createSignal<string | undefined>(owner);
  let dispose = () => {};
  const dock = createRoot((done) => {
    dispose = done;
    return createSideDock(isOpen, chat);
  });
  flush();
  return {
    dock,
    open: (value: boolean) => {
      setOpen(value);
      flush();
    },
    chat: (value: string) => {
      setChat(value);
      flush();
    },
    dispose,
  };
}

function animationEnd(animationName: string): AnimationEvent {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: jsdom has no AnimationEvent; the dock reads only its name.
  return Object.assign(new Event("animationend"), { animationName }) as AnimationEvent;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("side dock states", () => {
  it("slides in and out, and holds a slide that is asked for again", () => {
    expect(nextSideDockState("closed", true, true)).toBe("opening");
    expect(nextSideDockState("opening", true, true)).toBe("opening");
    expect(nextSideDockState("open", false, true)).toBe("closing");
    expect(nextSideDockState("closing", true, true)).toBe("opening");
    expect(nextSideDockState("opening", false, false)).toBe("closed");
    expect(settledSideDockState("opening")).toBe("open");
    expect(settledSideDockState("closing")).toBe("closed");
  });

  it("reverses a slide from where the panel is, without a jump", () => {
    const enter = cubicBezier("cubic-bezier(0.23, 1, 0.32, 1)");
    for (const x of [0, 0.2, 0.5, 0.9, 1]) expect(enter.inverse(enter.at(x))).toBeCloseTo(x, 3);
    const shown = sideDockShown("opening", SIDE_DOCK_IN_MS * 0.3);
    const start = sideDockStartMs("closing", shown);
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(SIDE_DOCK_OUT_MS);
    expect(sideDockShown("closing", start)).toBeCloseTo(shown, 3);
    expect(sideDockStartMs("opening", sideDockShown("closing", 40))).toBeGreaterThan(0);
  });
});

describe("the docked pane that stays mounted", () => {
  const shown = (previous: RightPanelMode, active: RightPanelMode, dock: SideDockState, owner = "a") =>
    shownSidePanelMode({ owner: "a", mode: previous }, active, owner, dock).mode;

  it("keeps the last pane while the panel slides out and while it is closed", () => {
    expect(shown("file-preview", "none", "closing")).toBe("file-preview");
    expect(shown("file-preview", "none", "closed")).toBe("file-preview");
    expect(shown("settings", "none", "closed")).toBe("settings");
    expect(shown("file-preview", "settings", "open")).toBe("settings");
  });

  it("drops the browser list once closed, and anything from another chat", () => {
    expect(shown("browser", "none", "closing")).toBe("browser");
    expect(shown("browser", "none", "closed")).toBe("none");
    expect(shown("file-preview", "none", "closed", "b")).toBe("none");
  });
});

describe("createSideDock", () => {
  it("settles a slide on its own animation end, or after the slide's time", () => {
    vi.useFakeTimers();
    const view = mount(false);
    expect(view.dock.state()).toBe("closed");
    view.open(true);
    expect(view.dock.state()).toBe("opening");
    view.dock.onAnimationEnd(animationEnd("message-in"));
    expect(view.dock.state()).toBe("opening");
    view.dock.onAnimationEnd(animationEnd("side-dock-in"));
    flush();
    expect(view.dock.state()).toBe("open");
    view.open(false);
    expect(view.dock.state()).toBe("closing");
    vi.advanceTimersByTime(SIDE_DOCK_OUT_MS + 200);
    flush();
    expect(view.dock.state()).toBe("closed");
    view.dispose();
  });

  it("snaps when another chat is shown, and with reduced motion", () => {
    vi.useFakeTimers();
    const view = mount(true);
    expect(view.dock.state()).toBe("open");
    view.open(false);
    view.chat("b");
    expect(view.dock.state()).toBe("closed");
    view.dispose();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query }));
    const reduced = mount(false);
    reduced.open(true);
    expect(reduced.dock.state()).toBe("open");
    reduced.dispose();
  });
});
