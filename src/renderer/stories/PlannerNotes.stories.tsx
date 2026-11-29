// Fork (docs/fork/FEATURES.md #155): the Notes page and the block editor on an in-memory planner
// with 5,000 tasks and a 2,000-block note.
import { isPlannerTask } from "@openbot/contracts/planner";
import { DayNote, TaskNote } from "@openbot/ui/features/notes/LazyNotes";
import { NotesPage } from "@openbot/ui/features/notes/NotesPage";
import type { NoteLineDecorator } from "@openbot/ui/features/notes/note-line-decorations";
import { render } from "@solidjs/web";
import { untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { memoryNotesHost, seedNotesHost } from "../src/features/planner/notes-memory-host";

function Page(props: { tasks: number; blocks: number; open: "welcome" | "long" }) {
  // A story fixture: the dataset is seeded once from the args the story opened with.
  const seed = untrack(() => ({ tasks: props.tasks, blocks: props.blocks, open: props.open }));
  const host = memoryNotesHost();
  seedNotesHost(host, seed);
  // For the CDP acceptance run (scripts/fork/planner-notes-e2e.ts): the planner the page writes to.
  Object.assign(window, { notesStoryHost: host });
  return (
    <div style={{ height: "100vh" }}>
      <NotesPage host={host} initialNoteId={seed.open === "long" ? "seed-note-long" : "seed-note-welcome"} />
    </div>
  );
}

const meta = {
  title: "Planner/Notes",
  component: Page,
  args: { tasks: 5_000, blocks: 2_000, open: "welcome" },
  argTypes: { open: { control: "inline-radio", options: ["welcome", "long"] } },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof Page>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Notes: Story = {};

/** The typing-latency case: a 2,000-block note over 5,000 tasks. */
export const LongNote: Story = { args: { open: "long" } };

export const EmptyPlanner: Story = { args: { tasks: 0, blocks: 1 } };

/** The day note WP-TODAY embeds: made on the first edit; to-dos written here are due that day. */
export const DayNoteEditor: Story = {
  render: () => {
    const host = memoryNotesHost();
    return (
      <div style={{ "max-width": "640px", margin: "40px auto" }}>
        <DayNote host={host} date="2026-11-29" />
      </div>
    );
  },
};

/** A task's notes: the same editor, its to-dos become subtasks. */
export const TaskNotes: Story = {
  render: () => {
    const host = memoryNotesHost();
    seedNotesHost(host, { tasks: 20, blocks: 1 });
    const found = host.store.task.get("seed-task-1");
    const task = found && isPlannerTask(found) ? found : null;
    return (
      <div style={{ "max-width": "480px", margin: "40px auto" }}>
        {task ? <TaskNote host={host} task={task} /> : null}
      </div>
    );
  },
};

const lineLengths: NoteLineDecorator = {
  id: "story-line-lengths",
  attach(api) {
    const draw = (lines: { pos: number; text: string }[]) =>
      api.set(
        lines
          .filter((line) => line.text.length > 0)
          .map((line) => ({
            pos: line.pos,
            key: line.text,
            widget: (host: HTMLElement) => render(() => <span class="nb-chip">{line.text.length} chars</span>, host),
          })),
      );
    draw(api.lines());
    return api.onLinesChanged(draw);
  },
};

/** The Magic Lines hook (WP-MAGIC): a decorator draws an answer at each line's end, kept up to date after pauses. */
export const LineDecorations: Story = {
  render: () => {
    const host = memoryNotesHost();
    seedNotesHost(host, { tasks: 20, blocks: 1 });
    return (
      <div style={{ height: "100vh" }}>
        <NotesPage host={host} initialNoteId="seed-note-welcome" decorators={[lineLengths]} />
      </div>
    );
  },
};
