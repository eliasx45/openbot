// Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): Magic Lines without a model, for stories, the browser
// preview, tests and the E2E's fake Codex. `fakeMagicAnswers` is a deterministic fake provider: it answers the
// way the real bot is asked to (the same JSON shape), from small tables (food calories, money, durations, to-dos
// and meetings, two known wrong facts), so the whole path from the editor to the totals runs with no AI.
import { MAGIC_FALLBACK_RATES } from "@openbot/contracts/planner-magic-calc";
import { fakeMagicAnswers } from "@openbot/contracts/planner-magic-fake";
import {
  DEFAULT_MAGIC_LINES_SETTINGS,
  effectiveNoteMagic,
  isPlannerNoteMagic,
  MAGIC_BUILTIN_PRESETS,
  type MagicAnswer,
  type MagicAskResult,
  type MagicLinesSettings,
  type MagicPresetInfo,
  magicAnswerFromModel,
} from "@openbot/contracts/planner-magic-lines";
import type { MagicLinesHost } from "@openbot/ui/features/notes/magic-lines/magic-host";
import type { NotesHost } from "@openbot/ui/features/notes/notes-host";

export interface MemoryMagicHost extends MagicLinesHost {
  /** AI calls made (one per ask with uncached lines). */
  calls: number;
  /** Lines sent to the fake provider, in order. */
  asked: string[];
}

/** Magic Lines over a notes host with the fake provider: a cache per note and line hash, a call budget. */
export function memoryMagicHost(
  notes: NotesHost,
  options: { latencyMs?: number; settings?: Partial<MagicLinesSettings>; bots?: { id: string; name: string }[] } = {},
): MemoryMagicHost {
  const cache = new Map<string, MagicAnswer | null>();
  const userRows = new Set<string>();
  const presets: MagicPresetInfo[] = MAGIC_BUILTIN_PRESETS.map((preset) => ({ ...preset, edited: false }));
  const settings: MagicLinesSettings = { ...DEFAULT_MAGIC_LINES_SETTINGS, ...options.settings };
  const bots = options.bots ?? [{ id: "bot-wodie", name: "Wodie" }];
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, options.latencyMs ?? 520));
  const host: MemoryMagicHost = {
    calls: 0,
    asked: [],
    async ask(input): Promise<MagicAskResult> {
      const note = await notes.note({ id: input.noteId });
      const own = note && isPlannerNoteMagic(note.magic) ? note.magic : undefined;
      const magic = effectiveNoteMagic(own, settings);
      if (!magic) return { status: "off", answers: {} };
      if (magic.level === "quiet") return { status: "quiet", answers: {} };
      const answers: Record<string, MagicAnswer | null> = {};
      const missing = input.lines.filter((line) => {
        const key = `${input.noteId}:${line.hash}`;
        if (!input.force && cache.has(key)) {
          answers[line.id] = cache.get(key) ?? null;
          return false;
        }
        return true;
      });
      const bot = bots.find((entry) => entry.id === magic.botId) ?? bots[0];
      if (missing.length === 0) return { status: "answered", answers };
      if (host.calls >= settings.callsPerNoteDay) return { status: "budget", answers, callsLeft: 0 };
      host.calls += 1;
      host.asked.push(...missing.map((line) => line.text));
      await wait();
      const raw = fakeMagicAnswers({ lines: missing, prompt: magic.prompt, today: notes.today() });
      for (const [index, line] of missing.entries()) {
        const answer = magicAnswerFromModel(raw[index], magic.level, bot?.id);
        answers[line.id] = answer;
        const key = `${input.noteId}:${line.hash}`;
        if (!userRows.has(key)) cache.set(key, answer);
      }
      return {
        status: "answered",
        answers,
        ...(bot ? { botId: bot.id, botName: bot.name } : {}),
        callsLeft: settings.callsPerNoteDay - host.calls,
      };
    },
    cached: async (input) =>
      input.hashes.flatMap((hash) => {
        const key = `${input.noteId}:${hash}`;
        return cache.has(key) ? [{ hash, answer: cache.get(key) ?? null }] : [];
      }),
    store: async (input) => {
      for (const entry of input.entries) {
        const key = `${input.noteId}:${entry.hash}`;
        if (entry.clear) {
          cache.delete(key);
          userRows.delete(key);
        } else {
          cache.set(key, entry.answer);
          userRows.add(key);
        }
      }
    },
    bot: async () => bots[0] ?? null,
    bots: () => bots,
    presets: async () => presets.map((preset) => ({ ...preset })),
    savePreset: async (id, prompt) => {
      const preset = presets.find((entry) => entry.id === id);
      const builtin = MAGIC_BUILTIN_PRESETS.find((entry) => entry.id === id);
      if (preset && builtin) {
        preset.prompt = prompt ?? builtin.prompt;
        preset.edited = preset.prompt !== builtin.prompt;
      }
      return presets.map((entry) => ({ ...entry }));
    },
    decidePreset: async () => presets.map((entry) => ({ ...entry })),
    settings: async () => ({ ...settings }),
    rates: async () => ({ ...MAGIC_FALLBACK_RATES, date: notes.today() }),
    online: () => true,
  };
  return host;
}
