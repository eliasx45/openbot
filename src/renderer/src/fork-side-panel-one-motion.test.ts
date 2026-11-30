// @vitest-environment node
// Fork (docs/fork/FEATURES.md, "The side panel and the chat move as one"): Elias, 30 Nov 2026, on a
// recording of the side panel toggle: "everything needs to be coherent/animate together". The chat kept
// its wide layout clipped mid-word while the panel slid, then re-wrapped in one jump; the header buttons,
// the composer's right edge and the live-work card above the composer disappeared and came back on
// their own. The chat's width now moves with the panel on one clock: these checks keep the contract.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  resolve(__dirname, "../../../packages/ui/src/features/conversation/styles/side-panel.css"),
  "utf8",
);

/** The declarations of every rule whose selector is exactly `selector`, joined. */
function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const pattern = new RegExp(`(^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g");
  return [...css.matchAll(pattern)].map((match) => match[2]).join("\n");
}

/** The `animation` shorthand's timing (duration, curve) in `selector`'s rule. */
function timing(selector: string): string {
  const animation = /animation:\s*[\w-]+\s+([^;]+?)\s+both;/.exec(declarations(selector));
  if (!animation?.[1]) throw new Error(`no animation on ${selector}`);
  return animation[1];
}

/** A keyframes block's text. */
function keyframes(name: string): string {
  const start = css.indexOf(`@keyframes ${name} {`);
  if (start < 0) throw new Error(`no @keyframes ${name}`);
  let depth = 0;
  for (let index = css.indexOf("{", start); index < css.length; index += 1) {
    if (css[index] === "{") depth += 1;
    if (css[index] === "}" && --depth === 0) return css.slice(start, index + 1);
  }
  throw new Error(`unterminated @keyframes ${name}`);
}

const PANEL = ":is(.browser-panel, .settings-panel, .side-splits, .side-panel-header)";

describe("the side panel and the chat move as one", () => {
  for (const [state, panelKeyframes, chatKeyframes, headerKeyframes] of [
    ["opening", "side-dock-in", "side-dock-in-chat", "side-dock-in-header"],
    ["closing", "side-dock-out", "side-dock-out-chat", "side-dock-out-header"],
  ] as const) {
    it(`${state}: the panel, the chat's width and the header share one duration and curve`, () => {
      const panel = `.conversation-panel[data-side-dock="${state}"] > ${PANEL}`;
      const chat = `.conversation-panel[data-side-dock="${state}"]:not(.side-panel-maximized)`;
      const header = `.conversation-panel[data-side-toggle][data-side-dock="${state}"]:not(.side-panel-maximized) > .conversation-header`;
      expect(declarations(panel)).toContain(`animation: ${panelKeyframes} `);
      expect(declarations(chat)).toContain(`animation: ${chatKeyframes} `);
      expect(declarations(header)).toContain(`animation: ${headerKeyframes} `);
      expect(timing(chat)).toBe(timing(panel));
      expect(timing(header)).toBe(timing(panel));
    });
  }

  it("moves the panel with a layout property, so a slow frame delays the panel and the chat alike", () => {
    // A `transform` slide runs on the compositor and gets ahead of the chat's width (main thread).
    for (const name of ["side-dock-in", "side-dock-out"]) {
      expect(keyframes(name)).toContain("inset-inline-end");
      expect(keyframes(name)).not.toContain("transform");
    }
  });

  it("puts the panel's edge where the chat's edge is in every frame", () => {
    // The panel's end offset runs from -cover to 0 while the chat's end padding runs from 0 to cover.
    expect(keyframes("side-dock-in")).toMatch(/from\s*\{\s*inset-inline-end:\s*calc\(-1 \* var\(--side-dock-cover\)\)/);
    expect(keyframes("side-dock-in-chat")).toMatch(/from\s*\{\s*padding-inline-end:\s*0;/);
    expect(keyframes("side-dock-in-chat")).toMatch(/to\s*\{\s*padding-inline-end:\s*var\(--side-dock-cover\);/);
    expect(keyframes("side-dock-out-chat")).toMatch(/to\s*\{\s*padding-inline-end:\s*0;/);
  });

  it("never clips the chat (or the card above the composer) while a docked panel slides", () => {
    // Only a maximized panel, which covers the chat, clips it; the clip names both of its ends,
    // since `none` to `inset()` does not interpolate and jumped half-way.
    const clipped = [...css.matchAll(/([^{}]+)\{[^}]*animation:\s*side-dock-(?:in-cover|out-uncover)/g)].map((match) =>
      (match[1] ?? "").trim(),
    );
    expect(clipped.length).toBeGreaterThan(0);
    for (const selector of clipped) expect(selector).toContain(".side-panel-maximized");
    for (const name of ["side-dock-in-cover", "side-dock-out-uncover"]) {
      expect(keyframes(name)).toMatch(/from\s*\{\s*clip-path:\s*inset\(/);
      expect(keyframes(name)).toMatch(/to\s*\{\s*clip-path:\s*inset\(/);
    }
  });
});
