import { Button, ChevronDown, DropdownMenu } from "@openbot/ui";
import { createSignal, Show } from "solid-js";
import { useText } from "../../text";
import { UiBlockCard } from "../conversation/ui-blocks/UiBlockCard";

/**
 * Fork (docs/fork/FEATURES.md #150): one approval card for any agent proposal that waits for the user (the
 * planner's today; any store with the same proposal pattern can use it): what the agent wants, why, and
 * Apply ▾ (Always allow) or Dismiss, as Woday asks [D:wodie-approving-changes]. The caller does the work; the
 * card only shows the choice, and the outcome once decided.
 */

export type ApprovalCardDecision = "apply" | "always" | "dismiss";

export interface PlannerApprovalCardProps {
  agentName: string;
  /** What changes, one line ("complete task 'Ship export fix'"). */
  summary: string;
  /** Why it asks. */
  reason?: string | undefined;
  /** Leave out "Always allow" (bulk changes always ask). */
  alwaysAllowed?: boolean | undefined;
  /** Set once decided: the card shows the outcome instead of the buttons. */
  outcome?: "applied" | "dismissed" | null | undefined;
  onDecide: (decision: ApprovalCardDecision) => Promise<unknown> | undefined;
}

export function PlannerApprovalCard(props: PlannerApprovalCardProps) {
  const { t } = useText();
  const [busy, setBusy] = createSignal(false);
  const decide = (decision: ApprovalCardDecision) => {
    if (busy()) return;
    setBusy(true);
    void Promise.resolve(props.onDecide(decision)).finally(() => setBusy(false));
  };
  return (
    <UiBlockCard
      class="planner-approval-card"
      status={props.outcome ? "answered" : "pending"}
      title={t("app.plannerApproval.title", { name: props.agentName })}
      subtitle={props.reason}
      busy={busy()}
      waiting={!props.outcome}
      actions={
        <Show
          when={!props.outcome}
          fallback={
            <span class="planner-approval-outcome" data-outcome={props.outcome}>
              {t(props.outcome === "applied" ? "app.plannerApproval.applied" : "app.plannerApproval.dismissed")}
            </span>
          }
        >
          <Button variant="secondary" size="sm" type="button" disabled={busy()} onClick={() => decide("dismiss")}>
            {t("app.plannerApproval.dismiss")}
          </Button>
          <div class="planner-task-split">
            <Button variant="default" size="sm" type="button" disabled={busy()} onClick={() => decide("apply")}>
              {t("app.plannerApproval.apply")}
            </Button>
            <Show when={props.alwaysAllowed !== false}>
              <DropdownMenu.Root placement="bottom-end" gutter={4}>
                <DropdownMenu.Trigger
                  class="planner-task-draft-with planner-approval-more"
                  disabled={busy()}
                  aria-label={t("app.plannerApproval.more")}
                >
                  <ChevronDown aria-hidden="true" />
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content class="planner-task-menu">
                    <DropdownMenu.Item onSelect={() => decide("always")}>
                      <div class="planner-approval-always">
                        <span>{t("app.plannerApproval.alwaysAllow")}</span>
                        <span class="planner-task-menu-title">
                          {t("app.plannerApproval.alwaysAllowHint", { name: props.agentName })}
                        </span>
                      </div>
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </Show>
          </div>
        </Show>
      }
    >
      <p class="planner-approval-summary">{props.summary}</p>
    </UiBlockCard>
  );
}
