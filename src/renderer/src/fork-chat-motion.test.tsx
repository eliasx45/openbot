// Fork (perf F9, in-chat motion): expanders in the chat keep their content while the exit plays, then
// unmount; opening again mid-exit reuses the same content; fast toggles leave nothing behind; under reduced
// motion everything is instant.
import type { ChatActionMarkerModel } from "@openbot/ui/data";
import { AgentStepsDisclosure } from "@openbot/ui/features/conversation/AgentSteps";
import { ChatActionMarker } from "@openbot/ui/features/conversation/ChatActionMarker";
import { LiveWorkDock } from "@openbot/ui/features/conversation/LiveWork";
import { playRowExit } from "@openbot/ui/features/conversation/row-exit";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Exits that Presence waits for, one per closing element, until `finishExits` ends them. */
let pendingExits: Array<() => void> = [];

function stubExitAnimations(): void {
  vi.spyOn(HTMLElement.prototype, "getAnimations").mockImplementation(function (this: HTMLElement) {
    if (this.getAttribute("data-presence") !== "closed") return [];
    let finish = () => {};
    const finished = new Promise<Animation>((done) => {
      finish = () => done(animation);
    });
    const double = { currentTime: 0, finished, effect: { getComputedTiming: () => ({ endTime: 150 }) } };
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double with the Animation members Presence reads.
    const animation = double as unknown as Animation;
    pendingExits.push(finish);
    return [animation];
  });
}

function stubReducedMotion(reduced: boolean): void {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: reduced && query.includes("reduce"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })),
  );
  window.matchMedia = globalThis.matchMedia;
}

function press(element: HTMLElement): void {
  fireEvent.click(element);
  flush();
}

/** Presence reads the exit in the next frame; then its promise settles. */
const frame = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));

async function finishExits(): Promise<void> {
  await frame();
  const exits = pendingExits;
  pendingExits = [];
  for (const finish of exits) finish();
  await frame();
  flush();
}

const steps = [
  { id: "step-1", kind: "progress" as const, text: "Read the config" },
  { id: "step-2", kind: "thinking" as const, text: "The build needs a cache" },
];

/** The steps list; its panel is the element that plays the exit. */
function stepsPanel(): HTMLElement | null {
  return screen.queryByRole("region", { name: "Agent steps" });
}

const stepsPanels = () => screen.queryAllByRole("region", { name: "Agent steps" });

