import assert from "node:assert/strict";
import { EventEmitter, on, once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { agentProviderDescriptor } from "@openbot/contracts/agent-providers";
import type { AgentPromptQuestion, AgentSummary, VoiceLiveEvent } from "@openbot/contracts/ipc";
import { liveVoiceLanguages } from "@openbot/contracts/team-protocol/live-voice-v1";
import { sourceText } from "@openbot/i18n/source";
import { redactSecrets } from "@openbot/logging";
import { Deferred, Effect, Schema } from "effect";
import { LiveVoice, type LiveVoiceRelayed, type LiveVoiceReply } from "../src/backend/agent/live-voice";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import { redactMcpValues } from "../src/backend/mcp-redaction";
import {
  type AppServerNotification,
  type AppServerRequest,
  getRecord,
  getString,
  isRecord,
  type RequestId,
  type ResponseDecoder,
} from "../src/backend/protocol";
import { ProviderClientOperationError } from "../src/backend/provider-client-effects";

const OUT = resolve(import.meta.dirname, "../.openbot-build/live-voice-context-request-e2e");
const THREAD = "voice";
const decodeQuotedAnswer = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String));

const agent = {
  id: "voice-context-agent",
  name: "Voice context",
  title: "",
  description: "",
  notifications: false,
  provider: "codex",
  model: "gpt-5.5",
  reasoningEffort: "low",
  threadId: "voice-context-chat",
  workspacePath: "",
  preview: "",
  updatedAt: null,
  avatarSeed: "voice-context",
  avatarHue: null,
  avatarUrl: null,
} satisfies AgentSummary;

const RELAY_CONTEXT_COPY =
  "# AGENTS.md instructions for /Users/example\n\n<INSTRUCTIONS>\nAlways answer in short sentences.\n" +
  "</INSTRUCTIONS>\n<environment_context>\n  <cwd>/var/folders/openbot-profile-x</cwd>\n  <shell>zsh</sh";

interface ClientEvents {
  notification: [AppServerNotification];
  request: [AppServerRequest];
  exit: [Error];
  diagnostic: [string, DiagnosticOrigin?];
  speech: [string];
  interrupt: [string];
  delivery: [LiveVoiceRelayed];
  stopping: [];
  speechWaiting: [];
}

interface CodexVoiceConfig {
  readonly model_provider?: string;
  readonly model_providers?: {
    readonly gateway: { readonly base_url: string; readonly requires_openai_auth: boolean };
  };
  readonly experimental_realtime_ws_base_url?: string;
}

class VoiceServer extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider = "codex";
  running = false;
  readonly spoken: string[] = [];
  readonly answers: string[] = [];
  readonly notes: string[] = [];
  readonly interrupted: string[] = [];
  readonly stopAllowed = Deferred.makeUnsafe<void>();
  threadConfig: ReturnType<typeof getRecord> | null = null;
  threadModel: string | null = null;
  voiceStart: ReturnType<typeof getRecord> | null = null;
  codexConfig: CodexVoiceConfig = {};
  managed = false;
  speechGate: Deferred.Deferred<"say" | "refuse"> | null = null;
  startError: string | null = null;

  start() {
    this.running = true;
  }

  stop() {
    return Effect.sync(() => {
      this.running = false;
    });
  }

  notify() {}

  request<T>(method: string, params: unknown, decode: ResponseDecoder<T>) {
    return Effect.gen({ self: this }, function* () {
      if (method === "config/read") return decode({ config: this.codexConfig });
      if (method === "thread/start") {
        this.threadConfig = getRecord(params, "config");
        this.threadModel = getString(params, "model");
        return decode({ thread: { id: THREAD } });
      }
      if (method === "thread/realtime/start") {
        this.voiceStart = isRecord(params) ? params : null;
        this.managed = isRecord(params) && params.clientManagedHandoffs === true;
        this.emit(
          "notification",
          this.startError
            ? { method: "thread/realtime/error", params: { threadId: THREAD, message: this.startError } }
            : { method: "thread/realtime/sdp", params: { threadId: THREAD, sdp: "answer" } },
        );
      }
      if (method === "thread/realtime/appendSpeech") {
        const speech = getString(params, "text");
        assert.ok(speech);
        const gate = this.speechGate;
        if (gate) {
          this.speechGate = null;
          this.emit("speechWaiting");
          if ((yield* Deferred.await(gate)) === "refuse")
            return yield* new ProviderClientOperationError({ cause: new Error("The voice refused the speech.") });
        }
        const label = ["Final answer", "OpenBot note"].find((name) => speech.startsWith(`${name}: `));
        const text = label ? decodeQuotedAnswer(speech.slice(`${label}: `.length)) : speech;
        if (label === "Final answer") this.answers.push(text);
        if (label === "OpenBot note") this.notes.push(text);
        this.spoken.push(text);
        this.emit("speech", text);
      }
      if (method === "turn/interrupt") {
        const turnId = getString(params, "turnId");
        assert.ok(turnId);
        this.interrupted.push(turnId);
      }
      if (method === "thread/realtime/stop") {
        this.emit("stopping");
        yield* Deferred.await(this.stopAllowed);
      }
      return decode({});
    });
  }

  respond() {
    assert.fail("The voice thread cannot use tools.");
  }

  respondError(_id: RequestId) {
    assert.fail("Unexpected tool request.");
  }

  userSays(text: string, final = true) {
    this.emit("notification", {
      method: final ? "thread/realtime/transcript/done" : "thread/realtime/transcript/delta",
      params: { threadId: THREAD, role: "user", ...(final ? { text } : { delta: text }) },
    });
  }

  voiceSays(text: string, final = true) {
    this.emit("notification", {
      method: final ? "thread/realtime/transcript/done" : "thread/realtime/transcript/delta",
      params: { threadId: THREAD, role: "assistant", ...(final ? { text } : { delta: text }) },
    });
  }

  handoff(id: string, request: string, threadId = THREAD) {
    this.emit("notification", {
      method: "thread/realtime/itemAdded",
      params: { threadId, item: { type: "handoff_request", handoff_id: id, input_transcript: request } },
    });
  }

  async speechAfter(action: () => void): Promise<string> {
    const speech = once(this, "speech", { signal: AbortSignal.timeout(5_000) });
    action();
    const [text] = await speech;
    return text;
  }
}

