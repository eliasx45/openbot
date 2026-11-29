// Fork (docs/fork/FEATURES.md, "Side panel and shell motion"): switching file tabs in the side panel
// fades the new file in instead of flashing it. An HTML page stays hidden until it has loaded, so its
// blank frame never shows, then fades in; anything else fades in on the next frame.
import { MOTION } from "../../motion-tokens";
import { prefersReducedMotion } from "../../utils";

/** The longest an HTML page is waited for before it is shown anyway. */
export const SWITCH_LOAD_WAIT_MS = 600;

export function fadeInSwitchedContent(content: HTMLElement): () => void {
  if (prefersReducedMotion() || typeof content.animate !== "function") return () => {};
  let done = false;
  let animation: Animation | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: number | undefined;
  content.style.opacity = "0";
  const reveal = () => {
    if (done) return;
    done = true;
    stop();
    content.style.removeProperty("opacity");
    animation = content.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: MOTION.inFastMs,
      easing: MOTION.easeEnter,
    });
  };
  const loaded = (event: Event) => {
    if (event.target instanceof HTMLIFrameElement && event.target.matches(".chat-visual-frame")) reveal();
  };
  const stop = () => {
    content.removeEventListener("load", loaded, true);
    if (timer !== undefined) clearTimeout(timer);
    if (frame !== undefined) cancelAnimationFrame(frame);
  };
  content.addEventListener("load", loaded, true);
  frame = requestAnimationFrame(() => {
    frame = undefined;
    // Only an HTML page loads again on a switch; a kept PDF frame is already drawn.
    if (!content.querySelector("iframe.chat-visual-frame")) reveal();
    else timer = setTimeout(reveal, SWITCH_LOAD_WAIT_MS);
  });
  return () => {
    stop();
    if (!done) content.style.removeProperty("opacity");
    done = true;
    animation?.cancel();
  };
}
