import type { PlannerProposal } from "@openbot/contracts/planner";
import { classifyFailure } from "@openbot/telemetry";
import { Button, toast } from "@openbot/ui";
import { PlannerApprovalCard } from "@openbot/ui/features/planner/PlannerApprovalCard";
import { currentText, useText } from "@openbot/ui/text";
import { createMemo, For, Show } from "solid-js";
import { forgetPlannerProposal, plannerProposals, plannerTask } from "./planner-live";
import { clearPlannerSelection, plannerSelection } from "./planner-selection";

/**
 * Fork (docs/fork/FEATURES.md #150): the planner changes an agent proposed and the user has not decided, as
 * approval cards in that agent's chat (its own chat, or the side thread it asked from).
 */

export function plannerProposalShape(proposal: PlannerProposal): { bulk: boolean } {
  const op = proposal.op;
  const count =
    op.kind === "move" || op.kind === "trash" || op.kind === "restore" || op.kind === "delete"
      ? op.ids.length
      : op.kind === "batch"
        ? op.ops.length
        : 1;
  return { bulk: count > 1 };
}

function proposalTaskIds(op: PlannerProposal["op"]): string[] {
  switch (op.kind) {
    case "update":
      return op.entity === "task" ? [op.id] : [];
    case "complete":
    case "habit": // Fork (WP-HABITS): an agent ticking a habit day.
      return [op.id];
    case "draft":
      return [op.taskId];
    case "move":
      return op.ids;
    case "trash":
    case "restore":
    case "delete":
      return op.entity === "task" ? op.ids : [];
    case "batch":
      return op.ops.flatMap(proposalTaskIds);
    default:
      return [];
  }
}

/** The proposal's summary with task ids shown as their titles. */
function ProposalSummary(proposal: PlannerProposal): () => string {
  const tasks = [...new Set(proposalTaskIds(proposal.op))].slice(0, 20).map((id) => [id, plannerTask(id)] as const);
  return () =>
    tasks.reduce((text, [id, task]) => {
      const title = task()?.title;
      return title ? text.split(id).join(`"${title}"`) : text;
    }, proposal.summary);
}

async function decidePlannerProposal(proposalId: string, decision: "apply" | "always" | "dismiss"): Promise<boolean> {
  try {
    await window.openbot.planner.decide({
      proposalId,
      approve: decision !== "dismiss",
      ...(decision === "always" ? { alwaysAllow: true } : {}),
    });
    forgetPlannerProposal(proposalId);
    return true;
  } catch (error) {
    const { t, errorMessage } = currentText();
    toast.error(t("app.plannerApproval.title", { name: "" }).trim(), {
      description: errorMessage(error, t("app.plannerTask.failed")),
      report: { operation: "other", source: "action", cause_code: classifyFailure(error) },
    });
    return false;
  }
}

export function PlannerProposalCards(props: {
  agentId: string | undefined;
  agentName: string | undefined;
  /** The side thread shown, or null for the agent's own chat. */
  threadId: string | null;
  mainThreadId: string | null | undefined;
}) {
  const proposals = plannerProposals();
  const mine = createMemo(() =>
    proposals().filter((proposal) => {
      if (proposal.agentId !== props.agentId || proposal.state !== "pending") return false;
      const asked = proposal.threadId ?? null;
      if (props.threadId !== null) return asked === props.threadId;
      return asked === null || asked === props.mainThreadId;
    }),
  );
  return (
    <For each={mine()}>
      {(proposal) => {
        const summary = ProposalSummary(proposal);
        return (
          <PlannerApprovalCard
            agentName={props.agentName ?? proposal.agentId}
            summary={summary()}
            reason={proposal.reason}
            alwaysAllowed={!plannerProposalShape(proposal).bulk}
            onDecide={(decision) => decidePlannerProposal(proposal.id, decision)}
          />
        );
      }}
    </For>
  );
}

/** The messages picked for the next `/task` in this chat, with Clear. */
export function PlannerSelectionTray(props: { chatKey: string }) {
  const { t } = useText();
  const count = () => plannerSelection(props.chatKey).length;
  return (
    <Show when={count() > 0}>
      <div class="planner-selection-tray" role="status">
        <span>{t("app.plannerTask.selected", { count: count() })}</span>
        <Button variant="link" size="xs" type="button" onClick={() => clearPlannerSelection(props.chatKey)}>
          {t("app.plannerTask.clearSelection")}
        </Button>
      </div>
    </Show>
  );
}
