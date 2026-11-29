import {
  effectivePlannerAutonomy,
  type PlannerActor,
  type PlannerApprovalKind,
  type PlannerItem,
  type PlannerOp,
  type PlannerSettings,
  type PlannerTask,
} from "@openbot/contracts/planner";
import type { PlannerOpShape } from "./planner-ops";

export type PlannerApprovalDecision =
  | { needed: false }
  | { needed: true; kinds: PlannerApprovalKind[]; reason: string };

export interface PlannerApprovalInput {
  actor: PlannerActor;
  op: PlannerOp;
  shape: PlannerOpShape;
  existing: readonly PlannerItem[];
  settings: PlannerSettings;
}

const COMPLETING_AUTONOMY = new Set(["owner_may_complete", "owner_may_delegate"]);

function approvalKind(kind: PlannerOp["kind"]): PlannerApprovalKind | null {
  switch (kind) {
    case "update":
    case "complete":
    case "move":
    case "trash":
    case "delete":
      return kind;
    case "restore":
    case "put":
      return "update";
    case "create":
    case "draft":
    case "batch":
      return null;
  }
}

function ownedBy(item: PlannerItem, agentId: string): boolean {
  return item.owner.kind === "agent" && item.owner.agentId === agentId;
}

function isTask(item: PlannerItem): item is PlannerTask {
  return "status" in item && "drafts" in item;
}

/**
 * Agents read and create freely. A change to an existing item asks the user first, unless the agent owns the
 * item (completing also needs an autonomy that lets the owner complete). A change to more than one existing
 * item always asks. People and sync never ask. The per-agent "Ask before changes" switch and "Always allow"
 * (per agent and kind) skip the card for single-item changes.
 */
export function plannerApproval(input: PlannerApprovalInput): PlannerApprovalDecision {
  const { actor, shape, existing, settings } = input;
  if (actor.kind !== "agent") return { needed: false };
  const agentId = actor.agentId;
  if (shape.existing.length > 1)
    return {
      needed: true,
      kinds: ["bulk"],
      reason: `This changes ${shape.existing.length} items at once. Bulk changes always ask first.`,
    };
  const foreignDraft = shape.drafts.find((draft) => draft.agentId !== agentId);
  const kinds = [...shape.kinds].flatMap((kind) => {
    const mapped = approvalKind(kind);
    return mapped ? [mapped] : [];
  });
  if (foreignDraft) kinds.push("update");
  if (kinds.length === 0) return { needed: false };
  if (settings.approvals.askBeforeChanges[agentId] === false) return { needed: false };
  const allowed = new Set(settings.approvals.alwaysAllow[agentId] ?? []);
  const item = existing[0];
  const owner = item !== undefined && ownedBy(item, agentId);
  const pending = kinds.filter((kind) => {
    if (allowed.has(kind)) return false;
    if (!owner) return true;
    if (kind === "delete") return true;
    if (kind === "complete" && item && isTask(item))
      return !COMPLETING_AUTONOMY.has(effectivePlannerAutonomy(item, settings));
    return false;
  });
  if (pending.length === 0) return { needed: false };
  const unique = [...new Set(pending)];
  return {
    needed: true,
    kinds: unique,
    reason: owner
      ? `You own this item, but its autonomy does not let you ${unique.join(" or ")} it alone.`
      : `This ${unique.join(" and ")} changes an item that you do not own, so the user approves it first.`,
  };
}
