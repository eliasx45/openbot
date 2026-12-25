import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  COMPUTER_USE_MCP_SERVER_ID,
  COMPUTER_USE_MCP_SERVER_NAME,
  GITHUB_CONNECTOR_MCP_SERVER_ID,
  GITHUB_CONNECTOR_MCP_SERVER_NAME,
  type McpServerConfig,
} from "@openbot/contracts/ipc";
import { matchingSourceKeys, sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { userErrorMessage } from "@openbot/user-errors";
import { Effect } from "effect";
import { McpGateway } from "../src/backend/agent/mcp-gateway";
import type { AgentClient } from "../src/backend/agent-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import {
  acpMcpServers,
  codexMcpServers,
  type McpEndpointSource,
  type McpServerDrop,
  usableMcpServer,
} from "../src/backend/mcp-provider-shapes";
import { McpServerStore } from "../src/backend/mcp-server-store";
import { OpenBotDatabase } from "../src/backend/openbot-database";
import { NO_PROVIDER_CREDENTIALS, requireProviderDriver } from "../src/backend/provider-drivers";
import { installFakeAgent, runTurn, startThread, stopClients } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/mcp-start-alert-e2e");
const FALLBACK = "The agent could not continue. Try again.";
const LONGEST_NAME = "N".repeat(INPUT_LIMITS.mcpServerName);

interface Alert {
  code: string;
  text: string;
  shown: string;
  keys: readonly string[];
}

const root = await mkdtemp(join(tmpdir(), "openbot-mcp-start-alert-e2e-"));
const report: { passed: boolean; alerts: Record<string, Alert>; error?: string } = { passed: false, alerts: {} };
const clients: AgentClient[] = [];
const database = new OpenBotDatabase(join(root, "data"));
let gateway: McpGateway | undefined;

function server(name: string, over: Partial<McpServerConfig> = {}): McpServerConfig {
  return {
    id: name,
    name,
    transport: "stdio",
    enabled: true,
    command: process.execPath,
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url: "",
    headers: [],
    ...over,
  };
}

const usable = (config: McpServerConfig, endpoint?: McpEndpointSource) =>
  runCauseEffect(usableMcpServer(config, undefined, endpoint));

const startFailure = (name: string, detail: string): McpServerDrop[] => [{ name, reason: "failed_to_start", detail }];

async function dropsOf(name: string): Promise<Record<string, McpServerDrop[]>> {
  const plain = await usable(server(name));
  const inFolder = await usable(server(name, { workingDirectory: root }));
  const refused = await usable(server(name, { transport: "http", url: "http://127.0.0.1:1/mcp", command: "" }), () =>
    Effect.succeed({ error: sourceText("error.backend.mcpOAuthProxyUnavailable") }),
  );
  return {
    mcpServerProgramNotFoundForProvider: codexMcpServers([
      await usable(server(name, { command: "node /home/me/missing/index.js" })),
    ]).dropped,
    mcpServerNameConflictForProvider: codexMcpServers([plain, plain]).dropped,
    mcpServerWorkingDirectoryForProvider: acpMcpServers([inFolder]).dropped,
    mcpServerWorkingDirectoryConfinedForProvider: acpMcpServers([inFolder], [], undefined, "confined").dropped,
    mcpServerOverLimitForProvider: acpMcpServers([plain], [], undefined, "none", 0).dropped,
    mcpServerConnectionForProvider: codexMcpServers([refused]).dropped,
    mcpServerFailedForProvider: startFailure(
      name,
      sourceText("error.backend.mcpServerFailedToStart", { reason: "spawn /home/me/server ENOENT" }),
    ),
    mcpServerToolSchemaUnsupported: startFailure(
      name,
      sourceText("error.backend.mcpToolSchemaRefused", { tool: "search" }),
    ),
    mcpServerTimedOutInProvider: startFailure(
      name,
      sourceText("error.backend.mcpServerStartAbandoned", { provider: "Gemini" }),
    ),
  };
}

