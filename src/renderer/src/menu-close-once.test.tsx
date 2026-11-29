// Fork (docs/fork/FEATURES.md, "Menus close once"): a menu, popover or tooltip that closes plays one exit. The
// closed panel starts it at once; when Kobalte unmounts the panel a task later, its inert copy goes on from the same
// point. Before, the closed panel faded and its copy then played the exit again from full strength: the menu faded,
// came back, and faded again.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ContextMenu, DropdownMenu } from "@openbot/ui";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalAnimate = HTMLElement.prototype.animate;
const originalGetAnimations = HTMLElement.prototype.getAnimations;
const originalComputed = window.getComputedStyle;
const EXIT_MS = 120;

/** jsdom has no CSS animations: this stands in for the ones the stylesheet starts. */
class FakeCssAnimation {
  pending = false;
  playState: AnimationPlayState = "running";
  currentTime = 0;
  startTime: number | null = null;
  effect = { getComputedTiming: () => ({ endTime: EXIT_MS, progress: null }) };
  finished = Promise.resolve();
  constructor(readonly animationName: string) {}
  cancel(): void {}
}

/** Exit copies (inert positioners) added to the page, in order. */
let ghosts: HTMLElement[] = [];
let watcher: MutationObserver | undefined;
const exits = new WeakMap<Element, FakeCssAnimation>();
const entering = new WeakMap<Element, FakeCssAnimation>();

function insideCopy(element: Element): boolean {
  const positioner = element.closest("[data-popper-positioner]");
  return positioner instanceof HTMLElement && positioner.inert;
}

/** The CSS animations an element runs, as the stylesheet would start them. */
function animationsOf(element: HTMLElement): FakeCssAnimation[] {
  const exiting =
    element.matches('[role="menu"]:not([data-expanded])') && ("menuClosing" in element.dataset || insideCopy(element));
  if (exiting) {
    const exit = exits.get(element) ?? new FakeCssAnimation("ui-menu-out");
    exits.set(element, exit);
    return [exit];
  }
  const enter = entering.get(element);
  return enter ? [enter] : [];
}

function exitOf(element: Element | null | undefined): FakeCssAnimation | undefined {
  return element ? exits.get(element) : undefined;
}

beforeEach(() => {
  ghosts = [];
  vi.stubGlobal("CSSAnimation", FakeCssAnimation);
  HTMLElement.prototype.animate = function animate() {
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double with the Animation members menu-motion reads.
    return new FakeCssAnimation("") as unknown as Animation;
  };
  HTMLElement.prototype.getAnimations = function getAnimations(this: HTMLElement) {
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: test doubles with the CSSAnimation members menu-motion reads.
    return animationsOf(this) as unknown as Animation[];
  };
  watcher = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (node instanceof HTMLElement && node.matches("[data-popper-positioner]") && node.inert) ghosts.push(node);
  });
  watcher.observe(document.body, { childList: true, subtree: true });
});

afterEach(() => {
  watcher?.disconnect();
  HTMLElement.prototype.animate = originalAnimate;
  HTMLElement.prototype.getAnimations = originalGetAnimations;
  window.getComputedStyle = originalComputed;
  vi.unstubAllGlobals();
  for (const ghost of document.querySelectorAll("[data-popper-positioner]")) if (insideCopy(ghost)) ghost.remove();
});

const settle = () => new Promise<void>((done) => setTimeout(done, 0));

/** Runs the microtasks a close queues (menu-motion's observer, the copy it inserts), and no timer. */
async function microtasks(): Promise<void> {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
}

function renderMessageMenu(onSelect: { reply: () => void; copy: () => void }) {
  render(() => (
    <ContextMenu.Root modal={false}>
      <ContextMenu.Trigger as="div">A chat message</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content aria-label="Message actions">
          <ContextMenu.Item onSelect={onSelect.reply}>Reply</ContextMenu.Item>
          <ContextMenu.Item onSelect={onSelect.copy}>Copy message</ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  ));
  return screen.getByText("A chat message");
}

async function openMenu(trigger: HTMLElement): Promise<HTMLElement> {
  fireEvent.contextMenu(trigger, { clientX: 40, clientY: 40 });
  flush();
  const menu = await screen.findByRole("menu", { name: "Message actions" });
  await waitFor(() => expect(menu.hasAttribute("data-expanded")).toBe(true));
  return menu;
}

function liveMenus(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).filter((menu) => !insideCopy(menu));
}

