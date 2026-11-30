import { formerFirstKey, keepsViewOnResize } from "@openbot/ui/features/conversation/chat-resize-anchor";
import { describe, expect, it } from "vitest";

const view = { offset: 1000, size: 800 };

describe("which row size changes move the chat's scroll position instead of the view", () => {
  it("keeps the view when a newly drawn row starts above the middle of the view", () => {
    expect(keepsViewOnResize({ start: 1200, size: 300 }, view, { kind: "first" })).toBe(true);
    expect(keepsViewOnResize({ start: 1500, size: 300 }, view, { kind: "first" })).toBe(false);
  });

  it("keeps the view when a drawn row above the middle changes, also while scrolling up", () => {
    expect(keepsViewOnResize({ start: 600, size: 300 }, view, { kind: "unknown" })).toBe(true);
    expect(keepsViewOnResize({ start: 900, size: 500 }, view, { kind: "unknown" })).toBe(true);
  });

  it("lets a row that crosses the middle grow at its end, like a streamed reply", () => {
    expect(keepsViewOnResize({ start: 900, size: 1200 }, view, { kind: "unknown" })).toBe(false);
  });

  it("keeps the view when an image or diagram above the middle loads inside a tall row", () => {
    expect(keepsViewOnResize({ start: 400, size: 2000 }, view, { kind: "at", position: 450 })).toBe(true);
    expect(keepsViewOnResize({ start: 400, size: 2000 }, view, { kind: "at", position: 1600 })).toBe(false);
  });
});

describe("the row that was first before an older page loaded", () => {
  it("is the former first key when rows were added before it", () => {
    expect(formerFirstKey("c\nd\ne", "a\nb\nc\nd\ne")).toBe("c");
  });

  it("is none when the first row stays first or leaves the chat", () => {
    expect(formerFirstKey("c\nd", "c\nd\ne")).toBeUndefined();
    expect(formerFirstKey("c\nd", "a\nb\nd")).toBeUndefined();
    expect(formerFirstKey("", "a\nb")).toBeUndefined();
  });
});
