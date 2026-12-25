import { providerDisplayName } from "@openbot/contracts/agent-providers";
import { expandAttachmentReferences } from "@openbot/contracts/attachment-references";
import { expandChatTagReferences } from "@openbot/contracts/chat-tag-references";
import type { QueueDelivery, QueueHold, QueueSteerFallback } from "@openbot/contracts/ipc";
import { type QueueWait, queuedMessageRunsInNewThread } from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import { Button, ConfirmDialog, LabelTooltip, LabelTooltipTrigger, Plus } from "@openbot/ui";
import { MOTION } from "@openbot/ui/motion-tokens";
import { prefersReducedMotion } from "@openbot/ui/utils";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { createVerticalDragPreview } from "../../components/createVerticalDragPreview";
import type { ComposerAgent, ComposerSkill } from "../../data";
import { useText } from "../../text";
import { fileBadge } from "./AttachmentCards";
import { EditIcon, QueueIcon, SteerIcon, TrashIcon } from "./ConversationIcons";
import { createSmoothHeightResize } from "./createSmoothHeightResize";

interface QueuePanelProps {
  deliveries: QueueDelivery[];
  hold?: QueueHold | null | undefined;
  agents?: ComposerAgent[];
  skills?: ComposerSkill[] | undefined;
  editingDeliveryId?: string | null | undefined;
  canSteer: boolean;
  onSteer?: ((deliveryId: string) => void) | undefined;
  sendsNow?: boolean | undefined;
  wait?: QueueWait | null | undefined;
  routineThread?: boolean | undefined;
  routineRuns?: boolean | undefined;
  agentRequestRuns?: boolean | undefined;
  onRunAsTask?: ((deliveryId: string) => void) | undefined;
  /** Fork (docs/fork/FEATURES.md #132): resolves false when the host kept the message, so its row comes back. */
  onCancel: (deliveryId: string) => unknown;
  onEdit?: ((delivery: QueueDelivery) => void) | undefined;
  /** Fork (docs/fork/FEATURES.md #132): resolves false when the host kept the old order. */
  onReorder: (deliveryIds: string[]) => unknown;
  /** Fork (docs/fork/FEATURES.md #132): rows of sends the host has not listed yet; they wait without actions. */
  sendingIds?: ReadonlySet<string> | undefined;
  /** Fork (docs/fork/FEATURES.md #132): a listed delivery id and the sending row it replaces in place. */
  handoffs?: ReadonlyMap<string, string> | undefined;
  variant?: "docked" | "floating";
}

interface DragSlot {
  id: string;
  centerY: number;
}

