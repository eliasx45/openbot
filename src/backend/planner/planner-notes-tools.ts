import {
  PLANNER_LIMITS,
  type PlannerActor,
  type PlannerApplyResult,
  type PlannerNote,
  type PlannerNotePatch,
  type PlannerNoteSummary,
  type PlannerOp,
} from "@openbot/contracts/planner";
import { parseNoteMarkdown, serializeNoteMarkdown } from "@openbot/contracts/planner-note-markdown";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import {
  appendToNote,
  dayNoteTitle,
  liveNoteBlocks,
  materializeNoteBlocks,
  nextNoteTags,
  rewriteNote,
} from "./planner-notes";
import { newPlannerId, PlannerError, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";
import type { PlannerToolContext } from "./planner-tools";

/**
 * Fork (docs/fork/FEATURES.md #155, WP-NOTES): the note tools. Deferred like the other planner
 * tools (found with tool_search). Creating, reading and appending are free; a rewrite always waits for the
 * user; renaming, re-dating, re-tagging or trashing a note the agent does not own asks (the core policy).
 */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Use YYYY-MM-DD.");
const title = z.string().trim().min(1).max(PLANNER_LIMITS.title);
const content = z.string().max(PLANNER_LIMITS.noteBody).describe("note Markdown, see plan_note_create");
const tags = z.array(z.string().trim().min(1).max(PLANNER_LIMITS.tag)).max(PLANNER_LIMITS.tags);
const reason = z.string().trim().min(1).max(PLANNER_LIMITS.reason).describe("why, for the user who approves");
const icon = z.string().min(1).max(64);
const cover = z.string().min(1).max(2_000);

const createSchema = z.strictObject({
  title,
  content: content.optional(),
  date: date.optional(),
  tags: tags.optional(),
  icon: icon.optional(),
  cover: cover.optional(),
  taskId: plannerId.optional().describe("make it this task's note"),
  allowDuplicate: z.boolean().optional(),
});
const lookupSchema = z.strictObject({
  id: plannerId.optional(),
  date: date.optional(),
  title: z.string().trim().min(1).max(PLANNER_LIMITS.title).optional(),
});
const appendSchema = z.strictObject({
  id: plannerId.optional(),
  date: date.optional().describe("the day's note, made if missing"),
  content: content.min(1),
});
const replaceSchema = z.strictObject({ id: plannerId, content, reason: reason.optional() });
const updateSchema = z.strictObject({
  id: plannerId,
  title: title.optional(),
  date: date.nullable().optional(),
  tags: tags.optional(),
  icon: icon.nullable().optional(),
  cover: cover.nullable().optional(),
  trash: z.boolean().optional(),
  reason: reason.optional(),
});
const listSchema = z.strictObject({
  text: z.string().max(200).optional(),
  tag: z.string().min(1).max(PLANNER_LIMITS.tag).optional(),
  date: date.optional(),
  dated: z.boolean().optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.page).optional(),
  cursor: z.string().max(32).optional(),
});

export const PLANNER_NOTES_TOOL_DEFINITIONS = [
  {
    name: "plan_note_list",
    description: "List planner notes (title, day, tags, snippet), newest first.",
    shape: listSchema.shape,
  },
  {
    name: "plan_note_read",
    description: "Read a planner note as Markdown, by id, day or title.",
    shape: lookupSchema.shape,
  },
  {
    name: "plan_note_create",
    description:
      "Create a planner note. Markdown, one block per line: #, -, 1., >, ---, ```, | table |, ![alt](url), !link[t](url); - [ ] makes a real task (indent = subtask, #tag tags it); @event Title / @note Title make items; @task:ID @view:ID embed; @[Label](task:ID) mentions.",
    shape: createSchema.shape,
  },
  {
    name: "plan_note_append",
    description: "Add lines to the end of a planner note (by id or day). Needs no approval.",
    shape: appendSchema.shape,
  },
  {
    name: "plan_note_replace",
    description:
      "Rewrite a planner note's body; to-dos match by title, dropped ones are trashed, media is kept. Always asks the user.",
    shape: replaceSchema.shape,
  },
  {
    name: "plan_note_update",
    description: "Rename, re-date, tag, set icon or cover of, or trash a planner note. Asks unless you own it.",
    shape: updateSchema.shape,
  },
] as const;

