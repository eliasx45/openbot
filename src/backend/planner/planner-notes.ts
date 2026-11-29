import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  isPlannerEvent,
  isPlannerNote,
  isPlannerTask,
  PLANNER_LIMITS,
  type PlannerItem,
  type PlannerItemRef,
  type PlannerNote,
  type PlannerNoteLookup,
  type PlannerNotePage,
  type PlannerNoteQuery,
  type PlannerNoteSummary,
  type PlannerOp,
} from "@openbot/contracts/planner";
import {
  type NoteBlock,
  noteBodyTags,
  noteDayTitle,
  noteHashtags,
  noteInlineText,
  noteLineTitle,
  parseNoteInline,
  parseNoteMarkdown,
  serializeNoteMarkdown,
} from "@openbot/contracts/planner-note-markdown";
import { isString } from "@openbot/contracts/runtime-values";
import { newPlannerId, parsePlannerRow, plannerFail, readPlannerItem } from "./planner-ops";

/**
 * Fork (docs/fork/FEATURES.md #155, WP-NOTES): reads for the notes page and the note tools, and
 * the step that turns new lines of a note body (`- [ ] …`, `@event …`, `@note …`) into real planner items.
 * Writes still go through `PlannerStore.apply`: these functions only build ops.
 */

function noteRow(value: unknown): PlannerNote {
  const note = parsePlannerRow("note", value);
  if (!isPlannerNote(note)) throw plannerFail("invalid", "A planner note row is damaged.");
  return note;
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/gu, (match) => `\\${match}`);
}

/** Plain text from the start of a body, for list rows. */
function noteSnippet(bodyMd: string): string {
  return bodyMd
    .slice(0, 600)
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*(?:#{1,3} |[-*+] \[[ xX]\] |[-*+] |\d+[.)] |> )/u, "")
        .replace(/ ?@task:[A-Za-z0-9_.:-]+$/u, "")
        .replace(/^@(?:event|note|view|task)(?::[A-Za-z0-9_.:-]+)? ?/u, "")
        .replace(/^!(?:video|file|link)?\[([^\]]*)\]\([^)]*\)$/u, "$1")
        .replace(/^(?:---|`{3,}.*|\|[- |:]+\|)$/u, ""),
    )
    .map((line) => noteInlineText(parseNoteInline(line)).trim())
    .filter((line) => line !== "")
    .join("  ")
    .slice(0, 200);
}

function summary(note: PlannerNote): PlannerNoteSummary {
  return {
    id: note.id,
    title: note.title,
    ...(note.icon ? { icon: note.icon } : {}),
    ...(note.cover ? { cover: note.cover } : {}),
    ...(note.date ? { date: note.date } : {}),
    ...(note.parentId ? { parentId: note.parentId } : {}),
    tags: note.tags,
    snippet: noteSnippet(note.bodyMd),
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

export function listPlannerNotes(db: DatabaseSync, query: PlannerNoteQuery = {}): PlannerNotePage {
  const limit = Math.min(Math.max(query.limit ?? 100, 1), PLANNER_LIMITS.page);
  const where = ["trashed_at IS NULL"];
  const values: SQLInputValue[] = [];
  if (query.parentId !== undefined) {
    where.push("json_extract(item_json, '$.parentId') = ?");
    values.push(query.parentId);
  } else where.push("json_extract(item_json, '$.parentId') IS NULL");
  if (query.date !== undefined) {
    where.push("note_date = ?");
    values.push(query.date);
  } else if (query.dated === true) where.push("note_date IS NOT NULL");
  else if (query.dated === false) where.push("note_date IS NULL");
  if (query.tag !== undefined) {
    where.push("EXISTS (SELECT 1 FROM json_each(item_json, '$.tags') WHERE lower(value) = lower(?))");
    values.push(query.tag);
  }
  const text = query.text?.trim() ?? "";
  if (text !== "") {
    where.push("(title LIKE ? ESCAPE '\\' OR json_extract(item_json, '$.bodyMd') LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(text)}%`;
    values.push(pattern, pattern);
  }
  const order =
    query.sort === "title"
      ? "lower(title), note_id"
      : query.sort === "created"
        ? "json_extract(item_json, '$.createdAt') DESC, note_id"
        : "updated_at DESC, note_id";
  const offset = query.cursor !== undefined ? Number.parseInt(query.cursor, 10) || 0 : 0;
  // Only the head of each body is read: a list of long notes stays cheap.
  const rows = db
    .prepare(
      `SELECT json_set(item_json, '$.bodyMd', substr(json_extract(item_json, '$.bodyMd'), 1, 600)) AS item_json
       FROM planner_notes WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`,
    )
    .all(...values, limit + 1, offset)
    .map((row) => noteRow(row.item_json));
  const tags = db
    .prepare(
      `SELECT lower(tag.value) AS tag, count(*) AS count FROM planner_notes, json_each(planner_notes.item_json, '$.tags') AS tag
       WHERE planner_notes.trashed_at IS NULL AND json_extract(planner_notes.item_json, '$.parentId') IS NULL
       GROUP BY lower(tag.value) ORDER BY count DESC, tag LIMIT 200`,
    )
    .all()
    .map((row) => ({ tag: String(row.tag), count: Number(row.count) }));
  return {
    notes: rows.slice(0, limit).map(summary),
    next: rows.length > limit ? String(offset + limit) : null,
    tags,
  };
}

