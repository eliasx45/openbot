// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the panel's own motion (lab RE-woday REPORT.md
// §3 #1). In: 7 frames (117 ms), opacity 25 → 100 % with an ease-out quad, scale 0.975 → 1, blurred for the first
// 2 frames, no stagger. Out: 6 frames (100 ms), opacity → 0, scale → 0.95, the blur rising. Transform, opacity and
// filter only; with "Reduce motion" both are instant.

import { PLANNER_MOTION } from "../../../motion-tokens";
import { plannerMotionAllowed } from "../../../planner-motion/motion";

export function launcherEnter(panel: HTMLElement): Animation | null {
  for (const running of panel.getAnimations?.() ?? []) running.cancel();
  if (!plannerMotionAllowed(panel)) return null;
  const blur = `blur(${PLANNER_MOTION.launcherBlurPx}px)`;
  return panel.animate(
    [
      { opacity: 0, transform: `scale(${PLANNER_MOTION.launcherScaleFrom})`, filter: blur, offset: 0 },
      { filter: "blur(0px)", offset: PLANNER_MOTION.launcherBlurShare },
      { opacity: 1, transform: "none", filter: "blur(0px)", offset: 1 },
    ],
    { duration: PLANNER_MOTION.launcherInMs, easing: PLANNER_MOTION.easeLauncher },
  );
}

export function launcherExit(panel: HTMLElement): Animation | null {
  for (const running of panel.getAnimations?.() ?? []) running.cancel();
  if (!plannerMotionAllowed(panel)) return null;
  return panel.animate(
    [
      { opacity: 1, transform: "none", filter: "blur(0px)" },
      {
        opacity: 0,
        transform: `scale(${PLANNER_MOTION.launcherScaleOut})`,
        filter: `blur(${PLANNER_MOTION.launcherBlurPx}px)`,
      },
    ],
    { duration: PLANNER_MOTION.launcherOutMs, easing: PLANNER_MOTION.easeLauncher, fill: "forwards" },
  );
}
