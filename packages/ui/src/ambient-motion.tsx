import type { JSX } from "@solidjs/web";
import { createContext, useContext } from "solid-js";

const AmbientMotionContext = createContext<() => boolean>(() => true);

export const AMBIENT_MOTION_PAUSED_ATTRIBUTE = "data-openbot-ambient-motion-paused";

export function AmbientMotion(props: { when: boolean; children: JSX.Element }): JSX.Element {
  return <AmbientMotionContext value={() => props.when}>{props.children}</AmbientMotionContext>;
}

export function useAmbientMotion(): () => boolean {
  return useContext(AmbientMotionContext);
}

/** A looping animation this close to the window's edge keeps running, so it is moving when it shows. */
const OFFSCREEN_MARGIN = "96px";
/** Above this many watched elements, the ones that left the document are dropped. */
const SWEEP_AT = 400;

type Styled = Element & ElementCSSInlineStyle;

function hasInlineStyle(element: Element): element is Styled {
  return "style" in element && element.style instanceof CSSStyleDeclaration;
}

function loopsForever(animation: Animation): boolean {
  return animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY;
}

/**
 * Fork (docs/fork/FEATURES.md, "Backdrop motion budget"): every CSS animation that loops forever
 * (spinners, working badges, pulses, shines) pauses while its element is out of view: scrolled away in
 * the chat or the sidebar, or clipped by a closed panel. It plays on from the same frame when it comes
 * back. The pause is an inline `animation-play-state`, set and removed only by this watcher, so the
 * stylesheet's own pauses (the ambient pause, reduced motion) keep working. Loops on `::before` and
 * `::after` are paused through the Web Animations API instead.
 */
export function pauseOffscreenLoops(root: Document = document): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  const watched = new Set<Element>();
  // Whether an animation name on a kind of element loops forever. Every streamed word, row and menu
  // starts an animation; after the first of a kind, this answers without asking the element.
  const loopsByKind = new Map<string, boolean>();
  const pausedPseudo = new Map<Element, Animation[]>();
  const pausedInline = new Set<Element>();

  const show = (element: Element) => {
    if (pausedInline.delete(element) && hasInlineStyle(element)) element.style.removeProperty("animation-play-state");
    for (const animation of pausedPseudo.get(element) ?? []) animation.play();
    pausedPseudo.delete(element);
  };
  const hide = (element: Element) => {
    if (hasInlineStyle(element) && !pausedInline.has(element) && element.style.animationPlayState === "") {
      element.style.animationPlayState = "paused";
      pausedInline.add(element);
    }
    if (pausedPseudo.has(element)) return;
    const loops = element
      .getAnimations({ subtree: true })
      .filter(
        (animation) =>
          animation.effect instanceof KeyframeEffect &&
          animation.effect.target === element &&
          animation.effect.pseudoElement !== null &&
          animation.playState === "running" &&
          loopsForever(animation),
      );
    for (const animation of loops) animation.pause();
    if (loops.length > 0) pausedPseudo.set(element, loops);
  };
  const forget = (element: Element) => {
    show(element);
    observer.unobserve(element);
    watched.delete(element);
  };
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.target.isConnected) forget(entry.target);
        else if (entry.isIntersecting) show(entry.target);
        else hide(entry.target);
      }
    },
    { rootMargin: OFFSCREEN_MARGIN },
  );
  const started = (event: AnimationEvent) => {
    const element = event.target;
    if (!(element instanceof Element) || watched.has(element)) return;
    const pseudo = event.pseudoElement === "" ? null : event.pseudoElement;
    const kind = `${event.animationName}|${pseudo ?? ""}|${element.localName}.${element.getAttribute("class") ?? ""}`;
    const known = loopsByKind.get(kind);
    if (known === false) return;
    if (known === true) {
      watch(element);
      return;
    }
    const animations = pseudo === null ? element.getAnimations() : element.getAnimations({ subtree: true });
    const loops = animations.some(
      (animation) =>
        animation instanceof CSSAnimation &&
        animation.animationName === event.animationName &&
        animation.effect instanceof KeyframeEffect &&
        animation.effect.target === element &&
        animation.effect.pseudoElement === pseudo &&
        loopsForever(animation),
    );
    if (loopsByKind.size > SWEEP_AT) loopsByKind.clear();
    loopsByKind.set(kind, loops);
    if (loops) watch(element);
  };
  const watch = (element: Element) => {
    if (watched.size >= SWEEP_AT) {
      for (const old of watched) if (!old.isConnected) forget(old);
    }
    watched.add(element);
    observer.observe(element);
  };
  root.addEventListener("animationstart", started, { capture: true, passive: true });
  return () => {
    root.removeEventListener("animationstart", started, { capture: true });
    for (const element of watched) show(element);
    observer.disconnect();
    watched.clear();
  };
}
