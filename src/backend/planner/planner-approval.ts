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
    case "put":
    case "habit_log":
      return "update";
    case "habit":
      return "complete";
    // Fork (WP-UNDO): restoring from the Trash is free, as in Woday (it only brings an item back).
    case "restore":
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

/** Fork (WP-HABITS): whether an op only ticks or unticks habit days (a `complete` or `habit` op). */
export function plannerHabitTick(shape: PlannerOpShape): boolean {
  return [...shape.kinds].every((kind) => kind === "complete" || kind === "habit" || kind === "batch");
}

/**
 * Agents read and create freely. A change to an existing item asks the user first, unless the agent owns the
 * item (completing also needs an autonomy that lets the owner complete). A change to more than one existing
 * item always asks. People and sync never ask. The per-agent "Ask before changes" switch and "Always allow"
 * (per agent and kind) skip the card for single-item changes. A habit tick asks unless the habit is marked
 * `agentCanComplete` (Fork, WP-HABITS); "Always allow" on its card sets that mark.
 */
export function plannerApproval(input: PlannerApprovalInput): PlannerApprovalDecision {
  const { actor, shape, existing, settings } = input;
  if (actor.kind !== "agent") return { needed: false };
  if (isNoteAppend(input.op, existing)) return { needed: false };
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
  // Fork (WP-HABITS): ticking a habit asks first, even for its owner, unless the habit lets agents tick it.
  if (item && isTask(item) && item.repeat && plannerHabitTick(shape)) {
    if (item.repeat.habit?.agentCanComplete) return { needed: false };
    return {
      needed: true,
      kinds: ["complete"],
      reason: `Ticking the habit "${item.title}" waits for the user, unless they let agents tick it.`,
    };
  }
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

/**
 * Fork (WP-NOTES): adding to the end of one note never overwrites anything, so it is as free as creating
 * (Woday's update_note "never overwrites existing content"). The op may also create the to-do tasks, events
 * and notes the new lines make. Tags may only grow.
 */
function isNoteAppend(op: PlannerOp, existing: readonly PlannerItem[]): boolean {
  const ops = op.kind === "batch" ? op.ops : [op];
  const updates = ops.filter((inner) => inner.kind !== "create");
  const [update] = updates;
  if (updates.length !== 1 || update?.kind !== "update" || update.entity !== "note") return false;
  const note = existing.find((item) => item.id === update.id);
  if (!note || !("bodyMd" in note)) return false;
  const keys = Object.entries(update.patch).flatMap(([key, value]) => (value === undefined ? [] : [key]));
  if (!keys.every((key) => key === "bodyMd" || key === "tags")) return false;
  const body = update.patch.bodyMd;
  if (typeof body === "string" && !body.startsWith(note.bodyMd)) return false;
  const tags = update.patch.tags;
  if (tags === null) return false;
  return tags === undefined || note.tags.every((tag) => tags.includes(tag));
}
