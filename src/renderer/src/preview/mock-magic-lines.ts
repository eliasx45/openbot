// Fork (WP-MAGIC, "Magic Lines ✦"): Magic Lines in the browser preview and Storybook, answered by the fake
// provider (no model, nothing leaves the page).
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { MAGIC_FALLBACK_RATES } from "@openbot/contracts/planner-magic-calc";
import { fakeMagicAnswers } from "@openbot/contracts/planner-magic-fake";
import {
  DEFAULT_MAGIC_LINES_SETTINGS,
  MAGIC_BUILTIN_PRESETS,
  type MagicAnswer,
  magicAnswerFromModel,
} from "@openbot/contracts/planner-magic-lines";

export function mockMagicLines(): OpenBotDesktopApi["magicLines"] {
  const cache = new Map<string, MagicAnswer | null>();
  const today = () => new Date().toISOString().slice(0, 10);
  const presets = () => MAGIC_BUILTIN_PRESETS.map((preset) => ({ ...preset, edited: false }));
  return {
    ask: async (input) => {
      const answers: Record<string, MagicAnswer | null> = {};
      const raw = fakeMagicAnswers({ lines: input.lines, prompt: "", today: today() });
      for (const [index, line] of input.lines.entries()) {
        const answer = magicAnswerFromModel(raw[index], "normal", "preview-bot");
        cache.set(`${input.noteId}:${line.hash}`, answer);
        answers[line.id] = answer;
      }
      return { status: "answered", answers, botId: "preview-bot", botName: "Wodie" };
    },
    cached: async (input) =>
      input.hashes.flatMap((hash) => {
        const key = `${input.noteId}:${hash}`;
        return cache.has(key) ? [{ hash, answer: cache.get(key) ?? null }] : [];
      }),
    store: async (input) => {
      for (const entry of input.entries) cache.set(`${input.noteId}:${entry.hash}`, entry.answer);
    },
    bot: async () => ({ id: "preview-bot", name: "Wodie" }),
    presets: async () => presets(),
    savePreset: async () => presets(),
    decidePreset: async () => presets(),
    settings: async () => ({ ...DEFAULT_MAGIC_LINES_SETTINGS }),
    setSettings: async (settings) => settings,
    rates: async () => ({ ...MAGIC_FALLBACK_RATES, date: today() }),
  };
}
