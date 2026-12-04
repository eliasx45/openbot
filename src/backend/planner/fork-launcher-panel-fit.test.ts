// @vitest-environment node
// Fork (docs/fork/FEATURES.md, "The launcher reads on any background", fork #194): the launcher window fits its
// panel and an open menu on the screen it is on, and the Ask tab names one bot everywhere.
import {
  isLauncherShown,
  LAUNCHER_MAX_HEIGHT,
  LAUNCHER_MENU_MAX_HEIGHT,
  LAUNCHER_MENU_ROOM,
  LAUNCHER_MIN_HEIGHT,
  LAUNCHER_WINDOW_MARGIN,
  launcherAskTarget,
  launcherMaxHeight,
  launcherResizedBounds,
  launcherWindowBounds,
  launcherWindowHeight,
} from "@openbot/contracts/planner-launcher";
import { describe, expect, it } from "vitest";

const LAPTOP = { x: 0, y: 25, width: 1512, height: 920 };
const SHORT = { x: 0, y: 25, width: 1280, height: 640 };
const LEFT = { x: -1920, y: -300, width: 1920, height: 1080 };

describe("the window holds an open menu below the line", () => {
  it("grows by the menu's room while a picker, the actions or the bot menu is open", () => {
    expect(launcherWindowHeight(150.4, false)).toBe(Math.ceil(150.4 + LAUNCHER_WINDOW_MARGIN * 2));
    expect(launcherWindowHeight(150.4, true)).toBe(Math.ceil(150.4 + LAUNCHER_WINDOW_MARGIN * 2 + LAUNCHER_MENU_ROOM));
    // The room holds the tallest menu plus its gap, so a menu never has to flip up over the tabs.
    expect(LAUNCHER_MENU_ROOM).toBeGreaterThan(LAUNCHER_MENU_MAX_HEIGHT);
  });

  it("the Ask bar plus the bot menu fit on a laptop screen without flipping", () => {
    // Tabs, line and the Ask hint: about 160 px of panel.
    const placed = launcherWindowBounds(LAPTOP, launcherWindowHeight(160, false));
    const grown = launcherResizedBounds(placed, LAPTOP, launcherWindowHeight(160, true));
    expect(grown.height).toBe(launcherWindowHeight(160, true));
    expect(grown.y + grown.height).toBeLessThanOrEqual(LAPTOP.y + LAPTOP.height);
  });
});

describe("the window follows the page's height on its own screen", () => {
  it("keeps its top (no jump) and stops at the bottom of the work area", () => {
    const placed = launcherWindowBounds(SHORT, 200);
    const grown = launcherResizedBounds(placed, SHORT, 900);
    expect(grown.y).toBe(placed.y);
    expect(grown.x).toBe(placed.x);
    expect(grown.y + grown.height).toBe(SHORT.y + SHORT.height);
    expect(grown.height).toBe(launcherMaxHeight(placed.y, SHORT));
  });

  it("shrinks and grows per tab between the minimum and the maximum", () => {
    const placed = launcherWindowBounds(LAPTOP, 200);
    expect(launcherResizedBounds(placed, LAPTOP, 40).height).toBe(LAUNCHER_MIN_HEIGHT);
    expect(launcherResizedBounds(placed, LAPTOP, 333).height).toBe(333);
    expect(launcherResizedBounds(placed, LAPTOP, 5_000).height).toBe(LAUNCHER_MAX_HEIGHT);
  });

  it("works on a screen left of and above the main one", () => {
    const placed = launcherWindowBounds(LEFT, 300);
    expect(placed.x).toBeLessThan(0);
    const grown = launcherResizedBounds(placed, LEFT, 5_000);
    expect(grown.y + grown.height).toBeLessThanOrEqual(LEFT.y + LEFT.height);
    expect(grown.height).toBe(LAUNCHER_MAX_HEIGHT);
  });

  it("tells the page the limit with each show (older events without it still read)", () => {
    const shown = { seq: 1, tab: "ask", query: "", focused: true, trigger: "hotkey", requestedAt: 1 };
    expect(isLauncherShown(shown)).toBe(true);
    expect(isLauncherShown({ ...shown, maxHeight: 512 })).toBe(true);
    expect(isLauncherShown({ ...shown, maxHeight: "512" })).toBe(false);
  });
});

describe("the Ask tab names one bot", () => {
  it("best fit names the bot it found for the typed question", () => {
    expect(launcherAskTarget({ chosen: null, autoPick: "Kizaru", question: "does openbot" })).toEqual({
      auto: true,
      name: "Kizaru",
    });
  });

  it("best fit before any question, or after the line is cleared, names no one", () => {
    expect(launcherAskTarget({ chosen: null, autoPick: null, question: "hi" })).toEqual({ auto: true, name: null });
    expect(launcherAskTarget({ chosen: null, autoPick: "Kizaru", question: "  " })).toEqual({ auto: true, name: null });
  });

  it("a bot picked in the menu wins over the best fit", () => {
    expect(launcherAskTarget({ chosen: "Tapa", autoPick: "Kizaru", question: "does openbot" })).toEqual({
      auto: false,
      name: "Tapa",
    });
    // A picked bot that is gone falls back to the best fit.
    expect(launcherAskTarget({ chosen: "", autoPick: "Kizaru", question: "x" })).toEqual({
      auto: true,
      name: "Kizaru",
    });
  });
});
