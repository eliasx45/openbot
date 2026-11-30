import { describe, expect, it } from "vitest";
import { createAnswerStartPlacement } from "./answer-start-placement";

function scroller(view: number, content: () => number) {
  const element = document.createElement("div");
  let top = 0;
  Object.defineProperty(element, "clientHeight", { get: () => view });
  Object.defineProperty(element, "scrollHeight", { get: () => Math.max(view, content()) });
  Object.defineProperty(element, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, Math.max(view, content()) - view));
    },
  });
  return element;
}

function setup(options: { replyStart: number; content: () => number }) {
  const frames: (() => void)[] = [];
  const state = { stick: true, leftLatest: false, followed: 0, placed: 0 };
  const element = scroller(700, options.content);
  const placement = createAnswerStartPlacement<HTMLDivElement>({
    scrollElement: () => element,
    offset: () => options.replyStart,
    readerMoved: () => false,
    cardWaits: () => false,
    readerLeftLatest: () => state.leftLatest,
    stickToLatest: () => state.stick,
    canFollow: () => true,
    leaveLatest: () => {
      state.stick = false;
      state.leftLatest = true;
    },
    returnToLatest: () => {
      state.stick = true;
      state.leftLatest = false;
    },
    follow: (target) => {
      state.followed += 1;
      target.scrollTop = target.scrollHeight - target.clientHeight;
    },
    placed: () => {
      state.placed += 1;
    },
    now: () => 0,
    requestFrame: (run) => frames.push(run),
    cancelFrame: () => undefined,
  });
  const nextFrame = () => frames.shift()?.();
  return { element, placement, state, frames, nextFrame };
}

describe("answer start placement (hyper-smooth Claude replies)", () => {
  it("places a tall reply at its start in the same layout that draws it, before any frame callback", () => {
    let content = 900;
    const { element, placement, state, frames } = setup({ replyStart: 500, content: () => content });
    element.scrollTop = 200;
    placement.show("reply");
    content = 1700; // the reply's row is laid out
    expect(placement.place(element)).toBe(true);
    expect(element.scrollTop).toBe(500);
    expect(state.stick).toBe(false);
    // No frame ran: the view never shows the reply drawn but unplaced.
    expect(frames).toHaveLength(1);
  });

  it("keeps the chat at the latest for a reply that fits, in the same layout", () => {
    let content = 900;
    const { element, placement, state } = setup({ replyStart: 860, content: () => content });
    element.scrollTop = 200;
    placement.show("reply");
    content = 960;
    expect(placement.place(element)).toBe(true);
    expect(element.scrollTop).toBe(260);
    expect(state.stick).toBe(true);
    expect(state.followed).toBe(1);
  });

  it("goes back to the latest when the reply's measured height turns out to fit in the same frame", () => {
    let content = 900;
    const { element, placement, state } = setup({ replyStart: 600, content: () => content });
    element.scrollTop = 200;
    placement.show("reply");
    content = 1600; // estimated height: taller than the room
    placement.place(element);
    expect(state.stick).toBe(false);
    content = 1100; // measured: start 600 is below the new max scroll (400)
    placement.place(element);
    expect(state.stick).toBe(true);
    expect(element.scrollTop).toBe(400);
  });

  it("ends at the next frame and then settles a reply that opened at its start", () => {
    const content = 1700;
    const { element, placement, nextFrame, frames } = setup({ replyStart: 500, content: () => content });
    placement.show("reply");
    placement.place(element);
    nextFrame();
    expect(placement.pending()).toBe(false);
    expect(placement.place(element)).toBe(false);
    element.scrollTop = 520; // a row above found its height
    expect(frames).toHaveLength(1);
    nextFrame();
    expect(element.scrollTop).toBe(500);
  });

  it("places from the frame callback when no layout ran", () => {
    const { element, placement, nextFrame, state } = setup({ replyStart: 500, content: () => 1700 });
    placement.show("reply");
    nextFrame();
    expect(element.scrollTop).toBe(500);
    expect(state.stick).toBe(false);
  });
});
