import { describe, expect, it } from "vitest";
import { closeOpacities, largestRise, type ProbeFrame } from "./overlays";

const item = (id: number, opacity: number, extra: { ghost?: boolean; expanded?: boolean } = {}) => ({
  id,
  opacity,
  ghost: extra.ghost ?? false,
  expanded: extra.expanded ?? false,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
});

describe("the close check of the menu lab", () => {
  it("passes one clean fade and catches a fade that comes back", () => {
    expect(largestRise([1, 0.9, 0.6, 0.2, 0])).toBe(0);
    // The bug Elias recorded: the menu faded, came back at full strength, and faded again.
    expect(largestRise([1, 0.88, 1, 0.7, 0])).toBe(0.12);
    expect(largestRise([1, 0.5, 0.51, 0])).toBe(0);
  });

  it("follows the closing panel and its copy, not a menu that opens elsewhere", () => {
    const frames: ProbeFrame[] = [
      { t: 0, items: [item(1, 1, { expanded: true })] },
      { t: 10, items: [item(1, 0.9), item(2, 0.2, { expanded: true })] },
      { t: 20, items: [item(3, 0.8, { ghost: true }), item(2, 0.6, { expanded: true })] },
      { t: 30, items: [item(3, 0.5, { ghost: true }), item(2, 1, { expanded: true })] },
    ];
    expect(closeOpacities(frames, 5)).toEqual([1, 0.9, 0.8, 0.5]);
    expect(largestRise(closeOpacities(frames, 5))).toBe(0);
  });
});
