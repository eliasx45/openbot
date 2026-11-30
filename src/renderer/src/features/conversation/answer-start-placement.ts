/**
 * Fork (docs/fork/FEATURES.md, "Hyper-smooth chat updates"): where a new reply at the end of the chat
 * lands. A reply taller than the space left below it opens at its start, else the chat stays at the
 * latest message.
 *
 * The placement runs at the next layout, in the frame that draws the reply: the conversation calls
 * `place` from its resize observer and from the virtualizer's measure (`pinConversationBottom`). Before,
 * it waited for the next animation frame and held the bottom pin meanwhile, so one frame showed the
 * reply drawn but not placed (the status line pushed down), then the chat jumped. Claude answers arrive
 * whole, so this happened on every Claude reply.
 */
export interface AnswerStartDeps<E extends HTMLElement = HTMLElement> {
  scrollElement: () => E | undefined;
  /** The scroll offset that shows the reply's start, or undefined while its row is not drawn. */
  offset: (element: E, messageId: string) => number | undefined;
  /** The reader scrolled, dragged or sent a message after the reply came. */
  readerMoved: (since: number) => boolean;
  /** A question card waits for an answer: it keeps the view. */
  cardWaits: (element: E) => boolean;
  readerLeftLatest: () => boolean;
  stickToLatest: () => boolean;
  /** Not opening at the NEW line and not dragging the scrollbar. */
  canFollow: () => boolean;
  leaveLatest: () => void;
  returnToLatest: () => void;
  follow: (element: E) => void;
  /** After this placement moved or kept the view: refresh scroll fades and bookkeeping. */
  placed: (element: E) => void;
  now?: () => number;
  requestFrame?: (run: () => void) => number;
  cancelFrame?: (frame: number) => void;
}

export interface AnswerStartPlacement<E extends HTMLElement = HTMLElement> {
  show: (messageId: string) => void;
  /** Places a waiting reply now; false when none waits (the caller pins as usual). */
  place: (element: E) => boolean;
  pending: () => boolean;
  dispose: () => void;
}

export function createAnswerStartPlacement<E extends HTMLElement>(deps: AnswerStartDeps<E>): AnswerStartPlacement<E> {
  const now = deps.now ?? (() => performance.now());
  const requestFrame = deps.requestFrame ?? ((run) => requestAnimationFrame(run));
  const cancelFrame = deps.cancelFrame ?? ((frame) => cancelAnimationFrame(frame));
  let waiting: { messageId: string; revealedAt: number; leftLatest: boolean } | undefined;
  let frame: number | undefined;

  const place = (element: E): boolean => {
    const reply = waiting;
    if (!reply) return false;
    const start =
      deps.readerMoved(reply.revealedAt) || deps.cardWaits(element) ? undefined : deps.offset(element, reply.messageId);
    const room = element.scrollHeight - element.clientHeight;
    if (start !== undefined && (reply.leftLatest || !deps.readerLeftLatest()) && start < room) {
      if (!reply.leftLatest) deps.leaveLatest();
      reply.leftLatest = true;
      if (Math.abs(element.scrollTop - start) >= 0.5) element.scrollTop = start;
    } else if (reply.leftLatest) {
      // The reply's row was measured shorter in the same frame: it fits, back to the latest.
      reply.leftLatest = false;
      deps.returnToLatest();
      deps.follow(element);
    } else if (deps.stickToLatest() && deps.canFollow()) deps.follow(element);
    deps.placed(element);
    return true;
  };

  const settle = (messageId: string, revealedAt: number): void => {
    frame = requestFrame(() => {
      frame = undefined;
      const element = deps.scrollElement();
      if (!element || deps.stickToLatest() || !deps.canFollow() || deps.readerMoved(revealedAt)) return;
      if (deps.cardWaits(element)) return;
      const start = deps.offset(element, messageId);
      if (start !== undefined && Math.abs(element.scrollTop - start) >= 0.5) element.scrollTop = start;
      deps.placed(element);
    });
  };

  return {
    show(messageId) {
      waiting = { messageId, revealedAt: now(), leftLatest: false };
      if (frame !== undefined) cancelFrame(frame);
      // Fallback and end of the placement: the next frame places once more (if no layout ran) and then
      // settles a reply that opened at its start, after rows above it found their height.
      frame = requestFrame(() => {
        frame = undefined;
        const element = deps.scrollElement();
        if (element) place(element);
        const reply = waiting;
        waiting = undefined;
        if (reply?.leftLatest) settle(reply.messageId, reply.revealedAt);
      });
    },
    place: (element) => place(element),
    pending: () => waiting !== undefined,
    dispose() {
      if (frame !== undefined) cancelFrame(frame);
      frame = undefined;
      waiting = undefined;
    },
  };
}
