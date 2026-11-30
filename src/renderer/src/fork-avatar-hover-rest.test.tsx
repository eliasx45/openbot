// Fork (perf-idle): a hovered avatar plays its hover look, then rests. Before, a pointer left on a sidebar row
// kept the row's face animating at 80 fps (about 20 % renderer and 10 % GPU) for as long as it stayed there.
import { AgentAvatar, HOVER_PLAY_MS } from "@openbot/ui/features/agents/AgentAvatar";
import { render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
});

function face(name: string): HTMLElement {
  const avatar = screen.getByRole("button", { name }).querySelector<HTMLElement>("[data-avatar='generated']");
  if (!avatar) throw new Error("no generated avatar");
  return avatar;
}

describe("a hovered avatar", () => {
  it("animates for the hover look, then rests on it while the pointer stays", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(() => (
      <button type="button" aria-label="Atlas">
        <AgentAvatar seed="perf-hover" motion="idle" transition="cut" />
      </button>
    ));
    flush();
    const button = screen.getByRole("button", { name: "Atlas" });
    expect(face("Atlas").hasAttribute("data-frozen")).toBe(true);

    button.dispatchEvent(new PointerEvent("pointerenter"));
    flush();
    expect(face("Atlas").hasAttribute("data-animated")).toBe(true);
    expect(face("Atlas").hasAttribute("data-frozen")).toBe(false);

    vi.advanceTimersByTime(HOVER_PLAY_MS - 1);
    flush();
    expect(face("Atlas").hasAttribute("data-animated")).toBe(true);

    vi.advanceTimersByTime(1);
    flush();
    // Still the live face (no cut to a frozen copy while hovered), now paused so its loop settles and stops.
    expect(face("Atlas").hasAttribute("data-animated")).toBe(false);
    expect(face("Atlas").hasAttribute("data-frozen")).toBe(false);

    button.dispatchEvent(new PointerEvent("pointerleave"));
    flush();
    expect(face("Atlas").hasAttribute("data-frozen")).toBe(true);
  });

  it("plays again on the next hover", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    render(() => (
      <button type="button" aria-label="Nova">
        <AgentAvatar seed="perf-hover-again" motion="idle" transition="cut" />
      </button>
    ));
    flush();
    const button = screen.getByRole("button", { name: "Nova" });
    button.dispatchEvent(new PointerEvent("pointerenter"));
    flush();
    vi.advanceTimersByTime(HOVER_PLAY_MS);
    flush();
    button.dispatchEvent(new PointerEvent("pointerleave"));
    flush();
    button.dispatchEvent(new PointerEvent("pointerenter"));
    flush();
    expect(face("Nova").hasAttribute("data-animated")).toBe(true);
  });
});
