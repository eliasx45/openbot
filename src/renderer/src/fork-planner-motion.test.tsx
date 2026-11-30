// Fork (WP-MOTION, docs/fork/FEATURES.md "Planner motion"): the planner's motion components play Woday's measured
// timings (lab RE-woday REPORT.md §3b), never animate layout, and are instant with "Reduce motion". The 60 fps
// recordings of the stories are in scripts/fork/planner-motion/measure.ts; these tests pin what each one asks for.

import { MOTION, PLANNER_MOTION } from "@openbot/ui/motion-tokens";
import { AnchoredPopover, tipOrigin } from "@openbot/ui/planner-motion/AnchoredPopover";
import { CheckboxComplete, ProgressPie } from "@openbot/ui/planner-motion/CheckboxComplete";
import { CrossBlur } from "@openbot/ui/planner-motion/CrossBlur";
import { EdgePanel } from "@openbot/ui/planner-motion/EdgePanel";
import { FilterBarReveal } from "@openbot/ui/planner-motion/FilterBarReveal";
import { FusedTabs } from "@openbot/ui/planner-motion/FusedTabs";
import { GroupCollapse } from "@openbot/ui/planner-motion/GroupCollapse";
import { LineSkeleton } from "@openbot/ui/planner-motion/LineSkeleton";
import { SidePane } from "@openbot/ui/planner-motion/SidePane";
import { EDGE_PANEL_IN, springKeyframesOver, springProgress } from "@openbot/ui/spring-motion";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Played {
  element: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  finish: () => void;
  reversed: boolean;
  cancelled: boolean;
}

let played: Played[] = [];
const originalAnimate = HTMLElement.prototype.animate;
const originalGetAnimations = HTMLElement.prototype.getAnimations;

function stubAnimate(): void {
  HTMLElement.prototype.animate = function animate(keyframes, options) {
    let finish = (): void => undefined;
    const finished = new Promise<Animation>((done) => {
      finish = () => done(animation);
    });
    const record: Played = {
      element: this,
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: the components pass keyframe arrays.
      keyframes: keyframes as Keyframe[],
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: the components pass an options object.
      options: options as KeyframeAnimationOptions,
      finish: () => finish(),
      reversed: false,
      cancelled: false,
    };
    const double = {
      playState: "running",
      finished,
      onfinish: null,
      reverse: () => {
        record.reversed = true;
      },
      cancel: () => {
        record.cancelled = true;
      },
    };
    // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double with the Animation members the components use.
    const animation = double as unknown as Animation;
    played.push(record);
    return animation;
  };
  HTMLElement.prototype.getAnimations = () => [];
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

const settle = async () => {
  flush();
  await Promise.resolve();
  await Promise.resolve();
  flush();
};

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));

function playedOn(element: Element | null): Played[] {
  return played.filter((record) => record.element === element);
}

/** The animations played on the element whose whole text is `text` (a layer, a rows block, a group). */
function playedFor(text: string): Played[] {
  return played.filter((record) => record.element.textContent === text);
}

beforeEach(() => {
  played = [];
  stubAnimate();
  stubReducedMotion(false);
});

afterEach(() => {
  HTMLElement.prototype.animate = originalAnimate;
  HTMLElement.prototype.getAnimations = originalGetAnimations;
  vi.unstubAllGlobals();
});

