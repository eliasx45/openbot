import type { PlannerActor, PlannerNote } from "@openbot/contracts/planner";
import { formatMagicValue, magicCalculate } from "@openbot/contracts/planner-magic-calc";
import {
  defaultNoteMagic,
  MAGIC_LEVELS,
  MAGIC_LIMITS,
  MAGIC_PRESET_IDS,
  type MagicAnswer,
  type MagicLineInput,
  type MagicPresetInfo,
  magicBlockLine,
  magicBuiltinPreset,
  magicConfigKey,
  magicCounts,
  magicDocLines,
  magicLineHash,
  magicTotals,
  type PlannerNoteMagic,
} from "@openbot/contracts/planner-magic-lines";
import { parseNoteMarkdown } from "@openbot/contracts/planner-note-markdown";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { type MagicLines, MagicLinesError } from "./magic-lines";
import { PlannerError, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";
import type { PlannerToolContext } from "./planner-tools";

/**
 * Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): the agent side of every Magic Lines action. Deferred
 * like the other planner tools (tool_search).
 * - plan_line_answers: the answers and app-computed totals the user sees (refresh asks the bot for missing lines,
 *   under the note's budget). Free: it reads and computes.
 * - plan_line_answer: an agent's value for a line is a suggestion the user accepts with Tab; a hint asks again.
 * - plan_magic_lines: a note's setup (on/off, preset, instructions, level, bot). It is a note update, so the
 *   planner's approval policy applies (asks unless the agent owns the note) and ⌘Z undoes it.
 * - plan_magic_presets: lists the preset prompt files; an edit is a suggestion the user applies in the sheet.
 * Not tools: Tab-inserting a result, Apply fix and Insert as text are note edits (plan_note_replace, which asks);
 * the Task and Event chips are plan_create_task / plan_create_event with the line's title and date.
 */

const noteId = plannerId;
const answersSchema = z.strictObject({
  noteId,
  refresh: z.boolean().optional().describe("ask the bot for unanswered lines"),
});
const answerSchema = z.strictObject({
  noteId,
  line: z.number().int().min(1).max(100_000),
  value: z.number().finite().optional(),
  unit: z.string().min(1).max(16).optional(),
  hint: z.string().trim().min(1).max(MAGIC_LIMITS.hint).optional(),
});
const setupSchema = z.strictObject({
  noteId,
  enabled: z.boolean().optional(),
  preset: z.enum(MAGIC_PRESET_IDS).optional(),
  prompt: z.string().trim().min(1).max(MAGIC_LIMITS.prompt).optional(),
  level: z.enum(MAGIC_LEVELS).optional(),
  botId: z.string().min(1).max(128).nullable().optional().describe("null = best fit"),
});
const presetsSchema = z.strictObject({
  id: z.enum(MAGIC_PRESET_IDS).optional(),
  prompt: z.string().trim().min(1).max(MAGIC_LIMITS.prompt).optional(),
});

export const PLANNER_MAGIC_TOOL_DEFINITIONS = [
  {
    name: "plan_line_answers",
    description:
      "A note's Magic Lines: each line's answer (calc, ~estimate, user value, fix, task/event chip) and the app's totals per unit.",
    shape: answersSchema.shape,
  },
  {
    name: "plan_line_answer",
    description: "Suggest a value for a Magic Lines line (the user accepts it), or re-ask with a hint.",
    shape: answerSchema.shape,
  },
  {
    name: "plan_magic_lines",
    description: "Set a note's Magic Lines: on/off, preset, instructions, level, bot. Asks unless you own the note.",
    shape: setupSchema.shape,
  },
  {
    name: "plan_magic_presets",
    description: "List Magic Lines preset prompts, or propose an edit (the user applies it).",
    shape: presetsSchema.shape,
  },
] as const;

export const PLANNER_MAGIC_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_MAGIC_TOOL_DEFINITIONS.map((tool) => tool.name),
);

class MagicInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new MagicInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

export interface PlannerMagicToolContext extends PlannerToolContext {
  magic: MagicLines | null;
}

interface LineView {
  line: number;
  text: string;
  section?: string;
  answer: string;
  kind: string;
  source: MagicAnswer["source"];
  value?: number;
  unit?: string;
  fix?: string;
  due?: string;
}

function findNote(planner: PlannerStore, id: string): PlannerNote {
  const note = planner.note({ id });
  if (!note || note.trashedAt) throw new MagicInputError("No such note. Use plan_note_list to find it.");
  return note;
}

