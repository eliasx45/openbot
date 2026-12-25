import { createEffect } from "solid-js";
import { useAmbientMotion } from "../../ambient-motion";
import { documentColorScheme } from "../../document-color-scheme";
import { REDUCED_MOTION_QUERY } from "../../utils";
import { useBackdropMotion } from "./backdrop-motion";
import { CHAT_BACKDROP_BASE, type ChatBackdropScene, paintChatBackdrop } from "./chat-backdrop";

const CELL = 6;
const FRAME_MS = 50;
const STILL_TIME = 42;

export function ChatBackdrop(props: { scene: ChatBackdropScene; onReady?: () => void }) {
  let host: HTMLDivElement | undefined;
  let canvas: HTMLCanvasElement | undefined;
  const backdrop = useBackdropMotion();
  const ambient = useAmbientMotion();
  const motion = () => backdrop() && ambient();
  let moving = true;
  let motionChanged = () => {};
  createEffect(motion, (on) => {
    moving = on;
    motionChanged();
  });
  createEffect(
    () => ({ scene: props.scene, dark: documentColorScheme() === "dark" }),
    ({ scene, dark }) => {
      const box = host;
      const context = canvas?.getContext("2d");
      if (!box || !canvas || !context) return;
      const element = canvas;
      const reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY);
      const start = performance.now();
      let width = 0;
      let height = 0;
      let visible = true;
      let request = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let last = Number.NEGATIVE_INFINITY;
      // Time the scene rested (scrolling, heavy work, window out of focus): the scene's clock stops
      // with it, so it moves on from the frame it showed instead of jumping ahead.
      let rested = 0;
      let restingSince: number | null = null;

      const sceneTime = (now: number) => {
        if (reducedMotion.matches) return STILL_TIME;
        const resting = restingSince === null ? 0 : now - restingSince;
        return (now - start - rested - resting) / 1000;
      };
      const paint = (now: number) => {
        if (width === 0 || height === 0) return;
        paintChatBackdrop(context, { scene, width, height, time: sceneTime(now), dark });
      };
      const tick = (now: number) => {
        request = 0;
        last = now;
        paint(now);
        schedule();
      };
      const stop = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        if (request !== 0) window.cancelAnimationFrame(request);
        request = 0;
      };
      // A timer wakes the loop once per frame of the budget, and the paint waits for the display's
      // next frame: nothing runs on the display frames in between.
      function schedule(): void {
        const runs = visible && moving && !reducedMotion.matches;
        const now = performance.now();
        if (!runs) {
          stop();
          restingSince ??= now;
          return;
        }
        if (restingSince !== null) {
          rested += now - restingSince;
          restingSince = null;
        }
        if (timer !== undefined || request !== 0) return;
        timer = setTimeout(
          () => {
            timer = undefined;
            request = window.requestAnimationFrame(tick);
          },
          Math.max(0, FRAME_MS - (now - last)),
        );
      }
      const resize = () => {
        const nextWidth = Math.max(1, Math.ceil(box.clientWidth / CELL));
        const nextHeight = Math.max(1, Math.ceil(box.clientHeight / CELL));
        if (nextWidth === width && nextHeight === height) return;
        width = nextWidth;
        height = nextHeight;
        element.width = width;
        element.height = height;
        element.style.width = `${width * CELL}px`;
        element.style.height = `${height * CELL}px`;
        paint(performance.now());
      };
      const reducedMotionChanged = () => {
        paint(performance.now());
        schedule();
      };

      const sizes = new ResizeObserver(resize);
      sizes.observe(box);
      const presence = new IntersectionObserver(([entry]) => {
        visible = entry?.isIntersecting ?? false;
        schedule();
      });
      presence.observe(box);
      reducedMotion.addEventListener("change", reducedMotionChanged);
      motionChanged = schedule;
      resize();

      schedule();
      props.onReady?.();
      return () => {
        motionChanged = () => {};
        stop();
        sizes.disconnect();
        presence.disconnect();
        reducedMotion.removeEventListener("change", reducedMotionChanged);
      };
    },
  );
  return (
    <div
      ref={(element) => {
        host = element;
      }}
      class="chat-backdrop"
      style={{ "background-color": CHAT_BACKDROP_BASE[props.scene][documentColorScheme()] }}
      aria-hidden="true"
    >
      <canvas
        ref={(element) => {
          canvas = element;
        }}
      />
    </div>
  );
}
