import { type AcpPeer, type AcpRequest, logEntry, serveFakeAcpAgent } from "../acp-agent";

const VERSION = process.env.FAKE_VERSION ?? "";
const NAMES_SESSION = !VERSION.startsWith("1.");
const MODEL = "opencode/fake-model";

const CONFIG_OPTIONS = [
  {
    id: "model",
    category: "model",
    type: "select",
    name: "Model",
    currentValue: MODEL,
    options: [{ value: MODEL, name: "Fake Model" }],
  },
];

type Server = NonNullable<AcpRequest["params"]["mcpServers"]>[number];

const directoryServers = new Map<string, Server>();
const sessions = new Map<string, string>();
const held = new Map<string, () => void>();
let count = 0;

async function callWhoami(sessionId: string, caller: string): Promise<string> {
  const server = directoryServers.get(sessions.get(sessionId) ?? "");
  if (!server?.url) return "no server";
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...Object.fromEntries((server.headers ?? []).map(({ name, value }) => [name, value])),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "whoami",
        arguments: {},
        ...(NAMES_SESSION ? { _meta: { "ai.opencode/sessionID": caller } } : {}),
      },
    }),
  });
  return response.text();
}

function open(request: AcpRequest, peer: AcpPeer): void {
  count += 1;
  const sessionId = `ses_${process.pid}_${count}`;
  const { cwd = "", mcpServers = [] } = request.params;
  sessions.set(sessionId, cwd);
  for (const server of mcpServers) if (server.name === "openbot") directoryServers.set(cwd, server);
  peer.reply(request, {
    sessionId,
    configOptions: CONFIG_OPTIONS,
  });
}

function prompt(request: AcpRequest, peer: AcpPeer): void {
  const sessionId = request.params.sessionId ?? "";
  const text = (request.params.prompt ?? []).map((block) => block.text ?? "").join("");
  const finish = (reply: string) => {
    peer.say(sessionId, reply);
    peer.reply(request, { stopReason: "end_turn" });
  };
  if (text.includes("count tokens") || text.startsWith("/compact")) {
    peer.say(sessionId, "Done.");
    if (text.includes("with a window"))
      peer.update(sessionId, { sessionUpdate: "usage_update", used: 500, size: 8_000 });
    peer.reply(request, {
      stopReason: "end_turn",
      usage: text.includes("too many")
        ? { inputTokens: 300_000, outputTokens: 50, totalTokens: 300_050 }
        : { inputTokens: 900, cachedReadTokens: 100, outputTokens: 50, totalTokens: 1_050 },
    });
    return;
  }
  if (text.includes("hold")) {
    held.set(sessionId, () => peer.reply(request, { stopReason: "cancelled" }));
    logEntry({ event: "held", sessionId });
    return;
  }
  const child = `${sessionId}_child`;
  const fromChild = text.includes("subagent");
  if (fromChild && NAMES_SESSION)
    peer.notify("opencode/session/child_update", {
      rootSessionId: sessionId,
      parentSessionId: sessionId,
      childSessionId: child,
      depth: 1,
      title: "check",
      type: "status",
      status: "created",
    });
  setImmediate(() => void callWhoami(sessionId, fromChild ? child : sessionId).then(finish, String));
}

serveFakeAcpAgent(
  {
    initialize: (request, peer) =>
      peer.reply(request, {
        protocolVersion: 1,
        agentInfo: { name: "OpenCode", version: VERSION },
        agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, resume: {} } },
        authMethods: [],
      }),
    "session/new": open,
    "session/set_config_option": (request, peer) => peer.reply(request, { configOptions: CONFIG_OPTIONS }),
    "session/prompt": prompt,
  },
  {
    onNotification: (method, params) => {
      if (method !== "session/cancel") return;
      held.get(params.sessionId ?? "")?.();
      held.delete(params.sessionId ?? "");
    },
  },
);
