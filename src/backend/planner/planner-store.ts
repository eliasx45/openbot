import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  DEFAULT_PLANNER_SETTINGS,
  isPlannerChange,
  isPlannerEvent,
  isPlannerProposal,
  isPlannerSettings,
  isPlannerTask,
  PLANNER_CALENDAR_LIMIT,
  PLANNER_IMPORTANT_PRIORITY,
  PLANNER_LIMITS,
  type PlannerActor,
  type PlannerAgenda,
  type PlannerAgendaCounts,
  type PlannerAgendaQuery,
  type PlannerApplyResult,
  type PlannerCalendarRange,
  type PlannerChange,
  type PlannerChangedEvent,
  type PlannerDecideInput,
  type PlannerEntity,
  type PlannerEvent,
  type PlannerHistoryQuery,
  type PlannerItem,
  type PlannerItemRef,
  type PlannerNote,
  type PlannerNoteLookup,
  type PlannerNotePage,
  type PlannerNoteQuery,
  type PlannerOp,
  type PlannerProposal,
  type PlannerRangeQuery,
  type PlannerSearchHit,
  type PlannerSearchQuery,
  type PlannerSettings,
  type PlannerSnapshot,
  type PlannerTask,
  type PlannerTaskPage,
  type PlannerTaskQuery,
  type PlannerUndoInput,
  plannerDayHours,
} from "@openbot/contracts/planner";
import { isString } from "@openbot/contracts/runtime-values";
import { withTransaction } from "../database/sqlite-transaction";
import { plannerApproval } from "./planner-approval";
import { findPlannerNote, listPlannerNotes, readPlannerItems } from "./planner-notes";
import {
  newPlannerId,
  PlannerWrite,
  parsePlannerActor,
  parsePlannerOp,
  parsePlannerRow,
  plannerFail,
  plannerOpShape,
  plannerTable,
  readPlannerItem,
  readPlannerTask,
} from "./planner-ops";

export interface PlannerStoreOptions {
  db: () => DatabaseSync;
  changed: (event: PlannerChangedEvent) => void;
  now?: () => Date;
}

export interface PlannerApplyOptions {
  groupId?: string;
  reason?: string;
  /** Fork (WP-NOTES): an agent's change waits for the user even where the policy would let it through (a note rewrite). */
  requireApproval?: boolean;
  /**
   * Fork (WP-NOTES): fold this change into the newest journal entry when that entry is the same person's
   * update of the same single note in the same group (a typing session), keeping the entry's first inverse.
   * One undo step then restores the note as it was before the session, and the journal does not grow by a
   * whole note body per save.
   */
  coalesce?: boolean;
}

interface InternalApply extends PlannerApplyOptions {
  approvedBy?: PlannerActor;
  proposalId?: string;
  undoes?: readonly PlannerChange[];
}

export interface PlannerFreeTimeQuery {
  from: string;
  to: string;
  durationMin: number;
  dayStart?: string | undefined;
  dayEnd?: string | undefined;
  /** Fork (WP-CALENDAR): skip Saturdays and Sundays. */
  weekdaysOnly?: boolean | undefined;
  limit?: number | undefined;
}

export interface PlannerFreeSlot {
  start: string;
  end: string;
  minutes: number;
}

const DONE = "('done', 'cancelled')";

function changeRow(value: unknown): PlannerChange {
  const change = isString(value) ? JSON.parse(value) : null;
  if (!isPlannerChange(change)) throw plannerFail("invalid", "A planner change row is damaged.");
  return change;
}

function proposalRow(value: unknown): PlannerProposal {
  const proposal = isString(value) ? JSON.parse(value) : null;
  if (!isPlannerProposal(proposal)) throw plannerFail("invalid", "A planner proposal row is damaged.");
  return proposal;
}

function taskRow(value: unknown): PlannerTask {
  const task = parsePlannerRow("task", value);
  if (!isPlannerTask(task)) throw plannerFail("invalid", "A planner task row is damaged.");
  return task;
}

function eventRow(value: unknown): PlannerEvent {
  const event = parsePlannerRow("event", value);
  if (!isPlannerEvent(event)) throw plannerFail("invalid", "A planner event row is damaged.");
  return event;
}