async function geminiDrops(failing: McpServerConfig): Promise<McpServerDrop[]> {
  const executable = join(root, failing.name, "bin", "antigravity");
  const workspace = join(root, failing.name, "workspace");
  await mkdir(workspace, { recursive: true });
  await installFakeAgent(executable, "antigravity-mcp-load-failure", {
    FAKE_LOG: join(root, `${failing.name}.jsonl`),
    FAKE_STDOUT_FIRST: "1",
    FAKE_FAILING_SERVER: failing.name,
  });
  const drops: McpServerDrop[] = [];
  const client = requireProviderDriver("antigravity").createClient(
    { executable, version: "1.5.4", source: "managed" },
    20_000,
    {
      apiKey: () => null,
      customProviders: () => [],
      mcpServers: () => [failing],
      reportMcpDrops: (_provider, dropped) => drops.push(...dropped),
    },
  );
  clients.push(client);
  client.start();
  const thread = await startThread(client, { cwd: workspace });
  const turn = await runTurn(client, thread, { text: "Reply with OK only.", timeoutMs: 30_000 });
  assert.equal(turn.reply, "OK", `The turn answers without ${failing.name}.`);
  return drops;
}

try {
  process.env.GEMINI_HOME = join(root, "gemini");
  await runCauseEffect(database.initialize());
  const logger = createOpenBotLogger("mcp-start-alert", () => undefined);
  const store = new McpServerStore(database, logger);
  const sent: { code: string; text: string }[] = [];
  const opened = new McpGateway({
    servers: store,
    credentials: NO_PROVIDER_CREDENTIALS,
    computerUseMcpServer: () => null,
    logger,
    hooks: {
      emitError: (code, error) => sent.push({ code, text: String(error) }),
      refreshAllAgentRuntimes: () => Effect.void,
    },
  });
  gateway = opened;
  const alertOf = (label: string, drops: readonly McpServerDrop[]): Alert => {
    assert.equal(drops.length, 1, `${label} drops one server.`);
    sent.length = 0;
    opened.reportDrops("antigravity", drops);
    assert.equal(sent.length, 1, `${label} shows one alert.`);
    const { code, text } = sent[0] ?? { code: "", text: "" };
    const alert = { code, text, shown: userErrorMessage(text, FALLBACK), keys: matchingSourceKeys(text) };
    report.alerts[label] = alert;
    return alert;
  };

  for (const name of ["Files", LONGEST_NAME]) {
    for (const [key, drops] of Object.entries(await dropsOf(name))) {
      const alert = alertOf(`${key} ${name.length}`, drops);
      assert.equal(alert.code, "mcp_server_not_started");
      assert.deepEqual(alert.keys, [`error.backend.${key}`], "The alert is one catalog text.");
      assert.ok(alert.shown.includes(name), `The alert for ${key} names the app.`);
      assert.doesNotMatch(alert.text, /\/home\/|ENOENT/u, "The alert has no raw cause.");
    }
  }

  const computerUse = alertOf(
    "computer use",
    await geminiDrops(server(COMPUTER_USE_MCP_SERVER_NAME, { id: COMPUTER_USE_MCP_SERVER_ID })),
  );
  assert.equal(computerUse.code, "antigravity_computer_use_not_started");
  assert.deepEqual(computerUse.keys, ["error.backend.computerUseNotStarted"]);

  const gitHub = await geminiDrops(
    server(GITHUB_CONNECTOR_MCP_SERVER_NAME, {
      id: GITHUB_CONNECTOR_MCP_SERVER_ID,
      transport: "http",
      url: "https://github.example/mcp",
      command: "",
    }),
  );
  assert.deepEqual(alertOf("connected GitHub", gitHub).keys, ["error.backend.githubToolsNotStarted"]);

  await runCauseEffect(opened.save({ config: server(GITHUB_CONNECTOR_MCP_SERVER_NAME, { id: "" }) }));
  assert.deepEqual(
    alertOf(
      "own GitHub server",
      gitHub.map((drop) => ({ ...drop, detail: `${drop.detail} ` })),
    ).keys,
    ["error.backend.mcpServerFailedForProvider"],
    "A saved server with the name github keeps the text for saved servers.",
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await stopClients(clients);
  if (gateway) await runCauseEffect(gateway.close());
  database.close();
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