export function QueuePanel(props: QueuePanelProps) {
  const { t } = useText();
  const [deleteHeldId, setDeleteHeldId] = createSignal<string | null>(null);
  const [draggedId, setDraggedId] = createSignal<string | null>(null);
  const [dragOverId, setDragOverId] = createSignal<string | null>(null);
  const [announcement, setAnnouncement] = createSignal("");
  const [enteringIds, setEnteringIds] = createSignal<ReadonlySet<string>>(new Set());
  const [removingIds, setRemovingIds] = createSignal<ReadonlySet<string>>(new Set());
  const [editingExitId, setEditingExitId] = createSignal<string | null>(null);
  const [hiddenEditingId, setHiddenEditingId] = createSignal<string | null>(null);
  let queueResizeContainer: HTMLDivElement | undefined;
  let queueList: HTMLDivElement | undefined;
  let dragSlots: DragSlot[] = [];
  let dragStartScrollTop = 0;
  let lastDragClientY = 0;
  let autoScrollVelocity = 0;
  let autoScrollFrame: number | null = null;
  const dragPreview = createVerticalDragPreview();
  let editingExitTimer: ReturnType<typeof setTimeout> | undefined;
  const externalRemovalTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const animationTimers = new Set<ReturnType<typeof setTimeout>>();

  // Fork (docs/fork/FEATURES.md #132): a row the host is starting or steering has no position; it keeps
  // the place it had while queued instead of dropping to the end. A new order the user just made shows
  // at once and stays until the host's own order matches it (or the host refuses it).
  const lastPositions = new Map<string, number>();
  const [localOrder, setLocalOrder] = createSignal<readonly string[] | null>(null);
  const sourceDeliveries = createMemo(() => {
    const deliveries = props.deliveries.filter(
      (delivery) => delivery.status === "queued" || delivery.status === "starting",
    );
    for (const delivery of deliveries)
      if (delivery.position !== null) lastPositions.set(delivery.id, delivery.position);
    const order = localOrder();
    const rank = (delivery: QueueDelivery) => {
      const local = order?.indexOf(delivery.id) ?? -1;
      if (local >= 0) return local + 1;
      if (delivery.position !== null) return delivery.position;
      // The rows after it moved up one place; it stays just before the row that took its number.
      const last = lastPositions.get(delivery.id);
      return last === undefined ? Number.MAX_SAFE_INTEGER : last - 0.5;
    };
    return deliveries.sort((left, right) => rank(left) - rank(right) || left.createdAt.localeCompare(right.createdAt));
  });
  createEffect(
    () => props.deliveries,
    (deliveries) => {
      const order = untrack(localOrder);
      if (!order) return;
      const hostOrder = deliveries
        .filter((delivery) => delivery.status === "queued" && delivery.position !== null)
        .sort((left, right) => (left.position ?? 0) - (right.position ?? 0))
        .map((delivery) => delivery.id);
      const listed = new Set(hostOrder);
      const kept = order.filter((id) => listed.has(id));
      if (kept.length !== order.length || hostOrder.join("\n") === kept.join("\n")) setLocalOrder(null);
    },
  );
  function reorder(ids: string[]) {
    setLocalOrder(ids);
    void Promise.resolve(props.onReorder(ids)).then((applied) => {
      if (applied === false && untrack(localOrder) === ids) setLocalOrder(null);
    });
  }
  const initialSourceDeliveries = untrack(sourceDeliveries);
  const [renderedDeliveries, setRenderedDeliveries] = createSignal<QueueDelivery[]>(initialSourceDeliveries);
  const visibleDeliveries = createMemo(() =>
    renderedDeliveries().filter((delivery) => delivery.id !== hiddenEditingId()),
  );
  let knownSourceIds = new Set(initialSourceDeliveries.map((delivery) => delivery.id));
  // Preserve the DOM node across optimistic sending -> host delivery hand-off so rows update in-place
  // without unmounting/remounting focus, hover, or attachment preview images.
  const stableRowKeys = new Map<string, string>();
  const stableRowKey = (deliveryId: string): string => stableRowKeys.get(deliveryId) ?? deliveryId;
  const agentNames = createMemo(() => new Map((props.agents ?? []).map((agent) => [agent.id, agent.name])));
  const skillNames = createMemo(() => new Map((props.skills ?? []).map((skill) => [skill.skillId, skill.name])));

  const editedElsewhere = (delivery: QueueDelivery) =>
    Boolean(delivery.editing) && delivery.id !== props.editingDeliveryId;
  const headEdited = createMemo(
    () =>
      Boolean(props.sendsNow) && Boolean(props.deliveries.find((delivery) => delivery.status === "queued")?.editing),
  );
  const queueIds = createMemo(() =>
    visibleDeliveries()
      .filter(
        (delivery) =>
          delivery.status === "queued" &&
          delivery.id !== props.editingDeliveryId &&
          !editedElsewhere(delivery) &&
          !props.sendingIds?.has(delivery.id),
      )
      .map((delivery) => delivery.id),
  );
  let movedByKey: { id: string; order: string } | undefined;
  createEffect(queueIds, (ids) => {
    const moved = movedByKey;
    if (!moved || ids.join("\n") !== moved.order) return;
    movedByKey = undefined;
    const active = document.activeElement;
    if (active && active !== document.body && !queueList?.contains(active)) return;
    queueList?.querySelector<HTMLElement>(`[data-queue-delivery-id="${CSS.escape(moved.id)}"]`)?.focus();
  });

  createEffect(
    () => props.editingDeliveryId ?? null,
    (editingId) => {
      if (editingExitTimer) clearTimeout(editingExitTimer);
      editingExitTimer = undefined;
      if (!editingId) {
        const restoredId = untrack(hiddenEditingId);
        setEditingExitId(null);
        setHiddenEditingId(null);
        if (restoredId) {
          setEnteringIds((current) => new Set([...current, restoredId]));
          scheduleAnimationCleanup(
            () =>
              setEnteringIds((current) => {
                const remaining = new Set(current);
                remaining.delete(restoredId);
                return remaining;
              }),
            MOTION.inMs,
          );
        }
        return;
      }

      setHiddenEditingId(null);
      setEditingExitId(editingId);
      if (prefersReducedMotion()) {
        setHiddenEditingId(editingId);
        setEditingExitId(null);
        return;
      }
      editingExitTimer = setTimeout(() => {
        editingExitTimer = undefined;
        if (props.editingDeliveryId !== editingId) return;
        setHiddenEditingId(editingId);
        setEditingExitId(null);
      }, MOTION.outSlowMs);
    },
  );

  createEffect(
    () => sourceDeliveries(),
    (deliveries) => {
      const current = untrack(renderedDeliveries);
      const nextIds = new Set(deliveries.map((delivery) => delivery.id));
      const restoredIds = new Set([...nextIds].filter((id) => externalRemovalTimers.has(id)));
      // Fork (docs/fork/FEATURES.md #132): a listed delivery takes its sending row's place without an
      // exit and entry animation, so the row does not blink when the host lists it.
      const handoffs = untrack(() => props.handoffs);
      const handedOver = new Set<string>();
      for (const delivery of deliveries) {
        const sendingId = handoffs?.get(delivery.id);
        if (sendingId && current.some((item) => item.id === sendingId)) {
          handedOver.add(sendingId);
          handedOver.add(delivery.id);
          stableRowKeys.set(delivery.id, stableRowKeys.get(sendingId) ?? sendingId);
        }
      }
      const addedIds = deliveries
        .filter(
          (delivery) =>
            !knownSourceIds.has(delivery.id) && !restoredIds.has(delivery.id) && !handedOver.has(delivery.id),
        )
        .map((delivery) => delivery.id);
      knownSourceIds = nextIds;

      for (const id of nextIds) {
        const timer = externalRemovalTimers.get(id);
        if (!timer) continue;
        clearTimeout(timer);
        externalRemovalTimers.delete(id);
        setRemovingIds((ids) => {
          const next = new Set(ids);
          next.delete(id);
          return next;
        });
      }

      const retainedExits: Array<{ delivery: QueueDelivery; index: number }> = [];
      for (const [index, delivery] of current.entries()) {
        if (nextIds.has(delivery.id) || handedOver.has(delivery.id)) continue;
        if (untrack(removingIds).has(delivery.id) && !externalRemovalTimers.has(delivery.id)) {
          setRemovingIds((ids) => {
            const next = new Set(ids);
            next.delete(delivery.id);
            return next;
          });
          continue;
        }
        if (prefersReducedMotion()) continue;
        retainedExits.push({ delivery, index });
        if (externalRemovalTimers.has(delivery.id)) continue;
        setRemovingIds((ids) => new Set([...ids, delivery.id]));
        const timer = setTimeout(() => {
          externalRemovalTimers.delete(delivery.id);
          setRenderedDeliveries((items) => items.filter((item) => item.id !== delivery.id));
          setRemovingIds((ids) => {
            const next = new Set(ids);
            next.delete(delivery.id);
            return next;
          });
        }, MOTION.outSlowMs);
        externalRemovalTimers.set(delivery.id, timer);
      }

      const nextRendered = [...deliveries];
      for (const { delivery, index } of retainedExits) {
        nextRendered.splice(Math.min(index, nextRendered.length), 0, delivery);
      }
      const renderedIds = new Set(nextRendered.map((delivery) => delivery.id));
      for (const id of stableRowKeys.keys()) {
        if (!renderedIds.has(id)) stableRowKeys.delete(id);
      }
      setRenderedDeliveries(nextRendered);

      if (addedIds.length > 0) {
        setEnteringIds((current) => new Set([...current, ...addedIds]));
        scheduleAnimationCleanup(
          () =>
            setEnteringIds((current) => {
              const remaining = new Set(current);
              for (const id of addedIds) remaining.delete(id);
              return remaining;
            }),
          MOTION.inMs,
        );
      }
    },
  );

  onCleanup(() => {
    stopAutoScroll();
    dragPreview.stop();
    if (editingExitTimer) clearTimeout(editingExitTimer);
    for (const timer of externalRemovalTimers.values()) clearTimeout(timer);
    for (const timer of animationTimers) clearTimeout(timer);
  });

  createSmoothHeightResize({
    container: () => queueResizeContainer,
    content: () => queueList,
    skip: () => Boolean(queueList?.querySelector(".agent-queue-item-removing")),
  });

  function scheduleAnimationCleanup(callback: () => void, delay: number) {
    const timer = setTimeout(() => {
      animationTimers.delete(timer);
      callback();
    }, delay);
    animationTimers.add(timer);
  }

  function dragStep(deliveryId: string): number {
    const sourceId = draggedId();
    const targetId = dragOverId();
    if (!sourceId || !targetId || sourceId === targetId) return 0;

    const ids = queueIds();
    const sourceIndex = ids.indexOf(sourceId);
    const targetIndex = ids.indexOf(targetId);
    const deliveryIndex = ids.indexOf(deliveryId);
    if (sourceIndex < 0 || targetIndex < 0 || deliveryIndex < 0) return 0;

    if (deliveryId === sourceId) return 0;
    if (sourceIndex < targetIndex && deliveryIndex > sourceIndex && deliveryIndex <= targetIndex) return -1;
    if (sourceIndex > targetIndex && deliveryIndex >= targetIndex && deliveryIndex < sourceIndex) return 1;
    return 0;
  }

  function measureDragSlots() {
    if (!queueList) return;
    dragStartScrollTop = queueList.scrollTop;
    dragSlots = [];
    for (const row of queueList.querySelectorAll<HTMLFieldSetElement>('.agent-queue-item[draggable="true"]')) {
      const id = row.dataset.queueDeliveryId;
      if (!id) continue;
      const rect = row.getBoundingClientRect();
      dragSlots.push({ id, centerY: rect.top + rect.height / 2 });
    }
  }

  function updateDragTarget(clientY: number) {
    const [first] = dragSlots;
    if (!queueList || !first) return;
    const scrollDelta = queueList.scrollTop - dragStartScrollTop;
    let closest = first;
    let closestDistance = Math.abs(clientY - (closest.centerY - scrollDelta));
    for (const slot of dragSlots.slice(1)) {
      const distance = Math.abs(clientY - (slot.centerY - scrollDelta));
      if (distance >= closestDistance) continue;
      closest = slot;
      closestDistance = distance;
    }
    if (dragOverId() !== closest.id) setDragOverId(closest.id);
  }

  function scrollQueueOnce(): boolean {
    if (!queueList) return false;
    const previousScrollTop = queueList.scrollTop;
    queueList.scrollTop += autoScrollVelocity;
    if (queueList.scrollTop !== previousScrollTop) updateDragTarget(lastDragClientY);
    return queueList.scrollTop !== previousScrollTop;
  }

  function runAutoScroll() {
    autoScrollFrame = null;
    if (!queueList || !draggedId() || autoScrollVelocity === 0) return;
    if (!scrollQueueOnce()) {
      autoScrollVelocity = 0;
      return;
    }
    autoScrollFrame = window.requestAnimationFrame(runAutoScroll);
  }

  function updateAutoScroll(clientY: number) {
    if (!queueList) return;
    lastDragClientY = clientY;
    const bounds = queueList.getBoundingClientRect();
    const edgeSize = Math.min(36, bounds.height / 3);
    const topDistance = clientY - bounds.top;
    const bottomDistance = bounds.bottom - clientY;
    const maxSpeed = 8;

    if (topDistance < edgeSize) {
      autoScrollVelocity = -Math.min(maxSpeed, Math.max(2, Math.ceil((1 - topDistance / edgeSize) * maxSpeed)));
    } else if (bottomDistance < edgeSize) {
      autoScrollVelocity = Math.min(maxSpeed, Math.max(2, Math.ceil((1 - bottomDistance / edgeSize) * maxSpeed)));
    } else {
      autoScrollVelocity = 0;
    }

    if (autoScrollVelocity !== 0 && autoScrollFrame === null && scrollQueueOnce()) {
      autoScrollFrame = window.requestAnimationFrame(runAutoScroll);
    }
    if (autoScrollVelocity === 0 && autoScrollFrame !== null) {
      window.cancelAnimationFrame(autoScrollFrame);
      autoScrollFrame = null;
    }
  }

  function stopAutoScroll() {
    autoScrollVelocity = 0;
    if (autoScrollFrame === null) return;
    window.cancelAnimationFrame(autoScrollFrame);
    autoScrollFrame = null;
  }

  function setDragPreview(event: DragEvent & { currentTarget: HTMLFieldSetElement }) {
    if (!queueList) return;
    dragPreview.start({
      bounds: queueList,
      className: "agent-queue-drag-preview",
      event,
      source: event.currentTarget,
    });
  }

  function moveDelivery(deliveryId: string, direction: -1 | 1) {
    const ids = [...queueIds()];
    const index = ids.indexOf(deliveryId);
    const target = index + direction;
    const moved = ids[index];
    const displaced = ids[target];
    if (index < 0 || moved === undefined || displaced === undefined) return;
    ids[index] = displaced;
    ids[target] = moved;
    movedByKey = { id: moved, order: ids.join("\n") };
    reorder(ids);
    setAnnouncement(t("queue.moved", { position: target + 1, total: ids.length }));
  }

  function dropDelivery(targetId: string) {
    const sourceId = draggedId();
    if (!sourceId || sourceId === targetId) return;
    const ids = [...queueIds()];
    const sourceIndex = ids.indexOf(sourceId);
    const targetIndex = ids.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    ids.splice(sourceIndex, 1);
    ids.splice(targetIndex, 0, sourceId);
    reorder(ids);
    setAnnouncement(t("queue.moved", { position: targetIndex + 1, total: ids.length }));
  }

  function requestCancel(deliveryId: string) {
    if (removingIds().has(deliveryId)) return;
    setRemovingIds((current) => new Set([...current, deliveryId]));
    scheduleAnimationCleanup(
      () => {
        // Fork (docs/fork/FEATURES.md #132): a delete the host refused brings the row back.
        void Promise.resolve(props.onCancel(deliveryId)).then((removed) => {
          if (removed !== false || externalRemovalTimers.has(deliveryId)) return;
          setRemovingIds((current) => {
            const next = new Set(current);
            next.delete(deliveryId);
            return next;
          });
        });
      },
      prefersReducedMotion() ? 0 : MOTION.outSlowMs,
    );
  }

  function messagePreview(delivery: QueueDelivery): string {
    const agents = agentNames();
    const skills = skillNames();
    const text = expandAttachmentReferences(
      expandChatTagReferences(delivery.text.trim(), (reference) => {
        if (reference.kind === "quote") return `“${reference.name}”`;
        return reference.kind === "agent" ? agents.get(reference.id) : skills.get(reference.id);
      }),
    );
    return text || delivery.attachments.map((attachment) => attachment.name).join(", ") || t("queue.attachment");
  }

  function holdText(hold: QueueHold): string {
    if (hold.reason === "provider-restart")
      return t("queue.hold.providerRestart", { provider: providerDisplayName(hold.provider) });
    if (hold.reason === "sign-in") return t("queue.hold.signIn", { provider: providerDisplayName(hold.provider) });
    const name = (props.agents ?? []).find((agent) => agent.id === hold.agentId)?.name;
    return name
      ? t("queue.hold.named", { name, channel: hold.channelName })
      : t("queue.hold.unnamed", { channel: hold.channelName });
  }

  return (
    <>
      <section
        class={[
          "agent-queue-panel",
          {
            "agent-queue-panel-dragging": Boolean(draggedId()),
          },
        ]}
        data-variant={props.variant ?? "docked"}
        aria-label={t("queue.label")}
        onDragOver={(event) => {
          if (!draggedId()) return;
          event.preventDefault();
          if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
          dragPreview.move(event.clientY);
          updateDragTarget(event.clientY);
          updateAutoScroll(event.clientY);
        }}
        onDrop={(event) => {
          event.preventDefault();
          const targetId = dragOverId();
          if (targetId) dropDelivery(targetId);
          setDraggedId(null);
          setDragOverId(null);
          stopAutoScroll();
          dragPreview.stop();
        }}
      >
        <Show when={props.hold}>
          {(hold) => (
            <p class="agent-queue-hold" role="status">
              {holdText(hold())}
            </p>
          )}
        </Show>
        {/* Fork (perf F9): the list's height changes once per row (no height animation); rows fade and slide. */}
        <div class="agent-queue-panel-resize" ref={(el) => (queueResizeContainer = el)}>
          <div class="agent-queue-panel-list" ref={(element) => (queueList = element)}>
            <For each={visibleDeliveries()} keyed={(delivery) => stableRowKey(delivery.id)}>
              {(delivery) => {
                const firstAttachment = () => delivery().attachments[0];
                const removing = () => removingIds().has(delivery().id) || editingExitId() === delivery().id;
                const editing = () => editedElsewhere(delivery());
                const sending = () => props.sendingIds?.has(delivery().id) === true;
                const actionable = () => delivery().status === "queued" && !editing() && !sending();
                // Fork (docs/fork/FEATURES.md #141): the host already steers (or starts) this row and waits for
                // the agent's next step; it shows that state instead of a Steer button it no longer needs.
                const pending = () => delivery().status === "starting" && !sending();
                return (
                  <fieldset
                    class={[
                      "agent-queue-item",
                      {
                        "agent-queue-item-dragging": draggedId() === delivery().id,
                        "agent-queue-item-drag-over": dragOverId() === delivery().id,
                        "agent-queue-item-entering": enteringIds().has(delivery().id),
                        "agent-queue-item-removing": removing(),
                        "agent-queue-item-steering": pending(),
                        "agent-queue-item-editing": editing(),
                        "agent-queue-item-has-attachment": Boolean(firstAttachment()),
                      },
                    ]}
                    style={{ "--queue-drag-step": dragStep(delivery().id) }}
                    data-queue-delivery-id={delivery().id}
                    draggable={actionable() && !removing() ? "true" : "false"}
                    disabled={removing()}
                    aria-hidden={removing() ? "true" : undefined}
                    inert={removing() ? true : undefined}
                    onDragStart={(event) => {
                      if (!actionable()) return;
                      if (event.target instanceof Element && event.target.closest(".agent-queue-actions")) {
                        event.preventDefault();
                        return;
                      }
                      event.dataTransfer?.setData("text/plain", delivery().id);
                      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
                      measureDragSlots();
                      setDragPreview(event);
                      setDraggedId(delivery().id);
                      setDragOverId(delivery().id);
                    }}
                    onDragEnd={() => {
                      setDraggedId(null);
                      setDragOverId(null);
                      stopAutoScroll();
                      dragPreview.stop();
                    }}
                    onKeyDown={(event) => {
                      if (!actionable() || !event.altKey) return;
                      if (event.key === "ArrowUp") {
                        event.preventDefault();
                        moveDelivery(delivery().id, -1);
                      } else if (event.key === "ArrowDown") {
                        event.preventDefault();
                        moveDelivery(delivery().id, 1);
                      }
                    }}
                    tabindex={delivery().status === "queued" && !removing() && !sending() ? 0 : -1}
                    aria-label={t(editing() ? "queue.item.labelEditing" : "queue.item.label", {
                      position: delivery().position ?? "",
                      preview: messagePreview(delivery()),
                    })}
                  >
                    <span class="agent-queue-icon" aria-hidden="true">
                      <Show when={pending()} fallback={<QueueIcon />}>
                        <SteerIcon />
                      </Show>
                    </span>
                    <Show when={firstAttachment()}>
                      {(attachment) => (
                        <span class="agent-queue-attachment" aria-hidden="true">
                          <Show
                            when={attachment().previewKind === "image" && attachment().previewUrl}
                            fallback={<span>{fileBadge(attachment())}</span>}
                          >
                            <img src={attachment().previewUrl ?? ""} alt="" />
                          </Show>
                        </span>
                      )}
                    </Show>
                    <span class="agent-queue-message" title={messagePreview(delivery())}>
                      {messagePreview(delivery())}
                    </span>
                    <div class="agent-queue-actions">
                      <Show when={editing()}>
                        <span class="agent-queue-editing-badge">{t("queue.item.editing")}</span>
                      </Show>
                      <Show
                        when={
                          !editing() &&
                          delivery().status === "queued" &&
                          (delivery().steerFallback ??
                            (props.wait?.marksUserMessages && delivery().sender.kind === "user"
                              ? ("steer-failed" as const)
                              : undefined))
                        }
                      >
                        {(fallback) => {
                          // Fork (docs/fork/FEATURES.md #185): the row says why it did not steer and that it
                          // sends after this turn, not only "Not steered"; the tooltip has the full reason.
                          // Upstream #21999: a turn that runs another agent's request holds a user's message too.
                          const busy = () =>
                            fallback() !== "steer-failed"
                              ? undefined
                              : props.wait?.cause === "routine" || props.routineRuns
                                ? "routineRun"
                                : props.wait?.cause === "agent" || props.agentRequestRuns
                                  ? "agentRequest"
                                  : undefined;
                          const reason = () =>
                            t(
                              busy() === undefined
                                ? STEER_FALLBACK_REASON[fallback()]
                                : busy() === "routineRun"
                                  ? "queue.item.steerFallback.routineRun"
                                  : "queue.item.steerFallback.agentRequest",
                            );
                          return (
                            <span class="agent-queue-editing-badge agent-queue-after-turn" title={reason()}>
                              {t(
                                busy() === undefined
                                  ? STEER_FALLBACK_LABEL[fallback()]
                                  : busy() === "routineRun"
                                    ? "queue.item.afterTurn.routineRun"
                                    : "queue.item.afterTurn.agentRequest",
                              )}
                              <span class="sr-only"> {reason()}</span>
                            </span>
                          );
                        }}
                      </Show>
                      <Show when={pending()}>
                        <span
                          class="agent-queue-pending"
                          role="status"
                          title={delivery().turnId === null ? undefined : t("queue.item.steeringInDetail")}
                        >
                          <span class="agent-queue-pending-dot" aria-hidden="true" />
                          {/* Fork (docs/fork/FEATURES.md #132): the drain starts a row with no turn yet. */}
                          <span class="agent-queue-pending-text">
                            {t(delivery().turnId === null ? "queue.item.starting" : "queue.item.steeringIn")}
                          </span>
                        </span>
                      </Show>
                      <Show when={!pending()}>
                        <Show when={!(props.routineThread && delivery().sender.kind === "routine") && props.onSteer}>
                          {(steer) => {
                            const steerWaitsForRoutine = () =>
                              !props.sendsNow &&
                              Boolean(props.wait?.cause === "routine" || props.routineRuns) &&
                              !props.canSteer;
                            const steerTooltip = () =>
                              t(
                                props.sendsNow
                                  ? "queue.item.sendNowTooltip"
                                  : steerWaitsForRoutine()
                                    ? "queue.item.steerFallback.routineRun"
                                    : "queue.item.steerTooltip",
                              );
                            const steerLabel = () =>
                              t(props.sendsNow ? "queue.item.sendNowLabel" : "queue.item.steerLabel", {
                                position: delivery().position ?? "",
                              });
                            const steerContent = () => (
                              <>
                                <SteerIcon />
                                <span>{props.sendsNow ? t("queue.item.sendNow") : t("queue.item.steer")}</span>
                              </>
                            );
                            return (
                              <LabelTooltip content={steerTooltip()}>
                                <Show
                                  when={steerWaitsForRoutine()}
                                  fallback={
                                    <LabelTooltipTrigger
                                      as={Button}
                                      variant="ghost"
                                      type="button"
                                      class="agent-queue-steer"
                                      disabled={!props.canSteer || !actionable() || headEdited()}
                                      aria-label={steerLabel()}
                                      onClick={() => steer()(delivery().id)}
                                    >
                                      {steerContent()}
                                    </LabelTooltipTrigger>
                                  }
                                >
                                  <LabelTooltipTrigger
                                    as="span"
                                    role="group"
                                    tabindex={0}
                                    class="agent-queue-steer-reason"
                                    aria-label={steerTooltip()}
                                  >
                                    <Button
                                      variant="ghost"
                                      type="button"
                                      class="agent-queue-steer"
                                      disabled
                                      aria-label={steerLabel()}
                                    >
                                      {steerContent()}
                                    </Button>
                                  </LabelTooltipTrigger>
                                </Show>
                              </LabelTooltip>
                            );
                          }}
                        </Show>
                        <Show when={queuedMessageRunsInNewThread(delivery()) && props.onRunAsTask}>
                          {(runAsTask) => (
                            <LabelTooltip content={t("queue.item.runAsTask")}>
                              <LabelTooltipTrigger
                                as={Button}
                                variant="ghost"
                                type="button"
                                class="agent-queue-icon-button agent-queue-run-as-task"
                                disabled={!actionable()}
                                aria-label={t("queue.item.runAsTaskLabel", { position: delivery().position ?? "" })}
                                onClick={() => runAsTask()(delivery().id)}
                              >
                                <Plus aria-hidden="true" />
                              </LabelTooltipTrigger>
                            </LabelTooltip>
                          )}
                        </Show>
                        <LabelTooltip content={t("queue.item.deleteTooltip")}>
                          <LabelTooltipTrigger
                            as={Button}
                            variant="destructive-ghost"
                            type="button"
                            class="agent-queue-icon-button agent-queue-delete"
                            disabled={delivery().status !== "queued" || sending()}
                            data-cuelume-tap="close"
                            aria-label={t("queue.item.deleteLabel", { position: delivery().position ?? "" })}
                            onClick={(event) => {
                              // Fork (docs/fork/FEATURES.md #132): the row a click deletes stops taking
                              // clicks at once, so the second click of a fast double-click falls on the
                              // row below; it must not delete that one too.
                              if (event.detail > 1) return;
                              if (editing()) setDeleteHeldId(delivery().id);
                              else requestCancel(delivery().id);
                            }}
                          >
                            <TrashIcon />
                          </LabelTooltipTrigger>
                        </LabelTooltip>
                        <Show when={props.onEdit}>
                          {" "}
                          <LabelTooltip content={t("queue.item.editTooltip")}>
                            <LabelTooltipTrigger
                              as={Button}
                              variant="ghost"
                              type="button"
                              class="agent-queue-icon-button agent-queue-edit"
                              disabled={!actionable()}
                              aria-label={t("queue.item.editLabel", { position: delivery().position ?? "" })}
                              onClick={() => props.onEdit?.(delivery())}
                            >
                              <EditIcon />
                            </LabelTooltipTrigger>
                          </LabelTooltip>
                        </Show>
                      </Show>
                    </div>
                  </fieldset>
                );
              }}
            </For>
          </div>
        </div>
        <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announcement()}
        </div>
      </section>
      <ConfirmDialog
        open={deleteHeldId() !== null}
        onCancel={() => setDeleteHeldId(null)}
        onConfirm={() => {
          const id = deleteHeldId();
          setDeleteHeldId(null);
          if (id) requestCancel(id);
        }}
        title={t("queue.deleteHeld.title")}
        description={t("queue.deleteHeld.body")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("queue.deleteHeld.keep")}
        initialFocus="cancel"
      />
    </>
  );
}

const STEER_FALLBACK_REASON = {
  "provider-unsupported": "queue.item.steerFallback.providerUnsupported",
  "steer-failed": "queue.item.steerFallback.steerFailed",
} as const satisfies Record<QueueSteerFallback, AppTextKey>;

const STEER_FALLBACK_LABEL = {
  "provider-unsupported": "queue.item.afterTurn.providerUnsupported",
  "steer-failed": "queue.item.afterTurn.steerFailed",
} as const satisfies Record<QueueSteerFallback, AppTextKey>;
