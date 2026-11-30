// Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): the notes editor's Magic Lines. This computer only; every
// call is the user's (a preset saved here is the user's own edit, not an agent's suggestion).

import {
  isMagicAnswer,
  MAGIC_LIMITS,
  MAGIC_PRESET_IDS,
  type MagicAnswer,
} from "@openbot/contracts/planner-magic-lines";
import { z } from "zod";
import type { MagicLines } from "../../backend/planner/magic-lines";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { handler, payloadHandler } from "./define-ipc-group";

const id = z.string().min(1).max(128);
const hash = z.string().min(1).max(64);
const answer = z.custom<MagicAnswer>(isMagicAnswer);
const ask = z.strictObject({
  noteId: id,
  force: z.boolean().optional(),
  lines: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(64),
        hash,
        text: z.string().max(MAGIC_LIMITS.lineText * 4),
        section: z.string().max(200).optional(),
        hint: z.string().max(MAGIC_LIMITS.hint).optional(),
      }),
    )
    .max(400),
});
const cached = z.strictObject({ noteId: id, hashes: z.array(hash).max(20_000) });
const store = z.strictObject({
  noteId: id,
  entries: z.array(z.strictObject({ hash, answer: answer.nullable(), clear: z.boolean().optional() })).max(2_000),
});
const presetId = z.enum(MAGIC_PRESET_IDS);
const savePreset = z.strictObject({ id: presetId, prompt: z.string().max(MAGIC_LIMITS.prompt).nullable() });
const decidePreset = z.strictObject({ id: presetId, apply: z.boolean() });
const settings = z.strictObject({
  everywhere: z.boolean(),
  defaultBotId: id.optional(),
  callsPerNoteDay: z.number().int().min(0).max(5_000),
});
const note = z.strictObject({ noteId: id });

function decoder<T>(schema: z.ZodType<T>, label: string) {
  return (value: unknown): T => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new Error(`Invalid Magic Lines ${label} request.`);
    return parsed.data;
  };
}

export function magicLinesIpcHandlers(dependencies: {
  magicLines: () => MagicLines | null;
}): Pick<IpcGroupHandlers, "magicLines"> {
  const magic = () => {
    const current = dependencies.magicLines();
    if (!current) throw new Error("The planner is not ready.");
    return current;
  };
  return {
    magicLines: {
      ask: payloadHandler(decoder(ask, "ask"), (input) => magic().ask(input)),
      cached: payloadHandler(decoder(cached, "cache"), (input) => magic().cached(input.noteId, input.hashes)),
      store: payloadHandler(decoder(store, "store"), (input) => magic().store(input.noteId, input.entries)),
      bot: payloadHandler(decoder(note, "bot"), (input) => magic().noteBot(input.noteId)),
      presets: handler(() => magic().presets()),
      savePreset: payloadHandler(decoder(savePreset, "preset"), (input) =>
        magic().savePreset(input.id, input.prompt, { kind: "user" }),
      ),
      decidePreset: payloadHandler(decoder(decidePreset, "preset"), (input) =>
        magic().decidePreset(input.id, input.apply),
      ),
      settings: handler(() => magic().settings()),
      setSettings: payloadHandler(decoder(settings, "settings"), (input) => magic().setSettings(input)),
      rates: handler(() => magic().rates()),
    },
  };
}