export const PLANNER_NOTES_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_NOTES_TOOL_DEFINITIONS.map((tool) => tool.name),
);

class NoteInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new NoteInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

type NoteReply =
  | { status: "pending"; proposalId: string; reason: string; next: string }
  | { status: "done"; changeId: string; groupId: string; note: NoteView }
  | { notes: PlannerNoteSummary[]; next: string | null }
  | NoteView;

interface NoteView {
  id: string;
  title: string;
  date?: string;
  tags: string[];
  icon?: string;
  cover?: string;
  updatedAt: string;
  markdown: string;
}

function view(note: PlannerNote, planner: PlannerStore): NoteView {
  const blocks = liveNoteBlocks(parseNoteMarkdown(note.bodyMd), (ref) => planner.items([ref])[0] ?? null);
  return {
    id: note.id,
    title: note.title,
    ...(note.date ? { date: note.date } : {}),
    tags: note.tags,
    ...(note.icon ? { icon: note.icon } : {}),
    ...(note.cover ? { cover: note.cover } : {}),
    updatedAt: note.updatedAt,
    markdown: serializeNoteMarkdown(blocks),
  };
}

function single(ops: PlannerOp[]): PlannerOp {
  const [only] = ops;
  if (!only) throw new NoteInputError("Say what to change.");
  return ops.length === 1 ? only : { kind: "batch", ops };
}

function findNote(
  planner: PlannerStore,
  lookup: { id?: string | undefined; date?: string | undefined; title?: string | undefined },
): PlannerNote {
  let note: PlannerNote | null = null;
  if (lookup.id !== undefined || lookup.date !== undefined) note = planner.note(lookup);
  else if (lookup.title !== undefined) {
    const wanted = lookup.title.toLowerCase();
    const hit = planner
      .notes({ text: lookup.title, limit: 50 })
      .notes.find((entry) => entry.title.toLowerCase() === wanted);
    note = hit ? planner.note({ id: hit.id }) : null;
  } else throw new NoteInputError("Give the note's id, its day, or its title.");
  if (!note || note.trashedAt) throw new NoteInputError("No such note. Use plan_note_list or plan_search to find it.");
  return note;
}

