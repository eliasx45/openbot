import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { ComposerStackCard } from "./ComposerStackCard";

/** An animation that Presence waits for until `finish` is called. */
function pendingAnimation() {
  let finish = () => {};
  const finished = new Promise<Animation>((done) => {
    finish = () => done(animation);
  });
  const double = { currentTime: 0, finished, effect: { getComputedTiming: () => ({ endTime: 150 }) } };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double with the Animation members Presence reads.
  const animation = double as unknown as Animation;
  return { animation, finish };
}

function mount(initial: string | undefined) {
  const [when, setWhen] = createSignal(initial);
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      ComposerStackCard<string>({
        get when() {
          return when();
        },
        children: (value) => {
          const element = document.createElement("p");
          element.className = "content";
          element.textContent = value();
          return element;
        },
      }),
    container,
  );
  flush();
  const card = () => container.querySelector<HTMLElement>(".composer-stack-card");
  return {
    card,
    set: (value: string | undefined) => {
      setWhen(() => value);
      flush();
    },
    dispose: () => {
      dispose();
      container.remove();
    },
  };
}

/** Presence reads the exit in the next frame; then its promise settles. */
const settle = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));

describe("ComposerStackCard", () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => cleanup?.());

  it("keeps the card and its last value while its exit plays, then unmounts it", async () => {
    const view = mount("Codex is offline");
    cleanup = view.dispose;
    const card = view.card();
    expect(card?.dataset.presence).toBe("open");
    expect(card?.dataset.open).toBe("true");
    const exit = pendingAnimation();
    if (card) card.getAnimations = () => [exit.animation];

    view.set(undefined);
    expect(view.card()).toBe(card);
    expect(card?.dataset.presence).toBe("closed");
    expect(card?.dataset.open).toBe("false");
    expect(card?.getAttribute("aria-hidden")).toBe("true");
    expect(card?.textContent).toBe("Codex is offline");

    await settle();
    expect(view.card()).toBe(card);
    exit.finish();
    await settle();
    flush();
    expect(view.card()).toBeNull();
  });

  it("opens again in place when it comes back during its exit", () => {
    const view = mount("First");
    cleanup = view.dispose;
    const card = view.card();
    if (card) card.getAnimations = () => [pendingAnimation().animation];
    view.set(undefined);
    view.set("Second");
    expect(view.card()).toBe(card);
    expect(card?.dataset.presence).toBe("open");
    expect(card?.textContent).toBe("Second");
  });

  it("is not mounted while closed", () => {
    const view = mount(undefined);
    cleanup = view.dispose;
    expect(view.card()).toBeNull();
    view.set("Shown");
    expect(view.card()?.textContent).toBe("Shown");
  });
});

describe("composer stack styles", () => {
  const css = readFileSync(resolve(__dirname, "styles/composer-stack.css"), "utf8");

  it("moves cards with transform and opacity only, never their height", () => {
    const cardRules = css.match(/\.composer-stack-card[^{]*\{[^}]*\}/gu) ?? [];
    expect(cardRules.length).toBeGreaterThan(0);
    for (const rule of cardRules) expect(rule).not.toMatch(/grid-template-rows|margin-top var|height var/u);
    expect(css).toMatch(/\.composer-stack-card\[data-presence="closed"\]\s*\{[^}]*opacity: 0;/u);
  });

  it("draws quote notes as a row of the stack, not a card in a card", () => {
    const rule = css.match(/\.composer-stack \.composer-selection-notes \{[^}]*\}/u)?.[0] ?? "";
    expect(rule).toMatch(/border-radius: 0;/u);
    expect(rule).toMatch(/box-shadow: none;/u);
    expect(rule).toMatch(/margin: 0;/u);
  });
});
