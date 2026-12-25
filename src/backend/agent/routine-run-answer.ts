import type { QueueDelivery } from "@openbot/contracts/ipc";
import { isEmptyRunAnswer } from "./routine-quiet-runs";

export interface RoutineRunTurns {
  delivery: Pick<QueueDelivery, "status" | "turnId" | "error">;
  planContinuation?: { turnIds: readonly string[] } | undefined;
}

export function earlierRunTurnIds({ delivery, planContinuation }: RoutineRunTurns): string[] {
  const { status, turnId, error } = delivery;
  const stoppedByUser = status === "interrupted" && error === null;
  if (stoppedByUser || (status !== "completed" && status !== "failed" && status !== "interrupted")) return [];
  return (planContinuation?.turnIds ?? []).filter((id) => id !== turnId).toReversed();
}

export function answerTurnIds(run: RoutineRunTurns): string[] {
  const { status, turnId } = run.delivery;
  const earlier = earlierRunTurnIds(run);
  return turnId && (status === "completed" || earlier.length === 0) ? [turnId, ...earlier] : earlier;
}

export function firstRunAnswer(turnIds: readonly string[], read: (turnId: string) => string | null): string | null {
  for (const turnId of turnIds) {
    const answer = read(turnId);
    if (answer?.trim() && !isEmptyRunAnswer(answer)) return answer;
  }
  return null;
}

export function routineRunAnswer(run: RoutineRunTurns | null, read: (turnId: string) => string | null): string | null {
  const [newest, ...earlier] = run ? answerTurnIds(run) : [];
  if (newest === undefined) return null;
  const answer = read(newest);
  if (earlier.length === 0 || (answer?.trim() && !isEmptyRunAnswer(answer))) return answer;
  return firstRunAnswer(earlier, read) ?? answer;
}
