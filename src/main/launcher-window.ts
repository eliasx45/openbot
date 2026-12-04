/**
 * Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the floating launcher window, modelled on the
 * Dynamic Island and the agent dock (a frameless, transparent macOS panel above every app, on every Space).
 *
 * - It opens on the screen the pointer is on, centred, a fifth down the work area.
 * - **Focus:** only the hotkey (the user's own key press) gives it the keyboard. It is a non-activating panel,
 *   so the app in front stays the active app; closing hands the keyboard back to it (or to the OpenBot window
 *   that had it). Opened by an agent (`open_launcher`) or the app, it shows without taking the focus; a click
 *   into it (the user's own) or the hotkey gives it the keyboard.
 * - The window is made once and kept hidden between uses, so the hotkey only shows it (well under 150 ms).
 * - Motion is the page's (117 ms in, 100 ms out, REPORT §3 #1): the window shows at once with its content at
 *   opacity 0, and hides after the page has played its exit.
 */

import { IPC_ENDPOINTS } from "@openbot/contracts/ipc";
import type {
  LauncherAskAnswer,
  LauncherConfigureInput,
  LauncherHotkey,
  LauncherHotkeyConflict,
  LauncherHotkeyStatus,
  LauncherOpenInput,
  LauncherOpenItem,
  LauncherPreference,
  LauncherShown,
  LauncherTrigger,
} from "@openbot/contracts/planner-launcher";
import {
  DEFAULT_LAUNCHER_PREFERENCE,
  isLauncherPreference,
  LAUNCHER_MAX_HEIGHT,
  LAUNCHER_MIN_HEIGHT,
  launcherAccelerator,
  launcherMaxHeight,
  launcherResizedBounds,
  launcherTakesFocus,
  launcherWindowBounds,
} from "@openbot/contracts/planner-launcher";
import { createOpenBotLogger, type Logger, toLogValue } from "@openbot/logging";
import { Effect } from "effect";
import type { BrowserWindow, Rectangle, Screen } from "electron";
import type { GlobalHotkeys } from "./global-hotkeys";
import { PreferenceStore } from "./preference-file";
import { sendToRenderer } from "./renderer-ipc";

const logger = createOpenBotLogger("launcher-window");

const HOTKEY_ID = "launcher";
/** The page plays its 100 ms exit; past this the window hides anyway. */
const EXIT_GUARD_MS = 400;
const FIRST_HEIGHT = 168;

export interface LauncherWindowControllerOptions {
  createWindow: (bounds: Rectangle) => BrowserWindow;
  loadWindow: (window: BrowserWindow) => Promise<void>;
  screen: Pick<Screen, "getCursorScreenPoint" | "getDisplayNearestPoint">;
  getMainWindow: () => BrowserWindow | null;
  ensureMainWindow: () => Promise<BrowserWindow>;
  presentMainWindow: (window: BrowserWindow) => void;
  getFocusedWindow: () => BrowserWindow | null;
  hotkeys: GlobalHotkeys;
  preferencePath: string;
  /** Wall-clock milliseconds, comparable with the page's `performance.timeOrigin + performance.now()`. */
  now: () => number;
  logger?: Logger;
}

/** What the controller did with the keyboard focus, newest last (tests read it: no focus without the hotkey). */
export interface LauncherFocusEntry {
  at: number;
  trigger: LauncherTrigger | "click";
  focus: boolean;
}

export class LauncherWindowController {
  readonly #options: LauncherWindowControllerOptions;
  readonly #preference: PreferenceStore<LauncherPreference>;
  #window: BrowserWindow | null = null;
  #loading: Promise<BrowserWindow> | null = null;
  #seq = 0;
  #visible = false;
  #focused = false;
  #closing: ReturnType<typeof setTimeout> | null = null;
  #returnTo: BrowserWindow | null = null;
  #height = FIRST_HEIGHT;
  /** Fork 194: the work area of the screen the window opened on (its height never runs past its bottom). */
  #workArea: Rectangle | null = null;
  #lastShown: LauncherShown | null = null;
  #registration = { registered: false, refused: false };
  #conflicts: LauncherHotkeyConflict[] = [];
  readonly #focusLog: LauncherFocusEntry[] = [];
  #destroyed = false;

