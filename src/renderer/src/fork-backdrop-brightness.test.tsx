import { render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setChatBackdrop } from "./chat-backdrop-preference";
import { WindowBackdrop } from "./features/window/WindowBackdrop";
import {
  BACKDROP_BRIGHTNESS_MAX,
  BACKDROP_BRIGHTNESS_MIN,
  trackBackdropLayer,
  useBackdropBrightnessChoice,
} from "./fork-backdrop-brightness";

const STORAGE_KEY = "openbot.fork.backdropBrightness";
const layerFilters = () =>
  [...document.querySelectorAll<HTMLElement>("[data-backdrop-layer]")].map((layer) => layer.style.filter);

afterEach(() => {
  useBackdropBrightnessChoice().changeEnd(100);
  window.localStorage.removeItem(STORAGE_KEY);
  vi.useRealTimers();
});

describe("backdrop brightness", () => {
  it("adds no filter at 100 %, so the backdrop looks as before", () => {
    const element = document.createElement("div");
    const untrack = trackBackdropLayer(element);
    expect(element.style.filter).toBe("");
    untrack();
  });

  it("applies each slider step to every backdrop layer at once, and a new layer takes it too", () => {
    vi.useFakeTimers();
    setChatBackdrop("pond");
    const view = render(() => <WindowBackdrop />);
    flush();
    const choice = useBackdropBrightnessChoice();
    choice.change(40);
    expect(layerFilters()).toEqual(["brightness(0.4)"]);
    choice.change(130);
    expect(layerFilters()).toEqual(["brightness(1.3)"]);

    setChatBackdrop("snowfall");
    flush();
    expect(layerFilters()).toEqual(["brightness(1.3)", "brightness(1.3)"]);
    view.unmount();
    setChatBackdrop(null);
  });

  it("follows the slider on a removed layer no more", () => {
    const element = document.createElement("div");
    const untrack = trackBackdropLayer(element);
    untrack();
    useBackdropBrightnessChoice().change(50);
    expect(element.style.filter).toBe("");
  });

  it("saves once the drag rests, not on every step, and at once on release", () => {
    vi.useFakeTimers();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const choice = useBackdropBrightnessChoice();
    for (let value = 100; value >= 20; value -= 5) choice.change(value);
    expect(setItem).not.toHaveBeenCalledWith(STORAGE_KEY, expect.anything());
    vi.advanceTimersByTime(300);
    expect(setItem.mock.calls.filter(([key]) => key === STORAGE_KEY)).toEqual([[STORAGE_KEY, "20"]]);

    choice.change(60);
    choice.changeEnd(70);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("70");
    vi.advanceTimersByTime(1_000);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("70");
    setItem.mockRestore();
  });

  it("keeps the value in its range", () => {
    const choice = useBackdropBrightnessChoice();
    choice.changeEnd(0);
    flush();
    expect(choice.brightness()).toBe(BACKDROP_BRIGHTNESS_MIN);
    choice.changeEnd(999);
    flush();
    expect(choice.brightness()).toBe(BACKDROP_BRIGHTNESS_MAX);
    choice.changeEnd(Number.NaN);
    flush();
    expect(choice.brightness()).toBe(100);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("reads the saved value when the window starts", async () => {
    window.localStorage.setItem(STORAGE_KEY, "35");
    vi.resetModules();
    const fresh = await import("./fork-backdrop-brightness");
    expect(fresh.useBackdropBrightnessChoice().brightness()).toBe(35);
    const element = document.createElement("div");
    fresh.trackBackdropLayer(element)();
    expect(element.style.filter).toBe("brightness(0.35)");
  });
});
