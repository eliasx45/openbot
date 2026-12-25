import type { BillingServerPlan } from "@openbot/contracts/billing";
import type { HostedServerSummary } from "@openbot/contracts/hosted-servers";
import { createEffect, createSignal } from "solid-js";
import type { PlanMoveProgress } from "./PlanChangeDialog";

const MOVE_REFRESH_INTERVAL_MS = 5_000;

export function createPlanMoveProgress(source: {
  server: () => HostedServerSummary | undefined;
  plan: () => BillingServerPlan | undefined;
  dialogOpen: () => boolean;
  loadServers: () => Promise<void>;
  loadBilling: () => Promise<void>;
}): () => PlanMoveProgress {
  const [moveSeen, setMoveSeen] = createSignal(false);
  createEffect(
    () => Boolean(source.server()?.movingTo),
    (moving) => {
      if (moving) setMoveSeen(true);
    },
  );
  createEffect(
    () => source.plan()?.move === "pending",
    (pending) => {
      if (pending) setMoveSeen(false);
    },
  );
  const progress = (): PlanMoveProgress => {
    const server = source.server();
    if (server?.movingTo) return server.restoring ? "copy" : "save";
    return moveSeen() && server?.state === "running" ? "done" : "waiting";
  };
  createEffect(
    () => source.dialogOpen() && source.plan()?.move === "requested" && progress() !== "done",
    (watching) => {
      if (!watching) return;
      const timer = window.setInterval(() => void source.loadServers(), MOVE_REFRESH_INTERVAL_MS);
      return () => window.clearInterval(timer);
    },
  );
  createEffect(
    () => progress() === "done",
    (done) => {
      if (done) void source.loadBilling();
    },
  );
  return progress;
}
