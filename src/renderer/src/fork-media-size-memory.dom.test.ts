import {
  parseRememberedSizes,
  rememberedMediaSize,
  rememberMediaSize,
} from "@openbot/ui/features/conversation/media-size-memory";
import { describe, expect, it, vi } from "vitest";

describe("image sizes kept across restarts, so an image keeps its room before it loads", () => {
  it("reads only well-formed sizes", () => {
    const sizes = parseRememberedSizes(
      JSON.stringify([["a", { width: 1280, height: 800 }], ["b", { width: 0, height: 5 }], ["c"], 7]),
    );
    expect([...sizes]).toEqual([["a", { width: 1280, height: 800 }]]);
    expect(parseRememberedSizes("not json").size).toBe(0);
    expect(parseRememberedSizes(null).size).toBe(0);
  });

  it("remembers a size at once and saves it for the next start", () => {
    vi.useFakeTimers();
    rememberMediaSize("image-1", { width: 640, height: 480 });
    expect(rememberedMediaSize("image-1")).toEqual({ width: 640, height: 480 });
    vi.runAllTimers();
    const saved = parseRememberedSizes(localStorage.getItem("openbot.media-sizes.v1"));
    expect(saved.get("image-1")).toEqual({ width: 640, height: 480 });
    vi.useRealTimers();
  });
});
