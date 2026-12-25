// Fork (docs/fork/FEATURES.md, "⌥Space launcher"): the launcher window's focus rules (only the hotkey takes the
// keyboard), its place on the pointer's screen, the toggle, the Esc/exit handshake, opening an item in the main
// window, and the global hotkey's conflict check (never taken over macOS's or a running launcher app's keys
// without the user's OK; a test copy takes only its test hotkey).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_LAUNCHER_HOTKEY, type LauncherHotkey } from "@openbot/contracts/planner-launcher";
import type { BrowserWindow, Display, Rectangle } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalHotkeys, type GlobalShortcutPort, macSystemHotkeys, parseRaycastHotkey } from "./global-hotkeys";
import { LauncherWindowController } from "./launcher-window";

const space = (mods: Partial<LauncherHotkey>): LauncherHotkey => ({
  code: "Space",
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  ...mods,
});

function fakeShortcuts() {
  const held = new Map<string, () => void>();
  const port: GlobalShortcutPort = {
    register: vi.fn((accelerator: string, callback: () => void) => {
      if (held.has(accelerator)) return false;
      held.set(accelerator, callback);
      return true;
    }),
    unregister: vi.fn((accelerator: string) => void held.delete(accelerator)),
    isRegistered: (accelerator: string) => held.has(accelerator),
  };
  return { port, held };
}

function hotkeys(options: {
  plist?: unknown;
  running?: string[];
  raycast?: string | null;
  testAccelerator?: string | null;
  shortcuts?: GlobalShortcutPort;
}) {
  const shortcuts = options.shortcuts ?? fakeShortcuts().port;
  return new GlobalHotkeys({
    shortcuts,
    platform: "darwin",
    readSymbolicHotkeys: async () => options.plist ?? null,
    runningProcesses: async (names) => new Set(names.filter((name) => options.running?.includes(name))),
    readRaycastHotkey: async () => options.raycast ?? null,
    ...(options.testAccelerator === undefined ? {} : { testAccelerator: options.testAccelerator }),
  });
}

describe("global hotkeys", () => {
  it("knows macOS's own shortcuts, with the user's changes on top", () => {
    const defaults = macSystemHotkeys(null);
    expect(defaults.find((entry) => entry.name === "Spotlight")?.hotkey).toEqual(space({ meta: true }));
    expect(defaults.some((entry) => JSON.stringify(entry.hotkey) === JSON.stringify(space({ alt: true })))).toBe(false);
    // Spotlight off, input sources moved to ⌥Space.
    const changed = macSystemHotkeys({
      AppleSymbolicHotKeys: {
        "64": { enabled: false },
        "61": { enabled: true, value: { parameters: [32, 49, 524288], type: "standard" } },
      },
    });
    expect(changed.some((entry) => entry.name === "Spotlight")).toBe(false);
    expect(changed.find((entry) => entry.name === "Next input source")?.hotkey).toEqual(space({ alt: true }));
  });

  it("reads Raycast's hotkey setting", () => {
    expect(parseRaycastHotkey("Option-49")).toEqual(space({ alt: true }));
    expect(parseRaycastHotkey("Command-Shift-40")).toEqual({
      code: "KeyK",
      meta: true,
      shift: true,
      alt: false,
      ctrl: false,
    });
    expect(parseRaycastHotkey("nonsense")).toBeNull();
  });

  it("finds conflicts with macOS and with running launcher apps only", async () => {
    expect(await hotkeys({}).conflicts(DEFAULT_LAUNCHER_HOTKEY)).toEqual([]);
    expect(await hotkeys({ running: ["Alfred"] }).conflicts(DEFAULT_LAUNCHER_HOTKEY)).toEqual([
      { source: "app", name: "Alfred", likely: true },
    ]);
    // Raycast moved to ⌘Space: no clash on ⌥Space.
    expect(await hotkeys({ running: ["Raycast"], raycast: "Command-49" }).conflicts(DEFAULT_LAUNCHER_HOTKEY)).toEqual(
      [],
    );
    expect(await hotkeys({}).conflicts(space({ meta: true }))).toEqual([{ source: "system", name: "Spotlight" }]);
  });

  it("registers, swaps, presses and gives the keys back", () => {
    const { port, held } = fakeShortcuts();
    const keys = hotkeys({ shortcuts: port });
    const handler = vi.fn();
    expect(keys.register("launcher", DEFAULT_LAUNCHER_HOTKEY, handler)).toEqual({
      accelerator: "Alt+Space",
      registered: true,
      refused: false,
    });
    expect(keys.press("launcher")).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    keys.register("launcher", space({ alt: true, shift: true }), handler);
    expect([...held.keys()]).toEqual(["Alt+Shift+Space"]);
    keys.dispose();
    expect(held.size).toBe(0);
  });

  it("reports keys another app holds as refused", () => {
    const { port, held } = fakeShortcuts();
    held.set("Alt+Space", () => undefined);
    expect(hotkeys({ shortcuts: port }).register("launcher", DEFAULT_LAUNCHER_HOTKEY, vi.fn()).refused).toBe(true);
  });

  it("a test copy never takes the real hotkey", () => {
    const { port, held } = fakeShortcuts();
    expect(
      hotkeys({ shortcuts: port, testAccelerator: null }).register("launcher", DEFAULT_LAUNCHER_HOTKEY, vi.fn()),
    ).toMatchObject({ registered: false, refused: true });
    expect(held.size).toBe(0);
    hotkeys({ shortcuts: port, testAccelerator: "Control+Alt+Shift+Command+F20" }).register(
      "launcher",
      DEFAULT_LAUNCHER_HOTKEY,
      vi.fn(),
    );
    expect([...held.keys()]).toEqual(["Control+Alt+Shift+Command+F20"]);
  });
});

