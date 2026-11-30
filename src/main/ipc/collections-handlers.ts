import { isUndoStepInput, UNDO_HISTORY_LIMIT } from "@openbot/contracts/app-undo";
import {
  isCollectionAddColumnInput,
  isCollectionCalendarQuery,
  isCollectionColumnInput,
  isCollectionColumnMetaInput,
  isCollectionCreateInput,
  isCollectionDeleteInput,
  isCollectionEntryInput,
  isCollectionEntryNoteInput,
  isCollectionIconInput,
  isCollectionInsertInput,
  isCollectionRenameColumnInput,
  isCollectionTableInput,
  isCollectionUpdateInput,
  isCollectionViewsInput,
} from "@openbot/contracts/collections";
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { Effect } from "effect";
import type { CollectionsFailed, CollectionsStore } from "../../backend/agent-data/collections-store";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { handler, payloadHandler } from "./define-ipc-group";

const USER = { kind: "user" } as const;

function isHistoryQuery(value: unknown): value is { limit?: number | undefined } {
  return isDynamicRecord(value) && (value.limit === undefined || Number.isInteger(value.limit));
}

export function collectionsIpcHandlers(dependencies: {
  collections: () => CollectionsStore | null;
}): Pick<IpcGroupHandlers, "collections"> {
  const store = (): CollectionsStore => {
    const current = dependencies.collections();
    if (!current) throw new Error("Shared data is unavailable.");
    return current;
  };
  const run = <A>(operation: (collections: CollectionsStore) => Effect.Effect<A, CollectionsFailed>) =>
    runCauseEffect(operation(store()));
  return {
    collections: {
      list: handler(() => run((collections) => collections.list())),
      describe: payloadHandler(guardedDecoder(isCollectionTableInput, "collection"), (input) =>
        run((collections) => collections.describe(input.table)),
      ),
      rows: payloadHandler(guardedDecoder(isCollectionTableInput, "collection rows"), (input) =>
        run((collections) => collections.rows(input.table)),
      ),
      version: handler(() => run((collections) => collections.version())),
      update: payloadHandler(guardedDecoder(isCollectionUpdateInput, "collection edit"), (input) =>
        run((collections) => collections.update(input)),
      ),
      insert: payloadHandler(guardedDecoder(isCollectionInsertInput, "new collection entry"), (input) =>
        run((collections) => collections.insert(input)),
      ),
      remove: payloadHandler(guardedDecoder(isCollectionDeleteInput, "collection entry removal"), (input) =>
        run((collections) => collections.remove(input)),
      ),
      create: payloadHandler(guardedDecoder(isCollectionCreateInput, "new collection"), (input) =>
        run((collections) => collections.create(input)),
      ),
      removeTable: payloadHandler(guardedDecoder(isCollectionTableInput, "collection removal"), (input) =>
        run((collections) => collections.removeTable(input.table)),
      ),
      addColumn: payloadHandler(guardedDecoder(isCollectionAddColumnInput, "new property"), (input) =>
        run((collections) => collections.addColumn(input)),
      ),
      setColumnMeta: payloadHandler(guardedDecoder(isCollectionColumnMetaInput, "property"), (input) =>
        run((collections) => collections.setColumnMeta(input, USER)),
      ),
      renameColumn: payloadHandler(guardedDecoder(isCollectionRenameColumnInput, "property rename"), (input) =>
        run((collections) => collections.renameColumn(input)),
      ),
      deleteColumn: payloadHandler(guardedDecoder(isCollectionColumnInput, "property removal"), (input) =>
        run((collections) => collections.deleteColumn(input)),
      ),
      setViews: payloadHandler(guardedDecoder(isCollectionViewsInput, "collection views"), (input) =>
        run((collections) => collections.setViews(input)),
      ),
      setIcon: payloadHandler(guardedDecoder(isCollectionIconInput, "collection icon"), (input) =>
        run((collections) => collections.setIcon(input)),
      ),
      entryNote: payloadHandler(guardedDecoder(isCollectionEntryInput, "entry note"), (input) =>
        run((collections) => collections.entryNote(input)),
      ),
      setEntryNote: payloadHandler(guardedDecoder(isCollectionEntryNoteInput, "entry note"), (input) =>
        run((collections) => collections.setEntryNote(input, USER)),
      ),
      calendar: payloadHandler(guardedDecoder(isCollectionCalendarQuery, "collection calendar"), (query) =>
        run((collections) => collections.calendar(query)),
      ),
      // Fork (WP-UNDO): ⌘Z for the user's own Collections edits.
      undoState: handler(() => store().undoState()),
      undoStep: payloadHandler(guardedDecoder(isUndoStepInput, "undo"), (input) =>
        run((collections) => collections.undoStep(input ?? {})),
      ),
      redoStep: payloadHandler(guardedDecoder(isUndoStepInput, "redo"), (input) =>
        run((collections) => collections.redoStep(input ?? {})),
      ),
      steps: payloadHandler(guardedDecoder(isHistoryQuery, "history"), (input) =>
        store().undoSteps(Math.min(Math.max(input.limit ?? 50, 1), UNDO_HISTORY_LIMIT)),
      ),
    },
  };
}
