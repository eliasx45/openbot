/**
 * Fork (docs/fork/FEATURES.md, "Test instances draw no screen overlays"): a test copy of OpenBot (any
 * unpackaged Electron run: `bun run dev`, the perf harness, a fixer's lab) shows no agent dock and no
 * Dynamic Island. Those windows float above every app at the same screen edge and notch as the live
 * app's, so two instances stacked their heads, bubbles and pills on each other: the head set flipped
 * between instances, a second column showed mid-screen, and the notch text swapped between agents.
 *
 * `OPENBOT_DEV_ABOVE_APPS=1` shows them again in a test instance that works on them.
 */
export const TEST_INSTANCE_ABOVE_APPS_ENV = "OPENBOT_DEV_ABOVE_APPS";

export function testInstanceHidesAboveApps(input: {
  packaged: boolean;
  environment: Readonly<Record<string, string | undefined>>;
}): boolean {
  if (input.packaged) return false;
  return input.environment[TEST_INSTANCE_ABOVE_APPS_ENV]?.trim() !== "1";
}

/** The window kind for the dock and the island: none in a test instance that did not opt in. */
export function forkAboveAppsWindowKind<Kind extends string>(
  kind: Kind | null,
  input: { packaged: boolean; environment: Readonly<Record<string, string | undefined>> },
): Kind | null {
  return testInstanceHidesAboveApps(input) ? null : kind;
}
