// @vitest-environment node
// Fork (docs/fork/FEATURES.md #170): in the glass window (a backdrop or the transparent window) the
// sidebar's folder headers are clear and do not stick (entry 17). The glass "sticky rows" tint in
// `window-glass.css` listed the folder header in an `:is()` whose long composer selector outranked
// that rule, so every folder name sat on a dark band. No glass rule may paint the folder header.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const styles = resolve(__dirname, "styles");

/** Every innermost rule of every renderer stylesheet, comments removed, as `selector { declarations }`. */
const rules = readdirSync(styles)
  .filter((file) => file.endsWith(".css"))
  .flatMap((file) =>
    [
      ...readFileSync(resolve(styles, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .matchAll(/([^{}]+)\{([^{}]*)\}/g),
    ].map((match) => ({ file, selector: (match[1] ?? "").replace(/\s+/g, " ").trim(), body: match[2] ?? "" })),
  );

const glassFolderHeaderRules = rules.filter(
  (rule) =>
    rule.selector.includes("data-openbot-window-glass") &&
    /\.sidebar-folder\s*>\s*header(?![\w-]|\s*[.:[])/.test(rule.selector),
);

describe("the sidebar folder header in the glass window", () => {
  it("is clear and does not stick", () => {
    const own = glassFolderHeaderRules.find((rule) => rule.file === "fork-sidebar.css");
    expect(own?.body).toMatch(/background:\s*transparent;/);
    expect(own?.body).toMatch(/position:\s*static;/);
  });

  it("gets no fill from any other glass rule", () => {
    for (const rule of glassFolderHeaderRules) {
      if (rule.file === "fork-sidebar.css") continue;
      expect(rule.body, `${rule.file}: ${rule.selector}`).not.toMatch(/background(-color)?:/);
    }
  });
});
