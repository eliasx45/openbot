// Fork (docs/fork/FEATURES.md #TBD, "A message steers in once a silent turn answers"): when the quick steer try
// fails because the turn has not answered yet, the queue keeps the message "Steering in" (no "Not steered"
// mark, no return to the queue) and runs one patient try in the background; any other refusal still comes back
// to the queue as "Not steered".
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { QueueControls } from "./agent/queue-controls";
import { providerFailure } from "./provider-client-effects";
import { STEER_WAITS_FOR_FIRST_UPDATE, SteerAwaitsAnswerError } from "./steer-awaits-answer";

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function stub<T>(value: unknown): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

const TURN = "turn-1";

function setup(firstFailure: Error) {
  const delivery: { status: string; turnId: string | null; [field: string]: unknown } = {
    id: "delivery-1",
    recipientAgentId: "agent-1",
    status: "queued",
    turnId: null,
    sender: { kind: "agent", agentId: "agent-2" },
    text: "Hi Kizaru, this is Devin.",
    attachments: [],
    replyToMessageId: null,
    createdAt: "2026-12-01T13:18:55.213Z",
  };
  const calls: Array<{ [STEER_WAITS_FOR_FIRST_UPDATE]?: boolean }> = [];
  const request = vi.fn((_method: string, params: { [STEER_WAITS_FOR_FIRST_UPDATE]?: boolean }) => {
    calls.push(params);
    return params[STEER_WAITS_FOR_FIRST_UPDATE] === true
      ? Effect.succeed({ turnId: TURN })
      : Effect.fail(providerFailure(firstFailure));
  });
  const background: Array<Effect.Effect<void>> = [];
  const mailbox = {
    senderMember: () => undefined,
    isReminderDelivery: () => false,
    isShownTaskReport: () => false,
    isTeammateQuestion: () => false,
    taskIdForDelivery: () => null,
    getDelivery: () => ({ delivery, managedAttachments: [] }),
    markSteering: vi.fn(() =>
      Effect.sync(() => {
        Object.assign(delivery, { status: "starting", turnId: TURN });
      }),
    ),
    restoreUnsteered: vi.fn(() =>
      Effect.sync(() => {
        Object.assign(delivery, { status: "queued", turnId: null });
      }),
    ),
    markSteerFallback: vi.fn(() => Effect.void),
    markRunning: vi.fn(() =>
      Effect.sync(() => {
        delivery.status = "running";
      }),
    ),
    findDeliveriesByTurn: () => [],
    hasOwnReplyFrom: () => false,
    followsUpOwnAnswer: () => false,
    answersHandledRequest: () => false,
  };
  const snapshot = { agentId: "agent-1", threadId: "thread-1", activeTurnId: TURN, messages: [], revision: 0 };
  const controls = new QueueControls({
    store: stub({
      existing: () =>
        Effect.succeed({ id: "agent-1", name: "Kizaru", provider: "antigravity", model: "m", threadId: "thread-1" }),
      list: () => [],
      activeProviderSession: () => ({ externalSessionId: "session-1" }),
    }),
    mailbox: stub(mailbox),
    conversation: stub({
      messageRepliedToByUser: () => null,
      ensureSnapshot: () => snapshot,
      routineSession: () => undefined,
      isRoutineSession: () => false,
      isExecutionThread: () => false,
      emitConversation: vi.fn(),
    }),
    providers: stub({
      requireReadyClientForAgent: () => ({ provider: "antigravity", request }),
      configRevision: () => 1,
    }),
    endpoints: stub({ available: () => [], servesClient: () => true }),
    routines: stub({
      endedRunOfWake: () => null,
      runForDelivery: () => null,
      linkedRunForDelivery: () => null,
      skippedBefore: () => null,
      workflowRunSource: () => null,
      wokenWaits: () => [],
      continuesWait: () => false,
      workflowStepFeedsWork: () => false,
      timezoneForDelivery: () => undefined,
    }),
    drain: stub({
      modelForTurn: () => null,
      answeredRoutine: () => null,
      taskReport: () => null,
      taskReportWaiting: () => false,
      scheduleDrain: vi.fn(),
    }),
    mailboxSync: stub({ emitQueue: vi.fn(), syncMailboxMessages: vi.fn(), syncDeliveryMessage: vi.fn() }),
    hooks: stub({
      taskThreadId: () => null,
      channelAssignment: () => null,
      threadAgent: (agent: unknown) => agent,
      runningSession: () => "session-1",
      routineRunsTurn: () => false,
      appChrome: () => false,
      sendsVoiceAudio: () => false,
      sharedComputers: () => [],
      senderRole: () => undefined,
      closedQuestions: () => [],
      personAnswers: () => [],
      dropClosedTeammateQuestion: () => false,
      tagReferences: () => ({ tab: () => null, thread: () => null, section: () => null }),
      liveVoiceRelayed: () => null,
      fromChrome: () => false,
      runInBackground: (effect: Effect.Effect<void>) => background.push(effect),
    }),
  });
  const steer = () =>
    Effect.runPromiseExit(controls.steer({ agentId: "agent-1", deliveryId: "delivery-1", expectedTurnId: TURN }, true));
  return { delivery, calls, background, mailbox, steer };
}

describe("a steer that comes before the turn's first update", () => {
  it("stays steering and joins the turn with one patient background try", async () => {
    const run = setup(new SteerAwaitsAnswerError());
    const exit = await run.steer();
    expect(exit._tag).toBe("Success");
    // The quick try failed, but the row was neither put back nor marked "Not steered".
    expect(run.delivery.status).toBe("starting");
    expect(run.mailbox.restoreUnsteered).not.toHaveBeenCalled();
    expect(run.mailbox.markSteerFallback).not.toHaveBeenCalled();
    expect(run.background).toHaveLength(1);
    await Effect.runPromise(run.background[0] ?? Effect.void);
    expect(run.calls.map((params) => params[STEER_WAITS_FOR_FIRST_UPDATE] === true)).toEqual([false, true]);
    expect(run.delivery.status).toBe("running");
    expect(run.mailbox.markRunning).toHaveBeenCalledWith("delivery-1", TURN);
  });

  it("still returns any other refusal to the queue as Not steered", async () => {
    const run = setup(new Error("Steer target changed."));
    const exit = await run.steer();
    expect(exit._tag).toBe("Failure");
    expect(run.background).toHaveLength(0);
    expect(run.delivery.status).toBe("queued");
    expect(run.mailbox.markSteerFallback).toHaveBeenCalledWith("delivery-1", "steer-failed");
  });
});