/** The note's lines as the editor sees them, with their sections, calculator answers and line hashes. */
function magicNoteLines(note: PlannerNote, magic: PlannerNoteMagic | null, today: string) {
  const blocks = parseNoteMarkdown(note.bodyMd).map(magicBlockLine);
  const lines = magicDocLines(blocks);
  const configKey = magic ? magicConfigKey(magic) : null;
  return lines.map((line, index) => {
    const calc = line.role === "text" ? magicCalculate(line.text, { today }) : null;
    return {
      index,
      ...line,
      calc,
      hash: configKey && line.role === "text" ? magicLineHash(configKey, line.section, line.text) : null,
    };
  });
}

async function answers(
  input: z.infer<typeof answersSchema>,
  planner: PlannerStore,
  magicLines: MagicLines,
  today: string,
) {
  const note = findNote(planner, input.noteId);
  const magic = magicLines.effective(note);
  const lines = magicNoteLines(note, magic, today);
  const cached = new Map<string, MagicAnswer | null>();
  const hashes = lines.flatMap((line) => (line.hash && !line.calc ? [line.hash] : []));
  for (const entry of magicLines.cached(note.id, hashes)) cached.set(entry.hash, entry.answer);
  let status: string | undefined;
  if (input.refresh && magic) {
    const missing: MagicLineInput[] = lines.flatMap((line) =>
      line.hash && !line.calc && !cached.has(line.hash)
        ? [
            {
              id: String(line.index),
              hash: line.hash,
              text: line.text,
              ...(line.section ? { section: line.section } : {}),
            },
          ]
        : [],
    );
    if (missing.length > 0) {
      const result = await magicLines.ask({ noteId: note.id, lines: missing });
      status = result.status;
      for (const line of missing) {
        const answer = result.answers[line.id];
        if (answer !== undefined) cached.set(line.hash, answer);
      }
    }
  }
  const views: LineView[] = [];
  const counted: { value: number; unit?: string | undefined }[] = [];
  for (const line of lines) {
    let answer: MagicAnswer | null = null;
    if (line.calc && (line.calc.kind === "result" || line.calc.kind === "ghost"))
      answer = {
        kind: "value",
        source: "calc",
        text: `= ${line.calc.estimate ? "~" : ""}${line.calc.text}`,
        ...(line.calc.value !== undefined ? { value: line.calc.value } : {}),
        ...(line.calc.unit ? { unit: line.calc.unit } : {}),
      };
    else if (line.hash) answer = cached.get(line.hash) ?? null;
    if (!answer) continue;
    if (magicCounts(answer)) counted.push({ value: answer.value, unit: answer.unit });
    views.push({
      line: line.index + 1,
      text: line.text.slice(0, 200),
      ...(line.section ? { section: line.section } : {}),
      answer: answer.text,
      kind: answer.kind,
      source: answer.source,
      ...(answer.value !== undefined ? { value: answer.value } : {}),
      ...(answer.unit ? { unit: answer.unit } : {}),
      ...(answer.fix ? { fix: answer.fix.line } : {}),
      ...(answer.due ? { due: `${answer.due.date}${answer.due.time ? ` ${answer.due.time}` : ""}` } : {}),
    });
    if (views.length >= 400) break;
  }
  const bot = magic ? magicLines.bot(magic) : null;
  return {
    noteId: note.id,
    title: note.title,
    magicLines: magic
      ? {
          preset: magic.preset,
          level: magic.level,
          bot: bot ? { id: bot.id, name: bot.name } : null,
          own: Boolean(note.magic),
        }
      : "off (only the calculator answers)",
    lines: views,
    totals: magicTotals(counted).map((total) => ({
      unit: total.unit,
      total: total.total,
      text: formatMagicValue(total.total, total.unit ?? undefined, false, true),
      lines: total.count,
    })),
    callsLeftToday: magicLines.callsLeft(note.id),
    ...(status && status !== "answered" ? { askStatus: status } : {}),
  };
}

/** A setup, suggestion or hint reply. */
interface MagicToolStatus {
  status: string;
  answer?: MagicAnswer | string | null;
  line?: number;
  message?: string;
  next?: string;
  proposalId?: string;
  reason?: string;
  changeId?: string;
  magicLines?: PlannerNoteMagic;
  id?: string;
}

