// Fork (ux sweep): SlidingTabs.Panel (the sidebar's tab panel, a chat diagram's preview and code) keeps Tabs.Content's
// ids and ARIA, but not its tabindex watch, which walked the whole subtree with getComputedStyle at each change
// below it (46 ms per sidebar collapse, 286 ms over a fast scroll up a diagram-heavy chat in the 1x seed).
import { SlidingTabs } from "@openbot/ui";
import { render } from "@solidjs/testing-library";
import { createSignal, For, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function rowsTabs(Panel: typeof SlidingTabs.Panel | typeof SlidingTabs.Content) {
  const [rows, setRows] = createSignal(["Atlas", "Harbor"]);
  const view = render(() => (
    <SlidingTabs.Root value="all">
      <SlidingTabs.List aria-label="Tabs">
        <SlidingTabs.Trigger value="all">All</SlidingTabs.Trigger>
      </SlidingTabs.List>
      <Panel value="all">
        <For each={rows()}>{(row) => <button type="button">{row}</button>}</For>
      </Panel>
    </SlidingTabs.Root>
  ));
  return { ...view, setRows };
}

async function mutationsDelivered(): Promise<void> {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("SlidingTabs.Panel", () => {
  it("is the selected tab's panel: role, ids and labels match the trigger, no tabindex of its own", () => {
    const { getByRole } = rowsTabs(SlidingTabs.Panel);
    flush();
    const panel = getByRole("tabpanel", { name: "All" });
    const trigger = getByRole("tab", { name: "All" });
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.id).toBeTruthy();
    expect(panel?.getAttribute("aria-labelledby")).toBe(trigger.id);
    expect(trigger.getAttribute("aria-controls")).toBe(panel?.id);
    expect(panel?.hasAttribute("data-selected")).toBe(true);
    expect(panel?.hasAttribute("tabindex")).toBe(false);
  });

  it("keeps an unselected panel mounted but inert and hidden, and passes its own tabindex", () => {
    const view = render(() => (
      <SlidingTabs.Root value="preview">
        <SlidingTabs.List aria-label="Views">
          <SlidingTabs.Trigger value="preview">Preview</SlidingTabs.Trigger>
          <SlidingTabs.Trigger value="code">Code</SlidingTabs.Trigger>
        </SlidingTabs.List>
        <SlidingTabs.Panel value="preview" tabindex={0}>
          picture
        </SlidingTabs.Panel>
        <SlidingTabs.Panel value="code" tabindex={0}>
          code
        </SlidingTabs.Panel>
      </SlidingTabs.Root>
    ));
    flush();
    const preview = view.getByRole("tabpanel", { name: "Preview" });
    // An inert, aria-hidden panel is out of the accessibility tree (and has no name there): `hidden: true` finds it.
    const panels = view.getAllByRole("tabpanel", { hidden: true });
    expect(panels).toHaveLength(2);
    const code = panels.find((panel) => panel !== preview);
    expect(preview?.getAttribute("tabindex")).toBe("0");
    expect(preview?.hasAttribute("inert")).toBe(false);
    expect(code?.hasAttribute("inert")).toBe(true);
    expect(code?.getAttribute("aria-hidden")).toBe("true");
    expect(code?.hasAttribute("data-selected")).toBe(false);
  });

  it("does not restyle-walk its rows when they change (Tabs.Content does)", async () => {
    for (const [Panel, walks] of [
      [SlidingTabs.Content, true],
      [SlidingTabs.Panel, false],
    ] as const) {
      const { setRows, unmount } = rowsTabs(Panel);
      flush();
      await mutationsDelivered();
      const computed = vi.spyOn(window, "getComputedStyle");
      setRows(["Atlas", "Harbor", "Nova"]);
      flush();
      await mutationsDelivered();
      expect(computed.mock.calls.length > 0).toBe(walks);
      computed.mockRestore();
      unmount();
    }
  });
});
