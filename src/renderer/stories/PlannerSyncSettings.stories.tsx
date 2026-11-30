// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Settings › Sync with sample calendars.
import type { PlannerSyncStatus } from "@openbot/contracts/planner-sync";
import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { SettingsSyncTab } from "../src/features/planner/sync/SettingsSyncTab";
import { samplePlannerSyncStatus } from "../src/preview/mock-planner-sync";
import { createMockOpenBot } from "./mock-openbot";

function SyncStory(props: { status: PlannerSyncStatus; width?: number }) {
  const mock = createMockOpenBot({ plannerSync: props.status });
  onCleanup(() => mock.dispose());
  return (
    <main style={{ width: `${props.width ?? 640}px`, padding: "24px", "box-sizing": "border-box" }}>
      <SettingsSyncTab port={mock.api} />
    </main>
  );
}

function withSources(change: (status: PlannerSyncStatus) => void): PlannerSyncStatus {
  const status = samplePlannerSyncStatus();
  change(status);
  return status;
}

const meta = {
  title: "Settings/Planner Sync",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Connected: Story = { render: () => <SyncStory status={samplePlannerSyncStatus()} /> };

export const FirstRun: Story = {
  render: () => (
    <SyncStory
      status={withSources((status) => {
        status.sources = status.sources
          .filter((source) => source.kind !== "google")
          .map((source) => ({
            ...source,
            enabled: false,
            direction: "one-way",
            permission: "notDetermined",
            calendars: [],
            imported: 0,
            exported: 0,
          }));
        for (const source of status.sources) delete source.lastSyncAt;
      })}
    />
  ),
};

export const AccessOff: Story = {
  render: () => (
    <SyncStory
      status={withSources((status) => {
        for (const source of status.sources)
          if (source.kind !== "google") Object.assign(source, { permission: "denied", calendars: [] });
      })}
    />
  ),
};

export const SyncError: Story = {
  render: () => (
    <SyncStory
      status={withSources((status) => {
        const google = status.sources.find((source) => source.kind === "google");
        if (google)
          Object.assign(google, {
            enabled: true,
            direction: "two-way",
            lastError: "Google Calendar: Rate Limit Exceeded",
          });
      })}
    />
  ),
};

export const NoComposio: Story = {
  render: () => (
    <SyncStory
      status={withSources((status) => {
        status.sources = status.sources.filter((source) => source.kind !== "google");
        status.google = { available: false, reason: "Composio is not connected (Keychain service COMPOSIO_API_KEY)." };
      })}
    />
  ),
};

export const Narrow: Story = { render: () => <SyncStory status={samplePlannerSyncStatus()} width={380} /> };