type MagicToolReply =
  | Awaited<ReturnType<typeof answers>>
  | MagicToolStatus
  | MagicPresetInfo
  | Pick<MagicPresetInfo, "id" | "name" | "prompt" | "edited">[]
  | undefined;

async function runTool(
  tool: string,
  args: unknown,
  context: PlannerMagicToolContext & { planner: PlannerStore; magic: MagicLines },
): Promise<MagicToolReply> {
  const { planner, magic: magicLines, agentId } = context;
  const actor: PlannerActor = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  const today = planner.today(context.timezone);
  switch (tool) {
    case "plan_line_answers":
      return answers(parse(answersSchema, args), planner, magicLines, today);
    case "plan_line_answer": {
      const input = parse(answerSchema, args);
      const note = findNote(planner, input.noteId);
      const magic = magicLines.effective(note);
      if (!magic) throw new MagicInputError("Magic Lines is off for this note. Turn it on with plan_magic_lines.");
      const line = magicNoteLines(note, magic, today)[input.line - 1];
      if (!line?.hash) throw new MagicInputError("That line has no answer slot (a label, heading or empty line).");
      if (input.hint) {
        const result = await magicLines.ask({
          noteId: note.id,
          force: true,
          lines: [
            {
              id: "0",
              hash: line.hash,
              text: line.text,
              hint: input.hint,
              ...(line.section ? { section: line.section } : {}),
            },
          ],
        });
        return {
          status: result.status,
          answer: result.answers["0"] ?? null,
          ...(result.message ? { message: result.message } : {}),
        };
      }
      if (input.value === undefined) throw new MagicInputError("Give a value (with its unit) or a hint.");
      const suggestion: MagicAnswer = {
        kind: "suggestion",
        source: "ai",
        text: formatMagicValue(input.value, input.unit),
        value: input.value,
        ...(input.unit ? { unit: input.unit } : {}),
        suggestedBy: agentId,
      };
      magicLines.store(note.id, [{ hash: line.hash, answer: suggestion }]);
      return { status: "suggested", line: input.line, answer: suggestion.text, next: "The user accepts it with Tab." };
    }
    case "plan_magic_lines": {
      const input = parse(setupSchema, args);
      const note = findNote(planner, input.noteId);
      const current = note.magic ?? defaultNoteMagic("helper");
      const next: PlannerNoteMagic = { ...current };
      if (input.preset) {
        next.preset = input.preset;
        next.prompt =
          magicLines.presets().find((preset) => preset.id === input.preset)?.prompt ??
          magicBuiltinPreset(input.preset)?.prompt ??
          next.prompt;
      }
      if (input.prompt) {
        next.prompt = input.prompt;
        if (!input.preset) next.preset = "custom";
      }
      if (input.level) next.level = input.level;
      if (input.enabled !== undefined) next.enabled = input.enabled;
      if (input.botId === null) delete next.botId;
      else if (input.botId) next.botId = input.botId;
      const result = planner.apply({ kind: "update", entity: "note", id: note.id, patch: { magic: next } }, actor);
      if (result.status === "pending")
        return {
          status: "pending",
          proposalId: result.proposal.id,
          reason: result.proposal.reason,
          next: "The user approves or rejects it in the planner. Do not propose it again.",
        };
      return { status: "done", changeId: result.change.id, magicLines: next };
    }
    case "plan_magic_presets": {
      const input = parse(presetsSchema, args);
      if (input.prompt) {
        if (!input.id) throw new MagicInputError("Say which preset (id) to change.");
        magicLines.savePreset(input.id, input.prompt, actor);
        return {
          status: "suggested",
          id: input.id,
          next: "The user applies or dismisses it in the Magic Lines sheet.",
        };
      }
      const presets = magicLines.presets();
      return input.id
        ? presets.find((preset) => preset.id === input.id)
        : presets.map(({ id, name, prompt, edited }) => ({ id, name, prompt, edited }));
    }
    default:
      throw new MagicInputError(`Unknown Magic Lines tool ${tool}.`);
  }
}

export const handlePlannerMagicTool = Effect.fn("PlannerMagicTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerMagicToolContext,
) {
  if (!PLANNER_MAGIC_TOOL_NAMES.has(tool)) return null;
  const { planner, magic } = context;
  if (!planner || !magic) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.tryPromise({
    try: async () => openBotToolResult(await runTool(tool, args, { ...context, planner, magic })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof MagicInputError || cause instanceof MagicLinesError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});
