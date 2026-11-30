/**
 * Fork (WP-MAGIC, "Magic Lines ✦"): what Magic Lines needs from the app. The desktop wires it to
 * `window.openbot.magicLines` (src/renderer/src/features/planner/magic-lines-port.ts); stories and tests use a
 * fake provider. The note's own setup is written through the notes host (`planner.apply`), not here.
 */
import type { MagicRates } from "@openbot/contracts/planner-magic-calc";
import type {
  MagicAskInput,
  MagicAskResult,
  MagicBot,
  MagicCachedInput,
  MagicLinesSettings,
  MagicPresetId,
  MagicPresetInfo,
  MagicStoredAnswer,
  MagicStoreInput,
} from "@openbot/contracts/planner-magic-lines";

export interface MagicLinesHost {
  ask(input: MagicAskInput): Promise<MagicAskResult>;
  cached(input: MagicCachedInput): Promise<MagicStoredAnswer[]>;
  store(input: MagicStoreInput): Promise<void>;
  /** The bot answering this note now (its pick or the best fit). */
  bot(noteId: string): Promise<MagicBot | null>;
  /** Every bot the user can pick. */
  bots(): readonly MagicBot[];
  presets(): Promise<MagicPresetInfo[]>;
  savePreset(id: MagicPresetId, prompt: string | null): Promise<MagicPresetInfo[]>;
  decidePreset(id: MagicPresetId, apply: boolean): Promise<MagicPresetInfo[]>;
  settings(): Promise<MagicLinesSettings>;
  /** The day's exchange rates for the calculator (built-in ones offline). */
  rates(): Promise<MagicRates | null>;
  /** False while offline: only the calculator answers. */
  online?: (() => boolean) | undefined;
}