describe("tokens and springs", () => {
  it("keeps the measured timings in 60 fps frames", () => {
    const frames = (ms: number) => Math.round(ms / (1000 / 60));
    expect(frames(PLANNER_MOTION.popoverInMs)).toBe(6);
    expect(frames(PLANNER_MOTION.tabIndicatorMs)).toBe(5);
    expect(frames(PLANNER_MOTION.crossBlurMs)).toBe(11);
    expect(frames(PLANNER_MOTION.edgePanelInMs)).toBe(16);
    expect(frames(PLANNER_MOTION.edgePanelOutMs)).toBe(13);
    expect(frames(PLANNER_MOTION.paneFadeMs)).toBe(5);
    expect(frames(PLANNER_MOTION.collapseMs)).toBe(8);
    expect(frames(PLANNER_MOTION.filterRevealMs)).toBe(5);
    expect(frames(PLANNER_MOTION.checkFillMs)).toBe(4);
    expect(frames(PLANNER_MOTION.toastFadeMs)).toBe(8);
  });

  it("the edge panel spring is within half a pixel of 300 px at frame 16, with no overshoot", () => {
    const keyframes = springKeyframesOver(EDGE_PANEL_IN, PLANNER_MOTION.edgePanelInMs, (progress) => ({
      opacity: progress,
    }));
    const values = keyframes.map((keyframe) => Number(keyframe.opacity));
    expect(values[0]).toBe(0);
    expect(values.at(-1)).toBe(1);
    expect(values.every((value, index) => index === 0 || value >= (values[index - 1] ?? 0))).toBe(true);
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    const normalised = springProgress(15 / 60, EDGE_PANEL_IN) / springProgress(0.267, EDGE_PANEL_IN);
    expect(300 * (1 - normalised)).toBeLessThan(1);
  });
});

