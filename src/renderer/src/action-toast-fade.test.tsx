// Fork (WP-MOTION, REPORT §3b #11): an action's outcome toast fades in place (45 → 100 % in 133 ms, no slide). The
// 60 fps check of the toast itself is the UndoToast story in scripts/fork/planner-motion/measure.ts.
import { describe, expect, it } from "vitest";
import { withFadeIn } from "./action-toast";

describe("action toasts", () => {
  it("carry the fade class, merged with their own class and options", () => {
    expect(withFadeIn()).toEqual({ class: "ui-toast-fade" });
    expect(withFadeIn({ id: "x" })).toEqual({ id: "x", class: "ui-toast-fade" });
    expect(withFadeIn({ class: "mine", description: "why" })).toEqual({
      class: "ui-toast-fade mine",
      description: "why",
    });
  });
});
