export interface RoutineWakeOptions {
  routines: { suspendRoutines(): void; resumeRoutines(): void };
  isOnline: () => boolean;
  pollMs?: number;
  onlineReads?: number;
  maxWaitMs?: number;
}

const LOST_RESUME_MS = 10 * 60_000;

export class RoutineWake {
  readonly #routines: RoutineWakeOptions["routines"];
  readonly #isOnline: () => boolean;
  readonly #pollMs: number;
  readonly #onlineReads: number;
  readonly #maxWaitMs: number;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: RoutineWakeOptions) {
    this.#routines = options.routines;
    this.#isOnline = options.isOnline;
    this.#pollMs = options.pollMs ?? 2_000;
    this.#onlineReads = options.onlineReads ?? 2;
    this.#maxWaitMs = options.maxWaitMs ?? 120_000;
  }

  suspend(): void {
    this.dispose();
    this.#routines.suspendRoutines();
    this.#schedule(LOST_RESUME_MS, () => this.#resumeWhenOnline(this.#lostResumeWaitMs()));
  }

  resume(): void {
    this.#resumeWhenOnline(this.#maxWaitMs);
  }

  #lostResumeWaitMs(): number {
    return process.platform === "darwin" ? Number.POSITIVE_INFINITY : this.#maxWaitMs;
  }

  #resumeWhenOnline(maxWaitMs: number): void {
    this.dispose();
    const deadline = performance.now() + maxWaitMs;
    let reads = 0;
    const check = () => {
      reads = this.#isOnline() ? reads + 1 : 0;
      if (reads >= this.#onlineReads || performance.now() >= deadline) {
        this.#timer = undefined;
        this.#routines.resumeRoutines();
        return;
      }
      this.#schedule(this.#pollMs, check);
    };
    check();
  }

  #schedule(delay: number, callback: () => void): void {
    this.#timer = setTimeout(callback, delay);
    this.#timer.unref?.();
  }

  dispose(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
