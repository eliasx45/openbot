// Fork steer-bug lab: a fake Antigravity CLI (ACP, steers by a second prompt, like Antigravity 1.5+).
// A prompt that holds `SLOW_START` stays silent (no update at all, as Gemini 4 Neon high on a loaded Mac did
// for 48 s on 1 Dec 2026) until the file FAKE_FIRST_UPDATE_RELEASE exists, then shows one thought and keeps
// working until a steer comes or the file FAKE_FINISH_RELEASE exists. Every prompt and update is logged.
import { existsSync, watch } from "node:fs";
import { dirname } from "node:path";
import { type AcpPeer, type AcpRequest, logEntry, serveFakeAcpAgent } from "../../provider-fakes/acp-agent";

if (process.argv.includes("--version")) {
  process.stdout.write("1.5.8\n");
  process.exit(0);
}

const MODELS = { availableModels: [{ modelId: "gemini-fake", name: "Gemini Fake" }], currentModelId: "gemini-fake" };
const open = new Map<string, AcpRequest>();
let sessions = 0;
let replies = 0;

function promptText(request: AcpRequest): string {
  return (request.params.prompt ?? [])
    .map((block) => block.text ?? "")
    .join("")
    .replace(/^[\s\S]*<\/openbot-developer-instructions>/u, "")
    .trim();
}

function afterFile(path: string | undefined): Promise<void> {
  if (!path) return Promise.resolve();
  return new Promise((released) => {
    if (existsSync(path)) return released();
    const watcher = watch(dirname(path), () => {
      if (!existsSync(path)) return;
      watcher.close();
      released();
    });
  });
}

function answer(peer: AcpPeer, request: AcpRequest): void {
  replies += 1;
  peer.reply(request, {
    stopReason: "end_turn",
    usage: { inputTokens: replies, outputTokens: 1, totalTokens: replies + 1 },
  });
}

serveFakeAcpAgent(
  {
    initialize: (request, peer) =>
      peer.reply(request, {
        protocolVersion: 1,
        agentInfo: { name: "Antigravity ACP Server", version: "1.5.8" },
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
        authMethods: [],
      }),
    "session/new": (request, peer) => {
      sessions += 1;
      peer.reply(request, { sessionId: `agy-${process.pid}-${sessions}`, models: MODELS });
    },
    "session/resume": (request, peer) => peer.reply(request, { models: MODELS }),
    "session/load": (request, peer) => peer.reply(request, { models: MODELS }),
    "session/prompt": (request, peer) => {
      const sessionId = request.params.sessionId ?? "";
      const text = promptText(request);
      const previous = open.get(sessionId);
      logEntry({ event: "prompt", at: Date.now(), sessionId, steer: previous !== undefined, text: text.slice(0, 160) });
      if (previous) {
        // Antigravity's steer: the running prompt ends and the new one carries on the same turn.
        open.delete(sessionId);
        answer(peer, previous);
        peer.update(sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } });
        peer.say(sessionId, "Got it: I read the steered message and folded it into this turn.");
        logEntry({ event: "steered-answer", at: Date.now(), sessionId });
        answer(peer, request);
        return;
      }
      if (!text.includes("SLOW_START")) {
        peer.say(sessionId, "ok");
        answer(peer, request);
        return;
      }
      open.set(sessionId, request);
      void afterFile(process.env.FAKE_FIRST_UPDATE_RELEASE).then(() => {
        if (open.get(sessionId) !== request) return;
        logEntry({ event: "first-update", at: Date.now(), sessionId });
        peer.update(sessionId, {
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "Reading the brief and planning the scenes." },
        });
        void afterFile(process.env.FAKE_FINISH_RELEASE).then(() => {
          if (open.get(sessionId) !== request) return;
          open.delete(sessionId);
          peer.say(sessionId, "Finished the slow work without any steer.");
          logEntry({ event: "finished-unsteered", at: Date.now(), sessionId });
          answer(peer, request);
        });
      });
    },
  },
  {
    onNotification: (method, params) => {
      if (method !== "session/cancel") return;
      const sessionId = params.sessionId ?? "";
      logEntry({ event: "cancel", at: Date.now(), sessionId });
      const prompt = open.get(sessionId);
      open.delete(sessionId);
      if (prompt) {
        replies += 1;
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: "2.0", id: prompt.id, result: { stopReason: "cancelled" } })}\n`,
        );
      }
    },
  },
);
