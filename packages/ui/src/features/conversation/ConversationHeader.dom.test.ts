import type { AgentStatus } from "@openbot/contracts/ipc";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProfile } from "../../data";
import { ConversationHeader, type ConversationHeaderProps } from "./ConversationHeader";
import { modelPickerFit } from "./model-picker-fit";

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  };
}

function makeAgent(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "agent-a",
    name: "Alpha",
    title: "Research assistant",
    description: "",
    notifications: false,
    provider: "claude",
    model: "claude-sonnet-4-6",
    reasoningEffort: "medium",
    threadId: null,
    avatarSeed: "seed-alpha",
    avatarHue: 185,
    avatarColor: null,
    avatarUrl: null,
    time: "",
    preview: "",
    ...overrides,
  };
}

const READY_STATUS: AgentStatus = {
  phase: "ready",
  cliVersion: "1.0.0",
  auth: { kind: "claude", email: null },
  providers: [],
  capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
  message: null,
  fullAccess: true,
};

function makeModelPickerProps(): ConversationHeaderProps["modelPicker"] {
  return {
    provider: "claude",
    value: "claude-sonnet-4-6",
    modelOptions: [],
    agentStatus: READY_STATUS,
    disabled: false,
    onChange: vi.fn(),
  };
}

function mockMatchMedia(reduced: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: reduced && query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

// The DOM emulator supplies no layout. Let the avatar's batched first measurement see a real width.
async function measureAvatar(container: HTMLElement) {
  const avatar = container.querySelector<HTMLElement>(".agent-avatar");
  if (!avatar) throw new Error("Missing header avatar");
  avatar.style.width = "32px";
  Object.defineProperty(avatar, "clientWidth", { value: 32, configurable: true });
  await Promise.resolve();
  flush();
  expect(avatar.childElementCount).toBeGreaterThan(0);
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

describe("ConversationHeader avatar switch and title measurement", () => {
  let dispose: (() => void) | undefined;
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    window.matchMedia = originalMatchMedia;
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("swaps header avatars on agent switch without starting PlushBot rAF animation loops", async () => {
    mockMatchMedia(false);
    const rafCalls: FrameRequestCallback[] = [];
    const realRaf = globalThis.requestAnimationFrame;
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      rafCalls.push(cb);
      return realRaf(cb);
    });

    const [agent, setAgent] = createSignal<AgentProfile>(
      makeAgent({ id: "agent-a", name: "Alpha", title: "", avatarSeed: "seed-alpha", avatarHue: 30 }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    dispose = render(
      () =>
        ConversationHeader({
          get agent() {
            return agent();
          },
          modelPicker: makeModelPickerProps(),
          onSettingsIntent: vi.fn(),
          onOpenSettings: vi.fn(),
        }),
      container,
    );
    flush();

    await measureAvatar(container);
    const firstAvatar = container.querySelector<HTMLElement>(".agent-avatar");
    expect(firstAvatar).not.toBeNull();
    // Idle cut avatar stays frozen on mount: zero PlushBot rAF loop scheduled.
    expect(rafCalls).toHaveLength(0);

    // Switch to Agent B -> replaces avatar element cleanly with zero rAF loop.
    setAgent(makeAgent({ id: "agent-b", name: "Beta", title: "", avatarSeed: "seed-beta", avatarHue: 215 }));
    flush();

    await measureAvatar(container);
    const secondAvatar = container.querySelector<HTMLElement>(".agent-avatar");
    expect(secondAvatar).not.toBeNull();
    expect(secondAvatar).not.toBe(firstAvatar);
    expect(rafCalls).toHaveLength(0);

    // Hovering the same agent activates live animation on its header avatar.
    const titleButton = container.querySelector<HTMLButtonElement>(".conversation-title");
    expect(titleButton).not.toBeNull();
    titleButton?.dispatchEvent(new Event("pointerenter"));
    flush();
    expect(rafSpy.mock.calls.length).toBeGreaterThan(0);

    // Switching to Agent C resets motion activation so Agent C mounts frozen with zero new rAF loop.
    const callsBeforeSwitchC = rafSpy.mock.calls.length;
    setAgent(makeAgent({ id: "agent-c", name: "Gamma", title: "", avatarSeed: "seed-gamma", avatarHue: 320 }));
    flush();

    await measureAvatar(container);
    const thirdAvatar = container.querySelector<HTMLElement>(".agent-avatar");
    expect(thirdAvatar).not.toBeNull();
    expect(thirdAvatar).not.toBe(secondAvatar);
    expect(rafSpy.mock.calls.length).toBe(callsBeforeSwitchC);
  });

  it("keeps header avatar frozen on hover when prefers-reduced-motion is enabled", async () => {
    mockMatchMedia(true);
    const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame");

    const container = document.createElement("div");
    document.body.append(container);
    dispose = render(
      () =>
        ConversationHeader({
          agent: makeAgent({ id: "agent-a", title: "" }),
          modelPicker: makeModelPickerProps(),
          onSettingsIntent: vi.fn(),
          onOpenSettings: vi.fn(),
        }),
      container,
    );
    flush();

    await measureAvatar(container);
    const titleButton = container.querySelector<HTMLButtonElement>(".conversation-title");
    titleButton?.dispatchEvent(new Event("pointerenter"));
    flush();

    expect(rafSpy).not.toHaveBeenCalled();
  });

  it("defers AgentTitle measurement to rAF and skips getComputedStyle when title fits", async () => {
    mockMatchMedia(false);
    const computedStyleSpy = vi.spyOn(window, "getComputedStyle");

    const [agent, setAgent] = createSignal<AgentProfile>(makeAgent({ id: "agent-a", title: "Short title" }));
    const container = document.createElement("div");
    document.body.append(container);
    dispose = render(
      () =>
        ConversationHeader({
          get agent() {
            return agent();
          },
          modelPicker: makeModelPickerProps(),
          onSettingsIntent: vi.fn(),
          onOpenSettings: vi.fn(),
        }),
      container,
    );
    flush();

    const room = container.querySelector<HTMLSpanElement>(".conversation-agent-title-room");
    const title = container.querySelector<HTMLSpanElement>(".conversation-agent-title");
    expect(room).not.toBeNull();
    expect(title).not.toBeNull();

    // No synchronous getComputedStyle on AgentTitle during mount.
    const callsOnRoomDuringMount = computedStyleSpy.mock.calls.filter(([el]) => el === room);
    expect(callsOnRoomDuringMount).toHaveLength(0);

    // When title fits (scrollWidth <= clientWidth), rAF measure skips getComputedStyle and leaves room visible.
    if (title) {
      Object.defineProperty(title, "scrollWidth", { configurable: true, value: 80 });
      Object.defineProperty(title, "clientWidth", { configurable: true, value: 80 });
    }
    await nextFrame();
    expect(room?.hasAttribute("data-hidden")).toBe(false);
    expect(computedStyleSpy.mock.calls.filter(([el]) => el === room)).toHaveLength(0);

    // When title is clipped and room is narrower than 4em, AgentTitle hides room.
    if (room && title) {
      Object.defineProperty(title, "scrollWidth", { configurable: true, value: 200 });
      Object.defineProperty(title, "clientWidth", { configurable: true, value: 24 });
      room.style.fontSize = "12px";
      room.getBoundingClientRect = () => makeRect(0, 0, 24, 18);
    }
    setAgent(makeAgent({ id: "agent-a", title: "A very long truncated title" }));
    flush();
    await nextFrame();
    expect(room?.hasAttribute("data-hidden")).toBe(true);
  });
});

describe("modelPickerFit", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("skips data-model-measure toggle and forced reflow when already full and not overflowing", () => {
    const header = document.createElement("header");
    document.body.append(header);
    const rectSpy = vi.spyOn(header, "getBoundingClientRect");
    const toggleSpy = vi.spyOn(header, "toggleAttribute");

    const picker = modelPickerFit(header, () => false, vi.fn());
    picker.fit();

    expect(header.dataset.modelFit).toBeUndefined();
    expect(toggleSpy).not.toHaveBeenCalled();
    expect(rectSpy).not.toHaveBeenCalled();
    picker.stop();
  });

  it("steps down when overflowing and expands back when space returns", async () => {
    const header = document.createElement("header");
    document.body.append(header);
    let overflowStep = 1; // overflows at step 0 ("full"), fits at step 1 ("short")
    const overflows = () => {
      const current = header.dataset.modelFit;
      if (!current) return overflowStep >= 1;
      if (current === "short") return overflowStep >= 2;
      return false;
    };

    const picker = modelPickerFit(header, overflows, vi.fn());
    picker.fit();
    expect(header.dataset.modelFit).toBe("short");

    // Wait for empty getAnimations() Promise.allSettled to clear sliding.
    await Promise.resolve();
    await Promise.resolve();

    overflowStep = 0;
    picker.fit();
    expect(header.dataset.modelFit).toBeUndefined();
    picker.stop();
  });
});
