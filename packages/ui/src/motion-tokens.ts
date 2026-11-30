/** JS mirror of the `--motion-*` tokens in packages/brand/src/tokens.css, for WAAPI callers. */
export const MOTION = {
  inFastMs: 150,
  inMs: 200,
  inSlowMs: 250,
  outFastMs: 120,
  outMs: 150,
  outSlowMs: 200,
  easeEnter: "cubic-bezier(0.23, 1, 0.32, 1)",
  easeExit: "cubic-bezier(0.4, 0, 1, 1)",
  easeMove: "cubic-bezier(0.32, 0.72, 0, 1)",
  shiftSmPx: 4,
  shiftPx: 8,
  scaleFrom: 0.97,
} as const;

/** One frame of a 60 fps recording, the unit the planner timings were measured in. */
export const FRAME_MS = 1000 / 60;

/**
 * Planner motion, measured frame by frame on Woday's videos (lab RE-woday REPORT.md §3b). Mirrors the
 * `--motion-popover-*`, `--motion-collapse*`, … tokens in packages/brand/src/tokens.css. The eases were fitted
 * to the per-frame steps in the video notes (group collapse 18, 47, 62, 27, 17, 3, 2 px; filter bar 8, 3, 2, 1 px;
 * toast opacity steps; edge panel exit 2, 7, 9 … 55 px, which the exit ease already matches).
 */
export const PLANNER_MOTION = {
  /** #4 Popover grows from its pointer tip: 5–7 frames, opacity done in about 4, no overshoot, no exit. */
  popoverInMs: 100,
  popoverFadeMs: 67,
  popoverScaleFrom: 0.5,
  popoverOpacityFrom: 0.35,
  /** The large correction card: 10 frames from 0.1. */
  popoverLargeInMs: 167,
  popoverLargeScaleFrom: 0.1,
  /** A softer tail than the enter ease, so the big card is still settling at frame 10 as Woday's does. */
  easePopoverLarge: "cubic-bezier(0.215, 0.61, 0.355, 1)",
  /** #2 Fused tab indicator: 5 frames whatever the distance. */
  tabIndicatorMs: 83,
  /** #3 Tab content cross-blur: the new content rises 12 px and sharpens from a 6 px blur. */
  crossBlurMs: 180,
  crossBlurOutMs: 100,
  crossBlurPx: 6,
  crossBlurRisePx: 12,
  /** Ease-out with a long, visible tail (Woday's rows still move 6 px in the last frames). */
  easeCrossBlur: "cubic-bezier(0.25, 0.46, 0.45, 0.94)",
  /** #5 Screen-edge panel: 16 frames in (translate only), 13 frames out with the exit ease. */
  edgePanelInMs: 267,
  edgePanelOutMs: 220,
  /** #6 In-window side pane: fades in place, closes in about 40 ms, an item swap cross-fades. */
  paneFadeMs: 80,
  paneOpacityFrom: 0.3,
  paneCloseMs: 40,
  paneSwapMs: 100,
  /** #7 Group collapse: the groups below slide in 8 frames while the rows fade in 4. */
  collapseMs: 133,
  collapseFadeMs: 67,
  easeCollapse: "cubic-bezier(0.45, 0.25, 0.05, 1)",
  /** #8 Filter bar: the content is pushed 14 px in 5 frames, the pills fade in 3. */
  filterRevealMs: 83,
  filterRevealPx: 14,
  filterPillsMs: 50,
  easeReveal: "cubic-bezier(0, 0.1, 0.15, 1)",
  /** #9 Checkbox fill: 4 frames; the strike-through and the parent's pie change on the click frame. */
  checkFillMs: 67,
  /** #10 Pending answer pill: fades in over 8–13 frames, swaps to the answer in 1. */
  skeletonFadeMs: 167,
  /** #11 Toast: fades in place from 45 % in 8 frames, no slide or scale. */
  toastFadeMs: 133,
  toastFadeFrom: 0.45,
  easeToast: "cubic-bezier(0, 0.4, 0.45, 1)",
  /**
   * #1 The ⌥Space launcher (fork "⌥Space launcher"): in 7 frames with opacity 25, 45, 65, 80, 90, 95, 100 % (an
   * ease-out quad fits it within 3 %), scale 0.975 → 1, blurred for the first 2 frames; out in 6 frames to 0.95
   * with the blur rising.
   */
  launcherInMs: 117,
  launcherOutMs: 100,
  launcherScaleFrom: 0.975,
  launcherScaleOut: 0.95,
  launcherBlurPx: 6,
  /** The first 2 of the 7 frames are blurred. */
  launcherBlurShare: 0.28,
  easeLauncher: "cubic-bezier(0.25, 0.46, 0.45, 0.94)",
} as const;
