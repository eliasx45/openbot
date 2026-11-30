/**
 * Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): system-wide hotkeys through Electron's
 * `globalShortcut`, with a conflict check before a key is taken:
 * - macOS's own shortcuts (Spotlight, input sources, screenshots, Mission Control…), read from
 *   `com.apple.symbolichotkeys` on top of the system defaults;
 * - launcher apps that use the same keys while they run (Alfred, Raycast, ChatGPT; Raycast's own setting is read);
 * - and a refused registration (another app holds the keys).
 *
 * Test copies (`OPENBOT_TEST_INVISIBLE=1`) never take a real hotkey such as ⌥Space: they register only the
 * accelerator in `OPENBOT_TEST_LAUNCHER_HOTKEY` (if set), and tests press a hotkey through `press` (the same
 * handler the key runs), not through the system.
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { LauncherHotkey, LauncherHotkeyConflict } from "@openbot/contracts/planner-launcher";
import { launcherAccelerator, sameLauncherHotkey } from "@openbot/contracts/planner-launcher";
import { isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";

export interface GlobalShortcutPort {
  register: (accelerator: string, callback: () => void) => boolean;
  unregister: (accelerator: string) => void;
  isRegistered: (accelerator: string) => boolean;
}

export interface GlobalHotkeysOptions {
  shortcuts: GlobalShortcutPort;
  platform: NodeJS.Platform;
  /** `plutil -convert json` of ~/Library/Preferences/com.apple.symbolichotkeys.plist, or null. */
  readSymbolicHotkeys: () => Promise<unknown>;
  /** Which of these process names run now. */
  runningProcesses: (names: readonly string[]) => Promise<ReadonlySet<string>>;
  /** Raycast's own hotkey setting (`raycastGlobalHotkey`, such as "Option-49"), or null. */
  readRaycastHotkey: () => Promise<string | null>;
  /** A test copy: only this accelerator may be registered (null: none at all). */
  testAccelerator?: string | null | undefined;
}

export interface HotkeyRegistration {
  accelerator: string;
  registered: boolean;
  /** The system refused the keys (another app holds them, or the test copy may not take them). */
  refused: boolean;
}

/** macOS virtual key codes → `KeyboardEvent.code`. */
const MAC_KEY_CODES: Readonly<Record<number, string>> = {
  0: "KeyA",
  1: "KeyS",
  2: "KeyD",
  3: "KeyF",
  4: "KeyH",
  5: "KeyG",
  6: "KeyZ",
  7: "KeyX",
  8: "KeyC",
  9: "KeyV",
  11: "KeyB",
  12: "KeyQ",
  13: "KeyW",
  14: "KeyE",
  15: "KeyR",
  16: "KeyY",
  17: "KeyT",
  18: "Digit1",
  19: "Digit2",
  20: "Digit3",
  21: "Digit4",
  22: "Digit6",
  23: "Digit5",
  24: "Equal",
  25: "Digit9",
  26: "Digit7",
  27: "Minus",
  28: "Digit8",
  29: "Digit0",
  30: "BracketRight",
  31: "KeyO",
  32: "KeyU",
  33: "BracketLeft",
  34: "KeyI",
  35: "KeyP",
  36: "Enter",
  37: "KeyL",
  38: "KeyJ",
  39: "Quote",
  40: "KeyK",
  41: "Semicolon",
  42: "Backslash",
  43: "Comma",
  44: "Slash",
  45: "KeyN",
  46: "KeyM",
  47: "Period",
  48: "Tab",
  49: "Space",
  50: "Backquote",
  96: "F5",
  97: "F6",
  98: "F7",
  99: "F3",
  100: "F8",
  101: "F9",
  103: "F11",
  105: "F13",
  107: "F14",
  109: "F10",
  111: "F12",
  113: "F15",
  118: "F4",
  120: "F2",
  122: "F1",
  123: "ArrowLeft",
  124: "ArrowRight",
  125: "ArrowDown",
  126: "ArrowUp",
};

const SHIFT = 1 << 17;
const CONTROL = 1 << 18;
const OPTION = 1 << 19;
const COMMAND = 1 << 20;

function macHotkey(keyCode: number, flags: number): LauncherHotkey | null {
  const code = MAC_KEY_CODES[keyCode];
  if (!code) return null;
  return {
    code,
    shift: (flags & SHIFT) !== 0,
    ctrl: (flags & CONTROL) !== 0,
    alt: (flags & OPTION) !== 0,
    meta: (flags & COMMAND) !== 0,
  };
}

interface SymbolicDefault {
  id: number;
  name: string;
  keyCode: number;
  flags: number;
  enabled: boolean;
}

