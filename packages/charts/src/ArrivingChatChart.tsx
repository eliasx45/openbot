import { onSettled, Show } from "solid-js";
import { ChatChart, type ChatChartProps } from "./ChatChart";
import { playChartDust } from "./chart-dust";
import { ChartIntro, prefersReducedMotion } from "./chart-motion";
import "./chart-dust.css";

export function ArrivingChatChart(props: ChatChartProps) {
  const dusted = () => props.spec.type !== "gantt" && !prefersReducedMotion();
  return (
    <Show when={dusted()} fallback={<ChatChart {...props} />}>
      <DustedChatChart {...props} />
    </Show>
  );
}

function DustedChatChart(props: ChatChartProps) {
  let host: HTMLDivElement | undefined;
  onSettled(() => (host ? playChartDust(host) : undefined));
  return (
    <ChartIntro value={false}>
      <div class="openbot-chart-arrival" ref={(element) => (host = element)}>
        <ChatChart {...props} />
      </div>
    </ChartIntro>
  );
}
