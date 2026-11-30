/**
 * Fork (sw2x layout-tabs): one requestAnimationFrame batch per frame across layout-reading
 * primitives (SlidingTabs, createScrollFades, ChatScrollRail, ScrollEdges, sidebar-row-motion).
 *
 * Every queued job's `read()` runs first in Phase 1 (sharing at most one browser layout pass),
 * then every returned write callback runs in Phase 2 (no interleaved read-after-write reflows).
 * Jobs or writes queued while a batch is flushing run on the following frame.
 */

export interface FrameBatchJob {
  read: () => (() => void) | undefined;
}

const pendingJobs = new Set<FrameBatchJob>();
const pendingWrites = new Set<() => void>();
let frameId: number | undefined;
let flushing = false;

function scheduleFrame(): void {
  if (frameId !== undefined || typeof window === "undefined") return;
  frameId = window.requestAnimationFrame(flushFrameBatch);
}

function flushFrameBatch(): void {
  frameId = undefined;
  flushing = true;
  const jobs = [...pendingJobs];
  pendingJobs.clear();
  const deferredWrites = [...pendingWrites];
  pendingWrites.clear();
  try {
    // Phase 1: all layout reads together while layout is clean.
    const writes: (() => void)[] = [];
    for (const job of jobs) {
      const write = job.read();
      if (write) writes.push(write);
    }
    // Phase 2: all DOM/store writes together (zero layout reads).
    for (const write of deferredWrites) write();
    for (const write of writes) write();
  } finally {
    flushing = false;
    if (pendingJobs.size > 0 || pendingWrites.size > 0) scheduleFrame();
  }
}

export function queueFrameBatch(job: FrameBatchJob): void {
  pendingJobs.add(job);
  if (!flushing) scheduleFrame();
}

export function cancelFrameBatch(job: FrameBatchJob): void {
  pendingJobs.delete(job);
}

export function queueFrameWrite(write: () => void): void {
  pendingWrites.add(write);
  if (!flushing) scheduleFrame();
}

export function cancelFrameWrite(write: () => void): void {
  pendingWrites.delete(write);
}