/** The macOS shortcuts on by default (System Settings › Keyboard › Keyboard Shortcuts). */
const MAC_SYMBOLIC_DEFAULTS: readonly SymbolicDefault[] = [
  { id: 64, name: "Spotlight", keyCode: 49, flags: COMMAND, enabled: true },
  { id: 65, name: "Finder search window", keyCode: 49, flags: COMMAND | OPTION, enabled: true },
  { id: 60, name: "Previous input source", keyCode: 49, flags: CONTROL, enabled: true },
  { id: 61, name: "Next input source", keyCode: 49, flags: CONTROL | OPTION, enabled: true },
  { id: 28, name: "Screenshot", keyCode: 20, flags: COMMAND | SHIFT, enabled: true },
  { id: 29, name: "Screenshot to the clipboard", keyCode: 20, flags: COMMAND | SHIFT | CONTROL, enabled: true },
  { id: 30, name: "Screenshot of an area", keyCode: 21, flags: COMMAND | SHIFT, enabled: true },
  {
    id: 31,
    name: "Screenshot of an area to the clipboard",
    keyCode: 21,
    flags: COMMAND | SHIFT | CONTROL,
    enabled: true,
  },
  { id: 184, name: "Screenshot and recording options", keyCode: 23, flags: COMMAND | SHIFT, enabled: true },
  { id: 32, name: "Mission Control", keyCode: 126, flags: CONTROL, enabled: true },
  { id: 33, name: "Application windows", keyCode: 125, flags: CONTROL, enabled: true },
  { id: 79, name: "Move left a space", keyCode: 123, flags: CONTROL, enabled: true },
  { id: 81, name: "Move right a space", keyCode: 124, flags: CONTROL, enabled: true },
  { id: 36, name: "Show Desktop", keyCode: 103, flags: 0, enabled: true },
  { id: 52, name: "Dock hiding", keyCode: 2, flags: COMMAND | OPTION, enabled: true },
  { id: 98, name: "Help menu", keyCode: 44, flags: COMMAND | SHIFT, enabled: true },
];

/** Keys macOS keeps for itself whatever the settings say. */
const MAC_RESERVED: readonly { name: string; hotkey: LauncherHotkey }[] = [
  { name: "App switcher", hotkey: { code: "Tab", meta: true, ctrl: false, alt: false, shift: false } },
  { name: "Character Viewer", hotkey: { code: "Space", meta: true, ctrl: true, alt: false, shift: false } },
  { name: "Lock Screen", hotkey: { code: "KeyQ", meta: true, ctrl: true, alt: false, shift: false } },
  { name: "Force Quit", hotkey: { code: "Escape", meta: true, ctrl: false, alt: true, shift: false } },
];

/** The macOS shortcuts that are on now: the defaults, with the user's changes from the plist on top. */
export function macSystemHotkeys(plist: unknown): { name: string; hotkey: LauncherHotkey }[] {
  const changed =
    isDynamicRecord(plist) && isDynamicRecord(plist.AppleSymbolicHotKeys) ? plist.AppleSymbolicHotKeys : {};
  const found: { name: string; hotkey: LauncherHotkey }[] = [...MAC_RESERVED];
  for (const entry of MAC_SYMBOLIC_DEFAULTS) {
    const own = changed[String(entry.id)];
    let enabled = entry.enabled;
    let keyCode = entry.keyCode;
    let flags = entry.flags;
    if (isDynamicRecord(own)) {
      if (typeof own.enabled === "boolean") enabled = own.enabled;
      else if (isNumber(own.enabled)) enabled = own.enabled !== 0;
      const value = isDynamicRecord(own.value) ? own.value : null;
      const parameters = value && Array.isArray(value.parameters) ? value.parameters : null;
      if (parameters && isNumber(parameters[1]) && isNumber(parameters[2])) {
        keyCode = parameters[1];
        flags = parameters[2];
      }
    }
    const hotkey = enabled ? macHotkey(keyCode, flags) : null;
    if (hotkey) found.push({ name: entry.name, hotkey });
  }
  return found;
}

/** Launchers that use ⌥Space by default while they run. */
const KNOWN_APPS: readonly { name: string; process: string; hotkey: LauncherHotkey }[] = [
  { name: "Alfred", process: "Alfred", hotkey: { code: "Space", alt: true, ctrl: false, meta: false, shift: false } },
  { name: "Raycast", process: "Raycast", hotkey: { code: "Space", alt: true, ctrl: false, meta: false, shift: false } },
  { name: "ChatGPT", process: "ChatGPT", hotkey: { code: "Space", alt: true, ctrl: false, meta: false, shift: false } },
];

