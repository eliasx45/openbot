/**
 * Fork (docs/fork/FEATURES.md #192 "Video volume slider"): one volume for every chat video. A change in
 * one player (slider, wheel, mute) reaches every player, and the next start reads it back. The level is
 * the last volume above 0; mute keeps it, so unmute goes back to it.
 */

import { isBoolean, isDynamicRecord, isNumber } from "@openbot/contracts/runtime-values";
import { createSignal } from "solid-js";

export interface VideoVolume {
  /** 0–1, never 0: the volume that unmute gives back. */
  level: number;
  muted: boolean;
}

const STORAGE_KEY = "openbot.videoVolume.v1";
const DEFAULT_VOLUME: VideoVolume = { level: 1, muted: false };
/** A volume under this is "0": the player mutes and keeps the level of before. */
const SILENT = 0.005;

/** Keys a focused volume slider keeps: the full-screen review's frame keys leave them to it. */
const VOLUME_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

const clampLevel = (value: number) => Math.min(1, Math.max(0, value));
const round = (value: number) => Math.round(value * 100) / 100;

function readStored(): VideoVolume {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null");
    if (!isDynamicRecord(value)) return DEFAULT_VOLUME;
    const { level, muted } = value;
    if (!isNumber(level) || !Number.isFinite(level) || level < SILENT || !isBoolean(muted)) return DEFAULT_VOLUME;
    return { level: round(clampLevel(level)), muted };
  } catch {
    return DEFAULT_VOLUME;
  }
}

/** The newest value, also before the signal shows it: two wheel steps in one task both count. */
let latest = readStored();
const [volume, setStoredVolume] = createSignal<VideoVolume>(latest);

function store(next: VideoVolume): void {
  if (latest.level === next.level && latest.muted === next.muted) return;
  latest = next;
  setStoredVolume(next);
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Private mode or a full store: the volume lasts for this session only.
  }
}

/** The shared volume (a signal: players and their sliders follow it). */
export const videoVolume = volume;

/** The newest volume, for a step that starts from it (not tracked). */
export function currentVideoVolume(): VideoVolume {
  return latest;
}

/** What the slider shows and the element plays: 0 when muted. */
export function audibleVolume(value: VideoVolume): number {
  return value.muted ? 0 : value.level;
}

/**
 * Sets the volume from the slider, the wheel or the keys. 0 mutes and keeps `restore` (the level the
 * gesture started from), so unmute after a drag to 0 goes back to where the drag began.
 */
export function setVideoVolume(value: number, restore?: number): void {
  const next = round(clampLevel(value));
  if (next < SILENT) {
    const kept = restore !== undefined && restore >= SILENT ? round(clampLevel(restore)) : latest.level;
    store({ level: kept, muted: true });
    return;
  }
  store({ level: next, muted: false });
}

export function toggleVideoMute(): void {
  store({ level: latest.level, muted: !latest.muted });
}

/** Volume steps for the wheel: one mouse notch is 5 %, a trackpad moves in 1 % steps. */
export function wheelVolumeStep(event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">): number {
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? -event.deltaX : -event.deltaY;
  if (delta === 0) return 0;
  const pixels = event.deltaMode === 1 ? delta * 40 : event.deltaMode === 2 ? delta * 400 : delta;
  const step = Math.min(0.05, Math.max(0.01, Math.abs(pixels) / 1000));
  return Math.sign(pixels) * step;
}

/** Puts the shared volume on a video element. */
export function applyVideoVolume(video: HTMLVideoElement, value: VideoVolume): void {
  if (video.volume !== value.level) video.volume = value.level;
  if (video.muted !== value.muted) video.muted = value.muted;
}

/**
 * True for an arrow, Home, End or Page key on a volume slider that the keyboard focused (Tab). A slider
 * the pointer focused (a click or a drag) leaves the keys to the player, so ← → still step frames.
 */
export function isVolumeSliderKey(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement) || !VOLUME_KEYS.has(event.key) || !target.closest(".media-volume")) return false;
  try {
    return target.matches(":focus-visible");
  } catch {
    return false;
  }
}
