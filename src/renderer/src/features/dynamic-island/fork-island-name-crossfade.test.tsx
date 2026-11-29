// Fork (docs/fork/FEATURES.md, "Notch pill crossfade"): when another agent took the pill in the same
// mode, its name was swapped in place: next to the old avatar for a moment, and in the notch cut to a
// letter ("I" for "Launch", Elias's recording of 29 Nov) while the pill resized. The old name now fades
// out over the new one, which fades in.
import type { DynamicIslandAgentIdentity, DynamicIslandPresentation } from "@openbot/contracts/ipc";
import { OpenBotDynamicIsland } from "@openbot/ui/features/dynamic-island/OpenBotDynamicIsland";
import { render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function agent(id: string, name: string): DynamicIslandAgentIdentity {
  return { id, name, avatarSeed: id, avatarHue: null, avatarColor: null, avatarUrl: null };
}

function messageFrom(who: DynamicIslandAgentIdentity): DynamicIslandPresentation {
  return {
    serverId: "local",
    mode: "message",
    unreadCount: 1,
    message: { agent: who, messageId: `m-${who.id}`, text: "Done.", createdAt: "2026-11-29T11:03:00.000Z" },
  };
}

function names(container: HTMLElement): { text: string; outgoing: boolean; phase: string | null }[] {
  return [...container.querySelectorAll<HTMLElement>(".dynamic-island-surface-compact-name")].map((name) => ({
    text: name.textContent ?? "",
    outgoing: name.classList.contains("dynamic-island-surface-compact-name-outgoing"),
    phase: name.getAttribute("data-name-phase"),
  }));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the agent name in the compact island", () => {
  it("fades the old name out over the new one when another agent takes the pill", async () => {
    const [presentation, setPresentation] = createSignal(messageFrom(agent("notes", "Notes")));
    const { container } = render(() => (
      <OpenBotDynamicIsland presentation={presentation()} state="compact" onStateChange={vi.fn()} onAction={vi.fn()} />
    ));
    expect(names(container)).toEqual([{ text: "Notes", outgoing: false, phase: "initial" }]);

    setPresentation(messageFrom(agent("launch", "Launch")));
    await Promise.resolve();
    expect(names(container)).toEqual([
      { text: "Launch", outgoing: false, phase: "update" },
      { text: "Notes", outgoing: true, phase: null },
    ]);
    const outgoing = container.querySelector(".dynamic-island-surface-compact-name-outgoing");
    expect(outgoing?.getAttribute("aria-hidden")).toBe("true");

    vi.advanceTimersByTime(400);
    await Promise.resolve();
    expect(names(container)).toEqual([{ text: "Launch", outgoing: false, phase: "update" }]);
  });

  it("keeps the same name still when the same agent sends another message", async () => {
    const notes = agent("notes", "Notes");
    const [presentation, setPresentation] = createSignal(messageFrom(notes));
    const { container } = render(() => (
      <OpenBotDynamicIsland presentation={presentation()} state="compact" onStateChange={vi.fn()} onAction={vi.fn()} />
    ));
    setPresentation({ ...messageFrom(notes), unreadCount: 2 });
    await Promise.resolve();
    expect(names(container)).toEqual([{ text: "Notes", outgoing: false, phase: "initial" }]);
  });
});
