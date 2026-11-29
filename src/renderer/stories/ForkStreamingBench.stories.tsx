import { Toaster } from "@openbot/ui";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { WebWorkspace } from "../src/features/web-client/WebWorkspace";
import { mockAccountCatalogFetch } from "../src/preview/mock-account-catalog";
import { createStreamingBenchRuntime } from "../src/preview/streaming-bench-runtime";
import { StreamingMessageBench } from "../src/preview/streaming-message-bench";
import "../src/features/web-client/web-client.css";

const meta = {
  title: "Fork/Streaming bench",
  component: WebWorkspace,
  parameters: { layout: "fullscreen" },
  args: {
    accountId: "preview-account",
    accountEmail: "you@example.com",
    accountName: "Preview User",
    accountFetch: mockAccountCatalogFetch(),
    onSessionCheck: async () => {},
    onLogout: async () => {},
    createRuntime: createStreamingBenchRuntime,
    language: "system",
    onChangeLanguage: () => {},
  },
  render: (args) => (
    <div class="web-app">
      <Toaster />
      <WebWorkspace {...args} />
    </div>
  ),
} satisfies Meta<typeof WebWorkspace>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LongReply: Story = {};

export const MessageOnly: Story = {
  render: () => <StreamingMessageBench />,
};
