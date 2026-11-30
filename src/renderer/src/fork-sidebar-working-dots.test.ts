// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Fork (docs/fork/FEATURES.md, "Sidebar updates cost near zero while bots stream"): the working badge's
// three hopping balls were a CSS animation per ball. Chrome restyles a running CSS animation on every
// main-thread frame, and with bots streaming every frame is one: with 8 bots working the balls took a
// fifth of the renderer's main thread. They are one looping animated WebP now, which the compositor plays.

const ROOT = join(__dirname, "..", "..", "..");
const css = readFileSync(join(ROOT, "packages/ui/src/features/sidebar/sidebar-working-badge.css"), "utf8");
const webp = readFileSync(join(ROOT, "packages/ui/src/assets/plush/working-dots.webp"));

function chunks(file: Buffer): { id: string; data: Buffer }[] {
  const out: { id: string; data: Buffer }[] = [];
  for (let at = 12; at + 8 <= file.length; ) {
    const size = file.readUInt32LE(at + 4);
    out.push({ id: file.toString("ascii", at, at + 4), data: file.subarray(at + 8, at + 8 + size) });
    at += 8 + size + (size % 2);
  }
  return out;
}

describe("the sidebar working dots", () => {
  it("run no CSS animation", () => {
    expect(css).not.toMatch(/animation\s*:[^;]*infinite/u);
    expect(css).not.toMatch(/@keyframes/u);
  });

  it("show the looping picture only when motion is allowed and the badge is on screen", () => {
    const motion = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"));
    expect(motion).toContain('url("../../assets/plush/working-dots.webp")');
    expect(motion).toContain(":not(.agent-row-agent-status-still)");
  });

  it("are a looping animated WebP whose frames the compositor does not slow down", () => {
    expect(webp.toString("ascii", 0, 4)).toBe("RIFF");
    expect(webp.toString("ascii", 8, 12)).toBe("WEBP");
    const all = chunks(webp);
    const anim = all.find((chunk) => chunk.id === "ANIM");
    expect(anim?.data.readUInt16LE(4)).toBe(0);
    const frames = all.filter((chunk) => chunk.id === "ANMF");
    expect(frames.length).toBeGreaterThanOrEqual(40);
    const durations = frames.map((frame) => frame.data.readUIntLE(12, 3));
    // Chrome plays frames of 10 ms or less at 100 ms.
    expect(Math.min(...durations)).toBeGreaterThan(10);
    expect(durations.reduce((sum, ms) => sum + ms, 0)).toBe(960);
  });
});
