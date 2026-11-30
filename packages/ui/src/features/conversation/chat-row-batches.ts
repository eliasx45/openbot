export interface BatchRow {
  key: PropertyKey | bigint;
  index: number;
}

export interface RowsInView {
  first: number;
  last: number;
}

export interface RowBatch<Row extends BatchRow> {
  rows: Row[];
  waiting: Row[];
}

export interface DrawnRowKeys<Key> {
  has(key: Key): boolean;
}

export function rowsToDraw<Row extends BatchRow>(
  wanted: readonly Row[],
  drawn: DrawnRowKeys<Row["key"]>,
  view: RowsInView | undefined,
  room: number,
  options: { towardsStart?: boolean } = {},
): RowBatch<Row> {
  if (!view) return { rows: [...wanted], waiting: [] };
  const fresh = wanted.filter((row) => !drawn.has(row.key) && !inView(row, view));
  if (fresh.length <= room) return { rows: [...wanted], waiting: [] };
  const order = options.towardsStart === true ? 1 : -1;
  const nearest = [...fresh].sort(
    (left, right) => distance(left, view) - distance(right, view) || order * (left.index - right.index),
  );
  const now = new Set(nearest.slice(0, Math.max(0, room)).map((row) => row.key));
  const waiting = nearest.slice(Math.max(0, room));
  const later = new Set(waiting.map((row) => row.key));
  return { rows: wanted.filter((row) => now.has(row.key) || !later.has(row.key)), waiting };
}

function inView(row: BatchRow, view: RowsInView): boolean {
  return row.index >= view.first && row.index <= view.last;
}

function distance(row: BatchRow, view: RowsInView): number {
  if (row.index < view.first) return view.first - row.index;
  return Math.max(0, row.index - view.last);
}

export interface FrameBudget {
  start: (frameStart: number) => void;
  hasRoom: () => boolean;
}

export function createFrameBudget(now: () => number, budgetMs: number, maxSkippedFrames: number): FrameBudget {
  let frameStart = 0;
  let drawnThisFrame = 0;
  let skipped = 0;
  return {
    start: (at) => {
      frameStart = at;
      drawnThisFrame = 0;
    },
    hasRoom: () => {
      const spent = now() - frameStart;
      if (spent < budgetMs) {
        drawnThisFrame += 1;
        skipped = 0;
        return true;
      }
      if (drawnThisFrame > 0) return false;
      skipped += 1;
      if (skipped <= maxSkippedFrames) return false;
      skipped = 0;
      drawnThisFrame += 1;
      return true;
    },
  };
}