export function findPlannerNote(db: DatabaseSync, lookup: PlannerNoteLookup): PlannerNote | null {
  if (lookup.id !== undefined) {
    const item = readPlannerItem(db, "note", lookup.id);
    return item && isPlannerNote(item) ? item : null;
  }
  if (lookup.date === undefined) return null;
  // The day note is the first note pinned to the day (a task's note never is).
  const row = db
    .prepare(
      `SELECT item_json FROM planner_notes WHERE note_date = ? AND trashed_at IS NULL
       AND json_extract(item_json, '$.parentId') IS NULL
       ORDER BY json_extract(item_json, '$.createdAt'), note_id LIMIT 1`,
    )
    .get(lookup.date);
  return row ? noteRow(row.item_json) : null;
}

/** The title a day note gets: "Sun, 29 Nov 2026". */
export const dayNoteTitle = noteDayTitle;

export function readPlannerItems(db: DatabaseSync, refs: readonly PlannerItemRef[]): PlannerItem[] {
  return refs.slice(0, PLANNER_LIMITS.ids).flatMap((ref) => {
    const item = readPlannerItem(db, ref.entity, ref.id);
    return item ? [item] : [];
  });
}

export interface NoteMaterializeContext {
  noteId: string;
  /** The note's day: new to-dos are due on it, and events and notes made from lines land on it. */
  date?: string;
  /** A task's note: top-level to-dos become its subtasks. */
  taskId?: string;
  today: string;
  /** Task lines of the old body, for matching to-dos by title (a rewrite). */
  previous?: readonly NoteBlock[];
}

/**
 * Gives every new line an item: an id-less `- [ ]` line becomes a task (subtask of the to-do above it when
 * indented, `#tags` become its tags), an id-less `@event` line an all-day event, an id-less `@note` line a
 * linked note. Returns the bound blocks and the create ops (with ids chosen here, so one batch writes all).
 */
export function materializeNoteBlocks(
  blocks: readonly NoteBlock[],
  context: NoteMaterializeContext,
): { blocks: NoteBlock[]; ops: PlannerOp[] } {
  const ops: PlannerOp[] = [];
  const reusable = new Map<string, string[]>();
  for (const block of context.previous ?? [])
    if (block.type === "task" && block.id) {
      const key = noteLineTitle(block.content).toLowerCase();
      reusable.set(key, [...(reusable.get(key) ?? []), block.id]);
    }
  const used = new Set<string>(blocks.flatMap((block) => (block.type === "task" && block.id ? [block.id] : [])));
  const parents: { indent: number; id: string }[] = [];
  const day = context.date ?? context.today;
  const noteLink = { kind: "note" as const, id: context.noteId };
  const out = blocks.map((block): NoteBlock => {
    if (block.type !== "task") {
      if (block.type !== "paragraph" || block.indent === 0) parents.length = 0;
      if ((block.type === "event" || block.type === "note") && block.id === null) {
        const title = noteLineTitle(block.content);
        if (title === "") return block;
        const id = newPlannerId();
        if (block.type === "event")
          ops.push({
            kind: "create",
            entity: "event",
            item: {
              id,
              title,
              start: `${day}T00:00`,
              end: `${day}T23:59`,
              allDay: true,
              source: "note",
              links: [noteLink],
            },
          });
        else
          ops.push({
            kind: "create",
            entity: "note",
            item: {
              id,
              title,
              source: "note",
              links: [noteLink],
              ...(context.date ? { date: context.date } : {}),
            },
          });
        return { ...block, id };
      }
      return block;
    }
    while (parents.length > 0 && (parents.at(-1)?.indent ?? 0) >= block.indent) parents.pop();
    const parentId = parents.at(-1)?.id ?? context.taskId;
    let id = block.id;
    if (id === null) {
      const title = noteLineTitle(block.content);
      if (title === "") return block;
      const match = reusable.get(title.toLowerCase())?.find((candidate) => !used.has(candidate));
      if (match) {
        id = match;
        used.add(match);
      } else {
        id = newPlannerId();
        const tags = noteHashtags(noteInlineText(block.content));
        ops.push({
          kind: "create",
          entity: "task",
          item: {
            id,
            title,
            source: "note",
            links: [noteLink],
            ...(tags.length > 0 ? { tags } : {}),
            ...(block.done ? { status: "done" } : {}),
            ...(parentId ? { parentId } : {}),
            ...(context.date ? { due: { date: context.date } } : {}),
          },
        });
      }
    }
    parents.push({ indent: block.indent, id });
    return { ...block, id };
  });
  return { blocks: out, ops };
}

