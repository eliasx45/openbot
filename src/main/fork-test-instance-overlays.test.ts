// Fork (docs/fork/FEATURES.md, "Test instances draw no screen overlays"): a test copy and the live app
// both drew their agent dock and Dynamic Island at the same screen edge and notch, so their heads,
// bubbles and pills stacked and flipped (Elias's recording, 29 Nov).
import { describe, expect, it } from "vitest";
import { forkAboveAppsWindowKind, testInstanceHidesAboveApps } from "./fork-test-instance-overlays";

describe("screen overlays in a test instance", () => {
  it("stay off in any unpackaged run", () => {
    expect(testInstanceHidesAboveApps({ packaged: false, environment: {} })).toBe(true);
    expect(forkAboveAppsWindowKind("panel", { packaged: false, environment: {} })).toBeNull();
    expect(
      forkAboveAppsWindowKind("panel", { packaged: false, environment: { OPENBOT_DEV_ABOVE_APPS: "0" } }),
    ).toBeNull();
  });

  it("show in a test instance that asks for them", () => {
    expect(forkAboveAppsWindowKind("panel", { packaged: false, environment: { OPENBOT_DEV_ABOVE_APPS: "1" } })).toBe(
      "panel",
    );
  });

  it("are unchanged in the installed app", () => {
    expect(forkAboveAppsWindowKind("panel", { packaged: true, environment: {} })).toBe("panel");
    expect(forkAboveAppsWindowKind(null, { packaged: true, environment: { OPENBOT_DEV_ABOVE_APPS: "1" } })).toBeNull();
  });
});