/* ---------------------------------------------------------------- the window */

function fakeWindow(id: number) {
  let bounds: Rectangle = { x: 0, y: 0, width: 688, height: 168 };
  const handlers = new Map<string, () => void>();
  const sent: { channel: string; payload: unknown }[] = [];
  const state = { focusable: false, focused: false, visible: false };
  const window = {
    getBounds: () => ({ ...bounds }),
    setBounds: vi.fn((next: Rectangle) => {
      bounds = { ...next };
    }),
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isMinimized: () => false,
    isFocused: () => state.focused,
    showInactive: vi.fn(() => {
      state.visible = true;
    }),
    hide: vi.fn(() => {
      state.visible = false;
      state.focused = false;
    }),
    destroy: vi.fn(),
    focus: vi.fn(() => {
      state.focused = true;
    }),
    setFocusable: vi.fn((value: boolean) => {
      state.focusable = value;
    }),
    on: (event: string, handler: () => void) => handlers.set(event, handler),
    webContents: {
      id,
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      getURL: () => "openbot-app://app/helper.html?surface=launcher",
      mainFrame: {
        detached: false,
        isDestroyed: () => false,
        send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
      },
      send: (channel: string, payload: unknown) => sent.push({ channel, payload }),
    },
  };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake has only the members the controller uses.
  return { window: window as unknown as BrowserWindow, raw: window, sent, handlers, state };
}

const SCREENS = [
  { id: 1, workArea: { x: 0, y: 25, width: 1512, height: 920 } },
  { id: 2, workArea: { x: 1512, y: 0, width: 2560, height: 1415 } },
  { id: 3, workArea: { x: -1920, y: 0, width: 1920, height: 1080 } },
  // Fork 194: a short screen far right.
  { id: 4, workArea: { x: 5000, y: 0, width: 1280, height: 600 } },
];

function displayAt(x: number): Display {
  const screen =
    SCREENS.find((candidate) => x >= candidate.workArea.x && x < candidate.workArea.x + candidate.workArea.width) ??
    SCREENS[0];
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake display has only the work area the controller reads.
  return screen as unknown as Display;
}

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function controller(options: { cursor?: { x: number; y: number }; focused?: BrowserWindow | null } = {}) {
  const root = mkdtempSync(join(tmpdir(), "launcher-window-"));
  roots.push(root);
  const launcher = fakeWindow(7);
  const main = fakeWindow(1);
  const presented = vi.fn();
  let cursor = options.cursor ?? { x: 100, y: 100 };
  const { port } = fakeShortcuts();
  const instance = new LauncherWindowController({
    createWindow: () => launcher.window,
    loadWindow: async () => undefined,
    screen: {
      getCursorScreenPoint: () => cursor,
      getDisplayNearestPoint: (point) => displayAt(point.x),
    },
    getMainWindow: () => main.window,
    ensureMainWindow: async () => main.window,
    presentMainWindow: presented,
    getFocusedWindow: () => options.focused ?? null,
    hotkeys: hotkeys({ shortcuts: port }),
    preferencePath: join(root, "launcher.json"),
    now: () => 1_000,
  });
  return { instance, launcher, main, presented, moveCursor: (next: { x: number; y: number }) => (cursor = next) };
}

const shownEvents = (sent: { channel: string; payload: unknown }[]) =>
  sent.filter((entry) => entry.channel === "launcher:shown").map((entry) => entry.payload);

