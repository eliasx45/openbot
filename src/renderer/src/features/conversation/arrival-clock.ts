/**
 * Fork (docs/fork/FEATURES.md, "vanishing-text"): when each row first came into the open chat's list, so a row
 * plays its arrival (the entrance fade and slide, a long reply built over a few frames from an empty spacer) only
 * when it is drawn as it arrives.
 *
 * A message that came while the chat was loaded keeps `animate` for the session. The row of one that arrived out
 * of view (the reader read further up, or the chat drew only its rows near the view) was drawn for the first time
 * when the reader scrolled to it, seconds or minutes later, and played its arrival then: it started at opacity 0
 * and a long reply showed an empty spacer that filled a few blocks per frame, so text vanished and popped back in
 * while the reader scrolled.
 */
export const ARRIVAL_WINDOW_MS = 1_500;
const MAX_LISTED_ROWS = 20_000;

export interface ArrivalClock {
  /** Notes the rows of the list now; a row seen for the first time arrives now. */
  note: (ids: readonly string[]) => void;
  /** True while a row is drawn within `ARRIVAL_WINDOW_MS` of its arrival (or was never listed). */
  isFresh: (id: string) => boolean;
}

export function createArrivalClock(now: () => number = () => performance.now()): ArrivalClock {
  const listedAt = new Map<string, number>();
  return {
    note(ids) {
      const at = now();
      for (const id of ids) if (!listedAt.has(id)) listedAt.set(id, at);
      if (listedAt.size <= MAX_LISTED_ROWS) return;
      for (const id of listedAt.keys()) {
        listedAt.delete(id);
        if (listedAt.size <= MAX_LISTED_ROWS / 2) break;
      }
    },
    isFresh(id) {
      const at = listedAt.get(id);
      return at === undefined || now() - at <= ARRIVAL_WINDOW_MS;
    },
  };
}
