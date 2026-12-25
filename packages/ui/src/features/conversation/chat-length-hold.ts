import { rendererDuration } from "./activity-timing";

const MAX_ROOM_PX = 240;
const MAX_ANSWER_ROOM_PX = 480;
const MIN_CONTENT_PX = 200;
const LAYOUT_CHANGE_WINDOW_MS = 600;
const WAITING_CARD =
  ':is(.ui-block-card[data-status="pending"], .question-prompt-bubble:not([data-state="done"])):not([data-report], [data-chat-search-message] *, .result-wave[data-moving] *)';
export const CHAT_ROOM_RELEASE_DELAY_MS = 800;

export interface ChatLengthHold {
  readonly tail: HTMLElement;
  keep(following: boolean): void;
  noteScroll(following: boolean): void;
  notePress(): void;
  noteReaderAction(click: MouseEvent): void;
  notePageChange(): void;
  heldRoom(): number;
  release(): void;
  reset(): void;
}

export function createChatLengthHold(
  scroller: HTMLElement,
  tail: HTMLElement,
  awaitsAnswerRecord: () => boolean,
): ChatLengthHold {
  let room = 0;
  let heldEnd: number | undefined;
  let lastEnd: number | undefined;
  let width = scroller.clientWidth;
  let steadyTop = scroller.scrollTop;
  let layoutChangedAt = Number.NEGATIVE_INFINITY;
  let pressedAt = Number.NEGATIVE_INFINITY;
  let card: Element | undefined;
  const seenCards = new WeakSet<Element>();
  let closedAt: number | undefined;
  let maxRoom = MAX_ROOM_PX;

  function setRoom(next: number): void {
    if (next === room) return;
    room = next;
    tail.style.marginBottom = next > 0 ? `${next}px` : "";
  }

  function watch(next: Element | undefined): void {
    card = next;
    closedAt = undefined;
  }

  function noteLayoutChange(): void {
    layoutChangedAt = performance.now();
    if (cardClosed()) watch(undefined);
  }

  function watchOpenedCard(): void {
    const waiting = [...scroller.querySelectorAll(WAITING_CARD)];
    const opened = waiting.findLast((candidate) => !seenCards.has(candidate));
    for (const candidate of waiting) seenCards.add(candidate);
    if (!opened) return;
    watch(opened);
    maxRoom = Math.max(MAX_ROOM_PX, room);
  }

  function cardClosed(): boolean {
    return card !== undefined && !(card.isConnected && card.matches(WAITING_CARD));
  }

  function noteCardClosed(): void {
    if (closedAt !== undefined) return;
    closedAt = performance.now();
    maxRoom = Math.max(maxRoom, Math.min(room + MAX_ROOM_PX, MAX_ANSWER_ROOM_PX));
  }

  function roomLimit(): number {
    return Math.max(MAX_ROOM_PX, Math.min(maxRoom, scroller.clientHeight - MIN_CONTENT_PX));
  }

  function forgetRoom(): void {
    setRoom(0);
    heldEnd = undefined;
    lastEnd = undefined;
    watch(undefined);
    maxRoom = MAX_ROOM_PX;
  }

  return {
    tail,
    keep(following) {
      const end = Math.round(
        tail.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + scroller.scrollTop,
      );
      if (scroller.clientWidth !== width) {
        width = scroller.clientWidth;
        noteLayoutChange();
      }
      const layoutSettled = performance.now() - layoutChangedAt > LAYOUT_CHANGE_WINDOW_MS;
      watchOpenedCard();
      const closed = cardClosed();
      if (closed) noteCardClosed();
      const mayGrow = following && (layoutSettled || closed);
      const rowsMayReturn = mayGrow && closed && awaitsAnswerRecord();
      if (!rowsMayReturn && heldEnd !== undefined && lastEnd !== undefined) heldEnd = Math.min(heldEnd, lastEnd + room);
      const lost = Math.max(0, (heldEnd ?? end + room) - end);
      const next = Math.min(lost, roomLimit(), mayGrow ? maxRoom : room);
      setRoom(next);
      heldEnd = end + (rowsMayReturn ? lost : next);
      lastEnd = end;
      if (!rowsMayReturn) maxRoom = Math.max(MAX_ROOM_PX, Math.min(maxRoom, next));
      if (mayGrow && scroller.scrollTop < steadyTop) scroller.scrollTop = steadyTop;
      steadyTop = Math.min(steadyTop, scroller.scrollHeight - scroller.clientHeight);
    },
    noteScroll(following) {
      steadyTop = following ? Math.max(steadyTop, scroller.scrollTop) : scroller.scrollTop;
    },
    notePress() {
      pressedAt = performance.now();
    },
    noteReaderAction(click) {
      const pressClosedCard = click.detail > 0 && closedAt !== undefined && pressedAt < closedAt;
      if (pressClosedCard) return;
      noteLayoutChange();
      const pressed = click.target instanceof Element ? click.target.closest(WAITING_CARD) : null;
      if (pressed) watch(pressed);
    },
    notePageChange() {
      heldEnd = undefined;
      lastEnd = undefined;
      steadyTop = 0;
      noteLayoutChange();
    },
    heldRoom: () => room,
    release() {
      if (room === 0) return;
      const from = room;
      forgetRoom();
      const duration = rendererDuration("--openbot-duration-overlay", 240);
      if (duration > 0)
        tail.animate([{ marginBottom: `${from}px` }, { marginBottom: "0px" }], { duration, easing: "ease-out" });
    },
    reset() {
      forgetRoom();
      steadyTop = 0;
    },
  };
}
