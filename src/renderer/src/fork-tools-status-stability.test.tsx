import type { AgentMessage, AgentProfile } from "@openbot/ui/data";
import { AgentActivityIndicator } from "@openbot/ui/features/conversation/AgentActivity";
import { type AgentStep, AgentStepList } from "@openbot/ui/features/conversation/AgentSteps";
import { render, screen } from "@solidjs/testing-library";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoredMessage } from "./app-stored-values";
import type { ConversationProps } from "./features/conversation/conversation-types";
import { createActivityStore } from "./features/conversation/stores/activity-store";
import { createScrollStore } from "./features/conversation/stores/scroll-store";

function stubbed<T>(value: unknown): value is T {
  return value !== null;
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

const agentCandidate = {
  id: "chief",
  name: "Chief",
  provider: "claude",
  model: "claude-sonnet-4-6",
  reasoningEffort: "medium",
  threadId: "thread-chief",
};
if (!stubbed<AgentProfile>(agentCandidate)) throw new Error("no agent");
const agent: AgentProfile = agentCandidate;

const cleanups: (() => void)[] = [];

beforeEach(() => {
  stubReducedMotion(false);
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("status line stability (AgentActivityIndicator)", () => {
  it("updates plain-mode status label and shine in place without remounting DOM nodes", () => {
    const [detail, setDetail] = createSignal<string | null>("Running git status");
    const [activity, setActivity] = createSignal<"running" | "reviewing" | null>("running");

    render(() => (
      <AgentActivityIndicator agent={agent} label="Working on it…" detail={detail()} activity={activity()} plain />
    ));

    const region = screen.getByRole("region", { name: "Current activity" });
    const labelEl = region.querySelector("span:not([aria-hidden])");
    const shineEl = labelEl?.querySelector("[aria-hidden='true']") ?? null;
    expect(labelEl).not.toBeNull();
    expect(shineEl).not.toBeNull();
    expect(labelEl?.textContent).toContain("Running git status");

    const checkStable = (expectedText?: string) => {
      const nextLabel = region.querySelector("span:not([aria-hidden])");
      const nextShine = nextLabel?.querySelector("[aria-hidden='true']") ?? null;
      expect(nextLabel).toBe(labelEl);
      expect(nextShine).toBe(shineEl);
      if (expectedText) expect(nextLabel?.textContent).toContain(expectedText);
    };

    setDetail("Reading AgentActivity.tsx");
    flush();
    checkStable("Reading AgentActivity.tsx");

    setActivity("reviewing");
    setDetail("Reviewing the latest tool result…");
    flush();
    checkStable();

    setActivity("running");
    setDetail("Running bun test");
    flush();
    checkStable("Running bun test");
  });

  it("keeps live steps visible during exit animation when steps clear at turn finish", async () => {
    let finishExit: (() => void) | undefined;
    vi.spyOn(HTMLElement.prototype, "getAnimations").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("data-presence") !== "closed") return [];
      const finished = new Promise<Animation>((done) => {
        finishExit = () => done(animation);
      });
      const double = { currentTime: 0, finished, effect: { getComputedTiming: () => ({ endTime: 150 }) } };
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal Animation stub for Presence.
      const animation = double as unknown as Animation;
      return [animation];
    });

    const [steps, setSteps] = createSignal<readonly AgentStep[]>([
      { id: "s1", kind: "progress", text: "Reading config.json" },
    ]);

    render(() => (
      <AgentActivityIndicator
        agent={agent}
        label="Working on it…"
        detail="Working…"
        steps={steps()}
        stepsOpenByDefault
      />
    ));

    const stepsRegion = () => screen.queryByRole("region", { name: "Agent steps" });
    expect(stepsRegion()?.textContent).toContain("Reading config.json");

    // Turn finishes / answer arrives -> activeSteps clears to []
    setSteps([]);
    flush();

    // During exit transition, the step content must remain mounted instead of collapsing empty
    expect(stepsRegion()?.textContent).toContain("Reading config.json");

    await new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    finishExit?.();
    await new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    flush();

    expect(stepsRegion()).toBeNull();
  });
});