function runTool(tool: string, args: unknown, context: PlannerToolContext & { planner: PlannerStore }): NoteReply {
  const { planner, agentId } = context;
  const actor: PlannerActor = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  const today = planner.today(context.timezone);
  const finish = (result: PlannerApplyResult, noteId: string): NoteReply => {
    if (result.status === "pending")
      return {
        status: "pending",
        proposalId: result.proposal.id,
        reason: result.proposal.reason,
        next: "The user approves or rejects it in the planner. Do not propose it again.",
      };
    const note = planner.note({ id: noteId });
    if (!note) throw new NoteInputError("The note is gone.");
    return { status: "done", changeId: result.change.id, groupId: result.change.groupId, note: view(note, planner) };
  };
  switch (tool) {
    case "plan_note_list": {
      const page = planner.notes(parse(listSchema, args));
      return { notes: page.notes, next: page.next };
    }
    case "plan_note_read":
      return view(findNote(planner, parse(lookupSchema, args)), planner);
    case "plan_note_create": {
      const input = parse(createSchema, args);
      if (!input.allowDuplicate) {
        const wanted = input.title.toLowerCase();
        const twin = planner
          .notes({ text: input.title, limit: 50 })
          .notes.find((entry) => entry.title.toLowerCase() === wanted);
        if (twin)
          throw new NoteInputError(
            `A note called "${twin.title}" exists already (id ${twin.id}). Append to it, or pass allowDuplicate.`,
          );
      }
      if (input.taskId !== undefined && !planner.task(input.taskId)) throw new NoteInputError("No such task.");
      const id = newPlannerId();
      const made = materializeNoteBlocks(parseNoteMarkdown(input.content ?? ""), {
        noteId: id,
        today,
        ...(input.date ? { date: input.date } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
      });
      const bodyMd = serializeNoteMarkdown(made.blocks);
      const noteOp: PlannerOp = {
        kind: "create",
        entity: "note",
        item: {
          id,
          title: input.title,
          bodyMd,
          tags: nextNoteTags({ tags: input.tags ?? [], bodyMd: "" }, made.blocks),
          ...(input.date ? { date: input.date } : {}),
          ...(input.icon ? { icon: input.icon } : {}),
          ...(input.cover ? { cover: input.cover } : {}),
          ...(input.taskId ? { parentId: input.taskId, links: [{ kind: "task", id: input.taskId }] } : {}),
        },
      };
      const ops: PlannerOp[] = [noteOp, ...made.ops];
      if (input.taskId) ops.push({ kind: "update", entity: "task", id: input.taskId, patch: { noteId: id } });
      return finish(planner.apply(single(ops), actor), id);
    }
    case "plan_note_append": {
      const input = parse(appendSchema, args);
      if (input.id === undefined && input.date === undefined) throw new NoteInputError("Give the note's id or a day.");
      const existing =
        input.id !== undefined ? findNote(planner, { id: input.id }) : planner.note({ date: input.date });
      if (!existing) {
        // The day has no note yet: make it, with these lines.
        const id = newPlannerId();
        const day = input.date ?? today;
        const made = materializeNoteBlocks(parseNoteMarkdown(input.content), { noteId: id, today, date: day });
        const bodyMd = serializeNoteMarkdown(made.blocks);
        const op: PlannerOp = {
          kind: "create",
          entity: "note",
          item: {
            id,
            title: dayNoteTitle(day),
            date: day,
            bodyMd,
            tags: nextNoteTags({ tags: [], bodyMd: "" }, made.blocks),
          },
        };
        return finish(planner.apply(single([op, ...made.ops]), actor), id);
      }
      const added = appendToNote(existing, input.content, {
        today,
        ...(existing.date ? { date: existing.date } : {}),
        ...(existing.parentId ? { taskId: existing.parentId } : {}),
      });
      const patch: PlannerNotePatch = { bodyMd: added.bodyMd };
      if (added.tags.join("\n") !== existing.tags.join("\n")) patch.tags = added.tags;
      const update: PlannerOp = { kind: "update", entity: "note", id: existing.id, patch };
      return finish(planner.apply(single([...added.ops, update]), actor), existing.id);
    }
    case "plan_note_replace": {
      const input = parse(replaceSchema, args);
      const existing = findNote(planner, { id: input.id });
      const rewritten = rewriteNote(existing, input.content, {
        today,
        ...(existing.date ? { date: existing.date } : {}),
        ...(existing.parentId ? { taskId: existing.parentId } : {}),
      });
      const update: PlannerOp = {
        kind: "update",
        entity: "note",
        id: existing.id,
        patch: { bodyMd: rewritten.bodyMd, tags: rewritten.tags },
      };
      const result = planner.apply(single([...rewritten.ops, update]), actor, {
        requireApproval: true,
        ...(input.reason ? { reason: input.reason } : {}),
      });
      return finish(result, existing.id);
    }
    case "plan_note_update": {
      const { id, trash, reason: why, ...fields } = parse(updateSchema, args);
      const existing = findNote(planner, { id });
      const patch: PlannerNotePatch = {};
      if (fields.title !== undefined) patch.title = fields.title;
      if (fields.date !== undefined) patch.date = fields.date;
      if (fields.tags !== undefined) patch.tags = fields.tags;
      if (fields.icon !== undefined) patch.icon = fields.icon;
      if (fields.cover !== undefined) patch.cover = fields.cover;
      const ops: PlannerOp[] = [];
      if (Object.keys(patch).length > 0) ops.push({ kind: "update", entity: "note", id: existing.id, patch });
      if (trash !== undefined) ops.push({ kind: trash ? "trash" : "restore", entity: "note", ids: [existing.id] });
      return finish(planner.apply(single(ops), actor, why ? { reason: why } : {}), existing.id);
    }
    default:
      throw new NoteInputError(`Unknown note tool ${tool}.`);
  }
}

export const handlePlannerNotesTool = Effect.fn("PlannerNotesTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerToolContext,
) {
  if (!PLANNER_NOTES_TOOL_NAMES.has(tool)) return null;
  const planner = context.planner;
  if (!planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof NoteInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});
