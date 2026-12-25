import { type BillingServerPlan, memberLimitForPlan } from "@openbot/contracts/billing";
import type { HostedServersDesktopApi, ServerSummary } from "@openbot/contracts/ipc";
import { type BillingCalls, createBillingStore } from "@openbot/ui/features/billing/billing-store";
import { canChangePlan, PlanChangeDialog } from "@openbot/ui/features/billing/PlanChangeDialog";
import { createPlanMoveProgress } from "@openbot/ui/features/billing/plan-move-progress";
import { createSettingsHostedServersStore } from "@openbot/ui/features/settings/stores/hosted-servers-store";
import { createEffect, createMemo, createSignal, Show } from "solid-js";

export interface ServerPlanUpgradeCalls {
  billing: BillingCalls;
  hostedServers: HostedServersDesktopApi;
}

function offersMoreMembers(plan: BillingServerPlan, memberLimit: number): boolean {
  return (
    canChangePlan(plan) &&
    (plan.planOptions ?? []).some((option) => option.amount !== null && memberLimitForPlan(option.plan) > memberLimit)
  );
}

export function createServerPlanUpgrade(source: {
  calls: () => ServerPlanUpgradeCalls | undefined;
  server: () => ServerSummary;
  memberLimit: () => number | null;
  shown: () => boolean;
  blocked: () => boolean;
}) {
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const shownServerId = createMemo(() => (source.shown() ? source.server().id : null));
  createEffect(shownServerId, () => {
    setDialogOpen(false);
  });
  const billing = createBillingStore(
    () => source.calls()?.billing,
    () => source.blocked() || dialogOpen(),
  );
  const hostedServers = createSettingsHostedServersStore(
    {
      get open() {
        return dialogOpen();
      },
      get hostedServersApi() {
        return source.calls()?.hostedServers;
      },
    },
    dialogOpen,
  );
  const plan = createMemo(() => billing.state.billing?.servers.find((entry) => entry.serverId === source.server().id));
  const moveProgress = createPlanMoveProgress({
    server: () => hostedServers.state.servers.find((entry) => entry.serverId === source.server().id),
    plan,
    dialogOpen,
    loadServers: hostedServers.load,
    loadBilling: billing.load,
  });
  const available = createMemo(() => {
    const current = plan();
    const limit = source.memberLimit();
    return source.blocked() && current !== undefined && limit !== null && offersMoreMembers(current, limit);
  });

  function Dialog() {
    return (
      <Show when={dialogOpen() ? plan() : undefined}>
        {(current) => (
          <PlanChangeDialog
            plan={current()}
            serverName={source.server().name}
            store={billing}
            moveProgress={moveProgress()}
            onClose={() => setDialogOpen(false)}
          />
        )}
      </Show>
    );
  }

  return { available, open: () => setDialogOpen(true), Dialog };
}