describe("tool step list stability (AgentStepList)", () => {
  it("updates step text, newest flag, and error state in place without remounting step nodes", () => {
    const [steps, setSteps] = createSignal<readonly AgentStep[]>([
      { id: "s1", kind: "progress", text: "Running build" },
    ]);

    render(() => <AgentStepList steps={steps()} live />);
    const firstItem = () => screen.getAllByRole("listitem")[0] ?? null;
    const item = firstItem();
    const textSpan = item?.querySelector("div > span") ?? null;
    expect(item).not.toBeNull();
    expect(textSpan).not.toBeNull();
    expect(textSpan?.querySelector("[aria-hidden='true']")).not.toBeNull();

    // 1. Update text in place
    setSteps([{ id: "s1", kind: "progress", text: "Running build (tests)" }]);
    flush();
    expect(firstItem()).toBe(item);
    expect(firstItem()?.querySelector("div > span")).toBe(textSpan);
    expect(textSpan?.textContent).toContain("Running build (tests)");

    // 2. Append a second step so s1 loses `newest`
    setSteps([
      { id: "s1", kind: "progress", text: "Running build (tests)" },
      { id: "s2", kind: "thinking", text: "Checking output" },
    ]);
    flush();
    expect(firstItem()?.querySelector("div > span")).toBe(textSpan);
    expect(textSpan?.querySelector("[aria-hidden='true']")).toBeNull();

    // 3. Transition s1 to failed with an error message
    setSteps([
      { id: "s1", kind: "progress", text: "Running build (tests)", error: "Exit code 1" },
      { id: "s2", kind: "thinking", text: "Checking output" },
    ]);
    flush();
    expect(firstItem()?.querySelector("div > span")).toBe(textSpan);
    expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
  });

  it("focuses a step by scrolling only the local viewport, never calling scrollIntoView", () => {
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    const [focus, setFocus] = createSignal<{ id: string } | null>(null);
    const steps: AgentStep[] = [
      { id: "s1", kind: "progress", text: "Step 1" },
      { id: "s2", kind: "progress", text: "Step 2" },
    ];

    render(() => <AgentStepList steps={steps} live={false} focus={focus()} />);
    const viewport = screen.getByRole("region", { name: "Agent steps" });
    const step = screen.getAllByRole("listitem")[1];
    expect(step).toBeTruthy();

    Object.defineProperty(viewport, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 200, configurable: true });
    Object.defineProperty(step, "offsetTop", { value: 300, configurable: true });
    Object.defineProperty(step, "offsetHeight", { value: 20, configurable: true });
    const scrollTo = vi.fn();
    viewport.scrollTo = scrollTo;

    setFocus({ id: "s2" });
    flush();

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 210, behavior: "smooth" });
  });
});

describe("activity store slot reservation and turn finish/retry stability", () => {
  function mountActivityStore(activeTurnId: () => string | null, detail: () => string | null = () => null) {
    const props = {
      get activeTurnId() {
        return activeTurnId();
      },
      get activityDetail() {
        return detail();
      },
      messages: [],
      responseStyle: "natural",
      agent,
      server: { id: "local", kind: "local" },
      loaded: true,
      hasOlder: false,
      onMarkRead: async () => undefined,
    };
    if (!stubbed<ConversationProps>(props)) throw new Error("no props");

    return createRoot((dispose) => {
      const store = createActivityStore({
        props,
        activeDeliveries: () => [],
        shownMessages: () => [],
        agentActivityLabels: new Map(),
        turnRuntimes: new Map(),
      });
      return { store, dispose };
    });
  }

  it("reserves slot space immediately when a turn starts and keeps it reserved across exit and retry", () => {
    vi.useFakeTimers();
    const [activeTurnId, setActiveTurnId] = createSignal<string | null>(null);
    const { store, dispose } = mountActivityStore(activeTurnId);
    cleanups.push(dispose);

    expect(store.agentActivitySpaceReserved()).toBe(false);
    expect(store.renderedAgentActivity()).toBeNull();

    // Turn 1 starts (e.g. queued/retry without composer click)
    setActiveTurnId("turn-1");
    flush();
    // Space is reserved right away so the chat list doesn't jump 750ms later
    expect(store.agentActivitySpaceReserved()).toBe(true);

    vi.advanceTimersByTime(750);
    flush();
    expect(store.renderedAgentActivity()?.phase).toBe("active");
    expect(store.renderedAgentActivity()?.activityId).toBe("chief:turn:turn-1");

    // Turn 1 ends -> enters exit delay, then exiting phase
    setActiveTurnId(null);
    flush();
    vi.advanceTimersByTime(500);
    flush();
    expect(store.renderedAgentActivity()?.phase).toBe("exiting");
    expect(store.agentActivitySpaceReserved()).toBe(true);

    // Retry starts mid-exit -> cancels exit and returns to active immediately
    setActiveTurnId("turn-2");
    flush();
    expect(store.renderedAgentActivity()?.phase).toBe("active");
    expect(store.renderedAgentActivity()?.activityId).toBe("chief:turn:turn-2");
    expect(store.agentActivitySpaceReserved()).toBe(true);

    // Turn 2 finishes completely -> unmounts indicator, keeps slot reserved so chat doesn't bounce
    setActiveTurnId(null);
    flush();
    vi.advanceTimersByTime(500 + 240);
    flush();
    expect(store.renderedAgentActivity()).toBeNull();
    expect(store.agentActivitySpaceReserved()).toBe(true);
  });

  it("shows and clears synchronously under reduced motion", () => {
    stubReducedMotion(true);
    const [activeTurnId, setActiveTurnId] = createSignal<string | null>(null);
    const { store, dispose } = mountActivityStore(activeTurnId);
    cleanups.push(dispose);

    setActiveTurnId("turn-1");
    flush();
    expect(store.renderedAgentActivity()?.phase).toBe("active");

    setActiveTurnId(null);
    flush();
    expect(store.renderedAgentActivity()).toBeNull();
  });
});