function plannerGroupId(actor: PlannerActor, fallback: string): string {
  if (actor.kind === "agent" && actor.turnId) return `turn:${actor.agentId}:${actor.turnId}`;
  return `change:${fallback}`;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function minutesOf(time: string): number {
  const [hours = "0", minutes = "0"] = time.split(":");
  return Number(hours) * 60 + Number(minutes);
}

function clock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function localDate(now: Date, timezone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/**
 * The planner's one write path (docs/fork/FEATURES.md #146): `apply` validates the op, asks for approval when
 * the policy says so (an agent's change to an item it does not own becomes a pending proposal), writes, puts
 * the change and its inverse in the journal with the actor and its turn group, and sends one `planner-changed`.
 */
export class PlannerStore {
  readonly #options: PlannerStoreOptions;
  #revision: number | null = null;

  constructor(options: PlannerStoreOptions) {
    this.#options = options;
  }

  get #db(): DatabaseSync {
    return this.#options.db();
  }

  #now(): string {
    return (this.#options.now?.() ?? new Date()).toISOString();
  }

  today(timezone?: string): string {
    return localDate(this.#options.now?.() ?? new Date(), timezone);
  }

  apply(op: unknown, actor: unknown, options: PlannerApplyOptions = {}): PlannerApplyResult {
    return this.#apply(parsePlannerOp(op), parsePlannerActor(actor), options);
  }

  #apply(op: PlannerOp, actor: PlannerActor, options: InternalApply): PlannerApplyResult {
    this.#currentRevision();
    const changeId = newPlannerId();
    const groupId = options.groupId ?? plannerGroupId(actor, changeId);
    const result = withTransaction(this.#db, (): PlannerApplyResult => {
      const settings = this.settings();
      if (options.approvedBy === undefined && options.undoes === undefined) {
        const shape = plannerOpShape(op);
        const existing = shape.existing.flatMap((ref) => {
          const item = readPlannerItem(this.#db, ref.entity, ref.id);
          return item ? [item] : [];
        });
        const decision = plannerApproval({ actor, op, shape, existing, settings });
        if ((decision.needed || options.requireApproval) && actor.kind === "agent")
          return {
            status: "pending",
            proposal: this.#propose(
              op,
              actor,
              groupId,
              options.reason ??
                (decision.needed ? decision.reason : "This rewrites a note, so the user approves it first."),
            ),
          };
      }
      const at = this.#now();
      const outcome = new PlannerWrite({
        db: this.#db,
        actor,
        at,
        settings,
        undo: options.undoes !== undefined,
      }).run(op);
      const folded = options.coalesce ? this.#foldInto(op, actor, groupId, at, outcome.refs) : null;
      if (folded) return { status: "applied", change: folded, refs: outcome.refs };
      const firstUndone = options.undoes?.[0];
      const change: PlannerChange = {
        id: changeId,
        seq: 0,
        at,
        actor,
        groupId,
        op,
        inverse: outcome.inverse,
        summary: firstUndone ? `undo: ${options.undoes?.map((entry) => entry.summary).join("; ")}` : outcome.summary,
        refs: outcome.refs,
        undoable: actor.kind !== "sync",
        ...(firstUndone ? { undoes: firstUndone.id } : {}),
        ...(options.proposalId ? { proposalId: options.proposalId } : {}),
        ...(options.approvedBy ? { approvedBy: options.approvedBy } : {}),
      };
      change.seq = this.#journal(change);
      for (const undone of options.undoes ?? [])
        this.#db
          .prepare(
            "UPDATE planner_changes SET undone_by = ?, change_json = json_set(change_json, '$.undoneBy', ?) WHERE change_id = ?",
          )
          .run(change.id, change.id, undone.id);
      return { status: "applied", change, refs: outcome.refs };
    });
    if (result.status === "applied")
      this.#emit({ changeId: result.change.id, proposalId: null, groupId, refs: result.refs });
    else this.#emit({ changeId: null, proposalId: result.proposal.id, groupId, refs: plannerOpShape(op).existing });
    return result;
  }

  #foldInto(
    op: PlannerOp,
    actor: PlannerActor,
    groupId: string,
    at: string,
    refs: readonly PlannerItemRef[],
  ): PlannerChange | null {
    if (op.kind !== "update" || op.entity !== "note" || actor.kind !== "user") return null;
    const row = this.#db.prepare("SELECT change_json FROM planner_changes ORDER BY seq DESC LIMIT 1").get();
    if (!row) return null;
    const last = changeRow(row.change_json);
    if (
      last.groupId !== groupId ||
      last.undoneBy !== undefined ||
      last.undoes !== undefined ||
      last.actor.kind !== "user" ||
      last.op.kind !== "update" ||
      last.op.entity !== "note" ||
      last.op.id !== op.id ||
      refs.length !== 1
    )
      return null;
    const merged: PlannerChange = {
      ...last,
      at,
      op: { kind: "update", entity: "note", id: op.id, patch: { ...last.op.patch, ...op.patch } },
    };
    this.#db
      .prepare("UPDATE planner_changes SET at = ?, change_json = ? WHERE seq = ?")
      .run(at, JSON.stringify(merged), last.seq);
    return merged;
  }

  #journal(change: PlannerChange): number {
    const agentId = change.actor.kind === "agent" ? change.actor.agentId : null;
    const inserted = this.#db
      .prepare(
        `INSERT INTO planner_changes (change_id, at, actor_kind, agent_id, group_id, undoable, undoes, proposal_id, change_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        change.id,
        change.at,
        change.actor.kind,
        agentId,
        change.groupId,
        change.undoable ? 1 : 0,
        change.undoes ?? null,
        change.proposalId ?? null,
        "{}",
      );
    const seq = Number(inserted.lastInsertRowid);
    this.#db
      .prepare("UPDATE planner_changes SET change_json = ? WHERE seq = ?")
      .run(JSON.stringify({ ...change, seq }), seq);
    const ref = this.#db.prepare("INSERT OR IGNORE INTO planner_change_refs (seq, item_id) VALUES (?, ?)");
    for (const item of change.refs) ref.run(seq, item.id);
    return seq;
  }

  #propose(op: PlannerOp, actor: Extract<PlannerActor, { kind: "agent" }>, groupId: string, reason: string) {
    const pending = Number(
      this.#db
        .prepare("SELECT count(*) AS count FROM planner_proposals WHERE state = 'pending' AND agent_id = ?")
        .get(actor.agentId)?.count ?? 0,
    );
    if (pending >= 50)
      throw plannerFail("refused", "You have 50 planner changes waiting for approval. Wait for the user first.");
    const proposal: PlannerProposal = {
      id: newPlannerId(),
      agentId: actor.agentId,
      ...(actor.threadId ? { threadId: actor.threadId } : {}),
      ...(actor.turnId ? { turnId: actor.turnId } : {}),
      groupId,
      op,
      reason,
      summary: describeOp(op),
      state: "pending",
      createdAt: this.#now(),
    };
    this.#db
      .prepare(
        "INSERT INTO planner_proposals (proposal_id, agent_id, state, created_at, proposal_json) VALUES (?, ?, ?, ?, ?)",
      )
      .run(proposal.id, proposal.agentId, proposal.state, proposal.createdAt, JSON.stringify(proposal));
    return proposal;
  }

  proposals(state: PlannerProposal["state"] = "pending"): PlannerProposal[] {
    return this.#db
      .prepare("SELECT proposal_json FROM planner_proposals WHERE state = ? ORDER BY created_at DESC LIMIT 200")
      .all(state)
      .map((row) => proposalRow(row.proposal_json));
  }

  decide(input: PlannerDecideInput, decider: PlannerActor = { kind: "user" }): PlannerApplyResult | null {
    const row = this.#db
      .prepare("SELECT proposal_json FROM planner_proposals WHERE proposal_id = ? AND state = 'pending'")
      .get(input.proposalId);
    if (!row) throw plannerFail("missing", "This planner proposal is gone or decided.");
    const proposal = proposalRow(row.proposal_json);
    const decide = (state: "approved" | "rejected", changeId?: string) => {
      const next: PlannerProposal = { ...proposal, state, decidedAt: this.#now(), ...(changeId ? { changeId } : {}) };
      this.#db
        .prepare("UPDATE planner_proposals SET state = ?, proposal_json = ? WHERE proposal_id = ?")
        .run(state, JSON.stringify(next), proposal.id);
    };
    if (!input.approve) {
      withTransaction(this.#db, () => decide("rejected"));
      this.#emit({ changeId: null, proposalId: proposal.id, groupId: proposal.groupId, refs: [] });
      return null;
    }
    const actor: PlannerActor = {
      kind: "agent",
      agentId: proposal.agentId,
      ...(proposal.threadId ? { threadId: proposal.threadId } : {}),
      ...(proposal.turnId ? { turnId: proposal.turnId } : {}),
    };
    return withTransaction(this.#db, () => {
      const result = this.#apply(proposal.op, actor, {
        groupId: proposal.groupId,
        approvedBy: decider,
        proposalId: proposal.id,
      });
      if (result.status === "applied") decide("approved", result.change.id);
      if (input.alwaysAllow) this.#allowAlways(proposal);
      return result;
    });
  }

  #allowAlways(proposal: PlannerProposal): void {
    const shape = plannerOpShape(proposal.op);
    if (shape.existing.length > 1) return;
    const settings = this.settings();
    const kinds = new Set(settings.approvals.alwaysAllow[proposal.agentId] ?? []);
    for (const kind of shape.kinds)
      if (kind === "update" || kind === "complete" || kind === "move" || kind === "trash") kinds.add(kind);
    this.setSettings({
      ...settings,
      approvals: {
        ...settings.approvals,
        alwaysAllow: { ...settings.approvals.alwaysAllow, [proposal.agentId]: [...kinds] },
      },
    });
  }

  undo(input: PlannerUndoInput, actor: unknown): PlannerApplyResult {
    const undoer = parsePlannerActor(actor);
    const changes = this.#undoTargets(input, undoer);
    if (changes.length === 0) throw plannerFail("missing", "There is nothing to undo.");
    for (const change of changes) {
      if (!change.undoable) throw plannerFail("refused", "A synced change cannot be undone here.");
      if (undoer.kind === "agent" && (change.actor.kind !== "agent" || change.actor.agentId !== undoer.agentId))
        throw plannerFail("refused", "You can undo only your own planner changes.");
    }
    const ids = new Set(changes.map((change) => change.id));
    const firstSeq = Math.min(...changes.map((change) => change.seq));
    const items = [...new Set(changes.flatMap((change) => change.refs.map((ref) => ref.id)))];
    const later = this.#db
      .prepare(
        `SELECT DISTINCT c.change_id AS change_id FROM planner_change_refs r JOIN planner_changes c ON c.seq = r.seq
         WHERE r.item_id IN (${items.map(() => "?").join(", ")}) AND c.seq > ? AND c.undone_by IS NULL`,
      )
      .all(...items, firstSeq)
      .map((row) => String(row.change_id))
      .filter((id) => !ids.has(id));
    if (later.length > 0)
      throw plannerFail("conflict", "These items changed again since then. Undo the newer change first.");
    const inverses = changes.map((change) => change.inverse);
    const op: PlannerOp = inverses.length === 1 && inverses[0] ? inverses[0] : { kind: "batch", ops: inverses };
    const groupId = `undo:${changes[0]?.groupId ?? "change"}`;
    return this.#apply(op, undoer, { groupId, undoes: changes });
  }

  #undoTargets(input: PlannerUndoInput, actor: PlannerActor): PlannerChange[] {
    const select = (where: string, ...values: SQLInputValue[]) =>
      this.#db
        .prepare(`SELECT change_json FROM planner_changes WHERE undone_by IS NULL AND ${where} ORDER BY seq DESC`)
        .all(...values)
        .map((row) => changeRow(row.change_json));
    if (input.changeId !== undefined) {
      const found = select("change_id = ?", input.changeId);
      if (found.length === 0) throw plannerFail("missing", "This change is gone or undone already.");
      return found;
    }
    if (input.groupId !== undefined) return select("group_id = ?", input.groupId);
    const last =
      actor.kind === "agent"
        ? this.#db
            .prepare(
              "SELECT group_id FROM planner_changes WHERE undone_by IS NULL AND undoable = 1 AND agent_id = ? AND group_id NOT LIKE 'undo:%' ORDER BY seq DESC LIMIT 1",
            )
            .get(actor.agentId)
        : this.#db
            .prepare(
              "SELECT group_id FROM planner_changes WHERE undone_by IS NULL AND undoable = 1 AND group_id NOT LIKE 'undo:%' ORDER BY seq DESC LIMIT 1",
            )
            .get();
    return last && isString(last.group_id) ? select("group_id = ?", last.group_id) : [];
  }

  history(query: PlannerHistoryQuery = {}): PlannerChange[] {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), PLANNER_LIMITS.history);
    const where: string[] = [];
    const values: SQLInputValue[] = [];
    if (query.itemId !== undefined) {
      where.push("seq IN (SELECT seq FROM planner_change_refs WHERE item_id = ?)");
      values.push(query.itemId);
    }
    if (query.agentId !== undefined) {
      where.push("agent_id = ?");
      values.push(query.agentId);
    }
    if (query.beforeSeq !== undefined) {
      where.push("seq < ?");
      values.push(query.beforeSeq);
    }
    return this.#db
      .prepare(
        `SELECT change_json FROM planner_changes ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`,
      )
      .all(...values, limit)
      .map((row) => changeRow(row.change_json));
  }

  get(entity: PlannerEntity, id: string): PlannerItem | null {
    return readPlannerItem(this.#db, entity, id);
  }

  task(id: string): PlannerTask | null {
    return readPlannerTask(this.#db, id);
  }

  event(id: string): PlannerEvent | null {
    const item = readPlannerItem(this.#db, "event", id);
    return item && isPlannerEvent(item) ? item : null;
  }

  /** Fork (WP-NOTES): the notes list (summaries), one note or a day's note, and items by reference. */
  notes(query: PlannerNoteQuery = {}): PlannerNotePage {
    return listPlannerNotes(this.#db, query);
  }

  note(lookup: PlannerNoteLookup): PlannerNote | null {
    return findPlannerNote(this.#db, lookup);
  }

  items(refs: readonly PlannerItemRef[]): PlannerItem[] {
    return readPlannerItems(this.#db, refs);
  }

  listTasks(query: PlannerTaskQuery = {}): PlannerTaskPage {
    const limit = Math.min(Math.max(query.limit ?? 50, 1), PLANNER_LIMITS.page);
    const where: string[] = [];
    const values: SQLInputValue[] = [];
    if (!query.includeTrashed) where.push("trashed_at IS NULL");
    if (query.ids !== undefined) {
      where.push(`task_id IN (${query.ids.map(() => "?").join(", ") || "NULL"})`);
      values.push(...query.ids);
    }
    if (query.status?.length) {
      where.push(`status IN (${query.status.map(() => "?").join(", ")})`);
      values.push(...query.status);
    } else if (!query.includeDone && query.ids === undefined) where.push(`status NOT IN ${DONE}`);
    if (query.overdueOn !== undefined) {
      where.push("due_date IS NOT NULL AND due_date < ?");
      values.push(query.overdueOn);
    }
    if (query.dueFrom !== undefined) {
      where.push("due_date >= ?");
      values.push(query.dueFrom);
    }
    if (query.dueTo !== undefined) {
      where.push("due_date <= ?");
      values.push(query.dueTo);
    }
    if (query.noDue) where.push("due_date IS NULL");
    if (query.period !== undefined) {
      where.push("json_extract(item_json, '$.due.period') = ?");
      values.push(query.period);
    }
    if (query.draftState !== undefined) {
      where.push("EXISTS (SELECT 1 FROM json_each(item_json, '$.drafts') WHERE json_extract(value, '$.state') = ?)");
      values.push(query.draftState);
    }
    if (query.owner === "user") where.push("owner_agent_id IS NULL");
    else if (query.owner !== undefined) {
      where.push("owner_agent_id = ?");
      values.push(query.owner);
    }
    if (query.parentId === null) where.push("parent_id IS NULL");
    else if (query.parentId !== undefined) {
      where.push("parent_id = ?");
      values.push(query.parentId);
    }
    if (query.assignee !== undefined) {
      where.push("EXISTS (SELECT 1 FROM json_each(item_json, '$.assignees') WHERE value = ?)");
      values.push(query.assignee);
    }
    if (query.tag !== undefined) {
      where.push("EXISTS (SELECT 1 FROM json_each(item_json, '$.tags') WHERE lower(value) = lower(?))");
      values.push(query.tag);
    }
    if (query.text !== undefined && query.text.trim() !== "") {
      where.push("(title LIKE ? ESCAPE '\\' OR json_extract(item_json, '$.notes') LIKE ? ESCAPE '\\')");
      const pattern = `%${escapeLike(query.text.trim())}%`;
      values.push(pattern, pattern);
    }
    const offset = query.cursor !== undefined ? Number.parseInt(query.cursor, 10) || 0 : 0;
    const rows = this.#db
      .prepare(
        `SELECT item_json FROM planner_tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY due_date IS NULL, due_date, sort_order, task_id LIMIT ? OFFSET ?`,
      )
      .all(...values, limit + 1, offset)
      .map((row) => taskRow(row.item_json));
    return { tasks: rows.slice(0, limit), next: rows.length > limit ? String(offset + limit) : null };
  }

  listEvents(query: PlannerRangeQuery): PlannerEvent[] {
    const from = query.from.length === 10 ? `${query.from}T00:00` : query.from;
    const to = query.to.length === 10 ? `${query.to}T23:59` : query.to;
    return this.#db
      .prepare(
        `SELECT item_json FROM planner_events WHERE trashed_at IS NULL AND start_at <= ? AND end_at >= ?
         ORDER BY start_at, event_id LIMIT 500`,
      )
      .all(to, from)
      .map((row) => eventRow(row.item_json));
  }

  /**
   * Fork (WP-CALENDAR): what the calendar grid shows from the planner for `from..to` (dates, inclusive): every
   * overlapping event, every repeating event that started by `to` (the caller expands its occurrences with
   * `plannerOccurrences`), and every dated task (done ones too) due from a month before `from` (a week or month
   * task's date can lie before the range) to `to`. Not capped at a page: a busy month is thousands of rows.
   */
  calendarRange(query: PlannerRangeQuery): PlannerCalendarRange {
    const from = query.from.slice(0, 10);
    const to = query.to.slice(0, 10);
    const events = this.#db
      .prepare(
        `SELECT item_json FROM planner_events WHERE trashed_at IS NULL AND start_at <= ?
         AND (end_at >= ? OR json_extract(item_json, '$.repeat') IS NOT NULL)
         ORDER BY start_at, event_id LIMIT ?`,
      )
      .all(`${to}T23:59`, `${from}T00:00`, PLANNER_CALENDAR_LIMIT + 1)
      .map((row) => eventRow(row.item_json));
    const tasks = this.#db
      .prepare(
        `SELECT item_json FROM planner_tasks WHERE trashed_at IS NULL AND due_date IS NOT NULL AND due_date >= ? AND due_date <= ?
         ORDER BY due_date, sort_order, task_id LIMIT ?`,
      )
      .all(addDays(from, -31), to, PLANNER_CALENDAR_LIMIT + 1)
      .map((row) => taskRow(row.item_json));
    return {
      from,
      to,
      events: events.slice(0, PLANNER_CALENDAR_LIMIT),
      tasks: tasks.slice(0, PLANNER_CALENDAR_LIMIT),
      truncated: events.length > PLANNER_CALENDAR_LIMIT || tasks.length > PLANNER_CALENDAR_LIMIT,
    };
  }

  agenda(query: PlannerAgendaQuery = {}, timezone?: string): PlannerAgenda {
    const from = query.date ?? this.today(timezone);
    const days = Math.min(Math.max(query.days ?? 1, 1), 31);
    const to = addDays(from, days - 1);
    const count = (where: string) =>
      Number(
        this.#db
          .prepare(
            `SELECT count(*) AS count FROM planner_tasks WHERE trashed_at IS NULL AND status NOT IN ${DONE} AND ${where}`,
          )
          .get()?.count ?? 0,
      );
    return {
      from,
      to,
      overdue: this.listTasks({ overdueOn: from, limit: 100 }).tasks,
      due: this.listTasks({ dueFrom: from, dueTo: to, limit: 200 }).tasks,
      undated: count("due_date IS NULL"),
      inbox: count("status = 'inbox'"),
      events: this.listEvents({ from, to }),
      counts: this.agendaCounts(from, to),
    };
  }

  /** Fork #151 (WP-TODAY): exact counts for `from..to`, by index range, not from the capped agenda lists. */
  agendaCounts(from: string, to: string): PlannerAgendaCounts {
    const number = (value: unknown) => (typeof value === "number" ? value : 0);
    const open = `trashed_at IS NULL AND status NOT IN ${DONE}`;
    const habit = "json_extract(item_json, '$.repeat') IS NOT NULL";
    const important = `json_extract(item_json, '$.priority') >= ${PLANNER_IMPORTANT_PRIORITY}`;
    const due = this.#db
      .prepare(
        `SELECT count(*) AS due, sum(CASE WHEN ${habit} THEN 1 ELSE 0 END) AS habits,
           sum(CASE WHEN NOT (${habit}) AND ${important} THEN 1 ELSE 0 END) AS important
         FROM planner_tasks WHERE ${open} AND due_date >= ? AND due_date <= ?`,
      )
      .get(from, to);
    const overdue = this.#db
      .prepare(
        `SELECT count(*) AS overdue, sum(CASE WHEN ${important} THEN 1 ELSE 0 END) AS important
         FROM planner_tasks WHERE ${open} AND due_date IS NOT NULL AND due_date < ?`,
      )
      .get(from);
    const done = this.#db
      .prepare(
        "SELECT count(*) AS done FROM planner_tasks WHERE trashed_at IS NULL AND status = 'done' AND due_date >= ? AND due_date <= ?",
      )
      .get(from, to);
    const events = this.#db
      .prepare(
        "SELECT count(*) AS events FROM planner_events WHERE trashed_at IS NULL AND start_at <= ? AND end_at >= ?",
      )
      .get(`${to}T23:59`, `${from}T00:00`);
    const dueCount = number(due?.due);
    const habits = number(due?.habits);
    const importantCount = number(due?.important);
    return {
      due: dueCount,
      tasks: dueCount - habits - importantCount,
      habits,
      important: importantCount,
      overdue: number(overdue?.overdue),
      overdueImportant: number(overdue?.important),
      events: number(events?.events),
      done: number(done?.done),
    };
  }

  findFreeTime(query: PlannerFreeTimeQuery): PlannerFreeSlot[] {
    // Fork (WP-CALENDAR): by default inside the user's day, the hours the calendar shows untinted.
    const hours = plannerDayHours(this.settings());
    const dayStart = minutesOf(query.dayStart ?? hours.start);
    const dayEnd = minutesOf(query.dayEnd ?? hours.end);
    const limit = Math.min(Math.max(query.limit ?? 5, 1), 50);
    const lastDay = query.to.slice(0, 10);
    const busy = new Map<string, [number, number][]>();
    const block = (day: string, start: number, end: number) => busy.set(day, [...(busy.get(day) ?? []), [start, end]]);
    const range = this.calendarRange({ from: query.from.slice(0, 10), to: lastDay });
    for (const event of range.events) {
      for (let day = event.start.slice(0, 10); day <= event.end.slice(0, 10) && day <= lastDay; day = addDays(day, 1)) {
        if (event.allDay) {
          block(day, 0, 24 * 60);
          continue;
        }
        const start = day === event.start.slice(0, 10) ? minutesOf(event.start.slice(11)) : 0;
        const end = day === event.end.slice(0, 10) ? minutesOf(event.end.slice(11)) : 24 * 60;
        block(day, start, end);
      }
    }
    for (const task of range.tasks) {
      if (!task.due?.date || !task.due.time || !task.durationMin) continue;
      if (task.status === "done" || task.status === "cancelled") continue;
      const start = minutesOf(task.due.time);
      block(task.due.date, start, start + task.durationMin);
    }
    const slots: PlannerFreeSlot[] = [];
    for (let day = query.from.slice(0, 10); day <= lastDay && slots.length < limit; day = addDays(day, 1)) {
      if (query.weekdaysOnly && isWeekend(day)) continue;
      let cursor = dayStart;
      if (day === query.from.slice(0, 10) && query.from.length > 10)
        cursor = Math.max(cursor, minutesOf(query.from.slice(11)));
      const end = day === lastDay && query.to.length > 10 ? Math.min(dayEnd, minutesOf(query.to.slice(11))) : dayEnd;
      const blocks = (busy.get(day) ?? []).sort((left, right) => left[0] - right[0]);
      const ends: [number, number][] = [...blocks, [end, end]];
      for (const [blockStart, blockEnd] of ends) {
        const gapEnd = Math.min(blockStart, end);
        if (gapEnd - cursor >= query.durationMin && slots.length < limit)
          slots.push({ start: `${day}T${clock(cursor)}`, end: `${day}T${clock(gapEnd)}`, minutes: gapEnd - cursor });
        cursor = Math.max(cursor, blockEnd);
        if (cursor >= end) break;
      }
    }
    return slots;
  }

  search(query: PlannerSearchQuery): PlannerSearchHit[] {
    const text = query.text.trim();
    if (text === "") return [];
    const limit = Math.min(Math.max(query.limit ?? 20, 1), PLANNER_LIMITS.search);
    const pattern = `%${escapeLike(text)}%`;
    const entities = query.entities?.length ? query.entities : (["task", "event", "note", "view"] as const);
    const hits: PlannerSearchHit[] = [];
    for (const entity of entities) {
      const { table } = plannerTable(entity);
      const label = entity === "view" ? "name" : "title";
      const body = entity === "note" ? "$.bodyMd" : entity === "view" ? "$.name" : "$.notes";
      const rows = this.#db
        .prepare(
          `SELECT item_json FROM ${table} WHERE trashed_at IS NULL
           AND (${label} LIKE ? ESCAPE '\\' OR json_extract(item_json, '${body}') LIKE ? ESCAPE '\\')
           ORDER BY updated_at DESC LIMIT ?`,
        )
        .all(pattern, pattern, limit)
        .map((row) => parsePlannerRow(entity, row.item_json));
      for (const item of rows) hits.push(searchHit(entity, item, text));
    }
    return hits.slice(0, limit);
  }

  settings(): PlannerSettings {
    const row = this.#db.prepare("SELECT settings_json FROM planner_settings WHERE settings_key = 'settings'").get();
    if (!row || !isString(row.settings_json)) return DEFAULT_PLANNER_SETTINGS;
    const stored = JSON.parse(row.settings_json);
    return isPlannerSettings(stored) ? stored : DEFAULT_PLANNER_SETTINGS;
  }

  setSettings(settings: PlannerSettings): PlannerSettings {
    if (!isPlannerSettings(settings)) throw plannerFail("invalid", "These planner settings are not valid.");
    this.#db
      .prepare(
        `INSERT INTO planner_settings (settings_key, settings_json) VALUES ('settings', ?)
         ON CONFLICT(settings_key) DO UPDATE SET settings_json = excluded.settings_json`,
      )
      .run(JSON.stringify(settings));
    if (!this.#db.isTransaction) this.#emit({ changeId: null, proposalId: null, groupId: null, refs: [] });
    return settings;
  }

  snapshot(): PlannerSnapshot {
    return {
      revision: this.#currentRevision(),
      pendingProposals: Number(
        this.#db.prepare("SELECT count(*) AS count FROM planner_proposals WHERE state = 'pending'").get()?.count ?? 0,
      ),
    };
  }

  #currentRevision(): number {
    if (this.#revision === null) {
      const row = this.#db.prepare("SELECT MAX(seq) AS seq FROM planner_changes").get();
      this.#revision = row && typeof row.seq === "number" ? row.seq : 0;
    }
    return this.#revision;
  }

  #emit(event: Omit<PlannerChangedEvent, "type" | "revision">): void {
    this.#revision = this.#currentRevision() + 1;
    this.#options.changed({
      type: "planner-changed",
      revision: this.#revision,
      ...event,
      refs: event.refs.slice(0, PLANNER_LIMITS.eventIds),
    });
  }
}

function isWeekend(date: string): boolean {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  return weekday === 0 || weekday === 6;
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/gu, (match) => `\\${match}`);
}

function searchHit(entity: PlannerEntity, item: PlannerItem, text: string): PlannerSearchHit {
  const title = "name" in item ? item.name : item.title;
  const body = "bodyMd" in item ? item.bodyMd : "notes" in item ? (item.notes ?? "") : "";
  const at = body.toLowerCase().indexOf(text.toLowerCase());
  const snippet = at < 0 ? body.slice(0, 160) : body.slice(Math.max(0, at - 60), at + 100);
  return { entity, id: item.id, title, snippet };
}

function describeOp(op: PlannerOp): string {
  switch (op.kind) {
    case "batch":
      return op.ops.map(describeOp).join("; ");
    case "create":
      return `create ${op.entity} "${"name" in op.item ? op.item.name : op.item.title}"`;
    case "update":
      return `update ${op.entity} ${op.id}: ${Object.keys(op.patch).join(", ")}`;
    case "complete":
      return `${op.done ? "complete" : "reopen"} task ${op.id}`;
    case "move":
      return `move ${op.ids.length} task(s) to ${JSON.stringify(op.to)}`;
    case "draft":
      return `${op.draft.kind} by ${op.draft.agentId} on task ${op.taskId}`;
    case "trash":
    case "restore":
    case "delete":
      return `${op.kind} ${op.ids.length} ${op.entity}(s)`;
    case "put":
      return `restore ${op.items.length} ${op.entity}(s)`;
  }
}
