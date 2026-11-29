import { describe, expect, it } from "vitest";
import {
  backgroundBehind,
  mermaidClipboardHtml,
  selfContainedSvg,
} from "../../../packages/ui/src/features/conversation/mermaid-clipboard";

// Fork: Copy on a drawn Mermaid block keeps the source as the plain text and carries the drawing
// in the HTML (`data-svg`), so FigCraft pastes the diagram as layers and editors still get the code.

const SOURCE = 'flowchart TB\n  A["👤 Start & <go>"] -.->|"maybe"| B["✅ Done"]';
const SVG =
  '<svg id="m-1" xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="4 3 200 100" aria-roledescription="flowchart-v2">' +
  "<style>#m-1{fill:#ccc;font-size:16px;}#m-1 .node rect{fill:#1f2020;stroke:#ccc;}#m-1 .label text{fill:#F9FFFE;}</style>" +
  '<g class="node"><rect x="0" y="0" width="80" height="40"></rect><g class="label"><text x="40" y="20">👤 Start</text></g></g></svg>';

function decoded(html: string): string {
  const url = /data-svg="data:image\/svg\+xml;base64,([^"]+)"/u.exec(html)?.[1];
  if (!url) throw new Error(`no data-svg in ${html}`);
  return new TextDecoder().decode(Uint8Array.from(atob(url), (c) => c.charCodeAt(0)));
}

describe("mermaidClipboardHtml", () => {
  it("shows the source as a code block and carries the drawing", () => {
    const html = mermaidClipboardHtml(SOURCE, SVG);
    const page = new DOMParser().parseFromString(html, "text/html");
    // What a rich text app pastes: the source, as written.
    expect(page.body.textContent).toBe(SOURCE);
    expect(page.querySelector("pre code")).not.toBeNull();
    // What FigCraft reads: the SVG, emoji intact.
    expect(decoded(html)).toBe(SVG);
  });

  it("carries no drawing when there is none, or when it is too large", () => {
    expect(mermaidClipboardHtml(SOURCE, undefined)).not.toContain("data-svg");
    expect(mermaidClipboardHtml(SOURCE, "x".repeat(8_000_001))).not.toContain("data-svg");
  });
});

describe("selfContainedSvg", () => {
  it("drops the style sheet, puts its rules on the elements and adds the background", () => {
    const out = selfContainedSvg(SVG, "rgb(31, 31, 31)");
    expect(out).not.toContain("<style");
    const svg = new DOMParser().parseFromString(out, "image/svg+xml").documentElement;
    const background = svg.querySelector("#Background");
    // Under the drawing: before its first group.
    expect(out.indexOf('id="Background"')).toBeLessThan(out.indexOf("<g"));
    expect([..."x y width height".split(" ")].map((name) => background?.getAttribute(name))).toEqual([
      "4",
      "3",
      "200",
      "100",
    ]);
    expect(background?.getAttribute("style")).toContain("fill:rgb(31, 31, 31)");
    // The node keeps its text and the diagram's id; nothing of this page leaks in.
    expect(svg.getAttribute("id")).toBe("m-1");
    expect(svg.querySelector("text")?.textContent).toBe("👤 Start");
    expect(document.body.children.length).toBe(0);
  });

  it("returns the SVG as it was when it cannot be read", () => {
    expect(selfContainedSvg("not svg", "red")).toBe("not svg");
    expect(selfContainedSvg('<html xmlns="http://www.w3.org/1999/xhtml"></html>', "red")).toContain("<html");
  });

  it("adds no background without a usable view box", () => {
    const out = selfContainedSvg(SVG.replace(' viewBox="4 3 200 100"', ""), "red");
    expect(out).not.toContain('id="Background"');
  });
});

describe("backgroundBehind", () => {
  it("takes the first opaque background up the tree, else the fallback", () => {
    const outer = document.createElement("div");
    outer.style.backgroundColor = "rgb(10, 20, 30)";
    const inner = document.createElement("div");
    inner.style.backgroundColor = "rgba(0, 0, 0, 0)";
    outer.append(inner);
    document.body.append(outer);
    try {
      expect(backgroundBehind(inner, "white")).toBe("rgb(10, 20, 30)");
      outer.style.backgroundColor = "rgba(10, 20, 30, 0.5)";
      expect(backgroundBehind(inner, "white")).toBe("rgb(10, 20, 30)");
    } finally {
      outer.remove();
    }
    expect(backgroundBehind(undefined, "white")).toBe("white");
  });
});
