// Fork (docs/fork/FEATURES.md, "Agent dock window keeps still"): each plain resize of the macOS dock
// window moved its left edge, and macOS drew the last frame at the new origin until the dock drew again:
// the heads showed mid-screen (Elias's recording, 29 Nov) or vanished for a frame. A fit from one resting
// size to another is now an animated frame change; the move guard leaves its in-between steps alone.
import type { AgentDockPresentation } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { BrowserWindow, Display, Rectangle } from "electron";
import { describe, expect, it, vi } from "vitest";
import { AgentDockWindowController, dockFitAnimates } from "./agent-dock-window";

const displayFields = {
  id: 1,
  label: "Built-in",
  internal: true,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
};
// biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake display has only the members the controller reads.
const display = displayFields as unknown as Display;

function fakeWindow(initial: Rectangle) {
  let bounds = { ...initial };
  const handlers = new Map<string, (() => void)[]>();
  const setBounds = vi.fn((next: Rectangle, _animate?: boolean) => {
    bounds = { ...next };
  });
  const window = {
    getBounds: () => ({ ...bounds }),
    setBounds,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => false,
    showInactive: vi.fn(),
    hide: vi.fn(),
    destroy: vi.fn(),
    focus: vi.fn(),
    setHasShadow: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setWindowButtonVisibility: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    setHiddenInMissionControl: vi.fn(),
    setIgnoreMouseEvents: vi.fn(),
    setFocusable: vi.fn(),
    setShape: vi.fn(),
    excludedFromShownWindowsMenu: false,
    on: (event: string, handler: () => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return window;
    },
    once: (event: string, handler: () => void) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
      return window;
    },
    webContents: {
      id: 7,
      on: vi.fn(),
      getZoomFactor: () => 1,
      setZoomFactor: vi.fn(),
      send: vi.fn(),
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      mainFrame: { isDestroyed: () => false, detached: false },
    },
    /** What macOS does while an animated frame change runs: the window passes through other origins. */
    moveTo(x: number) {
      bounds = { ...bounds, x };
      for (const handler of handlers.get("move") ?? []) handler();
    },
  };
  return window;
}

async function openDock() {
  let window: ReturnType<typeof fakeWindow> | undefined;
  const controller = new AgentDockWindowController({
    windowKind: "panel",
    createWindow: (bounds) => {
      window = fakeWindow(bounds);
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake has only the members the controller calls.
      return window as unknown as BrowserWindow;
    },
    loadWindow: async () => undefined,
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayMatching: () => display,
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    getMainWindow: () => null,
    presentMainWindow: () => undefined,
    sendMessage: () => Effect.void,
  });
  const placement = {
    serverId: "local",
    display: { kind: "primary" },
    edge: "right",
    sizePercent: 100,
    offsets: [],
  };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: only the placement fields matter to the window fit.
  const presentation = placement as unknown as AgentDockPresentation;
  await Effect.runPromise(controller.publish(presentation));
  if (!window) throw new Error("No dock window.");
  return { controller, window };
}

const heads = { inward: 90, above: 160, below: 160 };
const headsAndBubble = { inward: 420, above: 160, below: 160 };

describe("the macOS agent dock window fit", () => {
  it("animates a fit from one resting size to another", async () => {
    const { controller, window } = await openDock();
    controller.setExtent(7, heads);
    window.setBounds.mockClear();
    controller.setExtent(7, headsAndBubble);
    expect(window.setBounds).toHaveBeenCalledTimes(1);
    expect(window.setBounds.mock.calls[0]?.[1]).toBe(true);
    expect(window.setBounds.mock.calls[0]?.[0].width).toBe(420);
  });

  it("grows to the full window at once for a chat or a menu", async () => {
    const { controller, window } = await openDock();
    controller.setExtent(7, heads);
    window.setBounds.mockClear();
    controller.setExtent(7, null);
    expect(window.setBounds.mock.calls[0]?.[1]).toBe(false);
  });

  it("does not snap the window back while an animated fit moves it", async () => {
    const { controller, window } = await openDock();
    controller.setExtent(7, heads);
    controller.setExtent(7, headsAndBubble);
    window.setBounds.mockClear();
    // macOS reports the in-between origins of the animation as moves.
    window.moveTo(1440 - 200);
    expect(window.setBounds).not.toHaveBeenCalled();
  });

  it("asks once for a target it already moves to", async () => {
    const { controller, window } = await openDock();
    controller.setExtent(7, heads);
    controller.setExtent(7, headsAndBubble);
    window.moveTo(1440 - 200);
    window.setBounds.mockClear();
    controller.setExtent(7, { ...headsAndBubble });
    expect(window.setBounds).not.toHaveBeenCalled();
  });
});

describe("which dock fits are animated", () => {
  it("animates fits to a resting size, not the first fit nor a grow to full", () => {
    expect(dockFitAnimates(heads, headsAndBubble)).toBe(true);
    expect(dockFitAnimates(null, heads)).toBe(true);
    expect(dockFitAnimates(undefined, heads)).toBe(false);
    expect(dockFitAnimates(heads, null)).toBe(false);
  });
});