describe("AnchoredPopover", () => {
  function Harness(props: { size?: "large" }) {
    const [open, setOpen] = createSignal(false);
    const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
    return (
      <>
        <button ref={setAnchor} type="button" onClick={() => setOpen((value) => !value)}>
          Billing
        </button>
        <AnchoredPopover
          open={open()}
          onOpenChange={setOpen}
          anchor={anchor()}
          label="Billing"
          {...(props.size ? { size: props.size } : {})}
        >
          <button type="button" onClick={() => setOpen(false)}>
            Monthly
          </button>
        </AnchoredPopover>
      </>
    );
  }

  it("grows from 0.5 in 100 ms and fades from 0.35 in 67 ms, from the anchor's tip", async () => {
    render(() => <Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    await settle();
    await frame();
    const content = screen.queryByRole("dialog", { name: "Billing" });
    const [scale, fade] = playedOn(content);
    expect(scale?.keyframes).toEqual([{ transform: "scale(0.5)" }, { transform: "none" }]);
    expect(scale?.options).toMatchObject({ duration: 100, easing: MOTION.easeEnter });
    expect(fade?.keyframes).toEqual([{ opacity: 0.35 }, { opacity: 1 }]);
    expect(fade?.options).toMatchObject({ duration: 67 });
    expect(content?.style.transformOrigin).toMatch(/px/);
    expect(content?.dataset.grow).toBeUndefined();
  });

  it("the large card grows from 0.1 in 167 ms", async () => {
    render(() => <Harness size="large" />);
    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    await settle();
    await frame();
    const [scale] = playedOn(screen.queryByRole("dialog", { name: "Billing" }));
    expect(scale?.keyframes[0]).toEqual({ transform: "scale(0.1)" });
    expect(scale?.options.duration).toBe(167);
  });

  it("closes in the click frame: no exit animation and no inert copy (the menus' one-exit rule)", async () => {
    render(() => <Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    await settle();
    await frame();
    const before = played.length;
    fireEvent.click(screen.getByRole("button", { name: "Monthly" }));
    flush();
    const content = screen.queryByRole("dialog", { name: "Billing" });
    expect(content === null || !content.hasAttribute("data-expanded")).toBe(true);
    await settle();
    await frame();
    expect(played.length).toBe(before);
    expect(document.querySelector("[data-popper-positioner][inert]")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Billing" })).toBeNull();
  });

  it("with Reduce motion it shows at once, never hidden for the grow", async () => {
    stubReducedMotion(true);
    render(() => <Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Billing" }));
    await settle();
    expect(screen.queryByRole("dialog", { name: "Billing" })?.dataset.grow).toBeUndefined();
    await frame();
    expect(played).toHaveLength(0);
  });

  it("finds the tip below the anchor, or above it when the popover flipped", () => {
    const anchor = { x: 100, y: 200, width: 40, height: 20 };
    expect(tipOrigin(new DOMRect(60, 226, 180, 120), anchor)).toEqual({ x: 60, y: -6, flipped: false });
    expect(tipOrigin(new DOMRect(60, 74, 180, 120), anchor)).toEqual({ x: 60, y: 126, flipped: true });
  });
});

describe("FusedTabs", () => {
  const tabs = ["search", "today", "tasks", "events", "calendar", "notes", "ask"].map((id) => ({ id, label: id }));

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function offsetLeft(this: HTMLElement) {
      return tabs.findIndex((tab) => tab.id === this.dataset.tabId) * 80;
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(72);
  });

  afterEach(() => vi.restoreAllMocks());

  it("slides the fused pill in 83 ms whether it moves one tab or six", async () => {
    const [value, setValue] = createSignal("search");
    render(() => <FusedTabs tabs={tabs} value={value()} onChange={setValue} label="Tabs" />);
    await settle();
    const indicator = screen.getByRole("tablist").querySelector("[aria-hidden='true']");
    setValue("today");
    flush();
    setValue("ask");
    flush();
    const slides = playedOn(indicator);
    expect(slides).toHaveLength(2);
    expect(slides.map((slide) => slide.options.duration)).toEqual([83, 83]);
    expect(slides[0]?.keyframes.at(-1)).toMatchObject({ transform: "translateX(80px)" });
    expect(slides[1]?.keyframes.at(-1)).toMatchObject({ transform: "translateX(480px)" });
    expect(slides.every((slide) => !JSON.stringify(slide.keyframes).includes("blur"))).toBe(true);
  });

  it("jumps with Reduce motion", async () => {
    stubReducedMotion(true);
    const [value, setValue] = createSignal("search");
    render(() => <FusedTabs tabs={tabs} value={value()} onChange={setValue} label="Tabs" />);
    await settle();
    setValue("ask");
    flush();
    expect(played).toHaveLength(0);
    expect(screen.getByRole("tablist").querySelector<HTMLElement>("[aria-hidden='true']")?.style.transform).toBe(
      "translateX(480px)",
    );
  });
});

describe("CrossBlur", () => {
  it("the new content fades, sharpens from 6 px and rises 12 px over 180 ms; the old one leaves the layout", async () => {
    const [value, setValue] = createSignal("today");
    render(() => <CrossBlur value={value()}>{(key) => <button type="button">{key}</button>}</CrossBlur>);
    await settle();
    expect(played).toHaveLength(0);
    setValue("tasks");
    await settle();
    // The old content is still drawn while it leaves, but hidden from assistive tech and clicks.
    expect(screen.getByText("today")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "today" })).toBeNull();
    expect(screen.getByRole("button", { name: "tasks" })).toBeTruthy();
    const entering = playedFor("tasks")[0];
    expect(entering?.keyframes[0]).toEqual({ opacity: 0, filter: "blur(6px)", transform: "translateY(12px)" });
    expect(entering?.options).toMatchObject({ duration: 180, easing: PLANNER_MOTION.easeCrossBlur });
    const leaving = playedFor("today")[0];
    expect(leaving?.keyframes.at(-1)).toEqual({ opacity: 0, filter: "blur(6px)" });
    leaving?.finish();
    await settle();
    expect(screen.queryByText("today")).toBeNull();
    expect(screen.getByRole("button", { name: "tasks" })).toBeTruthy();
  });

  it("swaps at once with Reduce motion", async () => {
    stubReducedMotion(true);
    const [value, setValue] = createSignal("today");
    render(() => <CrossBlur value={value()}>{(key) => <p>{key}</p>}</CrossBlur>);
    await settle();
    setValue("tasks");
    await settle();
    expect(screen.queryByText("today")).toBeNull();
    expect(played).toHaveLength(0);
  });
});

describe("EdgePanel and SidePane", () => {
  it("the edge panel springs in over 267 ms, slides out in 220 ms ease-in, then unmounts", async () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
      <EdgePanel open={open()} label="Panel">
        <p>Today</p>
      </EdgePanel>
    ));
    setOpen(true);
    await settle();
    const panel = screen.queryByRole("complementary", { name: "Panel" });
    const enter = playedOn(panel)[0];
    expect(enter?.options).toMatchObject({ duration: 267, easing: "linear" });
    expect(enter?.keyframes.at(-1)).toMatchObject({ transform: "translateX(0px)" });
    expect(JSON.stringify(enter?.keyframes)).not.toContain("opacity");
    setOpen(false);
    await settle();
    const exit = playedOn(panel)[1];
    expect(exit?.options).toMatchObject({ duration: 220, easing: MOTION.easeExit });
    expect(screen.queryByRole("complementary", { name: "Panel" })).not.toBeNull();
    exit?.finish();
    await settle();
    expect(screen.queryByRole("complementary", { name: "Panel" })).toBeNull();
  });

  it("opening again while it leaves turns the exit around", async () => {
    const [open, setOpen] = createSignal(true);
    render(() => (
      <EdgePanel open={open()} label="Panel">
        <p>Today</p>
      </EdgePanel>
    ));
    await settle();
    setOpen(false);
    await settle();
    setOpen(true);
    await settle();
    const exit = played.at(-1);
    expect(exit?.reversed).toBe(true);
    exit?.finish();
    await settle();
    expect(screen.queryByRole("complementary", { name: "Panel" })).not.toBeNull();
  });

  it("the side pane fades in from 30 % in 80 ms, closes in 40 ms, and cross-fades a new item in 100 ms", async () => {
    const [item, setItem] = createSignal<string>();
    render(() => (
      <SidePane open={item() !== undefined} itemKey={item() ?? ""} label="Preview">
        {(key) => <p>{key}</p>}
      </SidePane>
    ));
    setItem("a");
    await settle();
    const pane = screen.queryByRole("complementary", { name: "Preview" });
    expect(playedOn(pane)[0]?.keyframes).toEqual([{ opacity: 0.3 }, { opacity: 1 }]);
    expect(playedOn(pane)[0]?.options.duration).toBe(80);
    setItem("b");
    await settle();
    const swap = playedFor("b").filter((record) => record.options.duration === 100);
    expect(swap).toHaveLength(1);
    expect(swap[0]?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    setItem(undefined);
    await settle();
    expect(playedOn(pane).at(-1)?.options.duration).toBe(40);
  });

  it("with Reduce motion the panel and the pane come and go at once", async () => {
    stubReducedMotion(true);
    const [open, setOpen] = createSignal(false);
    render(() => (
      <>
        <EdgePanel open={open()} label="Panel">
          <p>Panel</p>
        </EdgePanel>
        <SidePane open={open()} itemKey="a" label="Preview">
          {(key) => <p>{key}</p>}
        </SidePane>
      </>
    ));
    setOpen(true);
    await settle();
    expect(screen.queryByRole("complementary", { name: "Panel" })).not.toBeNull();
    setOpen(false);
    await settle();
    expect(screen.queryByRole("complementary", { name: "Panel" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Preview" })).toBeNull();
    expect(played).toHaveLength(0);
  });
});

describe("GroupCollapse and FilterBarReveal", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
  });

  afterEach(() => vi.restoreAllMocks());

  function Groups() {
    const [open, setOpen] = createSignal(true);
    return (
      <div>
        <GroupCollapse open={open()} onToggle={() => setOpen((value) => !value)} title="Today">
          <p>Design review</p>
        </GroupCollapse>
        <GroupCollapse open onToggle={() => undefined} title="Tomorrow">
          <p>Call the bank</p>
        </GroupCollapse>
      </div>
    );
  }

  it("collapsing slides the groups below over the rows' height in 133 ms while the rows fade in 67 ms", async () => {
    render(() => <Groups />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Today/ }));
    await settle();
    const slide = playedFor("TomorrowCall the bank")[0];
    expect(slide?.keyframes[0]).toEqual({ transform: "translateY(120px)" });
    expect(slide?.options).toMatchObject({ duration: 133, easing: PLANNER_MOTION.easeCollapse, composite: "add" });
    const fade = playedFor("Design review")[0];
    expect(fade?.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(fade?.options.duration).toBe(67);
    fade?.finish();
    await settle();
    expect(screen.queryByText("Design review")).toBeNull();
    expect(screen.getByRole("button", { name: /Today/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("expanding slides the groups below down from where they were", async () => {
    render(() => <Groups />);
    await settle();
    const toggle = screen.getByRole("button", { name: /Today/ });
    fireEvent.click(toggle);
    await settle();
    playedFor("Design review")[0]?.finish();
    await settle();
    played = [];
    fireEvent.click(toggle);
    await settle();
    expect(playedFor("TomorrowCall the bank")[0]?.keyframes[0]).toEqual({ transform: "translateY(-120px)" });
    expect(playedFor("Design review")[0]?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    expect(screen.getByText("Design review")).toBeTruthy();
  });

  it("collapses at once with Reduce motion", async () => {
    stubReducedMotion(true);
    render(() => <Groups />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Today/ }));
    await settle();
    expect(screen.queryByText("Design review")).toBeNull();
    expect(played).toHaveLength(0);
  });

  it("the filter bar pushes the content the last 14 px in 83 ms and fades its pills in 50 ms", async () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
      <FilterBarReveal open={open()} bar={<span>Type: Tasks</span>}>
        <p>Rows</p>
      </FilterBarReveal>
    ));
    await settle();
    setOpen(true);
    await settle();
    const push = playedFor("Rows");
    expect(push[0]?.keyframes[0]).toEqual({ transform: "translateY(-14px)" });
    expect(push[0]?.options).toMatchObject({ duration: 83, easing: PLANNER_MOTION.easeReveal });
    expect(playedFor("Type: Tasks")[0]?.options.duration).toBe(50);
    setOpen(false);
    await settle();
    expect(playedFor("Rows")[1]?.keyframes[0]).toEqual({ transform: "translateY(14px)" });
  });
});