beforeEach(() => {
  pendingExits = [];
  stubExitAnimations();
  stubReducedMotion(false);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("tool and step rows", () => {
  it("keep the steps while the panel closes, then unmount them", async () => {
    render(() => <AgentStepsDisclosure steps={steps} defaultOpen={false} />);
    const header = screen.getByRole("button", { expanded: false });
    press(header);
    const panel = stepsPanel();
    expect(panel?.textContent).toContain("Read the config");

    press(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(stepsPanel()).toBe(panel);
    expect(panel?.closest("[inert]")).not.toBeNull();
    await frame();
    expect(stepsPanel()).toBe(panel);

    await finishExits();
    expect(stepsPanel()).toBeNull();
  });

  it("open again in place when the header is pressed mid-exit", async () => {
    render(() => <AgentStepsDisclosure steps={steps} defaultOpen />);
    const header = screen.getByRole("button", { expanded: true });
    const panel = stepsPanel();
    press(header);
    await frame();
    press(header);
    expect(stepsPanel()).toBe(panel);
    expect(panel?.closest("[inert]")).toBeNull();
    await finishExits();
    expect(stepsPanel()).toBe(panel);
    expect(screen.getByText("Read the config")).toBeTruthy();
  });

  it("leave one panel after ten fast presses, and none once closed", async () => {
    render(() => <AgentStepsDisclosure steps={steps} defaultOpen={false} />);
    const header = screen.getByRole("button", { expanded: false });
    for (let count = 0; count < 10; count += 1) press(header);
    expect(stepsPanels().length).toBeLessThanOrEqual(1);
    await finishExits();
    expect(stepsPanels()).toHaveLength(0);

    press(header);
    for (let count = 0; count < 10; count += 1) press(header);
    expect(stepsPanels()).toHaveLength(1);
    await finishExits();
    expect(stepsPanels()).toHaveLength(1);
    press(header);
    await finishExits();
    expect(stepsPanels()).toHaveLength(0);
  });

  it("close at once under reduced motion", () => {
    stubReducedMotion(true);
    render(() => <AgentStepsDisclosure steps={steps} defaultOpen />);
    press(screen.getByRole("button", { expanded: true }));
    expect(stepsPanel()).toBeNull();
  });
});

const routineRun: ChatActionMarkerModel = {
  kind: "routine-run",
  sourceAgentId: "research",
  routineId: "routine-watch",
  runId: "watch-1",
  routineName: "Watchdog",
  status: "succeeded",
  timestamp: "2026-09-01T08:00:00.000Z",
  previousTransitions: [{ status: "running", timestamp: "2026-09-01T07:59:00.000Z" }],
};

function historyPanel(): HTMLElement | null {
  return screen.queryByRole("list", { name: "Earlier routine states" });
}

describe("chat action history", () => {
  function marker() {
    render(() => <ChatActionMarker marker={routineRun} agents={[]} onSelectAgent={vi.fn()} />);
    return screen.getByRole("button", { expanded: false });
  }

  it("keeps the earlier states while they close, then unmounts them", async () => {
    const toggle = marker();
    press(toggle);
    const panel = historyPanel();
    expect(panel).not.toBeNull();
    press(toggle);
    expect(historyPanel()).toBe(panel);
    expect(panel?.closest("[inert]")).not.toBeNull();
    await finishExits();
    expect(historyPanel()).toBeNull();
  });

  it("opens again in place mid-exit, and ten fast presses leave nothing open", async () => {
    const toggle = marker();
    press(toggle);
    const panel = historyPanel();
    press(toggle);
    press(toggle);
    expect(historyPanel()).toBe(panel);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    for (let count = 0; count < 10; count += 1) press(toggle);
    press(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await finishExits();
    expect(screen.queryAllByRole("list", { name: "Earlier routine states" })).toHaveLength(0);
  });

  it("closes at once under reduced motion", () => {
    stubReducedMotion(true);
    const toggle = marker();
    press(toggle);
    press(toggle);
    expect(historyPanel()).toBeNull();
  });
});

describe("the live work tree", () => {
  const items = [{ kind: "waiting" as const, key: "prompt", agentId: undefined, label: "Which branch?" }];

  it("plays its exit before it unmounts, and opens again in place", async () => {
    render(() => <LiveWorkDock items={items} agentName={() => "Chief"} onOpenSubagent={vi.fn()} onReveal={vi.fn()} />);
    const summary = screen.getByRole("button", { expanded: false });
    press(summary);
    const tree = screen.queryByRole("list");
    expect(tree).not.toBeNull();
    press(summary);
    expect(screen.queryByRole("list")).toBe(tree);
    press(summary);
    expect(screen.queryByRole("list")).toBe(tree);
    press(summary);
    await finishExits();
    expect(screen.queryByRole("list")).toBeNull();
  });
});

describe("a row that leaves the chat", () => {
  function chat() {
    const scroller = document.createElement("div");
    scroller.className = "conversation-scroll";
    const list = document.createElement("div");
    const rows = ["first", "leaving", "last"].map((name, index) => {
      const row = document.createElement("div");
      row.className = "virtual-chat-row";
      row.id = `row-${name}`;
      row.textContent = name;
      row.getBoundingClientRect = () => new DOMRect(0, index * 50, 400, 50);
      list.append(row);
      return row;
    });
    scroller.append(list);
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    document.body.append(scroller);
    return { scroller, list, rows };
  }

  function stubAnimate() {
    const animations: { element: Element; keyframes: Keyframe[]; finish: () => void }[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
    HTMLElement.prototype.animate = function (this: HTMLElement, keyframes: Keyframe[] | PropertyIndexedKeyframes) {
      let finish = () => {};
      const finished = new Promise<Animation>((done) => {
        finish = () => done(animation);
      });
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double with the Animation members row-exit reads.
      const animation = { finished } as unknown as Animation;
      animations.push({ element: this, keyframes: Array.isArray(keyframes) ? keyframes : [], finish });
      return animation;
    };
    return animations;
  }

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
    document.body.replaceChildren();
  });

  it("fades a copy out over the chat and slides the rows that it moved", async () => {
    const animations = stubAnimate();
    const { scroller, list, rows } = chat();
    const [first, leaving, last] = rows;
    if (!first || !leaving || !last) throw new Error("rows");
    expect(playRowExit(leaving, scroller, list)).toBe(true);
    const layer = scroller.lastElementChild;
    expect(layer).not.toBe(list);
    expect(layer?.textContent).toBe("leaving");
    expect(layer?.querySelector("[id]")).toBeNull();
    expect(layer?.getAttribute("aria-hidden")).toBe("true");

    leaving.remove();
    last.getBoundingClientRect = () => new DOMRect(0, 50, 400, 50);
    await new Promise((done) => setTimeout(done, 0));
    const slide = animations.find((animation) => animation.element === last);
    expect(slide?.keyframes[0]?.transform).toBe("translateY(50px)");
    expect(animations.some((animation) => animation.element === first)).toBe(false);

    for (const animation of animations) animation.finish();
    await new Promise((done) => setTimeout(done, 0));
    expect(scroller.lastElementChild).toBe(list);
  });

  it("drops the copy when another row takes the place (a sent message stored by the host)", async () => {
    const animations = stubAnimate();
    const { scroller, list, rows } = chat();
    const [, leaving] = rows;
    if (!leaving) throw new Error("rows");
    expect(playRowExit(leaving, scroller, list)).toBe(true);
    const stored = document.createElement("div");
    stored.getBoundingClientRect = () => new DOMRect(0, 50, 400, 50);
    leaving.replaceWith(stored);
    await new Promise((done) => setTimeout(done, 0));
    expect(scroller.lastElementChild).toBe(list);
    expect(animations).toHaveLength(0);
  });

  it("does nothing for a row out of view or under reduced motion", () => {
    stubAnimate();
    const { scroller, list, rows } = chat();
    const [first, leaving] = rows;
    if (!first || !leaving) throw new Error("rows");
    first.getBoundingClientRect = () => new DOMRect(0, -200, 400, 50);
    expect(playRowExit(first, scroller, list)).toBe(false);
    stubReducedMotion(true);
    expect(playRowExit(leaving, scroller, list)).toBe(false);
    expect(scroller.lastElementChild).toBe(list);
  });
});