const server = new VoiceServer();
const delivered: LiveVoiceRelayed[] = [];
const events: VoiceLiveEvent[] = [];
const summaries: string[] = [];
let summaryText = "Summary with private-value.";
const prepared: string[] = [];
const routes: { provider: unknown; model: string | null }[] = [];
let voiceModel: { model: unknown; voice: unknown } | null = null;
const startErrors: { message: string; text: string }[] = [];
const refusals: { signedOut: boolean; text: string | null }[] = [];
const owner = { memberId: "member", sender: { id: "member", name: "Ana" }, privileged: false };
let answer: LiveVoiceReply | null = { success: true, text: "**Done**." };
let busy = false;
const queuedIds = new Set<string>();
const noticeDelays: Deferred.Deferred<void>[] = [];
const cancelledDelays = new Set<Deferred.Deferred<void>>();
let sendError: Error | null = null;
let sendGate: Deferred.Deferred<void> | null = null;
let signedOut = false;
const pendingCards = new Map<string | number, readonly AgentPromptQuestion[]>();
const cardsSpoken: string[] = [];
const updateCases: Record<string, string[]> = {};
const unsentCases: Record<string, string> = {};
let deliveryTurn = "agent-turn";
const CALLED_THREAD = "task-1";
const threadCall: string[] = [];
const sentTo: (string | null)[] = [];
const voice = new LiveVoice({
  agent: () => agent,
  requireThread: (_agentId, taskId) => {
    if (taskId !== CALLED_THREAD) throw new Error(sourceText("error.backend.threadNotFound"));
  },
  relay: () => Effect.succeed({ client: server, model: agent.model, effort: agent.reasoningEffort }),
  prepare: (agentId) =>
    Effect.sync(() => {
      prepared.push(agentId);
    }),
  send: (agentId, relayed, sender, _privileged, taskId) =>
    Effect.gen(function* () {
      assert.equal(agentId, agent.id);
      assert.deepEqual(sender, owner.sender);
      if (sendError) return yield* Effect.fail({ cause: sendError });
      delivered.push(relayed);
      sentTo.push(taskId);
      if (busy) queuedIds.add(String(delivered.length));
      server.emit("delivery", relayed);
      if (sendGate) {
        yield* Deferred.await(sendGate);
        if (sendError) return yield* Effect.fail({ cause: sendError });
      }
      return String(delivered.length);
    }),
  reply: () => answer,
  turn: (id) => (queuedIds.has(id) ? null : deliveryTurn),
  questions: (agentId, turnId, requestId) =>
    agentId === agent.id && turnId === "agent-turn" ? (pendingCards.get(requestId) ?? null) : null,
  queued: (id) => queuedIds.has(id),
  queueNoticeDelay: Effect.suspend(() => {
    const delay = Deferred.makeUnsafe<void>();
    noticeDelays.push(delay);
    return Deferred.await(delay).pipe(
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          cancelledDelays.add(delay);
        }),
      ),
    );
  }),
  busy: () => busy,
  answer: (_agentId, threadId, turnId, taskId) => {
    if (threadId !== (taskId === null ? agent.threadId : `${taskId}-chat`)) return null;
    if (turnId === "thread-turn") return "Answer from the thread.";
    if (turnId === "main-turn") return "Answer from the main chat.";
    if (turnId === "typed-turn") return "Typed **private**-value.";
    return answer?.turnId === turnId ? answer.text : "Already spoken.";
  },
  summarize: (_agentId, prompt) =>
    Effect.sync(() => {
      summaries.push(prompt);
      return summaryText;
    }),
  emit: (event, memberId) => {
    assert.equal(memberId, owner.memberId);
    events.push(event);
  },
  redact: (text) => text.replaceAll("private-value", "redacted"),
  redactForAgent: (text) => redactMcpValues(text, ["private-value"], redactSecrets),
  otherAccounts: () => false,
  signInRequired: () => signedOut,
});

const GATEWAY_CONFIG: CodexVoiceConfig = {
  model_provider: "gateway",
  model_providers: { gateway: { base_url: "https://gateway.example/v1", requires_openai_auth: true } },
};
const REFUSED = "unexpected status 401 Unauthorized: realtime websocket handshake failed";
const CALL_URL = "url: https://gateway.example/v1/live";
const START_REFUSED = sourceText("error.voice.live.refused");
const startFailed = (reason: string) => sourceText("error.voice.live.startFailed", { reason });
const CLOUDFLARE_REGION =
  "Access blocked by Cloudflare. This usually happens when connecting from a restricted region (status 403 Forbidden)";
const UNSUPPORTED_REGION = "unexpected status 403 Forbidden: Country, region, or territory not supported";
const GATEWAY_TIMEOUT = "unexpected status 504 Gateway Timeout: upstream timed out";
const START_ERRORS = [
  {
    message: `unexpected status 403 Forbidden: <html>\r\n<head><title>403 Forbidden</title></head>\r\n</html>, ${CALL_URL}`,
    shown: START_REFUSED,
  },
  { message: `unexpected status 403 Forbidden: <!DOCTYPE html><html></html>, ${CALL_URL}`, shown: START_REFUSED },
  { message: `unexpected status 403 Forbidden: Unknown error, ${CALL_URL}`, shown: START_REFUSED },
  { message: "unexpected status 403 Forbidden: realtime websocket handshake failed", shown: START_REFUSED },
  { message: CLOUDFLARE_REGION, shown: startFailed(CLOUDFLARE_REGION) },
  { message: UNSUPPORTED_REGION, shown: startFailed(UNSUPPORTED_REGION) },
  { message: GATEWAY_TIMEOUT, shown: startFailed(GATEWAY_TIMEOUT) },
] as const;

async function startAgain() {
  const session = await Effect.runPromise(voice.start({ agentId: agent.id, sdp: "offer" }, null, owner));
  return { provider: server.threadConfig?.model_provider ?? null, model: server.threadModel, session };
}

async function refusedText() {
  await startAgain();
  server.emit("notification", { method: "thread/realtime/error", params: { threadId: THREAD, message: REFUSED } });
  const ended = events.at(-1);
  if (ended?.type !== "ended") return assert.fail("The refused call did not end.");
  return ended.error;
}

async function startErrorText(message: string) {
  server.startError = message;
  const failure = await startAgain().then(
    () => assert.fail("The refused call started."),
    (error) => (error instanceof Error && error.cause instanceof Error ? error.cause.message : String(error)),
  );
  server.startError = null;
  return failure;
}

async function request(turnId: string, text: string) {
  deliveryTurn = turnId;
  answer = null;
  server.userSays(text);
  const sent = once(server, "delivery", { signal: AbortSignal.timeout(5_000) });
  server.handoff(`${turnId}-request`, text);
  await sent;
  await setImmediate();
}

const update = (turnId: string, text: string, index = 0) =>
  voice.observe({
    type: "conversation",
    snapshot: {
      agentId: agent.id,
      threadId: agent.threadId,
      revision: 2,
      activeTurnId: turnId,
      messages: [
        {
          id: `${turnId}:narration:${index}`,
          author: "assistant",
          turnId,
          status: "completed",
          itemType: "commentary",
          createdAt: new Date().toISOString(),
          text,
        },
      ],
    },
  });

async function holdSpeech(action: () => void) {
  const gate = Deferred.makeUnsafe<"say" | "refuse">();
  server.speechGate = gate;
  const waiting = once(server, "speechWaiting", { signal: AbortSignal.timeout(5_000) });
  action();
  await waiting;
  return (result: "say" | "refuse") => Deferred.doneUnsafe(gate, Effect.succeed(result));
}