describe("thinking row stability across turn finish and error (createScrollStore)", () => {
  function mountScroll(messages: () => AgentMessage[], activeTurnId: () => string | null) {
    const props = {
      runtime: {},
      get messages() {
        return messages();
      },
      get activeTurnId() {
        return activeTurnId();
      },
      responseStyle: "natural",
      agent,
      server: { id: "local", kind: "local" },
      loaded: true,
      hasOlder: false,
      onMarkRead: async () => undefined,
    };
    if (!stubbed<ConversationProps>(props)) throw new Error("no props");

    return createRoot((dispose) => {
      const store = createScrollStore({
        props,
        markingRead: () => false,
        setMarkingRead: () => undefined,
        setComposerError: () => undefined,
        pendingMessages: () => [],
        arrivalPlacedSendIds: () => new Set(),
        ownSendTimes: () => new Map(),
        handedOverRowKeys: () => new Map(),
        elements: {
          scrollElement: () => undefined,
          virtualRoot: () => undefined,
          unreadMessagesDivider: () => undefined,
        },
        sticky: {
          getStickToLatest: () => true,
          setStickToLatest: () => undefined,
          getCurrentUnreadCount: () => 0,
          followLatest: () => undefined,
        },
        drawsAllRows: () => false,
        keepsLoadedRows: () => false,
        opening: () => false,
      });
      return { store, dispose };
    });
  }

  it("does not briefly pop in a standalone thinking row when activeTurnId clears right before the answer lands", () => {
    vi.useFakeTimers();
    const ask = createStoredMessage({
      id: "ask-1",
      turnId: "turn-1",
      author: "you",
      body: "Check status",
      time: "10:00",
      createdAt: "2026-11-30T10:00:00.000Z",
      kind: "text",
    });
    const thinking = createStoredMessage({
      id: "thinking:turn-1",
      turnId: "turn-1",
      author: "agent",
      body: "",
      time: "10:00",
      createdAt: "2026-11-30T10:00:01.000Z",
      kind: "thinking",
      items: ["Checking repo state"],
      itemIds: ["turn-1:reasoning:1"],
    });
    const [messages, setMessages] = createSignal<AgentMessage[]>([ask, thinking]);
    const [activeTurnId, setActiveTurnId] = createSignal<string | null>("turn-1");
    const { store, dispose } = mountScroll(messages, activeTurnId);
    cleanups.push(dispose);

    expect(store.shownMessages().map((m) => m.id)).toEqual(["ask-1"]);

    // Turn finishes before the final answer message arrives
    setActiveTurnId(null);
    flush();
    expect(store.shownMessages().map((m) => m.id)).toEqual(["ask-1"]);

    // 100ms later, final answer lands -> thinking row never popped in or vanished
    vi.advanceTimersByTime(100);
    const answer = createStoredMessage({
      id: "answer-1",
      turnId: "turn-1",
      author: "agent",
      body: "All clean.",
      time: "10:00",
      createdAt: "2026-11-30T10:00:02.000Z",
      kind: "text",
    });
    setMessages([ask, thinking, answer]);
    flush();
    expect(store.shownMessages().map((m) => m.id)).toEqual(["ask-1", "answer-1"]);

    // Even after settle window elapses, thinking row stays hidden because turn has an answer
    vi.advanceTimersByTime(400);
    flush();
    expect(store.shownMessages().map((m) => m.id)).toEqual(["ask-1", "answer-1"]);
  });

  it("reveals the standalone thinking row once after the settle window when a turn ends without an answer", () => {
    vi.useFakeTimers();
    const ask = createStoredMessage({
      id: "ask-2",
      turnId: "turn-2",
      author: "you",
      body: "Run diagnostics",
      time: "10:01",
      createdAt: "2026-11-30T10:01:00.000Z",
      kind: "text",
    });
    const thinking = createStoredMessage({
      id: "thinking:turn-2",
      turnId: "turn-2",
      author: "agent",
      body: "",
      time: "10:01",
      createdAt: "2026-11-30T10:01:01.000Z",
      kind: "thinking",
      items: ["Running diagnostics"],
      itemIds: ["turn-2:reasoning:1"],
    });
    const [messages] = createSignal<AgentMessage[]>([ask, thinking]);
    const [activeTurnId, setActiveTurnId] = createSignal<string | null>("turn-2");
    const { store, dispose } = mountScroll(messages, activeTurnId);
    cleanups.push(dispose);

    // Turn ends with no answer (e.g. error or tool-only turn)
    setActiveTurnId(null);
    flush();
    expect(store.shownMessages().map((m) => m.id)).toEqual(["ask-2"]);

    // After settle window, standalone steps row appears cleanly once
    vi.advanceTimersByTime(350);
    flush();
    expect(store.shownMessages().map((m) => m.id)).toEqual(["ask-2", "thinking:turn-2"]);
  });
});
