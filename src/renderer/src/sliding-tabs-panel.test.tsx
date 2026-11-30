// Fork (ux sweep): SlidingTabs.Panel (the sidebar's tab panel, a chat diagram's preview and code) keeps Tabs.Content's
// ids and ARIA, but not its tabindex watch, which walked the whole subtree with getComputedStyle at each change
// below it (46 ms per sidebar collapse, 286 ms over a fast scroll up a diagram-heavy chat in the 1x seed).
import { SlidingTabs } from "@openbot/ui";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import { fireEvent, render } from "@solidjs/testing-library";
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

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
}

function mockTabMetrics(tab: HTMLElement, left: number, width: number, onRead?: () => void): void {
  Object.defineProperty(tab, "offsetLeft", {
    configurable: true,
    get() {
      onRead?.();
      return left;
    },
  });
  Object.defineProperty(tab, "offsetWidth", {
    configurable: true,
    get() {
      onRead?.();
      return width;
    },
  });
}

describe("SlidingTabs.List batched indicator", () => {
  it("batches reads across multiple tab lists before writing pill styles and clears data-initializing without offsetWidth", async () => {
    const events: string[] = [];
    const view = render(() => (
      <>
        <SlidingTabs.Root value="preview">
          <SlidingTabs.List aria-label="Card 1">
            <SlidingTabs.Trigger value="preview">Preview 1</SlidingTabs.Trigger>
            <SlidingTabs.Trigger value="code">Code 1</SlidingTabs.Trigger>
          </SlidingTabs.List>
        </SlidingTabs.Root>
        <SlidingTabs.Root value="preview">
          <SlidingTabs.List aria-label="Card 2">
            <SlidingTabs.Trigger value="preview">Preview 2</SlidingTabs.Trigger>
            <SlidingTabs.Trigger value="code">Code 2</SlidingTabs.Trigger>
          </SlidingTabs.List>
        </SlidingTabs.Root>
      </>
    ));
    flush();

    const pills = [...view.container.querySelectorAll<HTMLElement>(".ui-sliding-tabs-pill")];
    expect(pills).toHaveLength(2);
    const pillOffsetWidthReads = vi.fn(() => 0);
    for (const pill of pills) {
      expect(pill.hasAttribute("data-initializing")).toBe(true);
      Object.defineProperty(pill, "offsetWidth", { configurable: true, get: pillOffsetWidthReads });
    }

    const tab1 = view.getByRole("tab", { name: "Preview 1" });
    const tab2 = view.getByRole("tab", { name: "Preview 2" });
    mockTabMetrics(tab1, 4, 62, () => events.push("read:1"));
    mockTabMetrics(tab2, 6, 74, () => events.push("read:2"));

    // Nothing written synchronously on mount before the animation frame.
    expect(pills[0]?.style.width).toBe("");
    expect(pills[1]?.style.width).toBe("");

    await nextFrame();
    expect(pills[0]?.style.transform).toBe("translateX(4px)");
    expect(pills[0]?.style.width).toBe("62px");
    expect(pills[1]?.style.transform).toBe("translateX(6px)");
    expect(pills[1]?.style.width).toBe("74px");
    // All reads happened in Phase 1 before any pill styles were written.
    expect(events).toContain("read:1");
    expect(events).toContain("read:2");
    // data-initializing stays on during Frame 1 so initial snap does not animate.
    expect(pills[0]?.hasAttribute("data-initializing")).toBe(true);
    expect(pills[1]?.hasAttribute("data-initializing")).toBe(true);

    // Frame 2 removes data-initializing with zero forced reflow on the pills.
    await nextFrame();
    expect(pills[0]?.hasAttribute("data-initializing")).toBe(false);
    expect(pills[1]?.hasAttribute("data-initializing")).toBe(false);
    expect(pillOffsetWidthReads).not.toHaveBeenCalled();
  });

  it("slides the pill and switches panels cleanly in CodePreview Preview <-> Code toggle", async () => {
    const body = ["```html", "<p>Hello</p>", "```"].join("\n");
    const view = render(() => (
      <MarkdownMessageText body={body} agents={[]} onSelectAgent={vi.fn()} onOpenLink={vi.fn()} />
    ));
    flush();

    const previewTab = await view.findByRole("tab", { name: "Preview" });
    const codeTab = view.getByRole("tab", { name: "Code" });
    const pill = view.container.querySelector<HTMLElement>(".ui-sliding-tabs-pill");
    expect(pill).not.toBeNull();
    mockTabMetrics(previewTab, 2, 56);
    mockTabMetrics(codeTab, 60, 44);

    await nextFrame();
    await nextFrame();
    expect(pill?.style.transform).toBe("translateX(2px)");
    expect(pill?.style.width).toBe("56px");
    expect(pill?.hasAttribute("data-initializing")).toBe(false);

    // Switching to Code moves the pill and updates Panel ARIA/inert state without Tabs.Content walks.
    const computed = vi.spyOn(window, "getComputedStyle");
    fireEvent.click(codeTab);
    flush();
    await nextFrame();

    expect(pill?.style.transform).toBe("translateX(60px)");
    expect(pill?.style.width).toBe("44px");
    const panels = view.getAllByRole("tabpanel", { hidden: true });
    expect(panels).toHaveLength(2);
    const previewPanel = panels.find((panel) => panel.getAttribute("aria-labelledby") === previewTab.id);
    const codePanel = panels.find((panel) => panel.getAttribute("aria-labelledby") === codeTab.id);
    expect(previewPanel?.hasAttribute("inert")).toBe(true);
    expect(codePanel?.hasAttribute("inert")).toBe(false);
    expect(codePanel?.hasAttribute("data-selected")).toBe(true);

    // Mutating inside the panel does not trigger Kobalte Tabs.Content's getComputedStyle tabbable walk.
    computed.mockClear();
    const probe = document.createElement("button");
    probe.textContent = "probe";
    codePanel?.append(probe);
    await mutationsDelivered();
    expect(computed).not.toHaveBeenCalled();
  });
});
