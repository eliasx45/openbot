// Fork (docs/fork/FEATURES.md, WP-UNDO): the History popover's body and the undo toast.
import type { PlannerTrashItem, UndoStep } from "@openbot/contracts/app-undo";
import { CircleCheck, Toaster, toast, Undo2 } from "@openbot/ui";
import { UndoHistoryPanel } from "@openbot/ui/features/undo/UndoHistoryPanel";
import { FadeToast } from "@openbot/ui/planner-motion/FadeToast";
import { createSignal, onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS } from "./fixtures";
import "./collections-story.css";

const NOW = new Date("2026-11-30T10:00:00");
const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const bot = STORY_AGENTS[0];

const STEPS: UndoStep[] = [
  {
    source: "planner",
    id: "turn:ada:7",
    at: at(1),
    actor: { kind: "agent", agentId: bot?.id ?? "agent", turnId: "7" },
    state: "done",
    undoable: true,
    label: { verb: "complete", noun: "task", count: 3 },
    refs: [{ entity: "task", id: "t1" }],
  },
  {
    source: "collections",
    id: "collections:1",
    at: at(4),
    actor: { kind: "user" },
    state: "done",
    undoable: true,
    label: { verb: "editCell", noun: "cell", count: 1, title: "price", place: "Subscriptions" },
    refs: [],
    table: "Subscriptions",
  },
  {
    source: "planner",
    id: "change:sync",
    at: at(9),
    actor: { kind: "sync", source: "apple-calendar" },
    state: "done",
    undoable: false,
    label: { verb: "update", noun: "event", count: 1, title: "Design review" },
    refs: [{ entity: "event", id: "e1" }],
  },
  {
    source: "planner",
    id: "tasks:2",
    at: at(15),
    actor: { kind: "user" },
    state: "undone",
    undoable: true,
    label: { verb: "move", noun: "task", count: 2 },
    refs: [{ entity: "task", id: "t2" }],
  },
  {
    source: "planner",
    id: "turn:ada:5",
    at: at(60 * 26),
    actor: { kind: "agent", agentId: bot?.id ?? "agent", turnId: "5" },
    state: "done",
    undoable: true,
    approved: true,
    label: { verb: "update", noun: "task", count: 1, title: "Ship export fix" },
    refs: [{ entity: "task", id: "t3" }],
  },
];

const TRASH: PlannerTrashItem[] = [
  { entity: "task", id: "t9", title: "Call the bank", trashedAt: at(30) },
  { entity: "event", id: "e9", title: "Dentist", trashedAt: at(60 * 30) },
  { entity: "note", id: "n9", title: "Trip ideas", trashedAt: at(60 * 50) },
];

function HistoryStory(props: { tab: "changes" | "trash"; empty: boolean }) {
  const [steps, setSteps] = createSignal(STEPS);
  const [trash, setTrash] = createSignal(TRASH);
  return (
    <main class="collections-story-stage">
      <div class="ui-anchored-popover undo-history-popover" style={{ margin: "40px" }}>
        <UndoHistoryPanel
          steps={props.empty ? [] : steps()}
          trash={props.empty ? [] : trash()}
          agents={STORY_AGENTS.map((agent) => ({ id: agent.id, name: agent.name, avatar: agent }))}
          initialTab={props.tab}
          now={NOW}
          onStep={(step) =>
            setSteps((current) =>
              current.map((entry) =>
                entry.id === step.id && entry.undoable
                  ? { ...entry, state: entry.state === "done" ? "undone" : "done" }
                  : entry,
              ),
            )
          }
          onRestore={(item) => setTrash((current) => current.filter((entry) => entry.id !== item.id))}
        />
      </div>
    </main>
  );
}

const meta = {
  title: "Planner/Undo history",
  component: HistoryStory,
  args: { tab: "changes", empty: false },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof HistoryStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Changes: Story = {};

export const Trash: Story = { args: { tab: "trash" } };

export const Empty: Story = { args: { empty: true } };

export const Toasts: Story = {
  render: () => {
    onCleanup(() => toast.dismiss());
    const show = () => {
      toast.custom(
        () => (
          <FadeToast
            title="Completed 3 tasks"
            item={bot?.name ?? "Bot"}
            icon={<CircleCheck />}
            actions={[
              { label: "Undo", onClick: () => undefined },
              { label: "Open", onClick: () => undefined },
            ]}
          />
        ),
        { class: "ui-toast-fade" },
      );
      toast.custom(
        () => (
          <FadeToast
            title="Completed 3 tasks"
            item="Undone · The newer change from Apple Calendar stays: synced changes are never undone."
            icon={<Undo2 />}
            actions={[{ label: "Redo", onClick: () => undefined }]}
          />
        ),
        { class: "ui-toast-fade" },
      );
    };
    return (
      <main class="collections-story-stage">
        <button type="button" onClick={show} style={{ margin: "40px" }}>
          Show undo toasts
        </button>
        <Toaster />
      </main>
    );
  },
};
