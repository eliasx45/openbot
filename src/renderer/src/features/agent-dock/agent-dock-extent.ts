import type { AgentDockExtent } from "@openbot/contracts/ipc";

/**
 * Fork (docs/fork/FEATURES.md, "Agent dock window keeps still"): the extent the dock asks for while the
 * pointer is on it: the fitted one, never smaller than the last one sent. A hover no longer grows the
 * window to full size, and leaving a bubble does not shrink it under the pointer.
 */
export function heldDockExtent(last: AgentDockExtent | null, fitted: AgentDockExtent | null): AgentDockExtent | null {
  if (last === null || fitted === null) return null;
  return {
    inward: Math.max(last.inward, fitted.inward),
    above: Math.max(last.above, fitted.above),
    below: Math.max(last.below, fitted.below),
  };
}
