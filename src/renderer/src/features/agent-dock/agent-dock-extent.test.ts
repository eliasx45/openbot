// Fork (docs/fork/FEATURES.md, "Agent dock window keeps still"): a pointer over the dock made the window
// full size and leaving it made it small again; each resize drew the heads mid-screen for a moment.
import { describe, expect, it } from "vitest";
import { heldDockExtent } from "./agent-dock-extent";

const heads = { inward: 90, above: 160, below: 160 };
const headsAndBubble = { inward: 420, above: 160, below: 160 };

describe("the dock window under the pointer", () => {
  it("never shrinks while the pointer is on the dock, and never grows to full for a hover", () => {
    expect(heldDockExtent(headsAndBubble, heads)).toEqual(headsAndBubble);
    expect(heldDockExtent(heads, headsAndBubble)).toEqual(headsAndBubble);
    expect(heldDockExtent(heads, heads)).toEqual(heads);
  });

  it("keeps the full window that a chat or a menu opened", () => {
    expect(heldDockExtent(null, heads)).toBeNull();
    expect(heldDockExtent(heads, null)).toBeNull();
  });
});
