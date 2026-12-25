import { agentSteersTurns } from "@openbot/contracts/agent-providers";
import type {
  AgentSummary,
  ConversationMessageSender,
  QueueDelivery,
  QueueSnapshot,
  ReorderQueueInput,
  SteerQueuedMessageInput,
  TeamRole,
  UpdateQueuedMessageInput,
} from "@openbot/contracts/ipc";
import type { ClientComputerInfo } from "@openbot/contracts/team-protocol/client-computer-v1";
import { QueueEditRejectedError, type QueueEditRequest } from "@openbot/contracts/team-protocol/queue-edit-v1";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect, Schema } from "effect";
import type { AgentProvider } from "../agent-client";
import type { AgentStore } from "../agent-store";
import type { ChannelAssignment } from "../channel-store";
import { promptMessage } from "../conversation-snapshots";
import { causeHelpers } from "../effect-boundary";
import { type DeliveryContext, type MailboxStore, QUEUE_EDIT_HOLD_MS } from "../mailbox-store";
import { decodeRecordResponse } from "../protocol";
import { isSlashCommand } from "../slash-command";
import { STEER_WAITS_FOR_FIRST_UPDATE, steerAwaitsAnswer } from "../steer-awaits-answer";
import type { ConversationRuntime } from "./conversation-runtime";
import type { CustomEndpoints } from "./custom-endpoints";
import {
  agentNamesById,
  type ChatGuidance,
  deliveryPromptInput,
  readPastedTexts,
  type TagReferenceSource,
} from "./delivery-content";
import { steerNote } from "./developer-instructions";
import { type DrainScheduler, REMOVED_ENDPOINT_MESSAGE } from "./drain-scheduler";
import type { LiveVoiceRelayed } from "./live-voice";
import type { MailboxSync } from "./mailbox-sync";
import type { ProviderRuntime } from "./provider-runtime";
import { quietTeammateTurnDelivery } from "./routine-quiet-runs";
import type { RoutineScheduler } from "./routine-scheduler";
import { providerForAgent } from "./thread-items";

export interface QueueControlsHooks {
  channelAssignment(deliveryId: string): ChannelAssignment | null;
  taskThreadId(deliveryId: string): string | null;
  threadAgent(agent: AgentSummary, threadId: string | null): AgentSummary;
  tagReferences(agentId: string, threadId: string | null): TagReferenceSource;
  userMessageSteered?(agentId: string, turnId: string): void;
  liveVoiceRelayed(deliveryId: string): LiveVoiceRelayed | null;
  fromChrome(deliveryId: string): boolean;
  appChrome(agentId: string, threadId: string | null, deliveries: readonly DeliveryContext[]): boolean;
  sendsVoiceAudio(provider: string): boolean;
  sharedComputers(memberId: string | undefined): readonly ClientComputerInfo[];
  senderRole(memberId: string | undefined): TeamRole | null;
  closedQuestions(deliveryId: string): readonly string[];
  /** Fork (docs/fork/FEATURES.md #TBD): runs a steer that waits for a silent turn's first update. */
  runInBackground?(effect: Effect.Effect<void>): void;
  personAnswers(delivery: QueueDelivery): readonly string[];
  dropClosedTeammateQuestion(deliveryId: string): boolean;
  chatGuidance: ChatGuidance;
  routineRunsTurn(agent: AgentSummary, threadId: string | null, turnId: string): boolean;
  runningSession(agent: AgentSummary, threadId: string | null, turnId: string): string | undefined;
  asksUserInTurn(agentId: string, threadId: string, turnId: string, messageId: string): boolean;
}

const logger = createOpenBotLogger("queue-controls");

export interface QueueControlsOptions {
  store: AgentStore;
  mailbox: MailboxStore;
  mailboxSync: MailboxSync;
  conversation: ConversationRuntime;
  providers: ProviderRuntime;
  endpoints: CustomEndpoints;
  drain: DrainScheduler;
  routines: RoutineScheduler;
  hooks: QueueControlsHooks;
}

export class QueueControls {
  readonly #store: AgentStore;
  readonly #mailbox: MailboxStore;
  readonly #mailboxSync: MailboxSync;
  readonly #conversation: ConversationRuntime;
  readonly #providers: ProviderRuntime;
  readonly #endpoints: CustomEndpoints;
  readonly #drain: DrainScheduler;
  readonly #routines: RoutineScheduler;
  readonly #hooks: QueueControlsHooks;
  readonly #holdWakes = new Set<ReturnType<typeof setTimeout>>();