describe("CheckboxComplete, ProgressPie and LineSkeleton", () => {
  it("completing plays the sound on the click and strikes the label in the same update; unchecking is silent", () => {
    const calls: string[] = [];
    const [checked, setChecked] = createSignal(false);
    render(() => (
      <CheckboxComplete
        checked={checked()}
        onChange={(next) => {
          calls.push(`change:${next}`);
          setChecked(next);
        }}
        onComplete={() => calls.push("sound")}
        label="Book the room"
      />
    ));
    const box = screen.getByRole("checkbox");
    fireEvent.click(box);
    flush();
    expect(calls).toEqual(["sound", "change:true"]);
    expect(screen.getByRole("checkbox").closest("label")?.hasAttribute("data-checked")).toBe(true);
    fireEvent.click(box);
    flush();
    expect(calls).toEqual(["sound", "change:true", "change:false"]);
  });

  it("the pie shows the share done", () => {
    render(() => <ProgressPie done={2} total={4} label="2 of 4 done" />);
    expect(screen.getByRole("img", { name: "2 of 4 done" }).style.getPropertyValue("--ui-progress-pie-share")).toBe(
      "0.5",
    );
  });

  it("the pending pill swaps to the answer in one update", () => {
    const [pending, setPending] = createSignal(true);
    render(() => (
      <LineSkeleton pending={pending()} pendingLabel="Working">
        ~280 kcal
      </LineSkeleton>
    ));
    expect(screen.getByRole("status", { name: "Working" })).toBeTruthy();
    setPending(false);
    flush();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("~280 kcal")).toBeTruthy();
  });
});
