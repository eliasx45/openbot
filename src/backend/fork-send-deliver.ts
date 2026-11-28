/**
 * Fork (docs/fork/FEATURES.md #141): how `openbot.send_message` reaches a busy recipient.
 * `steer` joins the recipient's running turn at its next tool step (when that turn takes messages);
 * `queue` waits until the turn ends. A request steers by default; information with expectsReply false,
 * such as a status ping, queues, so it does not pull the recipient off its work. The answer to a request
 * still steers, because the sender of the request waits for it, unless it is only a progress report.
 */

export const SEND_DELIVER_MODES = ["steer", "queue"] as const;
export type SendDeliver = (typeof SEND_DELIVER_MODES)[number];

export function isSendDeliver(value: unknown): value is SendDeliver {
  return value === "steer" || value === "queue";
}

export function forkSendDeliver(input: {
  deliver: SendDeliver | undefined;
  expectsReply: boolean | undefined;
  /** The request that this message answers, when it is a reply. */
  replyTo: string | null;
  /** The report status of a reply, such as "progress". */
  status: string | null;
}): SendDeliver {
  if (input.deliver) return input.deliver;
  if (input.expectsReply !== false) return "steer";
  return input.replyTo && input.status !== "progress" ? "steer" : "queue";
}
