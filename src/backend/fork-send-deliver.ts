/**
 * Fork (docs/fork/FEATURES.md #141): how `openbot.send_message` reaches a busy recipient.
 * `steer` joins the recipient's running turn, as the user's click on Steer does (when that turn takes
 * messages); `queue` waits until the turn ends. Every send steers unless its sender asks for `queue`:
 * Elias, 30 Nov 2026, "why is it not doing the same result as me when I click Steer?".
 */

const SEND_DELIVER_MODES = ["steer", "queue"] as const;
export type SendDeliver = (typeof SEND_DELIVER_MODES)[number];

export function isSendDeliver(value: unknown): value is SendDeliver {
  return value === "steer" || value === "queue";
}

export function forkSendDeliver(deliver: SendDeliver | undefined): SendDeliver {
  return deliver ?? "steer";
}
