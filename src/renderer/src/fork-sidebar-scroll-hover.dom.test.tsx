import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { SIDEBAR_SCROLLING_ATTRIBUTE } from "@openbot/ui/features/sidebar/sidebar-scope";
import { render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { describe, expect, it } from "vitest";

// Fork (docs/fork/FEATURES.md, "Sidebar updates cost near zero while bots stream"): rows that passed under
// a still pointer while the sidebar scrolled each swapped their frozen face for a live one and back (two
// avatar mounts per row per frame, the bulk of every scroll frame). A scrolling list starts no hover face.

function hoverAvatar(scrolling: boolean) {
  const { container } = render(() => (
    <div {...(scrolling ? { [SIDEBAR_SCROLLING_ATTRIBUTE]: "" } : {})}>
      <button type="button">
        <AgentAvatar
          agent={{ avatarSeed: "vegapunk", avatarHue: null, avatarColor: null, avatarUrl: null }}
          eyeScale={1}
          motion="idle"
          transition="cut"
        />
      </button>
    </div>
  ));
  flush();
  const face = () => container.querySelector("[data-avatar] .bloub-avatar-svg");
  const before = face();
  screen.getByRole("button").dispatchEvent(new PointerEvent("pointerenter"));
  flush();
  return { before, after: face() };
}

describe("hover faces in a scrolling sidebar", () => {
  it("swap in the live face on hover when the list is still", () => {
    const { before, after } = hoverAvatar(false);
    expect(before).not.toBeNull();
    expect(after).not.toBe(before);
  });

  it("keep the frozen face while the list scrolls", () => {
    const { before, after } = hoverAvatar(true);
    expect(before).not.toBeNull();
    expect(after).toBe(before);
  });
});