/** A mouse click on a menu item: Kobalte selects on the pointer up. */
function pick(item: HTMLElement): void {
  fireEvent.pointerDown(item, { button: 0, pointerType: "mouse" });
  fireEvent.pointerUp(item, { button: 0, pointerType: "mouse" });
  fireEvent.click(item);
  flush();
}

function closeWithEscape(menu: HTMLElement): void {
  fireEvent.keyDown(menu, { key: "Escape" });
  flush();
}

describe("a closing menu plays one exit", () => {
  it("starts the exit at the close, and its copy goes on from the same point when the panel unmounts", async () => {
    const trigger = renderMessageMenu({ reply: vi.fn(), copy: vi.fn() });
    const menu = await openMenu(trigger);

    closeWithEscape(menu);
    await microtasks();
    // The close itself, before Kobalte unmounts the panel a task later: the exit has started on the panel.
    expect(menu.isConnected).toBe(true);
    expect(menu.dataset.menuClosing).toBe("");
    const exit = animationsOf(menu)[0];
    expect(exit?.animationName).toBe("ui-menu-out");
    // The exit has started, at 1234 ms on the document timeline.
    if (exit) exit.startTime = 1234;
    menu.dispatchEvent(new Event("animationstart"));
    expect(ghosts).toHaveLength(0);

    await waitFor(() => expect(menu.isConnected).toBe(false));
    await settle();
    // One copy, and it does not start the exit over: it goes on from where the panel was.
    expect(ghosts).toHaveLength(1);
    const ghostMenu = ghosts[0]?.querySelector('[role="menu"]');
    expect(ghostMenu?.hasAttribute("data-expanded")).toBe(false);
    expect(ghostMenu?.hasAttribute("data-menu-closing")).toBe(false);
    expect(exitOf(ghostMenu)?.startTime).toBe(1234);
    expect(ghosts[0]?.getAttribute("aria-hidden")).toBe("true");
    // Nothing opens again.
    expect(liveMenus()).toHaveLength(0);
  });

  it("counts the exit from the close when the panel unmounts before its start event (a busy main thread)", async () => {
    Object.defineProperty(document, "timeline", { value: { currentTime: 500 }, configurable: true });
    try {
      const trigger = renderMessageMenu({ reply: vi.fn(), copy: vi.fn() });
      const menu = await openMenu(trigger);
      closeWithEscape(menu);
      await microtasks();
      await waitFor(() => expect(menu.isConnected).toBe(false));
      await settle();
      // The copy may run a little ahead of the panel, never behind it: it never starts the exit over.
      expect(exitOf(ghosts[0]?.querySelector('[role="menu"]'))?.startTime).toBe(500);
    } finally {
      Reflect.deleteProperty(document, "timeline");
    }
  });

  it("makes no copy when the panel finished its exit before it unmounted", async () => {
    const trigger = renderMessageMenu({ reply: vi.fn(), copy: vi.fn() });
    const menu = await openMenu(trigger);
    closeWithEscape(menu);
    await microtasks();
    menu.dispatchEvent(new Event("animationstart"));
    menu.dispatchEvent(new Event("animationend"));
    await waitFor(() => expect(menu.isConnected).toBe(false));
    await settle();
    expect(ghosts).toHaveLength(0);
  });

  it("starts the exit of a menu closed during its enter from what it shows, not from full strength", async () => {
    const trigger = renderMessageMenu({ reply: vi.fn(), copy: vi.fn() });
    const menu = await openMenu(trigger);
    entering.set(menu, new FakeCssAnimation("ui-menu-in"));
    window.getComputedStyle = (element: Element, pseudo?: string | null) => {
      const style = originalComputed(element, pseudo);
      if (element !== menu) return style;
      const shown: Record<string, string> = { opacity: "0.4", transform: "matrix(0.97, 0, 0, 0.97, 0, 0)" };
      const panelStyle: CSSStyleDeclaration = Object.create(style);
      panelStyle.getPropertyValue = (property: string) => shown[property] ?? style.getPropertyValue(property);
      return panelStyle;
    };

    closeWithEscape(menu);
    await microtasks();
    expect(menu.style.opacity).toBe("0.4");
    expect(menu.style.transform).toBe("matrix(0.97, 0, 0, 0.97, 0, 0)");
    await waitFor(() => expect(menu.isConnected).toBe(false));
    await settle();
    const ghostMenu = ghosts[0]?.querySelector<HTMLElement>('[role="menu"]');
    expect(ghostMenu?.style.opacity).toBe("0.4");
  });

  it("stops the exit when the panel opens again before it unmounts", async () => {
    const trigger = renderMessageMenu({ reply: vi.fn(), copy: vi.fn() });
    const menu = await openMenu(trigger);
    menu.removeAttribute("data-expanded");
    await microtasks();
    expect(menu.dataset.menuClosing).toBe("");
    menu.setAttribute("data-expanded", "");
    await microtasks();
    expect(menu.hasAttribute("data-menu-closing")).toBe(false);
    expect(ghosts).toHaveLength(0);
  });

  it("never answers fast repeat clicks with an item of a menu that is closing", async () => {
    const reply = vi.fn();
    const copy = vi.fn();
    const trigger = renderMessageMenu({ reply, copy });
    for (let round = 0; round < 5; round += 1) {
      const first = await openMenu(trigger);
      pick(screen.getByRole("menuitem", { name: "Reply" }));
      await waitFor(() => expect(first.dataset.menuClosing).toBe(""), { interval: 1 });
      // Open again at once: the closing menu or its copy may still be on the page, but only the open menu answers.
      const next = await openMenu(trigger);
      expect(next.hasAttribute("data-menu-closing")).toBe(false);
      expect(screen.getAllByRole("menuitem", { name: "Copy message" })).toHaveLength(1);
      pick(screen.getByRole("menuitem", { name: "Copy message" }));
      await waitFor(() => expect(liveMenus()).toHaveLength(0));
    }
    expect(reply).toHaveBeenCalledTimes(5);
    expect(copy).toHaveBeenCalledTimes(5);
    await settle();
    // Never two exits for one close, and every copy is inert.
    expect(ghosts.length).toBeLessThanOrEqual(10);
    for (const ghost of ghosts) {
      expect(ghost.inert).toBe(true);
      expect(ghost.style.pointerEvents).toBe("none");
    }
  });

  it("plays one exit for a dropdown menu closed by a click outside", async () => {
    render(() => (
      <>
        <button type="button">Outside</button>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>More</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content aria-label="More actions">
              <DropdownMenu.Item>Pin</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </>
    ));
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
    flush();
    const menu = await screen.findByRole("menu");
    await settle();
    const outside = screen.getByRole("button", { name: "Outside", hidden: true });
    fireEvent.pointerDown(outside, { button: 0, pointerType: "mouse" });
    fireEvent.pointerUp(outside, { button: 0, pointerType: "mouse" });
    fireEvent.click(outside);
    flush();
    await waitFor(() => expect(menu.isConnected).toBe(false));
    await settle();
    expect(ghosts).toHaveLength(1);
    expect(liveMenus()).toHaveLength(0);
  });

  it("starts no exit and makes no copy when the system asks for reduced motion", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const trigger = renderMessageMenu({ reply: vi.fn(), copy: vi.fn() });
    const menu = await openMenu(trigger);
    closeWithEscape(menu);
    await microtasks();
    expect(menu.hasAttribute("data-menu-closing")).toBe(false);
    await waitFor(() => expect(menu.isConnected).toBe(false));
    expect(ghosts).toHaveLength(0);
  });
});

/** Every stylesheet in a folder. */
function stylesheets(directory: string, found: string[] = []): string[] {
  for (const name of readdirSync(directory)) {
    if (name === "node_modules") continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) stylesheets(path, found);
    else if (name.endsWith(".css")) found.push(path);
  }
  return found;
}

describe("overlay exit styles", () => {
  it("play a popper panel's exit only on a panel menu-motion closes, or on its inert copy", () => {
    const root = join(__dirname, "..", "..", "..");
    const offenders: string[] = [];
    for (const file of [...stylesheets(join(root, "packages", "ui", "src")), ...stylesheets(__dirname)]) {
      const css = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/\s+/gu, " ");
      for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
        const [, selectors = "", body = ""] = match;
        if (!/animation(-name)?\s*:\s*[a-z-]*-out\b/u.test(body)) continue;
        for (const selector of selectors.split(/,(?![^(]*\))/u)) {
          if (!/:not\( ?\[data-expanded\]/u.test(selector)) continue;
          // Every closed panel styled with an exit played it twice: once itself, once again on its copy.
          if (!selector.includes("[data-popper-positioner][inert]") || !selector.includes("[data-menu-closing]"))
            offenders.push(`${relative(root, file)}: ${selector.trim()}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
