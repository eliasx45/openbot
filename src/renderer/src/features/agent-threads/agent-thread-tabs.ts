import type { AgentTask, ThreadModelChoice } from "@openbot/contracts/ipc";
import { isAgentTaskListed } from "@openbot/team-client/agent-tasks";
import { TOAST_DURATION, toast } from "@openbot/ui";
import { DRAFT_THREAD_ID, MAIN_THREAD_ID } from "@openbot/ui/features/conversation/threads/thread-types";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, flush, onCleanup, untrack } from "solid-js";
import { createScopeGuard } from "../../scope-lifetime";
import type { AgentTasks } from "../agent-tasks/agent-tasks-state";
import {
  type AgentThreadTabs,
  addPendingThreadDelete,
  forgetPendingThreadDeletes,
  type PendingThreadDelete,
  readPendingThreadDeletes,
  readThreadsSeenThrough,
  readThreadTabs,
  type ThreadTabsByServer,
  takePendingThreadDelete,
  writeThreadsSeenThrough,
  writeThreadTabs,
} from "./thread-tabs-storage";

const NO_TABS: AgentThreadTabs = { open: [], active: null, side: [] };
const BEFORE_ANY_THREAD = new Date(0).toISOString();
const OTHER_WINDOW_DELAY_MS = 5_000;
/** Closed tabs that ⇧⌘T can open again, newest last, as in a browser. */
const MAX_CLOSED_TABS = 25;

/** Where a thread's tab was, so Undo (of an archive or a delete) puts it back there. */
interface TabPlace {
  before: AgentThreadTabs;
  wasActive: boolean;
  index: number;
  sideIndex: number;
}

interface ClosedTab {
  agentId: string;
  id: string;
  side: boolean;
}