/** Raycast stores its hotkey as "Option-Command-49" (modifiers, then the macOS key code). */
export function parseRaycastHotkey(value: string): LauncherHotkey | null {
  const parts = value.split("-");
  const keyCode = Number(parts.pop());
  if (!Number.isInteger(keyCode)) return null;
  const code = MAC_KEY_CODES[keyCode];
  if (!code) return null;
  const has = (name: string) => parts.some((part) => part.toLowerCase() === name);
  return {
    code,
    alt: has("option") || has("alt"),
    meta: has("command") || has("cmd"),
    ctrl: has("control") || has("ctrl"),
    shift: has("shift"),
  };
}

export class GlobalHotkeys {
  readonly #options: GlobalHotkeysOptions;
  readonly #registered = new Map<string, { accelerator: string; handler: () => void }>();

  constructor(options: GlobalHotkeysOptions) {
    this.#options = options;
  }

  /** Who else may use these keys (macOS and running launcher apps). OpenBot's own shortcuts are the page's. */
  async conflicts(hotkey: LauncherHotkey): Promise<LauncherHotkeyConflict[]> {
    if (this.#options.platform !== "darwin") return [];
    const found: LauncherHotkeyConflict[] = [];
    const plist = await this.#options.readSymbolicHotkeys().catch(() => null);
    for (const system of macSystemHotkeys(plist)) {
      if (sameLauncherHotkey(system.hotkey, hotkey)) found.push({ source: "system", name: system.name });
    }
    const candidates = KNOWN_APPS;
    const running = await this.#options
      .runningProcesses(candidates.map((app) => app.process))
      .catch(() => new Set<string>());
    for (const app of candidates) {
      if (!running.has(app.process)) continue;
      if (app.process === "Raycast") {
        const own = await this.#options.readRaycastHotkey().catch(() => null);
        const raycast = own ? parseRaycastHotkey(own) : null;
        if (raycast ? sameLauncherHotkey(raycast, hotkey) : sameLauncherHotkey(app.hotkey, hotkey))
          found.push({ source: "app", name: app.name, ...(raycast ? {} : { likely: true }) });
        continue;
      }
      if (sameLauncherHotkey(app.hotkey, hotkey)) found.push({ source: "app", name: app.name, likely: true });
    }
    return found;
  }

  /** Take the keys for `id` (giving up what `id` held before). A test copy takes only its test accelerator. */
  register(id: string, hotkey: LauncherHotkey, handler: () => void): HotkeyRegistration {
    this.unregister(id);
    const test = this.#options.testAccelerator;
    const accelerator = test === undefined ? launcherAccelerator(hotkey) : test;
    if (accelerator === null) return { accelerator: launcherAccelerator(hotkey), registered: false, refused: true };
    let registered = false;
    try {
      registered = this.#options.shortcuts.register(accelerator, handler);
    } catch {
      registered = false;
    }
    if (registered) this.#registered.set(id, { accelerator, handler });
    return { accelerator, registered, refused: !registered };
  }

  unregister(id: string): void {
    const current = this.#registered.get(id);
    if (!current) return;
    this.#registered.delete(id);
    try {
      this.#options.shortcuts.unregister(current.accelerator);
    } catch {}
  }

  registered(id: string): boolean {
    const current = this.#registered.get(id);
    return current !== undefined && this.#options.shortcuts.isRegistered(current.accelerator);
  }

  /** Runs the handler of `id` as the key would (test copies press their hotkey this way). */
  press(id: string): boolean {
    const current = this.#registered.get(id);
    if (!current) return false;
    current.handler();
    return true;
  }

  dispose(): void {
    for (const id of [...this.#registered.keys()]) this.unregister(id);
  }
}

const run = promisify(execFile);

/** Reads macOS's shortcut settings and running processes (read only; nothing is changed). */
export function macHotkeyReaders(): Pick<
  GlobalHotkeysOptions,
  "readSymbolicHotkeys" | "runningProcesses" | "readRaycastHotkey"
> {
  return {
    readSymbolicHotkeys: async () => {
      if (process.platform !== "darwin") return null;
      const plist = join(homedir(), "Library", "Preferences", "com.apple.symbolichotkeys.plist");
      const { stdout } = await run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist], {
        encoding: "utf8",
        timeout: 3_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return JSON.parse(stdout);
    },
    runningProcesses: async (names) => {
      if (process.platform !== "darwin" || names.length === 0) return new Set<string>();
      const { stdout } = await run("/bin/ps", ["-axco", "comm"], { encoding: "utf8", timeout: 3_000 });
      const running = new Set(stdout.split("\n").map((line) => line.trim()));
      return new Set(names.filter((name) => running.has(name)));
    },
    readRaycastHotkey: async () => {
      if (process.platform !== "darwin") return null;
      const { stdout } = await run("/usr/bin/defaults", ["read", "com.raycast.macos", "raycastGlobalHotkey"], {
        encoding: "utf8",
        timeout: 3_000,
      }).catch(() => ({ stdout: "" }));
      return stdout.trim() || null;
    },
  };
}
