import { ScrollEdges } from "@openbot/ui/components/ScrollEdges";
import { render, waitFor } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { TestResizeObserver } from "./setupTests";

// Fork (perf F3): a long chat has hundreds of scroll-edges blocks (code, tables, formulas). They are
// measured in one batch per frame that reads every block before it writes any, so one block's write does
// not force a layout for the next block's read.

function sized(
  view: HTMLElement,
  width: { scroll: number; client: number },
  log: string[],
  name: string,
  shown: () => number,
) {
  Object.defineProperty(view, "scrollWidth", { configurable: true, get: () => width.scroll });
  Object.defineProperty(view, "clientWidth", { configurable: true, get: () => width.client });
  Object.defineProperty(view, "scrollLeft", {
    configurable: true,
    get: () => {
      log.push(`read ${name}, ${shown()} shown`);
      return 0;
    },
  });
}

describe("scroll edges in a long chat", () => {
  it("reads every block of a frame before it shows any arrow", async () => {
    const { container } = render(() => (
      <>
        <ScrollEdges axis="x" label="first">
          <pre>one</pre>
        </ScrollEdges>
        <ScrollEdges axis="x" label="second">
          <pre>two</pre>
        </ScrollEdges>
      </>
    ));
    const views = [...container.querySelectorAll<HTMLElement>(".scroll-edges-view")];
    const ends = [...container.querySelectorAll<HTMLElement>('.scroll-edges-edge[data-edge="end"]')];
    expect(views).toHaveLength(2);
    expect(ends.every((edge) => !edge.hasAttribute("data-visible"))).toBe(true);
    const log: string[] = [];
    const shownEnds = () => ends.filter((edge) => edge.hasAttribute("data-visible")).length;
    const widths = [
      { scroll: 100, client: 100 },
      { scroll: 100, client: 100 },
    ];
    views.forEach((view, index) => {
      const width = widths[index];
      if (width) sized(view, width, log, String(index), shownEnds);
    });
    // Both blocks get wider content: their end arrows should show.
    for (const width of widths) width.scroll = 400;
    for (const view of views) TestResizeObserver.resize(view, "content-box");
    expect(log).toEqual([]);
    await waitFor(() => expect(ends.every((edge) => edge.hasAttribute("data-visible"))).toBe(true));
    // One read per block, both before the first arrow showed.
    expect(log).toEqual(["read 0, 0 shown", "read 1, 0 shown"]);
  });
});