/** ⇧⌘T, or Ctrl+Shift+T on Windows and Linux. */
function isReopenTabShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
): boolean {
  return event.key?.toLowerCase() === "t" && (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey;
}

export interface AgentThreadTabsOptions {
  serverId: () => string;
  activeAgentId: () => string | undefined;
  tasks: AgentTasks;
}

export function createAgentThreadTabs(options: AgentThreadTabsOptions) {
  const { serverId, activeAgentId, tasks } = options;
  const scopeIsCurrent = createScopeGuard();
  const ownServerId = untrack(serverId);
  const [tabsByServer, setTabsByServer] = createSignal<ThreadTabsByServer>(readThreadTabs());
  const [drafts, setDrafts] = createSignal<ReadonlySet<string>>(new Set());
  const [draftModels, setDraftModels] = createSignal<Readonly<Record<string, ThreadModelChoice>>>({});
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const [reopening, setReopening] = createSignal<ReadonlyMap<string, string>>(new Map());
  const seen = new Set<string>();
  const viewedArchives = new Map<string, string>();
  const [messageFocus, setMessageFocus] = createSignal<ThreadMessageFocus | null>(null);
  const [held, setHeld] = createSignal<HeldThread | null>(null);
  const sessionStart = new Date().toISOString();
  let closedTabs: ClosedTab[] = [];

  function rememberClosed(agentId: string, ids: readonly string[], side: boolean): void {
    const tabs = ids
      .filter((id) => id !== MAIN_THREAD_ID && id !== DRAFT_THREAD_ID)
      .map((id) => ({ agentId, id, side }));
    if (tabs.length === 0) return;
    const reopened = new Set(tabs.map((tab) => tab.id));
    closedTabs = [...closedTabs.filter((tab) => !reopened.has(tab.id)), ...tabs].slice(-MAX_CLOSED_TABS);
  }

  const storedTabs = (agentId: string): AgentThreadTabs => tabsByServer()[serverId()]?.[agentId] ?? NO_TABS;
  const task = (agentId: string, id: string): AgentTask | undefined =>
    tasks.snapshot(agentId)?.tasks.find((entry) => entry.id === id);
  const canShowTab = (entry: AgentTask) => isAgentTaskListed(entry) || seen.has(entry.id);
  const archived = (entry: AgentTask | undefined) =>
    entry?.state === "closed" && viewedArchives.get(entry.id) !== entry.closedAt;
  const resting = (agentId: string, id: string): boolean => archived(task(agentId, id)) && !hidden().has(id);
  const shown = (agentId: string, id: string): boolean => {
    const entry = task(agentId, id);
    return entry !== undefined && !archived(entry) && !hidden().has(id) && canShowTab(entry);
  };
  const openIds = (agentId: string): string[] => storedTabs(agentId).open.filter((id) => shown(agentId, id));
  const sideIds = (agentId: string): string[] => storedTabs(agentId).side.filter((id) => shown(agentId, id));
  const kept = (agentId: string, ids: readonly string[]): string[] =>
    ids.filter((id) => {
      if (hidden().has(id)) return false;
      const entry = task(agentId, id);
      return entry ? canShowTab(entry) : !tasks.snapshot(agentId);
    });
  const keptIds = (agentId: string): string[] => kept(agentId, storedTabs(agentId).open);
  const keptSideIds = (agentId: string): string[] => kept(agentId, storedTabs(agentId).side);
  const hasDraft = (agentId: string) => drafts().has(agentId);
  const draftModel = (agentId: string): ThreadModelChoice | null => draftModels()[agentId] ?? null;
  const tabOrder = (agentId: string): string[] => [
    MAIN_THREAD_ID,
    ...openIds(agentId),
    ...(hasDraft(agentId) ? [DRAFT_THREAD_ID] : []),
  ];

  function activeId(agentId: string): string {
    const active = storedTabs(agentId).active;
    if (active === DRAFT_THREAD_ID) return hasDraft(agentId) ? DRAFT_THREAD_ID : MAIN_THREAD_ID;
    return active !== null && shown(agentId, active) && openIds(agentId).includes(active) ? active : MAIN_THREAD_ID;
  }

  function mainThreadSelected(agentId: string): boolean {
    const active = storedTabs(agentId).active;
    if (active && active !== DRAFT_THREAD_ID && tasks.available() && !tasks.snapshot(agentId)) return false;
    return activeId(agentId) === MAIN_THREAD_ID;
  }

  function storeTabs(agentId: string, tabs: (Omit<AgentThreadTabs, "side"> & { side?: string[] }) | null): void {
    const server = serverId();
    const stored = readThreadTabs();
    const agents = { ...stored[server] };
    const side = tabs?.side ?? keptSideIds(agentId).filter((id) => !tabs?.open.includes(id));
    if (tabs && (tabs.open.length > 0 || side.length > 0 || tabs.active !== null))
      agents[agentId] = { open: tabs.open, active: tabs.active, side };
    else delete agents[agentId];
    const next = { ...stored, [server]: agents };
    if (Object.keys(agents).length === 0) delete next[server];
    setTabsByServer(next);
    writeThreadTabs(next);
  }

  function writeTabs(agentId: string, tabs: (Omit<AgentThreadTabs, "side"> & { side?: string[] }) | null): void {
    storeTabs(agentId, tabs);
    const focus = untrack(messageFocus);
    if (focus && focus.taskId !== tabs?.active) setMessageFocus(null);
  }

  function setDraftModel(agentId: string, model: ThreadModelChoice | null): void {
    setDraftModels((current) => {
      const { [agentId]: _, ...others } = current;
      return model ? { ...others, [agentId]: model } : others;
    });
  }

  function setDraft(agentId: string, shownDraft: boolean): void {
    if (!shownDraft) setDraftModel(agentId, null);
    setDrafts((current) => {
      if (current.has(agentId) === shownDraft) return current;
      const next = new Set(current);
      if (shownDraft) next.add(agentId);
      else next.delete(agentId);
      return next;
    });
  }

  function withRestingTabs(agentId: string, open: readonly string[], dropped: readonly string[]): string[] {
    const before = keptIds(agentId);
    const result = [...open];
    before.forEach((id, index) => {
      if (!resting(agentId, id) || result.includes(id) || dropped.includes(id)) return;
      const neighbor = before.slice(0, index).findLast((other) => result.includes(other));
      result.splice(neighbor === undefined ? 0 : result.indexOf(neighbor) + 1, 0, id);
    });
    return result;
  }

  function setOrder(agentId: string, order: readonly string[], active: string, dropped: readonly string[] = []): void {
    const open = order.filter((id) => id !== MAIN_THREAD_ID && id !== DRAFT_THREAD_ID);
    setDraft(agentId, order.includes(DRAFT_THREAD_ID));
    writeTabs(agentId, {
      open: withRestingTabs(agentId, open, dropped),
      active: active === MAIN_THREAD_ID ? null : active,
    });
  }

  function open(agentId: string, id: string): void {
    if (id === MAIN_THREAD_ID || id === DRAFT_THREAD_ID) {
      writeTabs(agentId, { open: keptIds(agentId), active: id === MAIN_THREAD_ID ? null : id });
      return;
    }
    seen.add(id);
    const ids = keptIds(agentId);
    writeTabs(agentId, { open: ids.includes(id) ? ids : [...ids, id], active: id });
  }

  async function openArchived(agentId: string, id: string, selected: () => boolean): Promise<boolean> {
    const entry = await tasks.findThread(agentId, (task) => task.id === id);
    if (!scopeIsCurrent() || !selected()) return false;
    if (!entry || hidden().has(id)) {
      toast.error(currentText().t("conversation.threads.error.read"));
      return false;
    }
    if (entry.closedAt) viewedArchives.set(entry.id, entry.closedAt);
    open(agentId, id);
    return true;
  }

  async function openLinked(agentId: string, id: string): Promise<void> {
    await Promise.resolve();
    if (!scopeIsCurrent()) return;
    if (!tasks.available()) {
      toast.error(currentText().t("conversation.threads.error.read"));
      return;
    }
    flush();
    await openArchived(agentId, id, () => activeAgentId() === agentId);
  }

  function startNew(agentId: string): void {
    setDraft(agentId, true);
    writeTabs(agentId, { open: keptIds(agentId), active: DRAFT_THREAD_ID });
  }

  function close(agentId: string, id: string): void {
    rememberClosed(agentId, [id], false);
    closeTab(agentId, id);
  }

  function closeTab(agentId: string, id: string): void {
    if (id === MAIN_THREAD_ID) return;
    const order = tabOrder(agentId);
    const index = order.indexOf(id);
    const next = order.filter((entry) => entry !== id);
    const current = activeId(agentId);
    setOrder(agentId, next, current === id ? (next[Math.max(0, index - 1)] ?? MAIN_THREAD_ID) : current, [id]);
  }

  function closeOthers(agentId: string, id: string): void {
    rememberClosed(
      agentId,
      tabOrder(agentId).filter((entry) => entry !== id),
      false,
    );
    setOrder(agentId, id === MAIN_THREAD_ID ? [MAIN_THREAD_ID] : [MAIN_THREAD_ID, id], id, keptIds(agentId));
  }

  function closeToTheLeft(agentId: string, id: string): void {
    const order = tabOrder(agentId);
    const index = order.indexOf(id);
    if (index <= 1) return;
    const next = [MAIN_THREAD_ID, ...order.slice(index)];
    const current = activeId(agentId);
    const stored = keptIds(agentId);
    const storedIndex = stored.indexOf(id);
    setOrder(
      agentId,
      next,
      next.includes(current) ? current : id,
      storedIndex < 0 ? stored : stored.slice(0, storedIndex),
    );
  }

  function closeToTheRight(agentId: string, id: string): void {
    const order = tabOrder(agentId);
    const next = order.slice(0, order.indexOf(id) + 1);
    rememberClosed(agentId, order.slice(order.indexOf(id) + 1), false);
    const current = activeId(agentId);
    const stored = keptIds(agentId);
    setOrder(agentId, next, next.includes(current) ? current : id, stored.slice(stored.indexOf(id) + 1));
  }

  function move(agentId: string, id: string, index: number): void {
    const order = tabOrder(agentId).filter((entry) => entry !== id && entry !== MAIN_THREAD_ID);
    order.splice(index, 0, id);
    const sides = order.filter((entry) => entry !== DRAFT_THREAD_ID);
    setOrder(agentId, [MAIN_THREAD_ID, ...sides, ...(hasDraft(agentId) ? [DRAFT_THREAD_ID] : [])], activeId(agentId));
  }

  function toSide(agentId: string, id: string): void {
    if (id === MAIN_THREAD_ID || id === DRAFT_THREAD_ID) return;
    seen.add(id);
    const active = activeId(agentId);
    writeTabs(agentId, {
      open: keptIds(agentId).filter((entry) => entry !== id),
      active: active === id || active === MAIN_THREAD_ID ? null : active,
      side: [...keptSideIds(agentId).filter((entry) => entry !== id), id],
    });
  }

  function toChat(agentId: string, id: string): void {
    writeTabs(agentId, {
      open: [...keptIds(agentId).filter((entry) => entry !== id), id],
      active: id,
      side: keptSideIds(agentId).filter((entry) => entry !== id),
    });
  }

  function closeSide(agentId: string, id: string): void {
    rememberClosed(agentId, [id], true);
    closeSideTab(agentId, id);
  }

  function closeSideTab(agentId: string, id: string): void {
    const active = activeId(agentId);
    writeTabs(agentId, {
      open: keptIds(agentId),
      active: active === MAIN_THREAD_ID ? null : active,
      side: keptSideIds(agentId).filter((entry) => entry !== id),
    });
  }

  function moveSide(agentId: string, id: string, index: number): void {
    const side = keptSideIds(agentId).filter((entry) => entry !== id);
    side.splice(index, 0, id);
    const active = activeId(agentId);
    writeTabs(agentId, { open: keptIds(agentId), active: active === MAIN_THREAD_ID ? null : active, side });
  }

  function tabPlace(agentId: string, id: string): TabPlace {
    return {
      before: storedTabs(agentId),
      wasActive: activeId(agentId) === id,
      index: tabOrder(agentId).indexOf(id),
      sideIndex: keptSideIds(agentId).indexOf(id),
    };
  }

  function putBack(agentId: string, id: string, place: TabPlace): void {
    if (place.sideIndex >= 0) {
      const side = keptSideIds(agentId).filter((other) => other !== id);
      side.splice(Math.min(place.sideIndex, side.length), 0, id);
      const active = activeId(agentId);
      writeTabs(agentId, { open: keptIds(agentId), active: active === MAIN_THREAD_ID ? null : active, side });
      return;
    }
    if (place.index < 0) return;
    const open = openIds(agentId).filter((other) => other !== id);
    open.splice(Math.max(0, place.index - 1), 0, id);
    writeTabs(agentId, {
      open: withRestingTabs(agentId, open, []),
      active: place.wasActive ? id : (place.before.active ?? null),
    });
  }

  /**
   * Fork #195: archiving (the tab's or a row's Archive, a strip chip's ×) shows a toast with Undo, which opens the
   * thread again where it was. The thread stays readable in the Archived list.
   */
  async function archive(agentId: string, id: string): Promise<void> {
    const entry = task(agentId, id);
    const server = serverId();
    const place = tabPlace(agentId, id);
    // The chip, row or tab goes at once; it comes back if the archive fails, or shows under Archived once done.
    setHiddenThread(id, true);
    const closed = await tasks.closeTask(agentId, id, server);
    if (!scopeIsCurrent()) return;
    setHiddenThread(id, false);
    if (!closed) return;
    if (storedTabs(agentId).side.includes(id)) closeSideTab(agentId, id);
    else closeTab(agentId, id);
    if (!entry) return;
    const toastId = `agent-thread-archive-${server}-${id}`;
    let undone = false;
    async function undo(): Promise<void> {
      if (undone) return;
      undone = true;
      queueMicrotask(() => toast.dismiss(toastId));
      if (!scopeIsCurrent() || !(await tasks.reopenTask(agentId, id, server)) || !scopeIsCurrent()) return;
      putBack(agentId, id, place);
    }
    const { t } = currentText();
    toast(t("conversation.threads.archiveUndo.title", { title: entry.title }), {
      id: toastId,
      duration: TOAST_DURATION,
      action: { label: t("conversation.threads.deleteUndo.action"), onClick: () => void undo() },
    });
  }

  async function archiveFinished(agentId: string, ids: readonly string[]): Promise<void> {
    const archivedIds = await tasks.archiveTasks(agentId, ids);
    if (archivedIds.length === 0 || !scopeIsCurrent()) return;
    const { t } = currentText();
    toast(t("conversation.threads.archiveCard.done", { count: archivedIds.length }), {
      duration: TOAST_DURATION,
      action: {
        label: t("conversation.threads.deleteUndo.action"),
        onClick: () => void tasks.reopenTasks(agentId, archivedIds),
      },
    });
  }

  function setReopeningThread(agentId: string, id: string, shownReopening: boolean): void {
    setReopening((current) => {
      if (current.has(id) === shownReopening) return current;
      const next = new Map(current);
      if (shownReopening) next.set(id, agentId);
      else next.delete(id);
      return next;
    });
  }

  async function reopenThread(agentId: string, id: string, server?: string): Promise<boolean> {
    setReopeningThread(agentId, id, true);
    const reopened = await tasks.reopenTask(agentId, id, server);
    if (!reopened) setReopeningThread(agentId, id, false);
    return reopened;
  }

  async function restore(agentId: string, id: string): Promise<void> {
    if (task(agentId, id)?.state === "closed" && !(await reopenThread(agentId, id))) return;
    if (scopeIsCurrent()) open(agentId, id);
  }

  const [routineTarget, setRoutineTarget] = createSignal<{
    taskId: string;
    agentId: string;
    runId: string;
    timestamp: string;
  } | null>(null);
  let oldestRequested: string | undefined;
  createEffect(
    () => {
      const target = routineTarget();
      if (!target) return;
      const { taskId, agentId, runId, timestamp } = target;
      if (activeAgentId() !== agentId || activeId(agentId) !== taskId) return null;
      const messages = tasks.conversation(taskId)?.messages;
      if (!messages) return;
      const request = messages.find((message) => message.routine?.runId === runId);
      if (request) return { taskId, messageId: request.id };
      const first = messages[0];
      if (!first || first.createdAt < timestamp) return null;
      const older = tasks.olderMessages(taskId);
      if (older && !older.loading) return { agentId, taskId, before: first.id };
      return;
    },
    (next) => {
      if (next === undefined) return;
      if (next?.before && oldestRequested !== next.before) {
        oldestRequested = next.before;
        void tasks.loadOlderMessages(next.agentId, next.taskId);
        return;
      }
      if (next?.messageId)
        setMessageFocus((last) => ({ taskId: next.taskId, messageId: next.messageId, nonce: (last?.nonce ?? 0) + 1 }));
      setRoutineTarget(null);
    },
  );

  async function openRoutine(
    entry: AgentTask,
    canChat: boolean,
    messageId?: string,
    run?: { runId: string; timestamp: string },
  ): Promise<void> {
    setRoutineTarget(null);
    if (entry.closedAt && !canChat) {
      viewedArchives.set(entry.id, entry.closedAt);
      if (messageId) setMessageFocus({ taskId: entry.id, messageId, nonce: (messageFocus()?.nonce ?? 0) + 1 });
      open(entry.agentId, entry.id);
    } else if (messageId) await openAt(entry.agentId, entry.id, messageId);
    else await restore(entry.agentId, entry.id);
    if (!messageId && scopeIsCurrent() && tasks.newerMessages(entry.id)) {
      const first = tasks.conversation(entry.id)?.messages[0];
      if (!run || !first || first.createdAt < run.timestamp) await tasks.loadLatest(entry.agentId, entry.id);
    }
    if (!messageId && run && scopeIsCurrent()) {
      oldestRequested = undefined;
      setRoutineTarget({ agentId: entry.agentId, taskId: entry.id, runId: run.runId, timestamp: run.timestamp });
    }
  }

  async function rename(agentId: string, id: string, title: string): Promise<void> {
    await tasks.renameTask(agentId, id, title);
  }

  const pendingDeletes = new Map<string, () => void>();
  const storedDeleteTimers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => {
    for (const timer of storedDeleteTimers) clearTimeout(timer);
    for (const commit of [...pendingDeletes.values()]) commit();
  });

  function setHiddenThread(id: string, hide: boolean): void {
    setHidden((current) => {
      if (current.has(id) === hide) return current;
      const next = new Set(current);
      if (hide) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  async function remove(agentId: string, id: string): Promise<void> {
    const entry = task(agentId, id);
    if (!entry || hidden().has(id)) return;
    const server = serverId();
    const place = tabPlace(agentId, id);
    const restore = entry.state !== "closed";
    closeTab(agentId, id);
    setHiddenThread(id, true);

    function showTab(): void {
      setHiddenThread(id, false);
      putBack(agentId, id, place);
    }

    if (restore && !(await tasks.closeTask(agentId, id, server))) {
      if (scopeIsCurrent()) showTab();
      return;
    }
    const pending: PendingThreadDelete = {
      serverId: server,
      agentId,
      threadId: id,
      deadline: Date.now() + TOAST_DURATION,
      restore,
    };
    addPendingThreadDelete(pending);
    if (!scopeIsCurrent()) return;

    const toastId = `agent-thread-delete-${server}-${id}`;
    let settled = false;
    function settle(): boolean {
      if (settled) return false;
      settled = true;
      pendingDeletes.delete(id);
      queueMicrotask(() => toast.dismiss(toastId));
      return true;
    }
    async function undo(): Promise<void> {
      if (!settle()) return;
      takePendingThreadDelete(pending);
      if (!scopeIsCurrent()) return;
      if (restore && !(await reopenThread(agentId, id, server))) {
        if (scopeIsCurrent()) setHiddenThread(id, false);
        return;
      }
      if (scopeIsCurrent()) showTab();
    }
    async function commit(): Promise<void> {
      if (!settle()) return;
      const deleted = await tasks.deleteTask(agentId, id, server);
      if (deleted || scopeIsCurrent()) takePendingThreadDelete(pending);
      if (!deleted && scopeIsCurrent()) setHiddenThread(id, false);
    }
    pendingDeletes.set(id, () => void commit());
    const { t } = currentText();
    toast(t("conversation.threads.deleteUndo.title", { title: entry.title }), {
      id: toastId,
      duration: TOAST_DURATION,
      action: { label: t("conversation.threads.deleteUndo.action"), onClick: () => void undo() },
      onAutoClose: () => void commit(),
      onDismiss: () => void commit(),
    });
  }

  async function finishStoredDelete(entry: PendingThreadDelete): Promise<void> {
    if (pendingDeletes.has(entry.threadId)) return;
    if (!takePendingThreadDelete(entry)) {
      if (scopeIsCurrent()) setHiddenThread(entry.threadId, false);
      return;
    }
    const deleted = await tasks.deleteTask(entry.agentId, entry.threadId, entry.serverId);
    if (deleted) return;
    if (scopeIsCurrent()) setHiddenThread(entry.threadId, false);
    else addPendingThreadDelete(entry);
  }

  createEffect(
    () => serverId(),
    (server) => {
      for (const entry of readPendingThreadDeletes()) {
        if (entry.serverId !== server || pendingDeletes.has(entry.threadId)) continue;
        setHiddenThread(entry.threadId, true);
        const timer = setTimeout(
          () => {
            storedDeleteTimers.delete(timer);
            void finishStoredDelete(entry);
          },
          Math.max(0, entry.deadline + OTHER_WINDOW_DELAY_MS - Date.now()),
        );
        storedDeleteTimers.add(timer);
      }
    },
  );

  async function send(
    agentId: string,
    id: string,
    text: string,
    attachmentDraftIds: string[],
    replyToMessageId: string | null = null,
  ): Promise<boolean> {
    if (task(agentId, id)?.state === "closed" && !(await tasks.reopenTask(agentId, id))) return false;
    return tasks.sendToTask(agentId, id, text, attachmentDraftIds, replyToMessageId);
  }

  async function sendDraft(agentId: string, text: string, attachmentDraftIds: string[]): Promise<boolean> {
    const started = await tasks.startTask(
      agentId,
      text,
      attachmentDraftIds,
      tasks.canChooseModel() ? draftModel(agentId) : null,
    );
    if (!started) return false;
    if (!scopeIsCurrent()) {
      const stored = readThreadTabs();
      const tabs = stored[ownServerId]?.[agentId] ?? NO_TABS;
      const open = [...tabs.open.filter((entry) => entry !== started.id), started.id];
      const active = tabs.active === DRAFT_THREAD_ID ? started.id : tabs.active;
      writeThreadTabs({ ...stored, [ownServerId]: { ...stored[ownServerId], [agentId]: { ...tabs, open, active } } });
      return true;
    }
    seen.add(started.id);
    const stillOpen = activeId(agentId) === DRAFT_THREAD_ID;
    setDraft(agentId, false);
    writeTabs(agentId, {
      open: [...keptIds(agentId).filter((entry) => entry !== started.id), started.id],
      active: stillOpen ? started.id : storedTabs(agentId).active,
    });
    return true;
  }

  async function runQueuedMessage(agentId: string, deliveryId: string): Promise<void> {
    const started = await tasks.runQueuedMessageAsTask(agentId, deliveryId);
    if (!started || !scopeIsCurrent()) return;
    seen.add(started.id);
    open(agentId, started.id);
  }

  async function branch(agentId: string, sourceTaskId: string | null, messageId: string): Promise<boolean> {
    const started = await tasks.branchTask(agentId, sourceTaskId, messageId);
    if (!started || !scopeIsCurrent()) return false;
    seen.add(started.id);
    const ids = keptIds(agentId).filter((id) => id !== started.id);
    const at = sourceTaskId === null ? -1 : ids.indexOf(sourceTaskId);
    ids.splice(at < 0 ? ids.length : at + 1, 0, started.id);
    writeTabs(agentId, { open: ids, active: started.id });
    return true;
  }

  async function openAt(agentId: string, id: string, messageId: string): Promise<void> {
    setMessageFocus({ taskId: id, messageId, nonce: (messageFocus()?.nonce ?? 0) + 1 });
    if (!task(agentId, id) && !(await tasks.reopenTask(agentId, id))) return;
    if (!scopeIsCurrent() || sideIds(agentId).includes(id)) return;
    await restore(agentId, id);
  }

  function reopenClosed(agentId: string): boolean {
    for (let index = closedTabs.length - 1; index >= 0; index--) {
      const tab = closedTabs[index];
      if (!tab || tab.agentId !== agentId) continue;
      closedTabs = closedTabs.filter((_, at) => at !== index);
      if (!shown(agentId, tab.id)) continue;
      if (tab.side) {
        if (sideIds(agentId).includes(tab.id)) continue;
        const active = activeId(agentId);
        writeTabs(agentId, {
          open: keptIds(agentId).filter((entry) => entry !== tab.id),
          active: active === MAIN_THREAD_ID || active === tab.id ? null : active,
          side: [...keptSideIds(agentId), tab.id],
        });
      } else {
        if (openIds(agentId).includes(tab.id) && activeId(agentId) === tab.id) continue;
        open(agentId, tab.id);
      }
      return true;
    }
    return false;
  }

  const handleReopenShortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || !isReopenTabShortcut(event)) return;
    const agentId = activeAgentId();
    if (!agentId) return;
    event.preventDefault();
    reopenClosed(agentId);
  };
  window.addEventListener("keydown", handleReopenShortcut);
  onCleanup(() => window.removeEventListener("keydown", handleReopenShortcut));

  function hold(agentId: string, taskId: string): () => void {
    const beside = { agentId, taskId };
    setHeld(beside);
    return () => {
      setHeld((current) => (current === beside ? null : current));
    };
  }

  function forgetAgent(agentId: string): void {
    forgetPendingThreadDeletes(serverId(), agentId);
    writeThreadsSeenThrough(serverId(), agentId, null);
    setDraft(agentId, false);
    writeTabs(agentId, null);
  }

  createEffect(
    () => {
      const agentId = activeAgentId();
      const beside = held()?.taskId;
      return [...(agentId ? [activeId(agentId), ...sideIds(agentId)] : []), ...(beside ? [beside] : [])].join("\n");
    },
    (key) => tasks.showConversations(key ? key.split("\n") : []),
  );

  const unlisted = createMemo(() => {
    const beside = held();
    return beside && !tasks.snapshot(beside.agentId) ? beside : null;
  });
  const unread = createMemo(() => {
    const beside = held();
    if (!beside || tasks.conversation(beside.taskId)) return null;
    const deleted = tasks.snapshot(beside.agentId) !== undefined && !task(beside.agentId, beside.taskId);
    return deleted ? null : beside;
  });
  createEffect(unlisted, (beside) => {
    if (beside) void tasks.loadTasks(beside.agentId);
  });
  createEffect(unread, (beside) => {
    if (beside) tasks.openTask(beside.agentId, beside.taskId);
  });

  let reading: ReadonlySet<string> = new Set();
  createEffect(
    () => {
      const agentId = activeAgentId();
      if (!agentId) return null;
      const ids = [activeId(agentId), ...sideIds(agentId)].filter((id) => {
        if (id === MAIN_THREAD_ID || id === DRAFT_THREAD_ID) return false;
        const entry = task(agentId, id);
        return !tasks.conversation(id) || (entry && !isAgentTaskListed(entry));
      });
      return ids.length === 0 ? null : [agentId, ...ids].join("\n");
    },
    (key) => {
      const [agentId = "", ...ids] = key?.split("\n") ?? [];
      for (const id of ids) if (!reading.has(id)) tasks.openTask(agentId, id);
      reading = new Set(ids);
    },
  );

  createEffect(
    () => {
      const agentId = activeAgentId();
      if (!agentId) return null;
      const snapshot = tasks.snapshot(agentId);
      if (!snapshot) return null;
      const server = serverId();
      const stored = readThreadsSeenThrough(server, agentId);
      let newest = stored ?? BEFORE_ANY_THREAD;
      const added: string[] = [];
      for (const entry of snapshot.tasks) {
        if (entry.createdAt > newest) newest = entry.createdAt;
        const unseen = entry.createdAt >= sessionStart || (stored !== undefined && entry.createdAt > stored);
        if (unseen && !entry.routineId && entry.state !== "closed" && !seen.has(entry.id)) added.push(entry.id);
      }
      return added.length === 0 && newest === stored ? null : { server, agentId, newest, added };
    },
    (update) => {
      if (!update) return;
      const { server, agentId, newest, added } = update;
      writeThreadsSeenThrough(server, agentId, newest);
      if (added.length === 0) return;
      for (const id of added) seen.add(id);
      untrack(() => {
        const ids = keptIds(agentId);
        const open = [...ids, ...added.filter((id) => !ids.includes(id))];
        writeTabs(agentId, { open, active: storedTabs(agentId).active });
      });
    },
  );

  createEffect(
    () =>
      Object.entries(tabsByServer()[serverId()] ?? {})
        .filter(
          ([agentId, stored]) =>
            stored.active !== null && resting(agentId, stored.active) && !reopening().has(stored.active),
        )
        .map(([agentId]) => agentId)
        .join("\n"),
    (key) => {
      if (!key) return;
      untrack(() => {
        for (const agentId of key.split("\n")) storeTabs(agentId, { open: keptIds(agentId), active: null });
      });
    },
  );

  createEffect(
    () =>
      [...reopening()]
        .filter(([id, agentId]) => task(agentId, id)?.state !== "closed")
        .map(([id, agentId]) => `${agentId}\t${id}`)
        .join("\n"),
    (key) => {
      if (!key) return;
      for (const entry of key.split("\n")) {
        const [agentId = "", id = ""] = entry.split("\t");
        setReopeningThread(agentId, id, false);
      }
    },
  );

  return {
    openIds,
    sideIds,
    hasDraft,
    draftModel,
    setDraftModel,
    activeId,
    mainThreadSelected,
    hidden,
    open,
    openArchived,
    openLinked,
    startNew,
    close,
    closeOthers,
    closeToTheLeft,
    closeToTheRight,
    move,
    toSide,
    toChat,
    closeSide,
    moveSide,
    reopenClosed,
    archive,
    archiveFinished,
    restore,
    openRoutine,
    rename,
    remove,
    send,
    sendDraft,
    runQueuedMessage,
    branch,
    openAt,
    messageFocus,
    hold,
    forgetAgent,
  };
}

interface HeldThread {
  agentId: string;
  taskId: string;
}

export interface ThreadMessageFocus {
  taskId: string;
  messageId: string;
  nonce: number;
}

export type AgentThreadTabsState = ReturnType<typeof createAgentThreadTabs>;