  constructor(options: LauncherWindowControllerOptions) {
    this.#options = options;
    this.#preference = new PreferenceStore<LauncherPreference>({
      path: options.preferencePath,
      defaultValue: DEFAULT_LAUNCHER_PREFERENCE,
      decode: (parsed) => {
        if (!isLauncherPreference(parsed)) return null;
        const { enabled, hotkey, plannerPreview, allowConflict } = parsed;
        return { enabled, hotkey, plannerPreview, allowConflict };
      },
    });
  }

  #log(): Logger {
    return this.#options.logger ?? logger;
  }

  /** Reads the settings and takes the hotkey when the launcher is on. */
  async initialize(): Promise<void> {
    await Effect.runPromise(this.#preference.load()).catch((error: unknown) =>
      this.#log().warn("The launcher settings could not be read.", toLogValue(error)),
    );
    await this.#applyHotkey();
  }

  get available(): boolean {
    const preference = this.#preference.get();
    return preference.plannerPreview;
  }

  get launcherRendererIds(): ReadonlySet<number> {
    const window = this.#window;
    return new Set(window && !window.isDestroyed() ? [window.webContents.id] : []);
  }

  get mainRendererIds(): ReadonlySet<number> {
    const window = this.#options.getMainWindow();
    return new Set(window && !window.isDestroyed() ? [window.webContents.id] : []);
  }

  /** The launcher window, for events it also needs (planner changes). */
  get window(): BrowserWindow | null {
    return this.#window && !this.#window.isDestroyed() ? this.#window : null;
  }

  get focusLog(): readonly LauncherFocusEntry[] {
    return this.#focusLog;
  }

  get visible(): boolean {
    return this.#visible;
  }

  get focused(): boolean {
    return this.#focused;
  }

  /** Makes the window ahead of the first use, so the hotkey only has to show it. */
  async prewarm(): Promise<void> {
    if (this.#destroyed || !this.available) return;
    await this.#ensureWindow().catch((error: unknown) =>
      this.#log().warn("The launcher window could not be made.", toLogValue(error)),
    );
  }

  /** The hotkey: opens with the keyboard, or closes when open and in front. */
  toggle(): void {
    const requestedAt = this.#options.now();
    if (this.#visible && this.#focused && this.#closing === null) {
      this.hide();
      return;
    }
    if (this.#visible && this.#closing === null) {
      // Opened by an agent without the focus: the hotkey gives it the keyboard.
      this.#takeFocus("hotkey");
      const shown = this.#lastShown;
      if (shown) this.#send({ ...shown, focused: true, trigger: "hotkey", requestedAt });
      return;
    }
    void this.open({}, "hotkey", requestedAt);
  }

  /** Shows the launcher on the pointer's screen. Only the hotkey takes the focus. */
  async open(input: LauncherOpenInput, trigger: LauncherTrigger, requestedAt = this.#options.now()): Promise<void> {
    if (this.#destroyed) return;
    const window = await this.#ensureWindow();
    if (window.isDestroyed()) return;
    this.#cancelClosing();
    const focus = launcherTakesFocus(trigger) || (this.#visible && this.#focused);
    if (!this.#visible) {
      this.#place(window);
      if (focus) this.#rememberReturn(window);
    }
    this.#seq += 1;
    const shown: LauncherShown = {
      seq: this.#seq,
      tab: input.tab ?? "search",
      query: input.query ?? "",
      focused: focus,
      trigger,
      requestedAt,
      ...(this.#workArea ? { maxHeight: launcherMaxHeight(window.getBounds().y, this.#workArea) } : {}),
    };
    this.#lastShown = shown;
    // The page resets and starts its enter while the window comes up.
    this.#send(shown);
    if (!this.#visible) {
      if (!focus) window.setFocusable(false);
      window.showInactive();
      this.#visible = true;
    }
    if (focus && !this.#focused) this.#takeFocus(trigger);
    else if (!focus) this.#focusLog.push({ at: requestedAt, trigger, focus: false });
  }

  /** Plays the page's exit, then hides (`dismissed`). */
  hide(): void {
    const window = this.window;
    if (!window || !this.#visible || this.#closing !== null) return;
    this.#closing = setTimeout(() => this.#hideNow(), EXIT_GUARD_MS);
    if (!sendToRenderer(window, IPC_ENDPOINTS.launcher.hide)) this.#hideNow();
  }

  /** The page played its exit. */
  dismissed(): void {
    if (this.#closing === null && !this.#visible) return;
    this.#hideNow();
  }

  /** The user clicked into a launcher that was opened without the focus. */
  requestFocus(): void {
    if (!this.#visible || this.#focused) return;
    this.#takeFocus("click");
  }

  setHeight(height: number): void {
    const window = this.window;
    if (!window || !Number.isFinite(height)) return;
    this.#height = Math.round(Math.min(Math.max(height, LAUNCHER_MIN_HEIGHT), LAUNCHER_MAX_HEIGHT));
    const bounds = window.getBounds();
    // Fork 194: the top stays put and the height stops at the bottom of the screen the window is on.
    const next = this.#workArea
      ? launcherResizedBounds(bounds, this.#workArea, this.#height)
      : { ...bounds, height: this.#height };
    if (Math.abs(bounds.height - next.height) < 1) return;
    window.setBounds(next, false);
  }

  /** Brings the main window forward on an item from the launcher, and closes the launcher. */
  async openItem(item: LauncherOpenItem): Promise<void> {
    // The main window takes the focus now: do not hand it back to the app behind.
    this.#returnTo = null;
    this.hide();
    const current = this.#options.getMainWindow();
    const window = current && !current.isDestroyed() ? current : await this.#options.ensureMainWindow();
    this.#options.presentMainWindow(window);
    sendToRenderer(window, IPC_ENDPOINTS.launcher.itemOpened, item);
  }

  answer(answer: LauncherAskAnswer): void {
    sendToRenderer(this.window, IPC_ENDPOINTS.launcher.answer, answer);
  }

  status(): LauncherHotkeyStatus {
    const preference = this.#preference.get();
    return {
      hotkey: preference.hotkey,
      accelerator: launcherAccelerator(preference.hotkey),
      enabled: preference.enabled,
      plannerPreview: preference.plannerPreview,
      allowConflict: preference.allowConflict,
      registered: this.#registration.registered && this.#options.hotkeys.registered(HOTKEY_ID),
      conflicts: this.#conflicts,
      refused: this.#registration.refused,
    };
  }

  async configure(input: LauncherConfigureInput): Promise<LauncherHotkeyStatus> {
    const before = this.#preference.get();
    const next = await Effect.runPromise(
      this.#preference.update((current) => {
        const hotkeyChanged =
          input.hotkey !== undefined && launcherAccelerator(input.hotkey) !== launcherAccelerator(current.hotkey);
        return {
          enabled: input.enabled ?? current.enabled,
          hotkey: input.hotkey ?? current.hotkey,
          plannerPreview: input.plannerPreview ?? current.plannerPreview,
          // A new hotkey asks again before it takes keys another app may use.
          allowConflict: input.allowConflict ?? (hotkeyChanged ? false : current.allowConflict),
        };
      }),
    );
    await this.#applyHotkey();
    if (!before.plannerPreview && next.plannerPreview) void this.prewarm();
    if (before.plannerPreview && !next.plannerPreview) this.hide();
    return this.status();
  }

  checkHotkey(hotkey: LauncherHotkey): Promise<LauncherHotkeyConflict[]> {
    return this.#options.hotkeys.conflicts(hotkey);
  }

  destroy(): void {
    this.#destroyed = true;
    this.#cancelClosing();
    this.#options.hotkeys.unregister(HOTKEY_ID);
    const window = this.#window;
    this.#window = null;
    if (window && !window.isDestroyed()) window.destroy();
  }

  async #applyHotkey(): Promise<void> {
    const preference = this.#preference.get();
    if (this.#destroyed || !preference.enabled || !preference.plannerPreview) {
      this.#options.hotkeys.unregister(HOTKEY_ID);
      this.#registration = { registered: false, refused: false };
      this.#conflicts = [];
      return;
    }
    const conflicts = await this.#options.hotkeys.conflicts(preference.hotkey).catch(() => []);
    this.#conflicts = conflicts;
    if (conflicts.length > 0 && !preference.allowConflict) {
      // Never take keys another app or macOS uses without the user's OK.
      this.#options.hotkeys.unregister(HOTKEY_ID);
      this.#registration = { registered: false, refused: false };
      return;
    }
    const result = this.#options.hotkeys.register(HOTKEY_ID, preference.hotkey, () => this.toggle());
    this.#registration = { registered: result.registered, refused: result.refused };
    if (!result.registered) this.#log().warn(`The launcher hotkey ${result.accelerator} was refused.`);
  }

  #ensureWindow(): Promise<BrowserWindow> {
    const current = this.window;
    if (current) return Promise.resolve(current);
    if (this.#loading) return this.#loading;
    const window = this.#options.createWindow({ x: 0, y: 0, width: 688, height: this.#height });
    this.#window = window;
    window.on("blur", () => {
      // Like Spotlight: clicking another app closes it.
      if (this.#visible && this.#focused) this.hide();
      this.#focused = false;
    });
    window.on("closed", () => {
      if (this.#window === window) this.#window = null;
      this.#visible = false;
      this.#focused = false;
    });
    this.#loading = this.#options
      .loadWindow(window)
      .then(() => window)
      .catch((error: unknown) => {
        if (this.#window === window) this.#window = null;
        if (!window.isDestroyed()) window.destroy();
        throw error;
      })
      .finally(() => {
        this.#loading = null;
      });
    return this.#loading;
  }

  #place(window: BrowserWindow): void {
    const { screen } = this.#options;
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.#workArea = display.workArea;
    window.setBounds(launcherWindowBounds(display.workArea, this.#height), false);
  }

  #rememberReturn(launcher: BrowserWindow): void {
    const focused = this.#options.getFocusedWindow();
    this.#returnTo = focused && focused !== launcher && !focused.isDestroyed() ? focused : null;
  }

  #takeFocus(trigger: LauncherTrigger | "click"): void {
    const window = this.window;
    if (!window) return;
    window.setFocusable(true);
    window.focus();
    this.#focused = true;
    this.#focusLog.push({ at: this.#options.now(), trigger, focus: true });
  }

  #send(shown: LauncherShown): void {
    sendToRenderer(this.window, IPC_ENDPOINTS.launcher.shown, shown);
  }

  #cancelClosing(): void {
    if (this.#closing === null) return;
    clearTimeout(this.#closing);
    this.#closing = null;
  }

  #hideNow(): void {
    this.#cancelClosing();
    const window = this.window;
    const hadFocus = this.#focused;
    this.#visible = false;
    this.#focused = false;
    if (!window) return;
    window.hide();
    window.setFocusable(false);
    const back = this.#returnTo;
    this.#returnTo = null;
    // The app behind never lost "active": it gets the keyboard back by itself. An OpenBot window that had it
    // gets it back here.
    if (hadFocus && back && !back.isDestroyed() && back.isVisible() && !back.isMinimized()) back.focus();
  }
}
