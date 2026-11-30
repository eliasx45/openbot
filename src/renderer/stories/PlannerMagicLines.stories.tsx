// Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): answers at the end of note lines, on an in-memory
// planner with the fake provider (no model): the calculator, AI answers with a skeleton that swaps in one
// frame, header totals, struck stale answers, chips, the correction card and a 2,000-line note.
import type { PlannerNote } from "@openbot/contracts/planner";
import { defaultNoteMagic, type MagicPresetId, type PlannerNoteMagic } from "@openbot/contracts/planner-magic-lines";
import { type NoteBlock, serializeNoteMarkdown } from "@openbot/contracts/planner-note-markdown";
import { magicLinesExtension } from "@openbot/ui/features/notes/magic-lines/MagicLines";
import { NotesPage } from "@openbot/ui/features/notes/NotesPage";
import { untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { memoryMagicHost } from "../src/features/planner/magic-memory-host";
import { memoryNotesHost } from "../src/features/planner/notes-memory-host";

/** Lines as Woday writes them: `# ` a heading, `` an empty line, anything else a text line. */
function body(lines: readonly string[]): string {
  const blocks: NoteBlock[] = lines.map((line) =>
    line.startsWith("# ")
      ? { type: "heading", level: 2, content: [{ type: "text", text: line.slice(2) }] }
      : { type: "paragraph", indent: 0, content: line ? [{ type: "text", text: line }] : [] },
  );
  return serializeNoteMarkdown(blocks);
}

const DAILY = [
  "breakfast:",
  "2 eggs and a slice of toast",
  "launch chicken burrito",
  "1 apple",
  "2 cup coffees",
  "",
  "expenses:",
  "50 usd gas",
  "100 usd domain",
  "",
  "income:",
  "4500 usd salary",
  "1500 usd logo design",
  "",
  "12*450+400",
  "120 euro in usd",
  "",
  "time log:",
  "2 hours works on UI design",
  "45 min meeting",
  "",
  "call Peter by Friday 2pm",
  "buy a birthday gift for Anna tomorrow",
  "1 btc today 10000 usd",
  "The Eiffel tower 500m tall",
];

function note(id: string, title: string, lines: readonly string[], magic?: PlannerNoteMagic): PlannerNote {
  return {
    id,
    title,
    bodyMd: body(lines),
    tags: [],
    icon: "🗒️",
    cover: "gradient:forest",
    ...(magic ? { magic } : {}),
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: "2026-11-23T09:00:00.000Z",
    updatedAt: "2026-11-23T09:00:00.000Z",
  };
}

function Page(props: {
  preset: MagicPresetId | "off";
  lines: "daily" | "calories" | "calculator" | "long";
  latencyMs: number;
}) {
  const seed = untrack(() => ({ preset: props.preset, lines: props.lines, latencyMs: props.latencyMs }));
  const notes = memoryNotesHost({ today: "2026-11-23" });
  const magic = memoryMagicHost(notes, { latencyMs: seed.latencyMs });
  const setup = seed.preset === "off" ? undefined : defaultNoteMagic(seed.preset);
  const lines =
    seed.lines === "calories"
      ? ["breakfast:", "2 eggs and a slice of toast", "1 apple", "2 cup coffees"]
      : seed.lines === "calculator"
        ? [
            "25*18+120",
            "250 + 15%",
            "5 km in miles",
            "120 EUR in USD",
            "today + 10 days",
            "2 h 30 min + 45 min",
            "25*18+120 =",
          ]
        : seed.lines === "long"
          ? Array.from({ length: 2_000 }, (_, index) =>
              index % 50 === 0
                ? `# Day ${index / 50 + 1}`
                : index % 7 === 0
                  ? `${index}*3+${index % 11}`
                  : `${(index % 4) + 1} eggs and toast ${index}`,
            )
          : DAILY;
  notes.store.note.set(
    "magic-note",
    note("magic-note", seed.lines === "long" ? "A long log" : "Daily notes", lines, setup),
  );
  // For the CDP acceptance run (scripts/fork/magic-lines/e2e.ts): the planner and the fake provider.
  Object.assign(window, { magicStory: { notes, magic } });
  const extension = magicLinesExtension({ host: magic, notes });
  return (
    <div style={{ height: "100vh" }}>
      <NotesPage host={notes} initialNoteId="magic-note" extension={extension} />
    </div>
  );
}

const meta = {
  title: "Planner/Magic Lines",
  component: Page,
  args: { preset: "helper", lines: "daily", latencyMs: 520 },
  argTypes: {
    preset: { control: "select", options: ["off", "helper", "calories", "budget", "time-log"] },
    lines: { control: "inline-radio", options: ["daily", "calories", "calculator", "long"] },
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Page>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Woday's video note: meals, expenses, income, a calculation, a time log, an event chip, two fixes. */
export const DailyNotes: Story = {};

/** The acceptance case: the Calories preset over 3 lines, `~kcal` answers and the app-computed total. */
export const Calories: Story = { args: { preset: "calories", lines: "calories" } };

/** Magic Lines off: the calculator still answers every line that is a calculation, with no AI. */
export const CalculatorOnly: Story = { args: { preset: "off", lines: "calculator" } };

/** Typing stays smooth with answers on 2,000 lines. */
export const LongNote: Story = { args: { preset: "calories", lines: "long", latencyMs: 200 } };
