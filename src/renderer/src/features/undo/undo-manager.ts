// Fork (docs/fork/FEATURES.md, WP-UNDO "Undo everything"): the app's one undo manager. ⌘Z takes back the newest
// step of any source (the planner journal: yours, a bot's turn, an applied approval card; your Collections
// edits), ⇧⌘Z brings back the step undone last. Presses run one after another, so ⌘Z ⌘Z ⌘Z undoes three
// steps. The journal is the stack, so it is the same after a reload and sees bots' changes.
import {
  pickUndoSource,
  UNDO_SOURCES,
  type UndoOutcome,
  type UndoSource,
  type UndoState,
  type UndoStepInput,
} from "@openbot/contracts/app-undo";

export type UndoDirection = "undo" | "redo";

export interface UndoSourcePort {
  undoState: () => Promise<UndoState>;
  undoStep: (input: UndoStepInput) => Promise<UndoOutcome>;
  redoStep: (input: UndoStepInput) => Promise<UndoOutcome>;
}

export type UndoPorts = Partial<Record<UndoSource, UndoSourcePort>>;

export interface AppUndoManager {
  /** ⌘Z or ⇧⌘Z: the newest step across sources. */
  run: (direction: UndoDirection) => Promise<UndoOutcome>;
  /** One step by id (History, a toast's Undo). */
  step: (source: UndoSource, id: string, direction: UndoDirection) => Promise<UndoOutcome>;
}

function failed(error: unknown): UndoOutcome {
  return {
    status: "refused",
    reason: "failed",
    message: error instanceof Error ? error.message : String(error),
    keptSync: [],
  };
}

export function createUndoManager(
  ports: () => UndoPorts,
  onOutcome: (outcome: UndoOutcome, direction: UndoDirection) => void = () => undefined,
): AppUndoManager {
  let queue: Promise<unknown> = Promise.resolve();
  const serial = (work: () => Promise<UndoOutcome>, direction: UndoDirection): Promise<UndoOutcome> => {
    const next = queue.then(work).catch(failed);
    queue = next;
    return next.then((outcome) => {
      onOutcome(outcome, direction);
      return outcome;
    });
  };
  const call = (port: UndoSourcePort, direction: UndoDirection, input: UndoStepInput) =>
    direction === "undo" ? port.undoStep(input) : port.redoStep(input);

  const run = (direction: UndoDirection) =>
    serial(async () => {
      const current = ports();
      const states: Partial<Record<UndoSource, UndoState>> = {};
      await Promise.all(
        UNDO_SOURCES.map(async (source) => {
          try {
            const state = await current[source]?.undoState();
            if (state) states[source] = state;
          } catch {}
        }),
      );
      const chosen = pickUndoSource(states, direction);
      const planner = current.planner;
      if (!chosen) {
        // Nothing anywhere: the planner says why (only synced changes left, or nothing at all).
        if (planner) return call(planner, direction, {});
        return {
          status: "refused",
          reason: "nothing",
          message: direction === "undo" ? "There is nothing to undo." : "There is nothing to redo.",
          keptSync: [],
        };
      }
      const port = current[chosen];
      const state = states[chosen];
      const target = direction === "undo" ? state?.undo : state?.redo;
      if (!port) return failed(new Error("The undo source went away."));
      const outcome = await call(port, direction, target ? { id: target.id } : {});
      const kept = direction === "undo" && chosen === "planner" ? (states.planner?.keptSync ?? []) : [];
      return { ...outcome, keptSync: [...new Set([...outcome.keptSync, ...kept])] };
    }, direction);

  const step = (source: UndoSource, id: string, direction: UndoDirection) =>
    serial(async () => {
      const port = ports()[source];
      if (!port) return failed(new Error("The undo source went away."));
      return call(port, direction, { id });
    }, direction);

  return { run, step };
}
