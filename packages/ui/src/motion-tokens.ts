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
