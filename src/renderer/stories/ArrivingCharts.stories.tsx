import { Button } from "@openbot/ui";
import type { AgentMessage } from "@openbot/ui/data";
import { MarkdownMessageText } from "@openbot/ui/features/conversation/MarkdownMessageText";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { ChatChartProvider } from "../src/features/conversation/chat-chart";
import { MOCK_DASHBOARD_ALL_CHARTS } from "../src/preview/mock-dashboard";
import { StoryConversation } from "./conversation-story-support";

const LETTERS_PER_TICK = 6;
const TICK_MS = 30;

const charts = MOCK_DASHBOARD_ALL_CHARTS.cards.flatMap(({ body }) =>
  body.kind === "chart" ? [`\`\`\`chart\n${body.source}\n\`\`\``] : [],
);

function reply(text: string, streaming: boolean): AgentMessage[] {
  return [
    { id: "question", author: "you", body: "How did the agents do this quarter?", time: "10:00", kind: "text" },
    {
      id: "reply",
      author: "agent",
      body: text,
      time: "10:01",
      kind: "text",
      status: streaming ? "streaming" : "completed",
      streaming,
    },
  ];
}

function StreamingReply(props: { charts: number }) {
  const text = [
    "Here are the runs of each agent.",
    ...charts.slice(0, props.charts),
    "Chief did the most work each week.",
  ].join("\n\n");
  const [length, setLength] = createSignal(1);
  const timer = setInterval(() => {
    setLength((value) => Math.min(text.length, value + LETTERS_PER_TICK));
  }, TICK_MS);
  onCleanup(() => clearInterval(timer));
  return <StoryConversation messages={reply(text.slice(0, length()), length() < text.length)} />;
}

function WholeChart(props: { source: string }) {
  return (
    <div class="message-copy message-markdown">
      <MarkdownMessageText body={props.source} agentReply arriving agents={[]} onSelectAgent={fn()} onOpenLink={fn()} />
    </div>
  );
}

function EveryChart() {
  const [round, setRound] = createSignal(1);
  return (
    <div style={{ padding: "24px" }}>
      <Button variant="secondary" size="sm" onClick={() => setRound((value) => value + 1)}>
        Replay
      </Button>
      <Show when={round()} keyed>
        <div style={{ display: "grid", gap: "24px", "grid-template-columns": "repeat(auto-fill, minmax(480px, 1fr))" }}>
          <For each={charts}>{(source) => <WholeChart source={source} />}</For>
        </div>
      </Show>
    </div>
  );
}

const meta = {
  title: "Charts/New charts in a chat",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const InAStreamedReply: Story = {
  render: () => (
    <ChatChartProvider>
      <StreamingReply charts={2} />
    </ChatChartProvider>
  ),
};

export const EveryType: Story = {
  render: () => (
    <ChatChartProvider>
      <EveryChart />
    </ChatChartProvider>
  ),
};