async function spokenAfter(name: string, from: number, settle: () => void) {
  const speeches = on(server, "speech", { signal: AbortSignal.timeout(5_000) });
  settle();
  for await (const [text] of speeches) if (text === "Already spoken.") break;
  const spoken = server.spoken.slice(from, -1);
  updateCases[name] = spoken.map((text) => (text.length > 120 ? `${text.slice(0, 120)}…` : text));
  return spoken;
}

const completed = (turnId = "agent-turn") =>
  voice.observe({
    type: "turn-completed",
    agentId: agent.id,
    threadId: agent.threadId,
    turnId,
    status: "completed",
  });

async function askWhileBusy(question: string) {
  const received = once(server, "delivery", { signal: AbortSignal.timeout(5_000) });
  server.userSays(question);
  server.handoff(`busy-${delivered.length}`, question);
  await received;
}

function pendingNotice() {
  const delay = noticeDelays.at(-1);
  assert.ok(delay && !Deferred.isDoneUnsafe(delay) && !cancelledDelays.has(delay));
  return delay;
}

function queueChanged() {
  voice.observe({ type: "queue-changed", snapshot: { agentId: agent.id, deliveries: [] } });
}

try {
  const session = await Effect.runPromise(voice.start({ agentId: agent.id, sdp: "offer" }, null, owner));
  assert.equal(server.threadConfig?.include_environment_context, false);
  assert.equal(server.managed, false);
  await Effect.runPromise(voice.stop(session.sessionId, "another-member"));
  assert.equal(server.running, true);

  server.emit("notification", {
    method: "turn/started",
    params: { threadId: agent.threadId, turn: { id: "agent-turn" } },
  });
  server.emit("notification", { method: "turn/started", params: { threadId: THREAD, turn: { id: "voice-turn" } } });
  server.handoff("silent", RELAY_CONTEXT_COPY);
  server.handoff("wrong-thread", "Ignore this.", agent.threadId);
  server.userSays("Okay, bye.");
  server.handoff("goodbye", "Bye");
  await setImmediate();
  server.userSays(`Okay, bye ${agent.name}.`);
  server.handoff("goodbye-name", `Bye ${agent.name}`);
  await setImmediate();
  assert.equal(delivered.length, 0);
  assert.equal(server.spoken.length, 0);

  server.userSays("What is the weather in Lisbon tomorrow?");
  assert.equal(await server.speechAfter(() => server.handoff("weather", RELAY_CONTEXT_COPY)), "Done.");
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0]?.request, "What is the weather in Lisbon tomorrow?");
  assert.equal(delivered[0]?.shown, "What is the weather in Lisbon tomorrow?");

  server.userSays("Book a table for two.");
  const wrapped = `${RELAY_CONTEXT_COPY}ell>\n</environment_context>\n<realtime_delegation>\n  <input>Book a table for two.</input>\n</realtime_delegation>`;
  await server.speechAfter(() => server.handoff("table", wrapped));
  assert.equal(delivered[1]?.request, "Book a table for two.");

  server.handoff("table-repeat", "Book a table for two!");
  server.userSays("Send the report to Anna.");
  server.handoff("table", "Book a table for two.");
  await server.speechAfter(() => server.handoff("report", "Book a table for two."));
  assert.equal(delivered.length, 3);
  assert.equal(delivered[2]?.request, "Send the report to Anna.");

  server.userSays(" ", false);
  assert.deepEqual(prepared, []);
  server.userSays("Call ", false);
  server.userSays("Marta", false);
  assert.deepEqual(prepared, [agent.id]);
  server.handoff("call", "<permissions instructions>\nFilesystem sandboxing is read-only.\n</permissions instr");
  assert.equal(delivered.length, 3);
  await server.speechAfter(() => server.userSays("Call Marta at five."));
  assert.equal(delivered[3]?.request, "Call Marta at five.");

  server.userSays("Where is ", false);
  server.userSays("my train?", false);
  await server.speechAfter(() => server.handoff("train", "where is  my train"));
  assert.equal(delivered[4]?.shown, "Where is my train?");
  assert.equal(delivered[4]?.request, "where is  my train");
  server.userSays(" ", false);
  server.userSays("Where is my train?");
  server.handoff("train-repeat", "Where is my train?");
  server.userSays("Show the ticket.");
  answer = { success: true, text: "Ticket **private-value**." };
  assert.equal(await server.speechAfter(() => server.handoff("ticket", "Show the ticket.")), "Ticket redacted.");
  assert.equal(delivered[5]?.shown, "Show the ticket.");
  assert.equal(summaries.length, 0);

  answer = null;
  busy = true;
  const beforeQueue = server.spoken.length;
  await askWhileBusy("Check the booking.");
  assert.equal(server.spoken.length, beforeQueue);
  const queued = await server.speechAfter(() => Deferred.doneUnsafe(pendingNotice(), Effect.void));
  assert.match(queued, /queue/);
  server.handoff("check-again", "Check the booking.");
  busy = false;
  queuedIds.clear();
  queueChanged();
  server.userSays("And my seat.");
  const progress = await server.speechAfter(() =>
    voice.observe({
      type: "conversation",
      snapshot: {
        agentId: agent.id,
        threadId: agent.threadId,
        revision: 1,
        activeTurnId: "agent-turn",
        messages: [
          {
            id: "msg_aae1",
            author: "assistant",
            turnId: "agent-turn",
            status: "completed",
            itemType: "commentary",
            createdAt: new Date().toISOString(),
            text: "Checking **private-value**.",
          },
        ],
      },
    }),
  );
  assert.equal(progress, "Checking redacted.");
  assert.ok(!server.answers.includes(progress));
  const cardQuestion = (id: string, question: string, labels: string[] = []): AgentPromptQuestion => ({
    id,
    header: "",
    question,
    isSecret: false,
    options: labels.length ? labels.map((label) => ({ label, description: "" })) : null,
  });
  const card = [
    cardQuestion("day", "Which day suits you?", ["Monday", "Friday"]),
    cardQuestion("seat", "Do you want a seat near private-value?"),
  ];
  const showCard = (requestId: string, turnId = "agent-turn") =>
    voice.observe({ type: "prompt", requestId, agentId: agent.id, threadId: agent.threadId, turnId, questions: card });
  pendingCards.set("card", card);
  const asked = await server.speechAfter(() => showCard("card"));
  assert.equal(asked, "Which day suits you? Monday, Friday. Do you want a seat near redacted?");
  assert.equal(server.answers.at(-1), asked);
  cardsSpoken.push(asked);
  showCard("card");
  showCard("closed-card");
  pendingCards.set("typed-card", card);
  showCard("typed-card", "typed-turn");
  const second = [cardQuestion("meal", "Do you want a meal?")];
  pendingCards.set("second-card", second);
  const secondAsked = await server.speechAfter(() =>
    voice.observe({
      type: "prompt",
      requestId: "second-card",
      agentId: agent.id,
      threadId: agent.threadId,
      turnId: "agent-turn",
      questions: second,
    }),
  );
  assert.equal(secondAsked, "Do you want a meal?");
  assert.equal(server.spoken.filter((text) => text === asked).length, 1);
  cardsSpoken.push(secondAsked);
  const next = once(server, "delivery", { signal: AbortSignal.timeout(5_000) });
  server.voiceSays(progress);
  server.handoff("seat", "Check the booking.");
  await next;
  assert.equal(delivered.length, 8);
  assert.equal(delivered.at(-1)?.request, "And my seat.");
  assert.equal(delivered.at(-1)?.shown, "And my seat.");
  answer = { success: true, text: "Seat 12.", turnId: "agent-turn" };
  assert.equal(await server.speechAfter(completed), "Seat 12.");
  completed();
  assert.equal(server.spoken.filter((text) => text === "Seat 12.").length, 1);
  assert.ok(!server.spoken.includes("Already spoken."));
  assert.equal(await server.speechAfter(() => completed("typed-turn")), "Typed redacted.");

  const polishStatus = "Zażółć gęślą jaźń. ".repeat(30).trim();
  server.userSays("Jaki jest status?");
  answer = { success: true, text: polishStatus };
  assert.equal(await server.speechAfter(() => server.handoff("status", "Jaki jest status?")), polishStatus);
  assert.equal(server.answers.at(-1), polishStatus);
  assert.equal(summaries.length, 0);

  for (const [language, sentence] of Object.entries({
    Chinese: "报告已经完成。",
    Japanese: "報告は完成です。",
    Korean: "보고서를 끝냈습니다. ",
  })) {
    const shortStatus = sentence.repeat(Math.floor(180 / sentence.length)).trim();
    server.userSays(`Short status in ${language}?`);
    answer = { success: true, text: shortStatus };
    assert.equal(
      await server.speechAfter(() => server.handoff(`short-${language}`, `Short status in ${language}?`)),
      shortStatus,
    );
    assert.equal(server.answers.at(-1), shortStatus);

    const longStatus = sentence.repeat(Math.floor(300 / sentence.length)).trim();
    server.userSays(`Full status in ${language}?`);
    answer = { success: true, text: longStatus };
    assert.equal(
      await server.speechAfter(() => server.handoff(`full-${language}`, `Full status in ${language}?`)),
      `Long answer: ${JSON.stringify(longStatus)} End by saying that the full answer is in the chat.`,
    );
    assert.equal(summaries.length, 0);
  }

  server.userSays("Give me the details.");
  answer = { success: true, text: "Details for private-value. ".repeat(40) };
  const details = await server.speechAfter(() => server.handoff("details", "Give me the details."));
  assert.equal(
    details,
    `Long answer: ${JSON.stringify("Details for redacted. ".repeat(40))} End by saying that the full answer is in the chat.`,
  );
  assert.equal(summaries.length, 0);

  const atLimit = `${"é".repeat(1966)}e.`;
  server.userSays("Read the notes.");
  answer = { success: true, text: atLimit };
  const notes = await server.speechAfter(() => server.handoff("notes", "Read the notes."));
  assert.equal(Buffer.byteLength(notes), 4_000);
  assert.ok(notes.endsWith(`${atLimit}" End by saying that the full answer is in the chat.`));
  assert.equal(summaries.length, 0);

  server.userSays("Read the full report.");
  answer = { success: true, text: `${atLimit} Report on private-value.` };
  assert.equal(
    await server.speechAfter(() => server.handoff("full-report", "Read the full report.")),
    "Summary with redacted.",
  );
  assert.equal(summaries.length, 1);
  assert.ok(!summaries[0]?.includes("private-value"));
  assert.ok(summaries[0]?.endsWith("Report on redacted."));
  assert.equal(server.answers.at(-1), "Summary with redacted.");
  assert.deepEqual(server.notes, []);

  server.userSays("Where is the guide?");
  answer = { success: true, text: `See the [guide](https://example.org/${"page".repeat(160)}) for details.` };
  assert.equal(
    await server.speechAfter(() => server.handoff("guide", "Where is the guide?")),
    "See the guide for details.",
  );
  assert.equal(summaries.length, 1);

  server.userSays("How many?");
  answer = { success: true, text: "5" };
  assert.equal(await server.speechAfter(() => server.handoff("number", "How many?")), "5");
  assert.equal(server.answers.at(-1), "5");

  answer = { success: true, text: "Done." };
  server.userSays("Find my seat.", false);
  sendError = new Error("Cannot send private-value.");
  assert.equal(await server.speechAfter(() => server.handoff("error", "Find my seat.")), "Cannot send redacted.");
  sendError = null;
  server.userSays("Find my seat.");
  await server.speechAfter(() => server.handoff("retry", "Find my seat."));
  assert.equal(delivered.at(-1)?.shown, "Find my seat.");
  assert.deepEqual(delivered.at(-1)?.heard, [{ role: "user", text: "Find my seat." }]);

  const beforeRepeat = delivered.length;
  server.userSays("Find ", false);
  server.handoff("spoken-again", "Find my seat!");
  assert.equal(delivered.length, beforeRepeat);
  await server.speechAfter(() => server.userSays("my seat.", false));
  assert.equal(delivered.length, beforeRepeat + 1);
  assert.equal(delivered.at(-1)?.shown, "Find my seat.");
  server.userSays("Find my seat.");

  await server.speechAfter(() => server.handoff("coach", "Which coach?"));
  server.userSays("Which coach?");
  server.userSays("Is there Wi-Fi?");
  await server.speechAfter(() => server.handoff("wifi", "Is there Wi-Fi?"));
  assert.equal(delivered.at(-1)?.shown, "Is there Wi-Fi?");

  const followUps = ["Find the next train.", "Which platform?", "What time does it leave?"];
  const first = delivered.length;
  const sent = on(server, "delivery", { signal: AbortSignal.timeout(5_000) });
  sendGate = Deferred.makeUnsafe<void>();
  for (const [index, question] of followUps.entries()) {
    server.userSays(question);
    server.handoff(`follow-up-${index}`, question);
  }
  assert.equal(delivered.length, first + 1);
  Deferred.doneUnsafe(sendGate, Effect.void);
  sendGate = null;
  for await (const [entry] of sent) if (entry.shown === followUps.at(-1)) break;
  assert.deepEqual(
    delivered.slice(first).map((entry) => entry.shown),
    followUps,
  );

  const beforeConversation = delivered.length;
  server.userSays("What is the capital of Italy?");
  server.voiceSays("Rome.");
  server.userSays("And Spain?");
  server.voiceSays("Madrid.");
  server.handoff("context-only", RELAY_CONTEXT_COPY);
  assert.equal(delivered.length, beforeConversation);
  server.userSays("Find my ticket", false);
  const ticket = server.speechAfter(() => server.handoff("last-city", "Find my ticket for that city."));
  server.userSays(" for that city.", false);
  await ticket;
  assert.equal(delivered.length, beforeConversation + 1);
  assert.deepEqual(delivered.at(-1), {
    shown: "Find my ticket for that city.",
    request: "Find my ticket for that city.",
    heard: [
      { role: "user", text: "What is the capital of Italy?" },
      { role: "assistant", text: "Rome." },
      { role: "user", text: "And Spain?" },
      { role: "assistant", text: "Madrid." },
      { role: "user", text: "Find my ticket for that city." },
    ],
  });
  server.userSays("Find my ticket for that city.");
  server.voiceSays("Done.");
  server.userSays("What is two plus two?");
  server.voiceSays("Four.");
  server.userSays("Open my file.");
  await server.speechAfter(() => server.handoff("file", RELAY_CONTEXT_COPY));
  assert.equal(delivered.at(-1)?.shown, "Open my file.");
  assert.equal(delivered.at(-1)?.request, "Open my file.");

  server.userSays("What does private-value mean?");
  server.voiceSays("The label is private-value.");
  server.userSays("Find private-", false);
  server.userSays("value in my notes.", false);
  await server.speechAfter(() => server.handoff("private-notes", "Find private-value in my notes."));
  assert.deepEqual(delivered.at(-1), {
    shown: "Find ••• in my notes.",
    request: "Find ••• in my notes.",
    heard: [
      { role: "user", text: "What does ••• mean?" },
      { role: "assistant", text: "The label is •••." },
      { role: "user", text: "Find ••• in my notes." },
    ],
  });
  server.userSays("Find private-value in my notes.");

  server.userSays("Call Marta", false);
  const beforeQualifier = delivered.length;
  const qualified = server.speechAfter(() => server.handoff("qualified", "Call Marta"));
  assert.equal(delivered.length, beforeQualifier);
  server.userSays(" at five.", false);
  server.userSays("Call Marta at five.");
  await qualified;
  assert.equal(delivered.length, beforeQualifier + 1);
  assert.equal(delivered.at(-1)?.shown, "Call Marta at five.");
  assert.equal(delivered.at(-1)?.request, "Call Marta at five.");

  server.userSays("Send the draft", false);
  const correction = server.speechAfter(() => server.handoff("correction", "Send the draft."));
  server.userSays("Do not send the draft.");
  await correction;
  assert.equal(delivered.at(-1)?.shown, "Do not send the draft.");
  assert.equal(delivered.at(-1)?.request, "Do not send the draft.");

  server.userSays("Capital of Italy?", false);
  server.voiceSays("Rome.");
  server.userSays("Capital of Italy?");
  server.userSays("Open my file.");
  await server.speechAfter(() => server.handoff("file-after-rome", RELAY_CONTEXT_COPY));
  assert.deepEqual(delivered.at(-1), {
    shown: "Open my file.",
    request: "Open my file.",
    heard: [
      { role: "user", text: "Capital of Italy?" },
      { role: "assistant", text: "Rome." },
      { role: "user", text: "Open my file." },
    ],
  });

  server.userSays("Capital of Spain?");
  server.voiceSays("Mad", false);
  server.userSays("Open my notes.");
  server.voiceSays("Madrid.");
  await server.speechAfter(() => server.handoff("interrupted", RELAY_CONTEXT_COPY));
  assert.equal(delivered.at(-1)?.shown, "Open my notes.");
  assert.equal(delivered.at(-1)?.request, "Open my notes.");

  const beforeErrors = summaries.length;
  const failed = sourceText("error.team.requestFailed");
  server.userSays("Check my seat.");
  sendError = new Error("Cannot send private-value. ".repeat(40));
  assert.equal(await server.speechAfter(() => server.handoff("cannot-send", "Check my seat.")), failed);
  sendError = null;
  answer = { success: false, text: "Cannot find private-value. ".repeat(400) };
  assert.equal(await server.speechAfter(() => server.handoff("cannot-find", "Check my seat.")), failed);
  assert.equal(summaries.length, beforeErrors);
  assert.deepEqual(
    server.notes.splice(0),
    ["Cannot send redacted.", failed, failed],
    "A failure is an OpenBot note, not an answer.",
  );

  summaryText = " ";
  answer = { success: true, text: `${atLimit} Report without a summary.` };
  server.userSays("Read the other report.");
  const noSummary = await server.speechAfter(() => server.handoff("no-summary", "Read the other report."));
  assert.equal(noSummary, "The agent gave a long answer. It is in the chat.");
  assert.deepEqual(server.notes.splice(0), [noSummary], "The note about a long answer is not an answer.");
  summaryText = "Summary with private-value.";

  const noAnswer = "The agent finished and gave no answer.";
  answer = { success: true, text: noAnswer, note: true };
  server.userSays("Read the empty report.");
  assert.equal(await server.speechAfter(() => server.handoff("no-answer", "Read the empty report.")), noAnswer);
  assert.deepEqual(server.notes.splice(0), [noAnswer], "The note about a missing answer is not an answer.");
  assert.equal(delivered.at(-1)?.shown, "Read the empty report.");

  const finish = (turnId: string, text: string) => {
    answer = { success: true, text, turnId };
    completed(turnId);
    completed(`${turnId}-end`);
  };

  let from = server.spoken.length;
  await request("same", "Move my meeting.");
  await server.speechAfter(() => update("same", "I moved your **meeting** to Thursday."));
  assert.deepEqual(
    await spokenAfter("same text", from, () => finish("same", "I moved your meeting to Thursday")),
    ["I moved your meeting to Thursday."],
    "An update that becomes the answer is said once.",
  );

  from = server.spoken.length;
  await request("other", "Move my lunch.");
  await server.speechAfter(() => update("other", "I am moving your lunch."));
  assert.deepEqual(await spokenAfter("other text", from, () => finish("other", "Your lunch is at two.")), [
    "I am moving your lunch.",
    "Your lunch is at two.",
  ]);

  from = server.spoken.length;
  await request("again", "Move my lunch again.");
  assert.deepEqual(
    await spokenAfter("same text as an earlier request", from, () => finish("again", "I am moving your lunch.")),
    ["I am moving your lunch."],
    "Only the updates of the same request count.",
  );

  from = server.spoken.length;
  await request("in-flight", "Check the train.");
  const sayTrain = await holdSpeech(() => update("in-flight", "The train leaves at nine."));
  assert.deepEqual(
    await spokenAfter("update in flight", from, () => {
      finish("in-flight", "The train leaves at nine.");
      sayTrain("say");
    }),
    ["The train leaves at nine."],
  );

  from = server.spoken.length;
  await request("refused", "Check the bus.");
  const refuseBus = await holdSpeech(() => update("refused", "The bus leaves at ten."));
  assert.deepEqual(
    await spokenAfter("refused update", from, () => {
      finish("refused", "The bus leaves at ten.");
      refuseBus("refuse");
    }),
    ["The bus leaves at ten."],
    "The answer is said when the voice refused the update.",
  );
  assert.equal(server.answers.at(-2), "The bus leaves at ten.");

  from = server.spoken.length;
  await request("queued", "Check the ferry.");
  const sayFerry = await holdSpeech(() => update("queued", "I am checking the ferry."));
  update("queued", "The ferry leaves at noon.", 1);
  assert.deepEqual(
    await spokenAfter("queued update", from, () => {
      finish("queued", "The ferry leaves at noon.");
      sayFerry("say");
    }),
    ["I am checking the ferry.", "The ferry leaves at noon."],
  );
  assert.equal(server.answers.at(-2), "The ferry leaves at noon.");

  const prose = "You visit a new town and walk along its old harbor. ".repeat(20).trim();
  from = server.spoken.length;
  await request("prose", "Tell me about the trip.");
  await server.speechAfter(() => update("prose", prose));
  assert.deepEqual(await spokenAfter("long text", from, () => finish("prose", prose)), [prose]);

  const table = `Here are the times.\n\n| Train | Time |\n| --- | --- |\n${"| Nine | 9:15 |\n".repeat(50)}`;
  from = server.spoken.length;
  await request("table", "Show the train times.");
  await server.speechAfter(() => update("table", table));
  const tableSpoken = await spokenAfter("long text with a table", from, () => finish("table", table));
  assert.equal(tableSpoken.length, 2);
  assert.ok(tableSpoken[1]?.startsWith("Long answer: "), "The voice still tells the user about the table.");

  const journey = "The train waits for ten minutes near the river. ".repeat(100).trim();
  from = server.spoken.length;
  await request("journey", "Describe the whole journey.");
  await server.speechAfter(() => update("journey", journey));
  assert.deepEqual(await spokenAfter("text over the speech limit", from, () => finish("journey", journey)), [
    journey,
    "Summary with redacted.",
  ]);

  from = server.spoken.length;
  await request("checked", "Fix the door.");
  answer = { success: true, text: "I fixed the door.", turnId: "checked" };
  await server.speechAfter(() =>
    voice.observe({
      type: "turn-completed",
      agentId: agent.id,
      threadId: agent.threadId,
      turnId: "checked",
      status: "completed",
      continues: true,
    }),
  );
  deliveryTurn = "checked-again";
  const confirmed = "I checked again and my last answer stays correct.";
  assert.deepEqual(
    await spokenAfter("continuation that confirms the answer", from, () => finish("checked-again", confirmed)),
    ["I fixed the door.", confirmed],
    "A continuation does not hide the first answer.",
  );

  from = server.spoken.length;
  await request("failed", "Check the plane.");
  await server.speechAfter(() => update("failed", "I cannot find the plane."));
  assert.deepEqual(
    await spokenAfter("failed request", from, () => {
      answer = { success: false, text: "I cannot find the plane.", turnId: "failed" };
      completed("failed");
      completed("failed-end");
    }),
    ["I cannot find the plane.", "I cannot find the plane."],
    "A failure is always said.",
  );
  assert.deepEqual(server.notes, ["I cannot find the plane."], "Only the failure is an OpenBot note.");
  deliveryTurn = "agent-turn";

  busy = true;
  answer = null;
  const beforeWaits = server.spoken.length;
  await askWhileBusy("Which train?");
  const fast = pendingNotice();
  queuedIds.clear();
  answer = { success: true, text: "The express." };
  assert.equal(await server.speechAfter(queueChanged), "The express.");
  assert.ok(cancelledDelays.has(fast));

  answer = null;
  await askWhileBusy("Which carriage?");
  const joined = pendingNotice();
  queuedIds.clear();
  queueChanged();
  assert.ok(cancelledDelays.has(joined));

  await askWhileBusy("Which track?");
  queuedIds.clear();
  Deferred.doneUnsafe(pendingNotice(), Effect.void);
  assert.deepEqual(server.spoken.slice(beforeWaits), ["The express."]);

  await askWhileBusy("Check the platform.");
  const early = pendingNotice();
  queuedIds.clear();
  assert.equal(
    await server.speechAfter(() =>
      voice.observe({
        type: "conversation",
        snapshot: {
          agentId: agent.id,
          threadId: agent.threadId,
          revision: 2,
          activeTurnId: "agent-turn",
          messages: [
            {
              id: "msg_aae2",
              author: "assistant",
              turnId: "agent-turn",
              status: "completed",
              itemType: "commentary",
              createdAt: new Date().toISOString(),
              text: "Checking the platform.",
            },
          ],
        },
      }),
    ),
    "Checking the platform.",
  );
  assert.ok(cancelledDelays.has(early));

  await askWhileBusy("Check the arrival.");
  const overlap = pendingNotice();
  await askWhileBusy("Check the departure.");
  assert.equal(await server.speechAfter(() => Deferred.doneUnsafe(overlap, Effect.void)), queued);
  const delayCount = noticeDelays.length;
  busy = false;
  queueChanged();
  busy = true;
  queueChanged();
  await askWhileBusy("Check the connection.");
  queueChanged();
  assert.equal(noticeDelays.length, delayCount);
  queuedIds.clear();
  queueChanged();
  await askWhileBusy("Check the next service.");
  assert.equal(await server.speechAfter(() => Deferred.doneUnsafe(pendingNotice(), Effect.void)), queued);
  assert.deepEqual(server.spoken.slice(beforeWaits), ["The express.", "Checking the platform.", queued, queued]);

  queuedIds.clear();
  queueChanged();
  await askWhileBusy("Check the last service.");
  const atStop = pendingNotice();
  const beforeStop = delivered.length;
  server.userSays("Unfinished", false);
  server.handoff("unfinished", "Unfinished sentence.");
  const stopping = once(server, "stopping", { signal: AbortSignal.timeout(5_000) });
  const stopped = Effect.runPromise(voice.stop(session.sessionId, owner.memberId));
  await stopping;
  server.userSays("Unfinished sentence.");
  server.handoff("after-stop", "Ignore this.");
  Deferred.doneUnsafe(server.stopAllowed, Effect.void);
  await stopped;
  assert.ok(cancelledDelays.has(atStop));
  assert.equal(delivered.length, beforeStop);
  assert.equal(events.at(-1)?.type, "ended");
  assert.deepEqual(server.interrupted, []);

  const defaultRoute = await startAgain();
  assert.deepEqual([defaultRoute.provider, defaultRoute.model], [null, agent.model]);
  server.codexConfig = GATEWAY_CONFIG;
  const gatewayRoute = await startAgain();
  assert.deepEqual(
    [gatewayRoute.provider, gatewayRoute.model],
    ["openai", agentProviderDescriptor("codex").defaultModel],
  );
  server.codexConfig = { ...GATEWAY_CONFIG, experimental_realtime_ws_base_url: "wss://gateway.example/v1" };
  const realtimeGatewayRoute = await startAgain();
  assert.deepEqual([realtimeGatewayRoute.provider, realtimeGatewayRoute.model], [null, agent.model]);
  server.codexConfig = {
    ...GATEWAY_CONFIG,
    model_providers: { gateway: { base_url: "https://gateway.example/v1", requires_openai_auth: false } },
  };
  const keyedGatewayRoute = await startAgain();
  assert.deepEqual([keyedGatewayRoute.provider, keyedGatewayRoute.model], [null, agent.model]);
  routes.push(defaultRoute, gatewayRoute, realtimeGatewayRoute, keyedGatewayRoute);

  assert.equal(server.voiceStart && "model" in server.voiceStart, false);
  await Effect.runPromise(voice.start({ agentId: agent.id, sdp: "offer", model: "gpt-live-1.2" }, "maple", owner));
  voiceModel = { model: server.voiceStart?.model, voice: server.voiceStart?.voice };
  assert.deepEqual(voiceModel, { model: "gpt-live-1.2", voice: "maple" });

  const voiceRules = async (languages?: string[]) => {
    await Effect.runPromise(
      voice.start({ agentId: agent.id, sdp: "offer", ...(languages ? { languages } : {}) }, null, owner),
    );
    return JSON.stringify(server.voiceStart?.initialItems);
  };
  const rules = await voiceRules();
  assert.equal(await voiceRules([]), rules);
  assert.equal(await voiceRules(["qqq"]), rules);
  assert.equal(rules.includes("most used first"), false);
  assert.equal(rules.includes("Portuguese"), false);
  const thaiRules = await voiceRules(["th", "nb", "fil", "qqq", "en"]);
  assert.ok(
    thaiRules.includes("The user's languages, most used first: Thai, Norwegian Bokmål, Filipino, English."),
    thaiRules,
  );
  assert.ok(thaiRules.includes("If the user clearly speaks a different language, follow it."));
  const english = ["en", "en-US", "en-GB"];
  assert.deepEqual(liveVoiceLanguages(null, null, english), []);
  assert.deepEqual(liveVoiceLanguages(null, null, []), []);
  assert.deepEqual(liveVoiceLanguages(null, ["en"], english), ["en"]);
  assert.deepEqual(liveVoiceLanguages("en", null, english), ["en"]);
  assert.deepEqual(liveVoiceLanguages("th", null, english), ["th", "en"]);
  assert.deepEqual(liveVoiceLanguages("th", ["no", "en"], ["fr-FR"]), ["th", "no", "en"]);
  assert.deepEqual(liveVoiceLanguages(null, null, ["en-US", "de-DE", "fr", "es-419", "nb_NO", "th"]), [
    "en",
    "de",
    "fr",
    "es",
    "nb",
    "th",
  ]);

  answer = null;
  await assert.rejects(
    Effect.runPromise(voice.start({ agentId: agent.id, sdp: "offer", taskId: "task-gone" }, null, owner)),
  );
  const preparedBefore = prepared.length;
  assert.ok(sentTo.every((taskId) => taskId === null));
  await Effect.runPromise(voice.start({ agentId: agent.id, sdp: "offer", taskId: CALLED_THREAD }, null, owner));
  await request("thread-request", "Update the media page");
  assert.equal(sentTo.at(-1), CALLED_THREAD);
  assert.equal(prepared.length, preparedBefore);
  const spokenBeforeThread = server.spoken.length;
  const threadSpeech = once(server, "speech", { signal: AbortSignal.timeout(5_000) });
  voice.sayReport(agent.id, "report-1", "Report for the main chat.");
  voice.observe({
    type: "turn-completed",
    agentId: agent.id,
    threadId: agent.threadId,
    turnId: "main-turn",
    status: "completed",
  });
  voice.observe({
    type: "turn-completed",
    agentId: agent.id,
    threadId: `${CALLED_THREAD}-chat`,
    turnId: "thread-turn",
    status: "completed",
  });
  await threadSpeech;
  threadCall.push(...server.spoken.slice(spokenBeforeThread));
  assert.deepEqual(threadCall, ["Answer from the thread."]);

  async function wordsLeft(name: string, talk: () => void | Promise<void>, lost = false) {
    const { session: call } = await startAgain();
    await talk();
    await setImmediate();
    if (lost) server.emit("notification", { method: "thread/realtime/closed", params: { threadId: THREAD } });
    const before = delivered.length;
    const stopped = await Effect.runPromise(voice.stop(call.sessionId, owner.memberId));
    assert.equal(stopped.agentId, agent.id);
    assert.equal(delivered.length, before, name);
    assert.deepEqual(await Effect.runPromise(voice.stop(call.sessionId, owner.memberId)), stopped);
    assert.deepEqual(await Effect.runPromise(voice.stop(call.sessionId, "another-member")), {
      agentId: null,
      unsentWords: "",
    });
    unsentCases[name] = stopped.unsentWords;
    return stopped.unsentWords;
  }
  const promisedTasks = () => {
    server.userSays("Just listen, and log these when I am done.");
    server.voiceSays("Okay, I will log them when you are done.");
    server.userSays("Fix the pricing page.");
    server.voiceSays("Got it, I will log that.");
  };
  const promised = "Just listen, and log these when I am done. Fix the pricing page.";
  assert.equal(await wordsLeft("a promise with no request", promisedTasks), promised);
  assert.equal(await wordsLeft("a lost connection", promisedTasks, true), promised);
  assert.equal(await wordsLeft("a request that the agent has", () => request("sent-request", "Book a table.")), "");
  assert.equal(
    await wordsLeft("a goodbye after open tasks", () => {
      promisedTasks();
      server.userSays("Goodbye.");
      server.handoff("goodbye", "Goodbye.");
    }),
    promised,
  );
  assert.equal(await wordsLeft("only a goodbye", () => server.userSays("Goodbye.")), "");
  assert.equal(
    await wordsLeft("the last sentence is still open", () => server.userSays("Call the printer", false)),
    "Call the printer",
  );
  assert.equal(
    await wordsLeft("a request that is not sent yet", () => {
      server.userSays("Call the", false);
      server.handoff("open-request", "Call the printer today.");
    }),
    "Call the printer today.",
  );
  assert.equal(
    await wordsLeft("a refused request", async () => {
      sendError = new Error("The agent is gone.");
      server.userSays("Write to Tom.");
      await server.speechAfter(() => server.handoff("refused-request", "Write to Tom."));
      sendError = null;
    }),
    "Write to Tom.",
  );
  assert.equal(
    await wordsLeft(
      "a request that waits behind another one",
      () => {
        server.userSays("Book a", false);
        server.handoff("first-request", "Book a table.");
        server.handoff("second-request", "Call Ann.");
        server.handoff("repeated-request", "call Ann");
      },
      true,
    ),
    "Book a table. Call Ann.",
  );
  assert.equal(
    await wordsLeft("words after a request that is refused", async () => {
      const gate = Deferred.makeUnsafe<void>();
      sendGate = gate;
      const sending = once(server, "delivery", { signal: AbortSignal.timeout(5_000) });
      server.userSays("Write to Tom", false);
      server.handoff("gated-request", "Write to Tom");
      await sending;
      server.userSays(" and call Ann", false);
      server.userSays("Write to Tom and call Ann.");
      sendError = new Error("The agent is gone.");
      await server.speechAfter(() => Deferred.doneUnsafe(gate, Effect.void));
      sendError = null;
      sendGate = null;
    }),
    "Write to Tom and call Ann.",
  );
  const handedOver = async (request: string) => {
    const sent = once(server, "delivery", { signal: AbortSignal.timeout(5_000) });
    server.handoff(request, request);
    await sent;
    await setImmediate();
  };
  const invoice = "Send the invoice to Anna.";
  for (const [name, transcripts, left] of [
    ["with other punctuation", ["send the invoice, to Anna"], ""],
    ["after a greeting", ["Hi there.", invoice], "Hi there."],
    ["in two lines", ["Send the invoice", "to Anna."], ""],
    ["with a lead-in", ["Um, can you send the invoice to Anna?"], "Um, can you send the invoice to Anna?"],
    ["with the opposite", ["Don't send the invoice to Anna, call Tom."], "Don't send the invoice to Anna, call Tom."],
    ["with a task after it", ["Send the invoice to Anna, and call Tom."], "and call Tom."],
    ["with another person", ["Send the invoice to Ana."], "Send the invoice to Ana."],
    ["with another task", ["Send the report to Anna."], "Send the report to Anna."],
  ] as const)
    assert.equal(
      await wordsLeft(`a late transcript ${name}`, async () => {
        await handedOver(invoice);
        for (const transcript of transcripts) server.userSays(transcript);
      }),
      left,
    );
  assert.equal(
    await wordsLeft("a task like an earlier request that the voice said in other words", async () => {
      server.userSays("Could you shoot Anna the bill?");
      await handedOver(invoice);
      server.userSays("Send the report to Anna.");
    }),
    "Send the report to Anna.",
  );
  assert.equal(
    await wordsLeft("a late transcript with a new task in Chinese", async () => {
      await handedOver("把发票发给安娜");
      server.userSays("把发票发给安娜，再打电话给汤姆");
    }),
    "再打电话给汤姆",
  );
  assert.equal(
    await wordsLeft("a part of an earlier request with another meaning", async () => {
      await handedOver("Don't call Tom.");
      server.userSays("Call Tom.");
    }),
    "Call Tom.",
  );
  assert.equal(
    await wordsLeft("the opposite in the same open line", async () => {
      const sent = once(server, "delivery", { signal: AbortSignal.timeout(5_000) });
      server.userSays("Could you give Tom a ring?", false);
      server.handoff("open-line", "Call Tom.");
      await sent;
      await setImmediate();
      server.userSays(" Don't call Tom, call Anna.", false);
    }),
    "Don't call Tom, call Anna.",
  );
  assert.equal(
    await wordsLeft("a Hindi name that differs in its vowel signs", async () => {
      await handedOver("राम को बुलाओ");
      server.userSays("रीमा को बुलाओ और टॉम को ईमेल करो");
    }),
    "रीमा को बुलाओ और टॉम को ईमेल करो",
  );
  assert.equal(
    await wordsLeft("two requests before their transcript", async () => {
      await handedOver(invoice);
      await handedOver("Call Tom.");
      server.userSays("Send the invoice to Anna. Call Tom.");
      server.userSays("Fix the pricing page.");
    }),
    "Fix the pricing page.",
  );
  assert.equal(
    await wordsLeft("a new task after a request with no transcript", async () => {
      await handedOver("Book a table for two tomorrow.");
      server.userSays("Fix the pricing page.");
    }),
    "Fix the pricing page.",
  );
  assert.equal(
    await wordsLeft("a late transcript in a long call", async () => {
      await handedOver("Book a table for two tomorrow.");
      server.userSays("Book a table for two tomorrow.");
      for (let line = 1; line <= 12; line += 1) {
        server.voiceSays("Mm-hm.");
        server.userSays(`Task number ${line}.`);
      }
    }),
    Array.from({ length: 12 }, (_, line) => `Task number ${line + 1}.`).join(" "),
  );
  const longCall = await wordsLeft("a call of 60 lines", () => {
    for (let line = 1; line <= 30; line += 1) {
      server.userSays(`Task number ${line}.`);
      server.voiceSays("Mm-hm.");
    }
  });
  assert.equal(longCall, Array.from({ length: 30 }, (_, line) => `Task number ${line + 1}.`).join(" "));
  const longTask = `Rewrite the report ${"with every detail ".repeat(70)}today.`;
  assert.equal(
    await wordsLeft("a line that is too long for the prompt", async () => {
      server.userSays(longTask);
      server.voiceSays("Sure, I will pass that on.");
      await request("after-long-line", "What time is it?");
    }),
    longTask,
  );
  const masked = await wordsLeft("a saved secret", () => server.userSays("Use private-value for the login."));
  assert.ok(!masked.includes("private-value"), masked);

  for (const { message, shown } of START_ERRORS) {
    const text = await startErrorText(message);
    assert.equal(text, shown);
    startErrors.push({ message, text });
  }

  const signedInText = await refusedText();
  assert.equal(signedInText, sourceText("error.voice.live.failed", { reason: REFUSED }));
  signedOut = true;
  const signedOutText = await refusedText();
  assert.equal(signedOutText, sourceText("error.voice.live.signIn"));
  refusals.push({ signedOut: false, text: signedInText }, { signedOut: true, text: signedOutText });
} finally {
  await Effect.runPromise(voice.dispose());
}

assert.equal(server.running, false);
await mkdir(OUT, { recursive: true });
const report = {
  threadConfigIncludeEnvironmentContext: server.threadConfig?.include_environment_context,
  clientManagedHandoffs: server.managed,
  interrupted: server.interrupted,
  delivered: delivered.map(({ shown, request }) => ({ shown, request })),
  spoken: server.spoken,
  cardsSpoken,
  updateCases,
  unsentCases: Object.fromEntries(Object.entries(unsentCases).map(([name, words]) => [name, words.slice(0, 200)])),
  summaries: summaries.length,
  stopped: !server.running,
  routes: routes.map(({ provider, model }) => ({ provider, model })),
  voiceModel,
  threadCall: { sentTo: sentTo.at(-1), spoken: threadCall },
  startErrors,
  refusals,
};
await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`Live voice context request e2e passed: ${join(OUT, "report.json")}\n`);
