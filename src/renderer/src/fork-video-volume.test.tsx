// Fork (docs/fork/FEATURES.md #192 "Video volume slider"): the speaker of a chat video has a volume
// slider; mute keeps the level for unmute; the wheel sets it; every video and the next start get it.
import { AttachmentCards } from "@openbot/ui/features/conversation/AttachmentCards";
import { setVideoVolume } from "@openbot/ui/features/conversation/video-volume";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { beforeEach, expect, it, vi } from "vitest";

const STORAGE_KEY = "openbot.videoVolume.v1";

const clip = {
  id: "clip",
  name: "clip.mp4",
  size: 16.4 * 1024 * 1024,
  kind: "file",
  mimeType: "video/mp4",
  previewKind: "none",
  previewUrl: "openbot-attachment://file/clip",
} as const;

function show() {
  render(() => <AttachmentCards attachments={[clip]} onPreview={vi.fn()} onAction={vi.fn()} />);
  flush();
  // The video of the player on screen.
  const video = () => {
    const element = document.querySelector("video");
    if (!element) throw new Error("no video");
    return element;
  };
  return {
    video,
    // The bar of a chat card is out of the accessibility tree until the card opens it (`hidden: true`).
    slider: () => screen.getByRole("slider", { name: "Volume", hidden: true }),
    speaker: () => screen.getByRole("button", { name: /^(Mute|Unmute) video$/u, hidden: true }),
  };
}

/** Key presses as a person makes them: the slider takes one change per task, so each press is its own. */
async function key(target: () => HTMLElement, name: string, times = 1) {
  target().focus();
  flush();
  for (let index = 0; index < times; index += 1) {
    fireEvent.keyDown(target(), { key: name });
    fireEvent.keyUp(target(), { key: name });
    flush();
    await Promise.resolve();
  }
}

function click(element: HTMLElement) {
  fireEvent.click(element);
  flush();
}

const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");

beforeEach(() => {
  setVideoVolume(1);
  localStorage.clear();
  flush();
});

it("sets the volume live from the slider, shows the level on the speaker, and mutes at 0", async () => {
  const { video, slider, speaker } = show();
  expect(video().volume).toBe(1);
  expect(video().muted).toBe(false);
  expect(slider().getAttribute("aria-valuetext")).toBe("100%");

  await key(slider, "ArrowLeft", 4);
  expect(video().volume).toBeCloseTo(0.8);
  expect(slider().getAttribute("aria-valuetext")).toBe("80%");
  expect(speaker().getAttribute("data-level")).toBe("high");

  await key(slider, "ArrowLeft", 8);
  expect(video().volume).toBeCloseTo(0.4);
  expect(speaker().getAttribute("data-level")).toBe("low");

  await key(slider, "Home");
  expect(video().muted).toBe(true);
  expect(slider().getAttribute("aria-valuetext")).toBe("0%");
  expect(speaker().getAttribute("aria-label")).toBe("Unmute video");
  expect(speaker().getAttribute("data-level")).toBe("muted");
});

it("mutes and unmutes with the speaker, back to the last volume above 0", async () => {
  const { video, slider, speaker } = show();
  await key(slider, "ArrowLeft", 10);
  expect(video().volume).toBeCloseTo(0.5);

  click(speaker());
  expect(video().muted).toBe(true);
  expect(slider().getAttribute("aria-valuetext")).toBe("0%");
  click(speaker());
  expect(video().muted).toBe(false);
  expect(video().volume).toBeCloseTo(0.5);
  expect(slider().getAttribute("aria-valuetext")).toBe("50%");

  // The slider to 0 mutes; unmute goes back to 50 %, not to 0.
  await key(slider, "Home");
  expect(video().muted).toBe(true);
  click(speaker());
  expect(video().muted).toBe(false);
  expect(video().volume).toBeCloseTo(0.5);

  // The slider up from mute unmutes.
  click(speaker());
  await key(slider, "ArrowRight");
  expect(video().muted).toBe(false);
  expect(video().volume).toBeCloseTo(0.05);
});

it("sets the volume with the wheel over the speaker, and the chat does not scroll", async () => {
  const { video, slider, speaker } = show();
  await key(slider, "ArrowLeft", 10);
  // One mouse notch: 5 %. Down lowers, up raises.
  const scrolled = fireEvent.wheel(speaker(), { deltaY: 100 });
  flush();
  expect(scrolled).toBe(false);
  expect(video().volume).toBeCloseTo(0.45);
  fireEvent.wheel(speaker(), { deltaY: -100 });
  fireEvent.wheel(speaker(), { deltaY: -100 });
  flush();
  expect(video().volume).toBeCloseTo(0.55);
  // A trackpad: small steps.
  fireEvent.wheel(speaker(), { deltaY: -4 });
  flush();
  expect(video().volume).toBeCloseTo(0.56);
});

it("keeps the volume for the next video and over a restart", async () => {
  const first = show();
  await key(first.slider, "ArrowLeft", 7);
  click(first.speaker());
  expect(stored()).toEqual({ level: 0.65, muted: true });
  cleanup();

  // Another video in the chat starts with it.
  const second = show();
  expect(second.video().volume).toBeCloseTo(0.65);
  expect(second.video().muted).toBe(true);
  click(second.speaker());
  expect(stored()).toEqual({ level: 0.65, muted: false });
  cleanup();

  // A restart reads it back.
  vi.resetModules();
  const restarted = await import("@openbot/ui/features/conversation/video-volume");
  expect(restarted.videoVolume()).toEqual({ level: 0.65, muted: false });

  // A broken value gives the default.
  localStorage.setItem(STORAGE_KEY, "{oops");
  vi.resetModules();
  const fresh = await import("@openbot/ui/features/conversation/video-volume");
  expect(fresh.videoVolume()).toEqual({ level: 1, muted: false });
});
