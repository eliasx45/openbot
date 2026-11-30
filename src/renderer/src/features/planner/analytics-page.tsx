// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Analytics page's data. One read per month
// (`planner:stats`, the same numbers `plan_stats` gives agents), read again shortly after a planner change. Bots
// are named and drawn from the agent list.

import { isPlannerChangedEvent } from "@openbot/contracts/planner";
import { habitShiftMonth, type PlannerMonthStats } from "@openbot/contracts/planner-habits";
import { plannerLocalDate } from "@openbot/contracts/planner-today";
import { type AnalyticsBot, AnalyticsPage as AnalyticsPageView } from "@openbot/ui/features/planner/AnalyticsPage";
import { useText } from "@openbot/ui/text";
import { createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { useAgents } from "../agents/agents-context";
import { createPageHeaderFrame } from "../window/page-header-frame";

const RELOAD_MS = 400;

export function AnalyticsPage(props: { onBack?: () => void }) {
  const { t } = useText();
  const frame = createPageHeaderFrame();
  const { agentList } = useAgents();
  const thisMonth = () => plannerLocalDate(new Date()).slice(0, 7);
  const [month, setMonth] = createSignal(thisMonth());
  const [stats, setStats] = createSignal<PlannerMonthStats | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  let alive = true;
  let reads = 0;
  const load = (wanted = untrack(month)) => {
    const current = ++reads;
    void window.openbot.planner.stats({ month: wanted }).then(
      (next) => {
        if (!alive || current !== reads) return;
        setStats(next);
        setError(null);
      },
      () => alive && current === reads && setError(t("app.analytics.loadFailed")),
    );
  };
  const pick = (next: string) => {
    const capped = next > thisMonth() ? thisMonth() : next;
    setMonth(capped);
    load(capped);
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  onSettled(() => {
    load();
    return onScopedAgentEvent(window.openbot.agent, (scoped) => {
      if (scoped.serverId !== "local" || !isPlannerChangedEvent(scoped.event) || timer) return;
      timer = setTimeout(() => {
        timer = null;
        load();
      }, RELOAD_MS);
    });
  });
  onCleanup(() => {
    alive = false;
    if (timer) clearTimeout(timer);
  });
  const bot = (agentId: string): AnalyticsBot => {
    const agent = agentList().find((entry) => entry.id === agentId);
    return { name: agent?.name ?? agentId, agent };
  };
  return (
    <AnalyticsPageView
      stats={stats()}
      month={month()}
      thisMonth={thisMonth()}
      error={error()}
      bot={bot}
      frame={frame()}
      onBack={props.onBack}
      onMonth={pick}
      onShift={(months) => pick(habitShiftMonth(month(), months))}
    />
  );
}
