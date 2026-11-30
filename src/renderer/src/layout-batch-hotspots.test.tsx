import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { createScrollFades } from "@openbot/ui/components/createScrollFades";
import { ChatScrollRail, type ChatScrollSection } from "@openbot/ui/features/conversation/ChatScrollRail";
import { ImageGallery } from "@openbot/ui/features/conversation/ImageLightbox";
import { MessageSelectionActions } from "@openbot/ui/features/conversation/SelectionActions";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { queueFrameBatch, queueFrameWrite } from "../../../packages/ui/src/frame-batch";

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("frame-batch 2-phase scheduler", () => {
  it("runs every Phase 1 read before any Phase 2 write and defers writes queued during flush to the next frame", async () => {
    const log: string[] = [];
    queueFrameBatch({
      read() {
        log.push("read:a");
        return () => {
          log.push("write:a");
          queueFrameWrite(() => log.push("next-frame-write"));
        };
      },
    });
    queueFrameBatch({
      read() {
        log.push("read:b");
        return () => log.push("write:b");
      },
    });

    await nextFrame();
    expect(log).toEqual(["read:a", "read:b", "write:a", "write:b"]);

    await nextFrame();
    expect(log).toEqual(["read:a", "read:b", "write:a", "write:b", "next-frame-write"]);
  });
});

describe("createScrollFades batching", () => {
  it("coalesces multiple measure calls into one animation frame and avoids sync layout reads", async () => {
    let scrollReads = 0;
    const scroller = document.createElement("div");
    let scrollTop = 0;
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get() {
        scrollReads += 1;
        return 1000;
      },
    });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    document.body.append(scroller);

    let dispose = () => {};
    let fades!: ReturnType<typeof createScrollFades>;
    createRoot((clean) => {
      dispose = clean;
      fades = createScrollFades();
      fades.bind(scroller);
      fades.measure();
      fades.measure();
      fades.remeasure();
    });

    // Zero synchronous reads during bind + repeated measure calls.
    expect(scrollReads).toBe(0);

    await nextFrame();
    expect(scrollReads).toBe(1);
    expect(fades.classes()).toEqual({ "scroll-fade-top": false, "scroll-fade-bottom": true });

    scrollTop = 120;
    fades.measure();
    await nextFrame();
    expect(scrollReads).toBe(2);
    expect(fades.classes()).toEqual({ "scroll-fade-top": true, "scroll-fade-bottom": true });

    fades.stop();
    dispose();
  });
});

describe("ChatScrollRail batched layout and deferred track scroll", () => {
  it("skips layout reads when fewer than two sections exist", async () => {
    const scroller = document.createElement("div");
    const clientHeightSpy = vi.fn(() => 500);
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: clientHeightSpy });
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 2000 });
    document.body.append(scroller);

    const [sections] = createSignal<ChatScrollSection[]>([{ key: "only", label: "Only", start: 0, row: 0 }]);
    const view = render(() => <ChatScrollRail scrollElement={() => scroller} sections={sections} onJump={vi.fn()} />);
    flush();
    await nextFrame();

    expect(clientHeightSpy).not.toHaveBeenCalled();
    expect(view.queryByRole("navigation")).toBeNull();
  });

  it("mounts rail in Frame 1 without sync track layout and defers track scrollHeight check to Frame 2", async () => {
    const scroller = document.createElement("div");
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(scroller, "scrollTop", { configurable: true, value: 0, writable: true });
    document.body.append(scroller);

    let trackScrollReads = 0;
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      if (this === scroller) return 2400;
      trackScrollReads += 1;
      return 100;
    });

    const sections: ChatScrollSection[] = [
      { key: "q1", label: "First question", start: 0, row: 0 },
      { key: "q2", label: "Second question", start: 900, row: 4 },
      { key: "q3", label: "Third question", start: 1800, row: 8 },
    ];
    const view = render(() => (
      <ChatScrollRail scrollElement={() => scroller} sections={() => sections} onJump={vi.fn()} />
    ));
    flush();

    // Frame 1: reads scroller and shows rail; track scroll-into-view is queued for Frame 2 (not sync in setRail).
    await nextFrame();
    expect(view.getByRole("navigation")).toBeInTheDocument();
    expect(view.getByRole("button", { name: "First question" }).getAttribute("aria-current")).toBe("location");
    expect(trackScrollReads).toBe(0);

    // Track scrollHeight check runs cleanly on Frame 2.
    await nextFrame();
    expect(trackScrollReads).toBe(1);
  });
});

describe("ImageGallery ResizeObserver width delivery", () => {
  it("avoids synchronous clientWidth read on mount and sizes from ResizeObserver contentRect", () => {
    const instances: MockResizeObserver[] = [];
    const observed: Element[] = [];
    class MockResizeObserver implements ResizeObserver {
      callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        instances.push(this);
      }
      observe(target: Element) {
        observed.push(target);
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    const clientWidthSpy = vi.fn(() => 480);
    const images: AttachmentSummary[] = [
      {
        id: "img-1",
        name: "one.png",
        size: 1024,
        kind: "image",
        mimeType: "image/png",
        previewKind: "image",
        previewUrl: "data:image/png;base64,AA==",
        width: 800,
        height: 600,
      },
      {
        id: "img-2",
        name: "two.png",
        size: 1024,
        kind: "image",
        mimeType: "image/png",
        previewKind: "image",
        previewUrl: "data:image/png;base64,AA==",
        width: 800,
        height: 600,
      },
    ];

    const view = render(() => <ImageGallery images={images} onOpen={vi.fn()} />);
    const gallery = view.getByRole("list");
    Object.defineProperty(gallery, "clientWidth", { configurable: true, get: clientWidthSpy });
    flush();

    expect(clientWidthSpy).not.toHaveBeenCalled();
    expect(observed).toContain(gallery);

    const observer = instances[0];
    expect(observer).toBeDefined();
    if (observer) {
      const boxSize: ResizeObserverSize = { blockSize: 200, inlineSize: 480 };
      const entry: ResizeObserverEntry = {
        target: gallery,
        contentRect: new DOMRectReadOnly(0, 0, 480, 200),
        borderBoxSize: [boxSize],
        contentBoxSize: [boxSize],
        devicePixelContentBoxSize: [boxSize],
      };
      observer.callback([entry], observer);
      flush();
    }

    expect(Number.parseFloat(gallery.style.height || "0")).toBeGreaterThan(0);
    vi.unstubAllGlobals();
  });
});

describe("MessageSelectionActions outside-conversation pointer guard", () => {
  it("does not query window.getSelection when clicking a sidebar chat button", () => {
    const getSelectionSpy = vi.spyOn(window, "getSelection");
    render(() => (
      <>
        <aside class="sidebar">
          <button type="button" class="sidebar-agent-button">
            Chat A
          </button>
        </aside>
        <div class="conversation-scroll">
          <p data-selection-message-id="m1">Hello world</p>
        </div>
        <MessageSelectionActions contextKey="chat-a" disabled={false} onSend={vi.fn(async () => true)} />
      </>
    ));
    flush();
    getSelectionSpy.mockClear();

    const sidebarButton = screen.getByRole("button", { name: "Chat A" });
    fireEvent.pointerDown(sidebarButton, { button: 0 });
    fireEvent.pointerUp(sidebarButton, { button: 0 });

    expect(getSelectionSpy).not.toHaveBeenCalled();
  });
});
