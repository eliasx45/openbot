/**
 * Fork (docs/fork/FEATURES.md, "Invisible test instances"): `OPENBOT_TEST_INVISIBLE=1` makes a dev or test
 * copy of OpenBot invisible and inert on Elias's screen, while it still renders for CDP traces, screencasts
 * and `capturePage`. Dev builds only: a packaged app ignores it.
 *
 * - No Dock icon (accessory activation policy), and nothing can bring the app or a window to the front.
 * - Every window: opacity 0 (kept at 0), mouse ignored, not focusable, shown inactive only, background
 *   throttling off.
 * - No notch pill or screen-edge agent heads (those helper windows stay hidden), no tray, no notifications,
 *   no Dock badge, no sound (all web contents muted).
 * - No global hotkey (fork "⌥Space launcher"): `globalShortcut` refuses every accelerator except the test-only
 *   one in `OPENBOT_TEST_LAUNCHER_HOTKEY`, so a test copy never takes ⌥Space from the user's apps.
 * - Hidden and covered windows' renderers keep normal priority (`--disable-renderer-backgrounding`,
 *   `--disable-backgrounding-occluded-windows`), unless `OPENBOT_TEST_RENDERER_BACKGROUNDING=1`: then Chromium
 *   lowers them as in the real app, so a test sees what a hidden window (such as the diagram window, fork #174)
 *   does on a busy Mac.
 */
import { app, BrowserWindow, globalShortcut, Notification } from "electron";

const HELPER_SURFACES = ["surface=dynamic-island", "surface=agent-dock"];

export function testInvisible(): boolean {
  return !app.isPackaged && process.env.OPENBOT_TEST_INVISIBLE === "1";
}

function hideWindow(window: BrowserWindow): void {
  const setOpacity = window.setOpacity.bind(window);
  const showInactive = window.showInactive.bind(window);
  setOpacity(0);
  // The app animates some windows' opacity: keep every window at 0.
  window.setOpacity = () => undefined;
  window.setIgnoreMouseEvents(true);
  window.setIgnoreMouseEvents = () => undefined;
  window.setFocusable(false);
  window.setFocusable = () => undefined;
  window.show = () => showInactive();
  window.focus = () => undefined;
  window.moveTop = () => undefined;
  window.setAlwaysOnTop = () => undefined;
  window.webContents.setBackgroundThrottling(false);
  window.webContents.setAudioMuted(true);
  // The notch pill and screen-edge heads: hidden and never shown again (closing them would make the app
  // build them anew).
  window.webContents.on("did-navigate", () => {
    const url = window.webContents.getURL();
    if (!HELPER_SURFACES.some((surface) => url.includes(surface)) || window.isDestroyed()) return;
    window.show = () => undefined;
    window.showInactive = () => undefined;
    window.hide();
  });
}

/** Call once, before `app.whenReady()`. */
export function installTestInvisibility(): void {
  if (!testInvisible()) return;
  app.commandLine.appendSwitch("mute-audio");
  if (process.env.OPENBOT_TEST_RENDERER_BACKGROUNDING !== "1") {
    app.commandLine.appendSwitch("disable-renderer-backgrounding");
    app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  }
  app.commandLine.appendSwitch("disable-background-timer-throttling");
  if (process.platform === "darwin") {
    const setActivationPolicy = app.setActivationPolicy.bind(app);
    app.setActivationPolicy = () => undefined;
    app.focus = () => undefined;
    app.show = () => undefined;
    if (app.dock) {
      const dock = app.dock;
      dock.show = () => Promise.resolve();
      dock.setBadge = () => undefined;
      dock.bounce = () => -1;
      dock.setIcon = () => undefined;
    }
    void app.whenReady().then(() => {
      setActivationPolicy("accessory");
      app.dock?.hide();
    });
  }
  app.setBadgeCount = () => false;
  Notification.prototype.show = () => undefined;
  const testHotkey = process.env.OPENBOT_TEST_LAUNCHER_HOTKEY ?? null;
  const register = globalShortcut.register.bind(globalShortcut);
  globalShortcut.register = (accelerator, callback) =>
    testHotkey !== null && accelerator === testHotkey ? register(accelerator, callback) : false;
  globalShortcut.registerAll = () => undefined;
  app.on("browser-window-created", (_event, window) => hideWindow(window));
  void app.whenReady().then(() => {
    for (const window of BrowserWindow.getAllWindows()) hideWindow(window);
  });
}
