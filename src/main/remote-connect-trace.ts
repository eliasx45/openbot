import { ticketSignalHome } from "@openbot/contracts/signal-protocol/ticket";
import { quantize } from "./resource-summary";
import type { TraceFile } from "./trace-file";

export const REMOTE_CONNECT_PHASES = [
  "session",
  "ticket",
  "bridge",
  "signal-socket",
  "signal",
  "channels",
  "auth",
  "compatibility",
  "sync",
  "first-request",
] as const;
export type RemoteConnectPhase = (typeof REMOTE_CONNECT_PHASES)[number];

const SIGNAL_HOME_NAME = /^[a-z][a-z0-9-]{0,15}$/u;

export function isSignalHomeName(value: unknown): value is string {
  return typeof value === "string" && SIGNAL_HOME_NAME.test(value);
}

function signalHomeOf(ticket: string): string {
  const home = ticketSignalHome(ticket);
  if (home === null) return "entry";
  return isSignalHomeName(home) && home !== "entry" ? home : "other";
}

export interface RemoteConnectSummary {
  readonly outcome: "connected" | "failed";
  readonly connection: "first" | "reconnect";
  readonly session?: "new" | "stored" | "reused";
  readonly lastPhase: RemoteConnectPhase | "start";
  readonly phases: Readonly<Partial<Record<RemoteConnectPhase, number>>>;
  readonly totalMs: number;
  readonly failedAttempts: number;
  readonly waitMs: number;
  readonly hostedStartWaitMs?: number;
  readonly signalHome?: string;
  readonly firstRequest?: "ok" | "error";
}

interface Attempt {
  readonly sequence: number;
  readonly startedAt: number;
  readonly phases: Partial<Record<RemoteConnectPhase, number>>;
  lastPhase: RemoteConnectPhase | "start";
  session?: "new" | "stored" | "reused";
  hostedStartWaitMs?: number;
  signalHome?: string;
}

interface Streak {
  current: Attempt | null;
  readonly startedAt: number;
  failures: number;
}

const SESSION_KINDS = { ok: "new", stored: "stored", reused: "reused" } as const;

export type HostDirectoryTrace = Pick<RemoteConnectTrace, "directory" | "mark" | "hostedStart">;
export type TransportConnectTrace = Pick<RemoteConnectTrace, "begin" | "mark" | "fail" | "signalHome">;

type RecordSpan = TraceFile["record"];

export class RemoteConnectTrace {
  readonly #span: (name: RemoteConnectPhase | "start" | "directory" | "failed", ms: number, outcome: string) => void;
  readonly #summarize: (summary: RemoteConnectSummary) => void;
  readonly #pending = new Map<string, Streak>();
  readonly #connected = new Set<string>();
  #sequence = 0;

  constructor(record: RecordSpan, summarize: (summary: RemoteConnectSummary) => void = () => {}) {
    this.#span = (phase, durationMs, outcome) =>
      record({ kind: "connect", name: `remote-connect:${phase}`, outcome, durationMs });
    this.#summarize = summarize;
  }

  begin(hostId: string): number {
    const startedAt = performance.now();
    const sequence = this.#sequence + 1;
    this.#sequence = sequence;
    const streak = this.#pending.get(hostId) ?? { startedAt, failures: 0, current: null };
    streak.current = { sequence, startedAt, lastPhase: "start", phases: {} };
    this.#pending.set(hostId, streak);
    this.#span("start", startedAt, "ok");
    return sequence;
  }

  mark(hostId: string, phase: RemoteConnectPhase, outcome = "ok"): void {
    const streak = this.#pending.get(hostId);
    if (!streak?.current) return;
    const attempt = streak.current;
    if (Object.hasOwn(attempt.phases, phase)) return;
    const now = performance.now();
    const elapsed = now - attempt.startedAt;
    attempt.phases[phase] = elapsed;
    attempt.lastPhase = phase;
    if (phase === "session" && (outcome === "ok" || outcome === "stored" || outcome === "reused"))
      attempt.session = SESSION_KINDS[outcome];
    this.#span(phase, elapsed, outcome);
    if (phase === "first-request") {
      this.#pending.delete(hostId);
      this.#summary(hostId, attempt, "connected", now, streak, outcome === "ok" ? "ok" : "error");
      this.#connected.add(hostId);
    }
  }

  hostedStart(hostId: string, waitedMs: number): void {
    const attempt = this.#pending.get(hostId)?.current;
    if (attempt) attempt.hostedStartWaitMs = waitedMs;
  }

  signalHome(hostId: string, ticket: string): void {
    const attempt = this.#pending.get(hostId)?.current;
    if (attempt) attempt.signalHome = signalHomeOf(ticket);
  }

  fail(hostId: string, attemptId: number, outcome: "error" | "cancelled"): void {
    const streak = this.#pending.get(hostId);
    if (streak?.current?.sequence !== attemptId) return;
    const attempt = streak.current;
    streak.current = null;
    const now = performance.now();
    this.#span("failed", now - attempt.startedAt, outcome);
    if (outcome === "cancelled") this.#pending.delete(hostId);
    else {
      if (!streak.failures) this.#summary(hostId, attempt, "failed", now, streak);
      streak.failures += 1;
    }
  }

  directory(durationMs: number, outcome: "ok" | "error"): void {
    this.#span("directory", durationMs, outcome);
  }

  #summary(
    hostId: string,
    attempt: Attempt,
    outcome: RemoteConnectSummary["outcome"],
    now: number,
    streak: Streak,
    firstRequest?: RemoteConnectSummary["firstRequest"],
  ): void {
    const phases: Partial<Record<RemoteConnectPhase, number>> = {};
    for (const phase of REMOTE_CONNECT_PHASES) {
      const ms = attempt.phases[phase];
      if (ms !== undefined) phases[phase] = quantize(ms);
    }
    const failedAttempts = outcome === "connected" ? streak.failures : 0;
    this.#summarize({
      outcome,
      connection: this.#connected.has(hostId) ? "reconnect" : "first",
      ...(attempt.session ? { session: attempt.session } : {}),
      lastPhase: attempt.lastPhase,
      phases,
      totalMs: quantize(now - attempt.startedAt),
      failedAttempts,
      waitMs: quantize(now - (failedAttempts > 0 ? streak.startedAt : attempt.startedAt)),
      ...(attempt.hostedStartWaitMs === undefined ? {} : { hostedStartWaitMs: quantize(attempt.hostedStartWaitMs) }),
      ...(attempt.signalHome === undefined ? {} : { signalHome: attempt.signalHome }),
      ...(firstRequest ? { firstRequest } : {}),
    });
  }
}
