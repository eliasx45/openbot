import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { CollectionsScreen } from "../src/features/collections/CollectionsPage";
import { STORY_AGENTS } from "./fixtures";
import { createMockOpenBot } from "./mock-openbot";
import "./collections-story.css";

function CollectionsStory(props: { expenseRows: number; table: string }) {
  const previousApi = window.openbot;
  window.localStorage.setItem("openbot:fork-collections-table", props.table);
  const mock = createMockOpenBot({ collections: { expenseRows: props.expenseRows } });
  window.openbot = mock.api;
  onCleanup(() => {
    mock.dispose();
    window.openbot = previousApi;
  });
  return (
    <main class="collections-story-stage">
      <CollectionsScreen agents={STORY_AGENTS} />
    </main>
  );
}

const meta = {
  title: "Planner/Collections",
  component: CollectionsStory,
  args: { expenseRows: 240, table: "subscriptions" },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof CollectionsStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Subscriptions: Story = {};

export const FiveThousandRows: Story = { args: { expenseRows: 5_000, table: "expenses" } };

export const UserCollection: Story = { args: { table: "Reading list" } };