describe("launcher window", () => {
  it("only the hotkey takes the keyboard; an agent's open does not", async () => {
    const { instance, launcher } = controller();
    await instance.open({ tab: "calendar" }, "agent");
    expect(launcher.raw.focus).not.toHaveBeenCalled();
    expect(launcher.state.focusable).toBe(false);
    expect(launcher.raw.showInactive).toHaveBeenCalled();
    expect(shownEvents(launcher.sent).at(-1)).toMatchObject({ tab: "calendar", focused: false, trigger: "agent" });
    await instance.open({ tab: "today" }, "app");
    expect(launcher.raw.focus).not.toHaveBeenCalled();
    // The hotkey on the open (unfocused) panel gives it the keyboard.
    instance.toggle();
    expect(launcher.raw.focus).toHaveBeenCalledTimes(1);
    expect(instance.focusLog.map((entry) => [entry.trigger, entry.focus])).toEqual([
      ["agent", false],
      ["app", false],
      ["hotkey", true],
    ]);
  });

  it("opens on the screen the pointer is on (three screens)", async () => {
    const { instance, launcher, moveCursor } = controller({ cursor: { x: 2000, y: 400 } });
    await instance.open({}, "hotkey");
    const second = launcher.raw.getBounds();
    expect(second.x).toBeGreaterThanOrEqual(1512);
    expect(second.x + second.width).toBeLessThanOrEqual(1512 + 2560);
    expect(second.x).toBe(Math.round(1512 + (2560 - 688) / 2));
    instance.hide();
    instance.dismissed();
    moveCursor({ x: -500, y: 300 });
    await instance.open({}, "hotkey");
    expect(launcher.raw.getBounds().x).toBeLessThan(0);
  });

  it("the hotkey toggles: open with the keyboard, then play the exit and hide", async () => {
    const { instance, launcher } = controller();
    instance.toggle();
    await vi.waitFor(() => expect(instance.visible).toBe(true));
    expect(instance.focused).toBe(true);
    instance.toggle();
    expect(launcher.sent.some((entry) => entry.channel === "launcher:hide")).toBe(true);
    expect(launcher.raw.hide).not.toHaveBeenCalled();
    instance.dismissed();
    expect(launcher.raw.hide).toHaveBeenCalledTimes(1);
    expect(launcher.state.focusable).toBe(false);
    expect(instance.visible).toBe(false);
  });

  it("gives the keyboard back to the OpenBot window that had it", async () => {
    const other = fakeWindow(3);
    other.state.visible = true;
    const { instance } = controller({ focused: other.window });
    await instance.open({}, "hotkey");
    instance.hide();
    instance.dismissed();
    expect(other.raw.focus).toHaveBeenCalledTimes(1);
  });

  it("hides without waiting forever when the page does not answer", async () => {
    vi.useFakeTimers();
    try {
      const { instance, launcher } = controller();
      await instance.open({}, "hotkey");
      instance.hide();
      vi.advanceTimersByTime(500);
      expect(launcher.raw.hide).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opening an item brings the main window forward on it and closes the launcher", async () => {
    const { instance, launcher, main, presented } = controller();
    await instance.open({}, "hotkey");
    await instance.openItem({ kind: "task", id: "task-1" });
    expect(presented).toHaveBeenCalledWith(main.window);
    expect(main.sent).toContainEqual({ channel: "launcher:item-opened", payload: { kind: "task", id: "task-1" } });
    expect(launcher.sent.some((entry) => entry.channel === "launcher:hide")).toBe(true);
  });

  it("takes the hotkey only with the planner on, and asks before keys another app uses", async () => {
    const { instance } = controller();
    await instance.initialize();
    expect(instance.status().registered).toBe(false);
    expect((await instance.configure({ plannerPreview: true })).registered).toBe(true);
    // ⌘Space is Spotlight's: not taken until the user says "Use anyway".
    const spotlight = await instance.configure({ hotkey: space({ meta: true }) });
    expect(spotlight).toMatchObject({ registered: false, conflicts: [{ source: "system", name: "Spotlight" }] });
    expect((await instance.configure({ allowConflict: true })).registered).toBe(true);
    expect((await instance.configure({ enabled: false })).registered).toBe(false);
    instance.destroy();
  });

  it("follows the page's height", async () => {
    const { instance, launcher } = controller();
    await instance.open({}, "hotkey");
    instance.setHeight(420);
    expect(launcher.raw.getBounds().height).toBe(420);
    instance.setHeight(5_000);
    expect(launcher.raw.getBounds().height).toBe(640);
  });

  // Fork 194: the window grows down only to the bottom of its own screen, keeps its top, and tells the page.
  it("stops at the bottom of a short screen and keeps its top", async () => {
    const { instance, launcher } = controller({ cursor: { x: 5100, y: 100 } });
    await instance.open({ tab: "ask" }, "hotkey");
    const placed = launcher.raw.getBounds();
    const shown = shownEvents(launcher.sent).at(-1);
    expect(shown).toMatchObject({ tab: "ask", maxHeight: 600 - placed.y });
    instance.setHeight(5_000);
    const grown = launcher.raw.getBounds();
    expect(grown).toMatchObject({ x: placed.x, y: placed.y, height: 600 - placed.y });
    instance.setHeight(200);
    expect(launcher.raw.getBounds()).toMatchObject({ y: placed.y, height: 200 });
  });
});