/** The note's tags after a body change: tags set by hand stay, body `#tags` follow the body. */
export function nextNoteTags(note: Pick<PlannerNote, "tags" | "bodyMd">, blocks: readonly NoteBlock[]): string[] {
  const before = new Set(noteBodyTags(parseNoteMarkdown(note.bodyMd)));
  const kept = note.tags.filter((tag) => !before.has(tag.toLowerCase()));
  const tags = [...kept];
  for (const tag of noteBodyTags(blocks)) if (!tags.some((entry) => entry.toLowerCase() === tag)) tags.push(tag);
  return tags.slice(0, PLANNER_LIMITS.tags);
}

/** Refreshes bound lines from their items (title, done) so a reader sees the live state. */
export function liveNoteBlocks(
  blocks: readonly NoteBlock[],
  item: (ref: PlannerItemRef) => PlannerItem | null,
): NoteBlock[] {
  return blocks.map((block) => {
    if (block.type === "task" && block.id) {
      const task = item({ entity: "task", id: block.id });
      if (!task || !isPlannerTask(task)) return block;
      const done = task.status === "done";
      const same = noteLineTitle(block.content) === task.title;
      return {
        ...block,
        done,
        content: same ? block.content : [{ type: "text", text: task.title }],
      };
    }
    if (block.type === "event" && block.id) {
      const event = item({ entity: "event", id: block.id });
      if (event && isPlannerEvent(event) && noteLineTitle(block.content) !== event.title)
        return { ...block, content: [{ type: "text", text: event.title }] };
    }
    if (block.type === "note" && block.id) {
      const linked = item({ entity: "note", id: block.id });
      if (linked && isPlannerNote(linked) && noteLineTitle(block.content) !== linked.title)
        return { ...block, content: [{ type: "text", text: linked.title }] };
    }
    return block;
  });
}

const KEPT_MEDIA = new Set(["image", "video", "link", "file"]);

function mediaKey(block: NoteBlock): string | null {
  if (block.type === "image" || block.type === "video" || block.type === "file") return `${block.type}:${block.src}`;
  if (block.type === "link") return `link:${block.url}`;
  return null;
}

/**
 * A rewrite (Woday's replace_note_content): to-dos are matched by title, not duplicated; images, videos,
 * link cards and files the new text drops are kept at the end; tasks whose lines are gone go to the trash.
 */
export function rewriteNote(
  note: PlannerNote,
  content: string,
  context: Omit<NoteMaterializeContext, "noteId" | "previous">,
): { bodyMd: string; tags: string[]; ops: PlannerOp[] } {
  const previous = parseNoteMarkdown(note.bodyMd);
  const next = parseNoteMarkdown(content);
  const keys = new Set(next.map(mediaKey).filter(isString));
  const kept = previous.filter((block) => KEPT_MEDIA.has(block.type) && !keys.has(mediaKey(block) ?? ""));
  const materialized = materializeNoteBlocks([...next, ...kept], { ...context, noteId: note.id, previous });
  const live = new Set(materialized.blocks.flatMap((block) => (block.type === "task" && block.id ? [block.id] : [])));
  const gone = previous.flatMap((block) =>
    block.type === "task" && block.id && !live.has(block.id) ? [block.id] : [],
  );
  const ops = [...materialized.ops];
  if (gone.length > 0) ops.push({ kind: "trash", entity: "task", ids: gone });
  return { bodyMd: serializeNoteMarkdown(materialized.blocks), tags: nextNoteTags(note, materialized.blocks), ops };
}

/** Adds lines at the end of a note body (one blank line between, unless both sides are list lines). */
export function appendToNote(
  note: PlannerNote,
  content: string,
  context: Omit<NoteMaterializeContext, "noteId">,
): { bodyMd: string; tags: string[]; ops: PlannerOp[] } {
  const added = materializeNoteBlocks(parseNoteMarkdown(content), { ...context, noteId: note.id });
  const tail = serializeNoteMarkdown(added.blocks);
  const current = parseNoteMarkdown(note.bodyMd);
  const empty = current.length === 1 && current[0]?.type === "paragraph" && current[0].content.length === 0;
  const bodyMd = empty ? tail : `${note.bodyMd}${listJoin(current.at(-1), added.blocks[0]) ? "\n" : "\n\n"}${tail}`;
  return { bodyMd, tags: nextNoteTags(note, [...current, ...added.blocks]), ops: added.ops };
}

function listJoin(left: NoteBlock | undefined, right: NoteBlock | undefined): boolean {
  const list = (block: NoteBlock | undefined) =>
    block !== undefined && ["bullet", "ordered", "task", "event", "note"].includes(block.type);
  return list(left) && list(right);
}
