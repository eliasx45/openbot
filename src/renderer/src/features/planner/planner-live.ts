import type { PlannerProposal, PlannerTask } from "@openbot/contracts/planner";
import type { PlannerDraftRun } from "@openbot/contracts/planner-slash";
import { type Accessor, createRoot, createSignal, type Setter } from "solid-js";
import { onScopedAgentEvent } from "../../agent-event-hub";

/**
 * Fork (docs/fork/FEATURES.md #150): live planner state for the chat cards, the approval cards and the island.
 * One listener on `planner-changed`; a card's task is fetched in a batch with the others on screen and fetched
 * again only when a change names it. Nothing here scales with the planner's size.
 */

type TaskState = PlannerTask | null | undefined;

interface TaskEntry {
  read: Accessor<TaskState>;
  write: Setter<TaskState>;
}

const MAX_TASKS = 2_000;
const entries = new Map<string, TaskEntry>();
const pending = new Set<string>();
let scheduled = false;
let listening = false;

const [proposalList, setProposalList] = createRoot(() => createSignal<PlannerProposal[]>([]));
const [runList, setRunList] = createRoot(() => createSignal<PlannerDraftRun[]>([]));
let proposalsWanted = false;
let runsWanted = false;
let proposalsTimer: ReturnType<typeof setTimeout> | undefined;
let runsTimer: ReturnType<typeof setTimeout> | undefined;

function api() {
  return typeof window === "undefined" ? undefined : window.openbot;
}

function listen(): void {
  if (listening) return;
  const openbot = api();
  if (!openbot?.agent) return;
  listening = true;
  onScopedAgentEvent(openbot.agent, (scoped) => {
    if (scoped.serverId !== "local" || scoped.event.type !== "planner-changed") return;
    const event = scoped.event;
    for (const ref of event.refs) if (ref.entity === "task" && entries.has(ref.id)) queue(ref.id);
    if (proposalsWanted && (event.proposalId !== null || event.changeId !== null)) refreshProposalsSoon();
    if (runsWanted && event.changeId !== null) refreshRunsSoon();
  });
}

function queue(id: string): void {
  pending.add(id);
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    const ids = [...pending];
    pending.clear();
    const openbot = api();
    if (!openbot?.plannerSlash || ids.length === 0) return;
    void openbot.plannerSlash.tasks({ ids }).then(
      (tasks) => {
        const found = new Map(tasks.map((task) => [task.id, task]));
        for (const id of ids) entries.get(id)?.write(found.get(id) ?? null);
      },
      () => {
        for (const id of ids) if (entries.get(id)?.read() === undefined) entries.get(id)?.write(null);
      },
    );
  });
}

function entry(id: string): TaskEntry {
  const known = entries.get(id);
  if (known) return known;
  if (entries.size >= MAX_TASKS) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
  const [read, write] = createRoot(() => createSignal<TaskState>(undefined, { equals: false }));
  const created = { read, write };
  entries.set(id, created);
  return created;
}

/** The task of a chat card: undefined while loading, null once gone. */
export function plannerTask(id: string): Accessor<TaskState> {
  listen();
  const known = entries.has(id);
  const found = entry(id);
  if (!known) queue(id);
  return found.read;
}

/** Show a task at once (the `/task` reply carries it), before the event round trip. */
export function seedPlannerTask(task: PlannerTask): void {
  listen();
  entry(task.id).write(task);
}

export function refreshPlannerTask(id: string): void {
  if (entries.has(id)) queue(id);
}

function refreshProposalsSoon(): void {
  if (proposalsTimer) return;
  proposalsTimer = setTimeout(() => {
    proposalsTimer = undefined;
    void api()
      ?.planner?.proposals()
      .then(setProposalList, () => {});
  }, 30);
}

function refreshRunsSoon(): void {
  if (runsTimer) return;
  runsTimer = setTimeout(() => {
    runsTimer = undefined;
    void api()
      ?.plannerSlash?.runs()
      .then(setRunList, () => {});
  }, 60);
}

/** Pending planner proposals (agent changes that wait for the user). */
export function plannerProposals(): Accessor<PlannerProposal[]> {
  listen();
  if (!proposalsWanted) {
    proposalsWanted = true;
    refreshProposalsSoon();
  }
  return proposalList;
}

export function forgetPlannerProposal(id: string): void {
  setProposalList((current) => current.filter((proposal) => proposal.id !== id));
}

/** Open drafts across the planner (queued, running, ready). */
export function plannerDraftRuns(): Accessor<PlannerDraftRun[]> {
  listen();
  if (!runsWanted) {
    runsWanted = true;
    refreshRunsSoon();
  }
  return runList;
}