  constructor(options: QueueControlsOptions) {
    this.#store = options.store;
    this.#mailbox = options.mailbox;
    this.#mailboxSync = options.mailboxSync;
    this.#conversation = options.conversation;
    this.#providers = options.providers;
    this.#endpoints = options.endpoints;
    this.#drain = options.drain;
    this.#routines = options.routines;
    this.#hooks = options.hooks;
  }

  readonly cancel = Effect.fn("QueueControls.cancel")(function* (
    this: QueueControls,
    agentId: string,
    deliveryId: string,
  ): Effect.fn.Return<void, QueueOperationFailed> {
    if (this.#hooks.channelAssignment(deliveryId))
      return yield* new QueueOperationFailed({ cause: new Error(sourceText("error.backend.useChannelTaskControls")) });
    const sender = this.#mailbox.getDelivery(deliveryId)?.delivery.sender;
    yield* this.#mailbox.cancel(agentId, deliveryId).pipe(toQueueOperationFailed);
    this.#mailboxSync.emitQueue(agentId);
    this.#drain.scheduleDrain(agentId);
    if (sender?.kind === "agent") this.#drain.scheduleDrain(sender.agentId);
  }, Effect.uninterruptible);

  wakeAfterEditHold(agentId: string): void {
    const timer = setTimeout(() => {
      this.#holdWakes.delete(timer);
      this.#drain.scheduleDrain(agentId);
    }, QUEUE_EDIT_HOLD_MS + 1_000);
    timer.unref();
    this.#holdWakes.add(timer);
  }

  dispose(): void {
    for (const timer of this.#holdWakes) clearTimeout(timer);
    this.#holdWakes.clear();
  }

  readonly edit = Effect.fn("QueueControls.edit")(function* (
    this: QueueControls,
    agentId: string,
    input: QueueEditRequest,
    sender?: ConversationMessageSender,
  ): Effect.fn.Return<QueueSnapshot, QueueOperationFailed> {
    const finished = yield* queueStep(() =>
      this.#mailbox.finishedQueueEditAction(agentId, input.deliveryId, input.editId),
    );
    if (finished) {
      if (input.action === "begin" || input.action === "retain-attachments")
        return yield* new QueueOperationFailed({
          cause: new QueueEditRejectedError(sourceText("error.backend.editFinished")),
        });
      if (input.action === "save")
        yield* Effect.forEach(
          input.attachmentDraftIds,
          (id) => this.#mailbox.discardDraft(id).pipe(toQueueOperationFailed),
          {
            concurrency: "unbounded",
            discard: true,
          },
        );
      if (input.action !== finished)
        return yield* new QueueOperationFailed({
          cause: new QueueEditRejectedError(
            finished === "cancel" ? sourceText("error.backend.editCancelled") : sourceText("error.backend.editSaved"),
          ),
        });
      if (
        input.action === "save" &&
        !this.#mailbox.matchesFinishedQueueSave(
          agentId,
          input.deliveryId,
          input.editId,
          input.text,
          input.keepAttachmentIds,
          input.attachmentDraftIds,
        )
      )
        return yield* new QueueOperationFailed({
          cause: new QueueEditRejectedError(sourceText("error.backend.editSavedDifferent")),
        });
      this.#drain.scheduleDrain(agentId);
      this.#mailboxSync.emitQueue(agentId);
      return this.#mailboxSync.queueSnapshot(agentId);
    }
    if (this.#hooks.channelAssignment(input.deliveryId))
      return yield* new QueueOperationFailed({ cause: new Error(sourceText("error.backend.useChannelTaskControls")) });
    if (input.action === "begin") {
      yield* queueStep(() => this.#mailbox.beginQueueEdit(agentId, input.deliveryId, input.editId));
      this.wakeAfterEditHold(agentId);
    } else {
      if (input.action === "retain-attachments")
        yield* queueStep(() =>
          this.#mailbox.retainQueueEditAttachments(agentId, input.deliveryId, input.editId, input.attachmentDraftIds),
        );
      if (input.action === "save") {
        yield* this.#mailbox
          .updateQueuedMessage(
            agentId,
            input.deliveryId,
            input.text,
            input.keepAttachmentIds,
            input.attachmentDraftIds,
            input.editId,
            sender,
          )
          .pipe(toQueueOperationFailed);
        const snapshot = this.#conversation.snapshotToUpdate(agentId);
        if (snapshot) {
          this.#mailboxSync.syncMailboxMessages(snapshot);
          this.#conversation.emitConversation(snapshot, "queue.message-updated");
        }
      }
      if (input.action === "cancel")
        yield* queueStep(() => this.#mailbox.finishQueueEdit(agentId, input.deliveryId, input.editId));
      this.#drain.scheduleDrain(agentId);
    }
    this.#mailboxSync.emitQueue(agentId);
    return this.#mailboxSync.queueSnapshot(agentId);
  }, Effect.uninterruptible);

  readonly update = Effect.fn("QueueControls.update")(function* (
    this: QueueControls,
    input: UpdateQueuedMessageInput,
    sender?: ConversationMessageSender,
  ): Effect.fn.Return<void, QueueOperationFailed> {
    if (this.#hooks.channelAssignment(input.deliveryId))
      return yield* new QueueOperationFailed({ cause: new Error(sourceText("error.backend.useChannelTaskControls")) });
    yield* this.#mailbox
      .updateQueuedMessage(
        input.agentId,
        input.deliveryId,
        input.text,
        input.keepAttachmentIds,
        input.attachmentDraftIds,
        undefined,
        sender,
      )
      .pipe(toQueueOperationFailed);
    const snapshot = this.#conversation.snapshotToUpdate(input.agentId);
    if (snapshot) this.#mailboxSync.syncMailboxMessages(snapshot);
    this.#mailboxSync.emitQueue(input.agentId);
    if (snapshot) this.#conversation.emitConversation(snapshot, "queue.message-updated");
    this.#drain.scheduleDrain(input.agentId);
  }, Effect.uninterruptible);

  readonly reorder = Effect.fn("QueueControls.reorder")(function* (
    this: QueueControls,
    input: ReorderQueueInput,
  ): Effect.fn.Return<void, QueueOperationFailed> {
    if (input.deliveryIds.some((id) => this.#hooks.channelAssignment(id)))
      return yield* new QueueOperationFailed({
        cause: new Error(sourceText("error.backend.useChannelTaskControlsWork")),
      });
    const { taskId } = input;
    if (taskId !== undefined) {
      const thread = new Set(this.#mailbox.laneQueuedIds(input.agentId, taskId));
      const moved = new Set(input.deliveryIds);
      const left = [...thread].filter((id) => !moved.has(id));
      if (
        input.deliveryIds.some((id) => !thread.has(id)) ||
        left.some(
          (id) => !this.#mailbox.getDelivery(id)?.delivery.editing && !this.#mailbox.isTakeoverAnswerDelivery(id),
        )
      )
        return yield* new QueueOperationFailed({ cause: new Error(sourceText("error.backend.queueOrderStale")) });
      let next = 0;
      const order = this.#mailbox
        .queuedDeliveryIds(input.agentId)
        .map((id) => (moved.has(id) ? (input.deliveryIds[next++] ?? id) : id));
      yield* this.#mailbox.reorderQueue(input.agentId, order).pipe(toQueueOperationFailed);
      this.#mailboxSync.emitQueue(input.agentId);
      return;
    }
    const executionDeliveryIds = this.#mailbox.queuedExecutionDeliveryIds(input.agentId);
    yield* this.#mailbox
      .reorderQueue(input.agentId, [...executionDeliveryIds, ...input.deliveryIds])
      .pipe(toQueueOperationFailed);
    this.#mailboxSync.emitQueue(input.agentId);
  }, Effect.uninterruptible);

  readonly steer = Effect.fn("QueueControls.steer")(function* (
    this: QueueControls,
    input: SteerQueuedMessageInput,
    busyModeSteer = false,
  ) {
    const savedAgent = yield* this.#store.existing(input.agentId).pipe(toQueueOperationFailed);
    const { agent, client, session, snapshot, context, turnId, routineTurn, routineRun, publicThreadId, turnModel } =
      yield* queueStep(() => {
        const taskThreadId = this.#hooks.taskThreadId(input.deliveryId);
        if (this.#mailbox.taskIdForDelivery(input.deliveryId) !== null && taskThreadId === null)
          throw new Error(sourceText("error.backend.threadArchived"));
        const agent = this.#hooks.threadAgent(savedAgent, taskThreadId);
        const client = this.#providers.requireReadyClientForAgent(agent);
        const publicThreadId = taskThreadId ?? agent.threadId;
        const snapshot = this.#conversation.ensureSnapshot(agent.id, taskThreadId ?? agent.threadId);
        const turnId = snapshot.activeTurnId;
        const session = turnId ? this.#hooks.runningSession(agent, publicThreadId, turnId) : undefined;
        if (!session || !turnId || turnId !== input.expectedTurnId)
          throw new Error(sourceText("error.backend.steerTurnChanged"));
        if (this.#hooks.channelAssignment(input.deliveryId))
          throw new Error(sourceText("error.backend.useChannelTaskControls"));
        const context = this.#mailbox.getDelivery(input.deliveryId);
        if (
          !context ||
          context.delivery.recipientAgentId !== agent.id ||
          context.delivery.status !== "queued" ||
          this.#mailbox.isReminderDelivery(input.deliveryId)
        )
          throw new Error(sourceText("error.backend.steerQueuedOnly"));
        const routineRun =
          context.delivery.sender.kind === "routine" ? this.#routines.runForDelivery(input.deliveryId) : null;
        const routineTurn =
          this.#hooks.routineRunsTurn(agent, publicThreadId, turnId) ||
          Boolean(routineRun && this.#routines.cards.route(routineRun));
        const turnModel = this.#drain.modelForTurn(agent.id, turnId) ?? agent.model;
        if (!this.#endpoints.servesClient(turnModel, client.provider, this.#providers.configRevision(client)))
          throw new Error(REMOVED_ENDPOINT_MESSAGE);
        return {
          agent,
          client,
          session,
          snapshot,
          context,
          turnId,
          routineTurn,
          routineRun,
          publicThreadId,
          turnModel,
        };
      });
    const unsupported =
      routineTurn ||
      !agentSteersTurns({ provider: providerForAgent(agent), model: turnModel }, this.#endpoints.available());
    if (unsupported) {
      const fallback = routineTurn ? "steer-failed" : "provider-unsupported";
      yield* this.#mailbox.markSteerFallback(input.deliveryId, fallback).pipe(toQueueOperationFailed);
      this.#mailboxSync.emitQueue(agent.id);
      const cause = new SteerUnsupportedError(routineTurn ? sourceText("error.backend.steerRoutineRun") : undefined);
      return yield* new QueueOperationFailed({ cause });
    }
    const liveSnapshot = () => this.#conversation.ensureSnapshot(agent.id, publicThreadId);
    yield* this.#mailbox.markSteering(input.deliveryId, turnId).pipe(toQueueOperationFailed);
    this.#mailboxSync.emitQueue(agent.id);
    const provider = providerForAgent(agent);
    const note = steerNoteFor(provider, context.delivery.sender, context.delivery.text);
    const turnDeliveries = this.#mailbox
      .findDeliveriesByTurn(agent.id, turnId)
      .filter(({ delivery }) => delivery.id !== input.deliveryId);
    const steersQuietTurn =
      turnDeliveries.length > 0 &&
      turnDeliveries.every(({ delivery }) =>
        quietTeammateTurnDelivery(
          delivery,
          (request) => this.#mailbox.hasOwnReplyFrom(request.id),
          (follow) => this.#mailbox.followsUpOwnAnswer(follow),
        ),
      );
    const pastedTexts = yield* readPastedTexts([context]);
    const separatesCommand =
      context.delivery.sender.kind === "user" &&
      client.runsTypedCommand !== undefined &&
      (yield* client.runsTypedCommand(session, context.delivery.text));
    const userSteer =
      context.delivery.sender.kind === "user" &&
      !(
        publicThreadId !== null &&
        this.#hooks.asksUserInTurn(agent.id, publicThreadId, turnId, context.delivery.messageId)
      );
    const forgottenWaits =
      context.delivery.sender.kind === "user" &&
      !isSlashCommand(context.delivery.text) &&
      this.#mailbox.messagingOrigin(input.deliveryId) === null
        ? this.#routines.forgottenWaits(agent.id, this.#mailbox.taskIdForDelivery(input.deliveryId))
        : [];
    const steerParams = {
      threadId: session,
      expectedTurnId: turnId,
      clientUserMessageId: input.deliveryId,
      ...((provider === "codex" || provider === "antigravity") && userSteer && note
        ? { steerDuringCommand: true }
        : {}),
      ...(provider === "claude" && busyModeSteer && !userSteer ? { waitsForRunningTools: true } : {}),
      input: [
        ...(note ? [{ type: "text" as const, text: note }] : []),
        ...deliveryPromptInput(context, {
          meetingContext:
            context.delivery.sender.kind === "user" && publicThreadId !== agent.threadId
              ? this.#drain.meetingContext(agent, publicThreadId, context.delivery.text)
              : undefined,
          agentNames: agentNamesById(this.#store.list()),
          snapshot,
          referencedMessage: this.#conversation.messageRepliedToByUser(snapshot, context.delivery),
          routineRun: routineRun ?? this.#routines.linkedRunForDelivery(input.deliveryId),
          skippedRoutineRuns: routineRun ? this.#routines.skippedBefore(routineRun) : null,
          workflowRunSource:
            context.delivery.sender.kind === "routine" ? this.#routines.workflowRunSource(input.deliveryId) : null,
          workflowStepFeedsWork:
            context.delivery.sender.kind === "routine" && this.#routines.workflowStepFeedsWork(input.deliveryId),
          feedsNextAgent: context.delivery.sender.kind === "routine" && this.#routines.feedsNextAgent(input.deliveryId),
          wokenWaits: context.delivery.sender.kind === "routine" ? this.#routines.wokenWaits(input.deliveryId) : [],
          continuesWait: context.delivery.sender.kind === "routine" && this.#routines.continuesWait(input.deliveryId),
          endedRun: this.#routines.endedRunOfWake(input.deliveryId),
          forgottenWaits,
          routineTimezone:
            context.delivery.sender.kind === "routine"
              ? this.#routines.timezoneForDelivery(input.deliveryId)
              : undefined,
          routineEndsAt:
            context.delivery.sender.kind === "routine"
              ? this.#routines.endTimeForDelivery(input.deliveryId)
              : undefined,
          answeredRoutine: this.#drain.answeredRoutine(context.delivery),
          followsUpOwnAnswer: this.#mailbox.followsUpOwnAnswer(context.delivery),
          repeatsHandledResult: this.#mailbox.answersHandledRequest(input.deliveryId),
          taskReport: this.#drain.taskReport(context),
          taskReportWaiting: this.#drain.taskReportWaiting(context),
          taskId: this.#mailbox.taskIdForDelivery(input.deliveryId),
          shownTaskReport: this.#mailbox.isShownTaskReport(input.deliveryId),
          teammateQuestion: this.#mailbox.isTeammateQuestion(input.deliveryId),
          personAnswers: this.#hooks.personAnswers(context.delivery),
          tags: this.#hooks.tagReferences(agent.id, publicThreadId),
          liveVoice: this.#hooks.liveVoiceRelayed(input.deliveryId),
          fromChrome: this.#hooks.fromChrome(input.deliveryId),
          appChrome: this.#hooks.appChrome(agent.id, publicThreadId, [
            ...this.#mailbox.findDeliveriesByTurn(agent.id, turnId),
            context,
          ]),
          sendsVoiceAudio: this.#hooks.sendsVoiceAudio(providerForAgent(agent)),
          provider: providerForAgent(agent),
          sharedComputers: this.#hooks.sharedComputers(this.#mailbox.senderMember(context.delivery.messageId)?.id),
          sender: this.#mailbox.senderMember(context.delivery.messageId),
          senderRole: this.#hooks.senderRole(this.#mailbox.senderMember(context.delivery.messageId)?.id),
          closedQuestions: this.#hooks.closedQuestions(input.deliveryId),
          chatGuidance: !routineTurn && publicThreadId === agent.threadId ? this.#hooks.chatGuidance : undefined,
          steerFramedAsUser: provider === "claude",
          steersQuietTurn,
          pastedTexts,
          separatesCommand,
        }),
      ],
    };
    const restoreRefused = () =>
      this.#mailbox.restoreUnsteered(input.deliveryId, turnId).pipe(
        toQueueOperationFailed,
        // Fork (docs/fork/FEATURES.md #132): a refused steer comes back to the queue already
        // labelled "Not steered", not as a plain row that the reason reaches later (or never).
        Effect.andThen(
          liveSnapshot().activeTurnId === turnId
            ? this.#mailbox.markSteerFallback(input.deliveryId, "steer-failed").pipe(Effect.ignore)
            : Effect.void,
        ),
        Effect.andThen(
          queueStep(() => {
            this.#hooks.dropClosedTeammateQuestion(input.deliveryId);
            this.#mailboxSync.syncMailboxMessages(liveSnapshot());
            this.#mailboxSync.emitQueue(agent.id);
            this.#drain.scheduleDrain(agent.id);
          }),
        ),
      );
    const send = (patient: boolean) =>
      client
        .request(
          "turn/steer",
          patient ? { ...steerParams, [STEER_WAITS_FOR_FIRST_UPDATE]: true } : steerParams,
          decodeRecordResponse,
        )
        .pipe(toQueueOperationFailed);
    const finish = (
      forgottenWaits.length ? this.#routines.rememberForgottenWaits(input.deliveryId, forgottenWaits) : Effect.void
    ).pipe(
      Effect.andThen(queueStep(() => this.#mailbox.getDelivery(input.deliveryId)?.delivery)),
      Effect.flatMap((steering) => {
        const joinedTurn = steering?.status === "starting" && steering.turnId === turnId;
        return (
          joinedTurn ? this.#mailbox.markRunning(input.deliveryId, turnId).pipe(toQueueOperationFailed) : Effect.void
        ).pipe(Effect.as(joinedTurn));
      }),
      Effect.flatMap((joinedTurn) =>
        queueStep(() => {
          if (context.delivery.sender.kind === "user") this.#hooks.userMessageSteered?.(agent.id, turnId);
          const current = liveSnapshot();
          if (
            joinedTurn &&
            this.#conversation.isExecutionThread(current.threadId) &&
            !current.messages.some((message) => message.id === input.deliveryId)
          ) {
            current.messages.push({ ...promptMessage(context, { ...context.delivery, turnId }), steered: true });
            this.#mailboxSync.syncDeliveryMessage(current, input.deliveryId);
          }
          this.#mailboxSync.syncMailboxMessages(current);
          this.#mailboxSync.emitQueue(agent.id);
          if (joinedTurn)
            this.#conversation.emitConversation(current, "queue.message-steered", { deliveryId: input.deliveryId });
          else this.#conversation.emitConversation(current);
        }),
      ),
    );
    // Fork (docs/fork/FEATURES.md #TBD): a provider that steers by a second prompt refuses a steer while the
    // turn has shown nothing yet (Gemini on high effort can think for a minute). The quick try waits 10 s,
    // because a teammate's send waits on it; then the message stays "Steering in" and one more try waits in
    // the background for the turn's first update, so it joins the turn as soon as the model answers. Before,
    // it went back to the queue as "Not steered" and waited for the whole turn, and Steer did the same again.
    const background = this.#hooks.runInBackground;
    const awaited = yield* send(false).pipe(
      Effect.as(false),
      Effect.catch((failure) =>
        background && steerAwaitsAnswer(failure.cause) && liveSnapshot().activeTurnId === turnId
          ? Effect.succeed(true)
          : restoreRefused().pipe(Effect.andThen(Effect.fail(failure))),
      ),
    );
    if (!awaited) return yield* finish;
    background?.(
      send(true).pipe(
        Effect.tapError(() => restoreRefused()),
        Effect.andThen(finish),
        Effect.catch((failure) =>
          Effect.sync(() =>
            logger.warn("A message waiting to steer a silent turn goes back to the queue.", {
              agentId: agent.id,
              error: failure.cause,
            }),
          ),
        ),
      ),
    );
  }, Effect.uninterruptible);
}

const PROVIDERS_THAT_FRAME_STEERS: ReadonlySet<AgentProvider> = new Set(["claude", "grok"]);

export function steerNoteFor(provider: AgentProvider, sender: QueueDelivery["sender"], text: string): string | null {
  if (PROVIDERS_THAT_FRAME_STEERS.has(provider)) return null;
  if (sender.kind === "user") return text.startsWith("/") ? null : steerNote("user");
  return sender.kind === "agent" ? steerNote("teammate") : null;
}

export class SteerUnsupportedError extends Error {
  constructor(message = sourceText("error.backend.steerUnsupported")) {
    super(message);
  }
}

export class QueueOperationFailed extends Schema.TaggedError<QueueOperationFailed>()("QueueOperationFailed", {
  cause: Schema.Defect(),
}) {}

const { sync: queueStep, rewrap: toQueueOperationFailed } = causeHelpers(QueueOperationFailed);
