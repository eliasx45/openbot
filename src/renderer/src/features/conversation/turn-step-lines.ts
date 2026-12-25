import type { AgentMessage } from "@openbot/ui/data";

export type TurnStepLines = Readonly<
  Record<string, readonly { id: string; text: string; at: number; error?: string | undefined }[]>
>;

type TurnStepLine = TurnStepLines[string][number];
const TURN_LIMIT = 200;
const LINE_LIMIT = 200;

export function appendTurnStepLine(
  lines: TurnStepLines,
  turnId: string,
  text: string,
  error?: string,
  at = Date.now(),
  step?: number,
): TurnStepLines {
  const next: Record<string, readonly TurnStepLine[]> = { ...lines };
  return writeTurnStepLine(next, turnId, text, error, at, step) ? next : lines;
}

// Fork (docs/fork/FEATURES.md, perf F4): writes one turn's key, so a reader of another turn does not wake.
export function writeTurnStepLine(
  lines: Record<string, readonly TurnStepLine[]>,
  turnId: string,
  text: string,
  error?: string,
  at = Date.now(),
  step?: number,
): boolean {
  const turn = lines[turnId] ?? [];
  const last = turn.at(-1);
  if (!text.trim() || (last?.text === text && last.error === error)) return false;
  const sequence = step ?? (last ? Number(last.id.slice(last.id.lastIndexOf(":") + 1)) + 1 : 0);
  if (step !== undefined && turn.some((line) => line.id === `${turnId}:${step}`)) return false;
  delete lines[turnId];
  lines[turnId] = [...turn, { id: `${turnId}:${sequence}`, text, at, ...(error ? { error } : {}) }].slice(-LINE_LIMIT);
  const turns = Object.keys(lines);
  for (const old of turns.slice(0, Math.max(0, turns.length - TURN_LIMIT))) delete lines[old];
  return true;
}

export function linesUntilTrace(
  lines: TurnStepLines | undefined,
  messages: readonly Pick<AgentMessage, "turnId" | "trace">[],
  activeTurnId: string | null | undefined,
): TurnStepLines | undefined {
  if (!lines) return undefined;
  const traced = new Set(
    messages.flatMap(({ turnId, trace }) => (trace && turnId && turnId !== activeTurnId ? [turnId] : [])),
  );
  return Object.fromEntries(Object.entries(lines).filter(([turnId]) => !traced.has(turnId)));
}
