import { Bubble, BubbleContent } from "@openbot/ui";
import type { AgentMessage } from "@openbot/ui/data";
import { MessageBody } from "@openbot/ui/features/conversation/MessageRendering";
import { createSignal, For, onSettled } from "solid-js";
import { STREAMING_BENCH_REPLY } from "./streaming-bench-runtime";

const STATIC_REPLIES = 12;
const BACKGROUND_TEXT =
  "Working through the logs now. The build on the release branch passed, and the flaky test did not come back. ";

interface BenchMessage {
  message: AgentMessage;
  setBody: (body: string) => void;
  setStreaming: (streaming: boolean) => void;
}

function benchMessage(id: string, body: string, streaming: boolean): BenchMessage {
  const [text, setBody] = createSignal(body);
  const [live, setStreaming] = createSignal(streaming);
  const message: AgentMessage = { id, author: "agent", body, time: "10:00", kind: "text" };
  Object.defineProperties(message, {
    body: { enumerable: true, get: text },
    streaming: { enumerable: true, get: live },
  });
  return { message, setBody, setStreaming };
}

function staticReply(index: number): string {
  return [
    `Here is what I found for item ${index}.`,
    "",
    `- **Status:** ready, with ${index + 3} files touched.`,
    "- **Risk:** low; the tests pass on every platform.",
    "",
    "```ts",
    `export const item${index} = { id: ${index}, ready: true };`,
    "```",
    "",
    "I will keep watching the build and tell you when it finishes.",
  ].join("\n");
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function streamText(target: BenchMessage, text: string, charsPerSecond: number, intervalMs: number) {
  target.setStreaming(true);
  const started = performance.now();
  let sent = 0;
  while (sent < text.length) {
    await sleep(intervalMs);
    const due = Math.min(text.length, Math.round(((performance.now() - started) / 1000) * charsPerSecond));
    if (due <= sent) continue;
    sent = due;
    target.setBody(text.slice(0, sent));
  }
  target.setStreaming(false);
}

function Row(props: { message: AgentMessage }) {
  return (
    <div class="message-entry message-entry-agent">
      <Bubble
        align="start"
        variant="muted"
        data-author="assistant"
        data-streaming={props.message.streaming === true ? "" : undefined}
      >
        <BubbleContent>
          <MessageBody
            message={props.message}
            agents={[]}
            onSelectAgent={() => undefined}
            onOpenLink={() => undefined}
            onPreview={() => undefined}
            onAttachmentAction={() => undefined}
          />
        </BubbleContent>
      </Bubble>
    </div>
  );
}

export function StreamingMessageBench() {
  const history = Array.from({ length: STATIC_REPLIES }, (_, index) =>
    benchMessage(`static-${index}`, staticReply(index), false),
  );
  const reply = benchMessage("reply", "", false);
  const background = Array.from({ length: 3 }, (_, index) => benchMessage(`background-${index}`, "", false));
  let resolveReady: (id: string) => void = () => undefined;
  const ready = new Promise<string>((resolve) => {
    resolveReady = resolve;
  });
  onSettled(() => resolveReady("reply"));
  Object.assign(globalThis, {
    openbotStreamingBench: {
      ready,
      idle: () => sleep(50),
      async stream(options: { charsPerSecond: number; intervalMs?: number; background?: number; text?: string }) {
        const text = options.text ?? STREAMING_BENCH_REPLY;
        const interval = options.intervalMs ?? 50;
        const others = background
          .slice(0, options.background ?? 3)
          .map((message) =>
            streamText(
              message,
              BACKGROUND_TEXT.repeat(Math.ceil(text.length / BACKGROUND_TEXT.length)).slice(0, text.length),
              options.charsPerSecond,
              80,
            ),
          );
        const started = performance.now();
        await streamText(reply, text, options.charsPerSecond, interval);
        const ms = performance.now() - started;
        await Promise.all(others);
        return { chars: text.length, ms };
      },
    },
  });
  return (
    <div
      class="streaming-message-bench"
      style={{
        height: "100vh",
        overflow: "auto",
        padding: "24px 48px",
        display: "flex",
        "flex-direction": "column-reverse",
      }}
    >
      <div style={{ display: "flex", "flex-direction": "column", gap: "16px", "max-width": "860px" }}>
        <For each={history}>{(entry) => <Row message={entry.message} />}</For>
        <Row message={reply.message} />
      </div>
      <div style={{ display: "none" }}>
        <For each={background}>{(entry) => <Row message={entry.message} />}</For>
      </div>
    </div>
  );
}
