import { createSignal } from "solid-js";

/**
 * Fork: the Backdrop brightness slider (docs/fork/FEATURES.md). 100 % is the backdrop as before.
 * Each backdrop layer of `WindowBackdrop` registers here, and a slider step writes
 * `filter: brightness(…)` on those few layer elements directly: no app re-render and no style pass
 * over the whole document (a custom property on the root would restyle every element per step).
 * Like the backdrop choice, the value belongs to this device, so it stays in browser storage. The
 * save waits until the slider rests (or is released), so a drag writes it once.
 */
const STORAGE_KEY = "openbot.fork.backdropBrightness";
export const BACKDROP_BRIGHTNESS_MIN = 10;
export const BACKDROP_BRIGHTNESS_MAX = 150;
const DEFAULT_BACKDROP_BRIGHTNESS = 100;
const SAVE_DELAY_MS = 300;

function clampBrightness(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_BACKDROP_BRIGHTNESS;
  return Math.min(BACKDROP_BRIGHTNESS_MAX, Math.max(BACKDROP_BRIGHTNESS_MIN, Math.round(value)));
}

/** Reading `window.localStorage` throws when the browser blocks storage, so it is read inside the guard. */
function readBrightness(): number {
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    return text === null ? DEFAULT_BACKDROP_BRIGHTNESS : clampBrightness(Number(text));
  } catch {
    return DEFAULT_BACKDROP_BRIGHTNESS;
  }
}

function saveBrightness(value: number): void {
  try {
    if (value === DEFAULT_BACKDROP_BRIGHTNESS) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, String(value));
  } catch {
    // The value still applies until the window reloads.
  }
}

/** The filter of a layer; none at 100 %, so the default adds no filter at all. */
function brightnessFilter(value: number): string {
  return value === DEFAULT_BACKDROP_BRIGHTNESS ? "" : `brightness(${value / 100})`;
}

const [brightness, setBrightness] = createSignal(
  typeof window === "undefined" ? DEFAULT_BACKDROP_BRIGHTNESS : readBrightness(),
);
const layers = new Set<HTMLElement>();
let applied = brightness();

function apply(value: number): void {
  applied = value;
  const filter = brightnessFilter(value);
  for (const layer of layers) layer.style.filter = filter;
}

/** A backdrop layer takes the current brightness now and follows the slider until it is removed. */
export function trackBackdropLayer(element: HTMLElement): () => void {
  layers.add(element);
  element.style.filter = brightnessFilter(applied);
  return () => {
    layers.delete(element);
  };
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function cancelSave(): void {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
}

function readStorageIntoBrightness(event: StorageEvent): void {
  if (event.key !== null && event.key !== STORAGE_KEY) return;
  const value = readBrightness();
  setBrightness(value);
  apply(value);
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", readStorageIntoBrightness);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", readStorageIntoBrightness);
    cancelSave();
  });
}

/** The Settings slider: each step applies at once; the save waits until the slider rests or is released. */
export function useBackdropBrightnessChoice() {
  const change = (value: number) => {
    const next = clampBrightness(value);
    setBrightness(next);
    apply(next);
    cancelSave();
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      saveBrightness(next);
    }, SAVE_DELAY_MS);
  };
  const changeEnd = (value: number) => {
    const next = clampBrightness(value);
    setBrightness(next);
    apply(next);
    cancelSave();
    saveBrightness(next);
  };
  return { brightness, change, changeEnd };
}
