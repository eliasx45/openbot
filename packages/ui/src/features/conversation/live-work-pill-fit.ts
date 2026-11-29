/**
 * Fork (docs/fork/FEATURES.md #144): how many subagent pills fit on the one line above the composer.
 * The rest go into the summary pill's tree, behind a "+N" pill.
 */
export interface PillFitInput {
  /** The width of the line for the subagent pills and the "+N" pill: the row less the summary pill. */
  available: number;
  /** The gap between two pills. */
  gap: number;
  /** The width of each subagent pill that is drawn, in order. */
  widths: readonly number[];
  /** The width of the "+N" pill. */
  moreWidth: number;
  /** All running subagents, also the ones that have no pill drawn. */
  total: number;
  /** The count on the line now, or `undefined` before the first measure. */
  previous: number | undefined;
  /** A pill comes back onto the line only when this much room is left after it, so that a count does not flip. */
  slack: number;
}

export const PILL_FIT_SLACK = 12;

export function fitPillCount(input: PillFitInput): number {
  const drawn = Math.min(input.widths.length, input.total);
  if (drawn <= 0) return 0;
  const fits = (count: number, room: number): boolean => {
    let used = 0;
    for (let index = 0; index < count; index += 1) used += (input.widths[index] ?? 0) + input.gap;
    if (count < input.total) used += input.moreWidth + input.gap;
    return used <= room + 0.5;
  };
  const largest = (room: number): number => {
    for (let count = drawn; count > 0; count -= 1) if (fits(count, room)) return count;
    return 0;
  };
  const now = largest(input.available);
  const previous = input.previous;
  if (previous === undefined || now <= previous) return now;
  const relaxed = largest(input.available - input.slack);
  return previous <= drawn && fits(previous, input.available) ? Math.max(previous, relaxed) : now;
}
