import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type AcpHandler, type AcpRequest, logEntry, serveFakeAcpAgent } from "../acp-agent";

const FAILING_SERVER = process.env.FAKE_FAILING_SERVER ?? "higgsfield";
const SILENT_SERVER = "silent";
const PRELOAD_LIMIT_MS = 5_000;
let waitsForSilentServer = false;
const names = new Map<string, string[]>();
let sessions = 0;
const MODELS = {
  availableModels: [{ modelId: "gemini-3-flash", name: "Gemini 3 Flash" }],
  currentModelId: "gemini-3-flash",
};

const failure = (name: string) =>
  `The MCP server '${name}' failed to initialize: calling "initialize": sending "initialize": Unauthorized. Fix the MCP server, or remove it from your configuration and start a new session, to continue.`;

function record(request: AcpRequest, sessionId: string): void {
  const servers = (request.params.mcpServers ?? []).map((server) => server.name);
  names.set(sessionId, servers);
  waitsForSilentServer ||= servers.includes(SILENT_SERVER);
  logEntry({ method: request.method, sessionId, names: servers, pid: process.pid });
}

const resume: AcpHandler = (request, peer) => {
  record(request, request.params.sessionId ?? "");
  peer.reply(request, { models: MODELS });
};

serveFakeAcpAgent({
  initialize: (request, peer) => {
    peer.reply(request, {
      protocolVersion: 1,
      authMethods: [],
      agentInfo: { name: "antigravity", version: process.env.FAKE_VERSION ?? "1.5.4" },
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } },
    });
  },
  "session/new": (request, peer) => {
    sessions += 1;
    const sessionId = `s-${process.pid}-${sessions}`;
    record(request, sessionId);
    const reply = () => peer.reply(request, { sessionId, models: MODELS });
    if (waitsForSilentServer) setTimeout(reply, PRELOAD_LIMIT_MS);
    else reply();
  },
  "session/resume": resume,
  "session/load": resume,
  "session/prompt": (request, peer) => {
    const sessionId = request.params.sessionId ?? "";
    const text = (request.params.prompt ?? []).map((block) => block.text ?? "").join("");
    const failed = text.includes("fail cloudflare")
      ? "cloudflare"
      : names.get(sessionId)?.includes(FAILING_SERVER)
        ? FAILING_SERVER
        : null;
    logEntry({ method: request.method, sessionId, failed, waits: waitsForSilentServer, pid: process.pid });
    if (!failed) {
      if (text.includes("start the dev server"))
        peer.update(sessionId, {
          sessionUpdate: "tool_call",
          toolCallId: "tool-daemon",
          title: "npm run dev",
          kind: "execute",
          status: "in_progress",
          rawInput: { CommandLine: "npm run dev", IsDaemon: true },
        });
      peer.say(sessionId, "OK");
      peer.reply(request, { stopReason: "end_turn" });
      return;
    }
    if (process.env.FAKE_STDOUT_FIRST) {
      peer.say(sessionId, failure(failed));
      peer.reply(request, { stopReason: "end_turn" });
      process.stderr.write(`E Antigravity SDK error processing prompt for session ${sessionId}\n`);
      return;
    }
    process.stderr.write(`E Antigravity SDK error processing prompt for session ${sessionId}\n`);
    const release = join(process.env.FAKE_RELEASE ?? "", sessionId);
    const answer = setInterval(() => {
      if (!existsSync(release)) return;
      clearInterval(answer);
      rmSync(release);
      peer.say(sessionId, failure(failed));
      peer.reply(request, { stopReason: "end_turn" });
    }, 10);
  },
});
