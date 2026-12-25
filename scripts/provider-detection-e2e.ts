import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type AgentModelOption, detectedModelServerKey, isDiscoverModelsResult } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { creationModel, startingModel } from "../src/backend/agent/model-choice";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { type CustomProviderCipher, CustomProviderStore } from "../src/main/custom-provider-store";
import { probeModels } from "../src/main/model-server-probe";
import { ModelReleaseCatalog } from "../src/main/model-visibility";
import { createProviderDetection } from "../src/main/provider-detection";
import { ProviderDetectionSettingsStore } from "../src/main/provider-detection-settings-store";

const OUT = resolve(import.meta.dirname, "../.openbot-build/provider-detection-e2e");
const KEY = "sk-e2e-endpoint-key";
const HEADER = { name: "X-Team", value: "e2e-header-value" };

interface Seen {
  chatCheckBytes?: string | undefined;
  path: string;
  authorization: string | null;
  team: string | null;
}

interface FakeServer {
  baseUrl: string;
  seen: Seen[];
  close: () => Promise<void>;
}

interface ListedModel {
  id: string;
  object?: string;
  modalities?: { input?: string[] | string; output?: string[] };
  limit?: { context?: number; output?: number };
  context_length?: number;
  architecture?: { input_modalities: string[]; output_modalities?: string[] };
  top_provider?: { max_completion_tokens: number };
  max_model_len?: number;
  supports_image_input?: boolean | string;
}

async function fakeServer(
  models: (string | ListedModel)[],
  redirectTo?: string,
  answers?: readonly string[],
  refused?: readonly string[],
  hanging?: readonly string[],
): Promise<FakeServer> {
  const seen: Seen[] = [];
  const server: Server = createServer((request: IncomingMessage, response) => {
    seen.push({
      ...(request.method === "POST" ? { chatCheckBytes: request.headers["content-length"] } : {}),
      path: request.url ?? "",
      authorization: request.headers.authorization ?? null,
      team: typeof request.headers["x-team"] === "string" ? request.headers["x-team"] : null,
    });
    if (redirectTo) {
      response.writeHead(302, { location: `${redirectTo}/models` }).end();
      return;
    }
    if (hanging?.includes(request.url ?? "")) return;
    if (refused?.includes(request.url ?? "")) {
      response.writeHead(401, { "content-type": "application/json" }).end('{"message":"bad key"}');
      return;
    }
    if (answers && !answers.includes(request.url ?? "")) {
      response.writeHead(404, { "content-type": "application/json" }).end('{"message":"not found"}');
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    const data = models.map((model) => (typeof model === "string" ? { id: model, object: "model" } : model));
    response.end(JSON.stringify({ object: "list", data }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object", "The fake server listens on a port.");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    seen,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

async function fakeOllama(
  listed: ListedModel[],
  capabilities: Record<string, string[] | null>,
  hangingModels: readonly string[] = [],
): Promise<FakeServer> {
  const seen: Seen[] = [];
  const server: Server = createServer((request: IncomingMessage, response) => {
    seen.push({ path: request.url ?? "", authorization: request.headers.authorization ?? null, team: null });
    if (request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: listed }));
      return;
    }
    if (request.url === "/api/version") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version: "0.12.0" }));
      return;
    }
    if (request.url === "/api/show" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      request.on("end", () => {
        const asked = String(JSON.parse(body).model);
        if (hangingModels.includes(asked)) return;
        const found = Object.hasOwn(capabilities, asked) ? capabilities[asked] : undefined;
        if (found === undefined) {
          response.writeHead(404, { "content-type": "application/json" }).end('{"error":"model not found"}');
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(found === null ? { modelfile: "" } : { capabilities: found }));
      });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object", "The fake Ollama server listens on a port.");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    seen,
    close: () =>
      new Promise((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}

interface Report {
  passed: boolean;
  ollamaInputs?: unknown;
  ollamaShowHangMs?: number;
  scan?: {
    servers: { id: string; baseUrl: string; models: number }[];
    redirectFollowed: boolean;
    scanSentKey: boolean;
    agentFound: string;
    agentStarted: boolean;
  };
  catalogLimits?: unknown;
  tornCatalog?: unknown;
  edit?: {
    keyKeptOnEdit: boolean;
    ciphertextUnchanged: boolean;
    storedKeyReachedSameOrigin: boolean;
    storedKeyReachedOtherOrigin: boolean;
    newAddressWithKeptKeyRefused: boolean;
  };
  headers?: Record<string, boolean>;
  disabled?: { requestsSent: number; savedAcrossRestart: boolean };
  versionedAddress?: Record<string, string | undefined>;
  catalog?: unknown[];
  firstModels?: Record<string, string | undefined>;
}

const cipher: CustomProviderCipher = {
  canPersist: () => true,
  encrypt: (value) => Buffer.from(Buffer.from(value, "utf8").map((byte) => byte ^ 0x5a)),
  decrypt: (value) => Buffer.from(value.map((byte) => byte ^ 0x5a)).toString("utf8"),
};

const root = await mkdtemp(join(tmpdir(), "openbot-provider-detection-e2e-"));
const report: Report = { passed: false };
const servers: FakeServer[] = [];

const detections: Effect.Success<ReturnType<typeof createProviderDetection>>[] = [];
try {
  const primary = await fakeServer(["llama-3.1-8b", "qwen2.5-coder"]);
  const other = await fakeServer(["other-model"]);
  const redirecting = await fakeServer([], primary.baseUrl);
  const catalog = await fakeServer([
    { id: "gateway-speaker", modalities: { output: ["audio"] } },
    { id: "router-vectors", architecture: { input_modalities: ["text"], output_modalities: ["embeddings"] } },
    {
      id: "gateway-vision",
      modalities: { input: ["text", "image", "pdf"] },
      limit: { context: 200_000, output: 32_000 },
    },
    {
      id: "router-model",
      context_length: 131_072,
      architecture: { input_modalities: ["text", "file"] },
      top_provider: { max_completion_tokens: 65_536 },
    },
    {
      id: "router-full-cap",
      context_length: 163_840,
      modalities: {},
      architecture: { input_modalities: ["text", "image"] },
      top_provider: { max_completion_tokens: 163_840 },
    },
    { id: "vllm-model", object: "model", max_model_len: 32_768 },
    { id: "text-only", modalities: { input: ["text"] } },
    { id: "odd-model", context_length: 12, limit: { output: 4_096 }, modalities: { input: "image" } },
    { id: "flag-vision", context_length: 262_144, supports_image_input: true },
    { id: "flag-text", context_length: 131_072, supports_image_input: false },
    { id: "flag-under-list", modalities: { input: ["text", "pdf"] }, supports_image_input: true },
    { id: "flag-over-odd-list", modalities: { input: "text" }, supports_image_input: true },
    { id: "odd-flag", supports_image_input: "true" },
    "bare-model",
  ]);
  servers.push(primary, other, redirecting, catalog);

  const settings = new ProviderDetectionSettingsStore(join(root, "openbot-provider-detection-v1.json"));
  await runCauseEffect(settings.load());
  const endpoints = new CustomProviderStore({ path: join(root, "custom-providers.json"), cipher });
  await runCauseEffect(endpoints.load());
  const detection = await Effect.runPromise(
    createProviderDetection({
      settings,
      customProviders: endpoints,
      customAgents: { configs: () => [] },
      probe: probeModels,
    }),
  );
  detections.push(detection);

  const agentFolder = join(root, "tools");
  const marker = join(root, "started");
  await mkdir(agentFolder);
  await writeFile(join(agentFolder, "goose"), `#!/bin/sh\ntouch "${marker}"\n`);
  await chmod(join(agentFolder, "goose"), 0o755);
  await runCauseEffect(
    settings.set({
      enabled: true,
      addresses: [primary.baseUrl, redirecting.baseUrl],
      folders: [agentFolder],
      hiddenIds: [],
    }),
  );
  const found = await Effect.runPromise(detection.scanModelServers());
  const row = found.find((server) => server.baseUrl === primary.baseUrl);
  assert.ok(row, "The listed address is found.");
  assert.deepEqual(
    row.models.map((model) => model.id),
    ["llama-3.1-8b", "qwen2.5-coder"],
  );
  assert.ok(!found.some((server) => server.baseUrl === redirecting.baseUrl), "A redirect is not a server.");
  assert.deepEqual(
    primary.seen.map((entry) => entry.path),
    ["/v1/models", "/api/version"],
    "The redirect target gets only the direct requests.",
  );
  assert.ok(
    primary.seen.every((entry) => entry.authorization === null),
    "A scan sends no key.",
  );
  const agents = await Effect.runPromise(detection.scanAgents());
  const goose = agents.find((agent) => agent.command === join(agentFolder, "goose"));
  assert.ok(goose, "The agent in the listed folder is found.");
  await assert.rejects(stat(marker), { code: "ENOENT" }, "The scan does not start the agent.");
  report.scan = {
    servers: found.map((server) => ({ id: server.id, baseUrl: server.baseUrl, models: server.models.length })),
    redirectFollowed: false,
    scanSentKey: false,
    agentFound: goose.name,
    agentStarted: false,
  };

  await runCauseEffect(
    endpoints.save({
      id: row.id,
      name: "Local server",
      baseUrl: row.baseUrl,
      apiKey: KEY,
      headers: [HEADER],
      models: [{ id: "llama-3.1-8b", name: "llama-3.1-8b" }],
    }),
  );
  const envelope = await readFile(join(root, "custom-providers.json"), "utf8");
  assert.ok(!envelope.includes(KEY) && !envelope.includes(HEADER.value), "The file holds no plain key or header.");
  const cipherBefore = JSON.parse(envelope).providers[0].secret;

  await runCauseEffect(
    endpoints.update({
      id: row.id,
      name: "Local server",
      baseUrl: row.baseUrl,
      models: [
        { id: "llama-3.1-8b", name: "llama-3.1-8b" },
        { id: "qwen2.5-coder", name: "qwen2.5-coder" },
      ],
    }),
  );
  const edited = endpoints.list().find((summary) => summary.id === row.id);
  assert.equal(edited?.models.length, 2);
  assert.equal(edited?.hasApiKey, true);
  const cipherAfter = JSON.parse(await readFile(join(root, "custom-providers.json"), "utf8")).providers[0].secret;
  assert.deepEqual(cipherAfter, cipherBefore, "A kept key keeps its ciphertext.");

  await Effect.runPromise(
    detection.discoverModels({ baseUrl: row.baseUrl, apiKey: null, headers: [], savedProviderId: row.id }),
  );
  const loaded = primary.seen.at(-1);
  assert.equal(loaded?.authorization, `Bearer ${KEY}`);
  assert.equal(loaded?.team, null, "A removed header row is not sent.");

  await Effect.runPromise(
    detection.discoverModels({ baseUrl: other.baseUrl, apiKey: null, headers: [], savedProviderId: row.id }),
  );
  assert.equal(other.seen.at(-1)?.authorization, null, "Another origin gets no stored key.");
  assert.equal(other.seen.at(-1)?.team, null, "Another origin gets no stored header.");
  await assert.rejects(
    runCauseEffect(endpoints.update({ id: row.id, name: "Local server", baseUrl: other.baseUrl, models: [] })),
    "A new address with a kept key is refused.",
  );
  const savedHeaders = endpoints.list().find((summary) => summary.id === row.id)?.headerNames;
  assert.deepEqual(savedHeaders, [HEADER.name], "The list names the saved header.");
  const editBase = { id: row.id, name: "Local server", baseUrl: row.baseUrl, models: edited?.models ?? [] };
  await runCauseEffect(endpoints.update({ ...editBase, headers: [{ name: HEADER.name, value: null }] }));
  const cipherKept = JSON.parse(await readFile(join(root, "custom-providers.json"), "utf8")).providers[0].secret;
  assert.deepEqual(cipherKept, cipherBefore, "Kept headers keep the ciphertext.");
  await Effect.runPromise(
    detection.discoverModels({
      baseUrl: row.baseUrl,
      apiKey: null,
      headers: [{ name: HEADER.name, value: "" }],
      savedProviderId: row.id,
    }),
  );
  assert.equal(primary.seen.at(-1)?.team, HEADER.value, "A kept header row loads models with the saved value.");
  await Effect.runPromise(
    detection.discoverModels({
      baseUrl: other.baseUrl,
      apiKey: null,
      headers: [{ name: HEADER.name, value: "" }],
      savedProviderId: row.id,
    }),
  );
  assert.equal(other.seen.at(-1)?.team, null, "Another origin gets no kept header value.");
  await assert.rejects(
    runCauseEffect(
      endpoints.update({
        ...editBase,
        baseUrl: other.baseUrl,
        apiKey: "sk-new",
        headers: [{ name: HEADER.name, value: null }],
      }),
    ),
    "A new address with a kept header is refused.",
  );
  await assert.rejects(
    runCauseEffect(endpoints.update({ ...editBase, headers: [{ name: "X-Unknown", value: null }] })),
    "A kept value for a name that is not saved is refused.",
  );
  await runCauseEffect(
    endpoints.update({
      ...editBase,
      headers: [
        { name: HEADER.name, value: null },
        { name: "X-Extra", value: "extra-value" },
      ],
    }),
  );
  await runCauseEffect(endpoints.update({ ...editBase, headers: [{ name: "X-Extra", value: null }] }));
  const afterRemove = endpoints.configs().find((config) => config.id === row.id);
  assert.deepEqual(
    afterRemove?.headers,
    [{ name: "X-Extra", value: "extra-value" }],
    "A removed row removes its header.",
  );
  assert.equal(afterRemove?.apiKey, KEY, "A header edit keeps the key.");
  const reopened = new CustomProviderStore({ path: join(root, "custom-providers.json"), cipher });
  await runCauseEffect(reopened.load());
  assert.deepEqual(reopened.list().find((summary) => summary.id === row.id)?.headerNames, ["X-Extra"]);
  await runCauseEffect(endpoints.update({ ...editBase, headers: [] }));
  assert.deepEqual(endpoints.list().find((summary) => summary.id === row.id)?.headerNames, [], "No rows clear them.");
  assert.equal(endpoints.configs().find((config) => config.id === row.id)?.apiKey, KEY);
  report.headers = {
    namesListed: true,
    keptCiphertextUnchanged: true,
    keptValueReachedSameOrigin: true,
    keptValueReachedOtherOrigin: false,
    newAddressWithKeptHeaderRefused: true,
    unknownKeptNameRefused: true,
    removedRowRemoved: true,
    namesSurviveReload: true,
    emptyListClears: true,
  };
  report.edit = {
    keyKeptOnEdit: true,
    ciphertextUnchanged: true,
    storedKeyReachedSameOrigin: true,
    storedKeyReachedOtherOrigin: false,
    newAddressWithKeptKeyRefused: true,
  };

  const listed = await Effect.runPromise(
    detection.discoverModels({ baseUrl: catalog.baseUrl, apiKey: null, headers: [] }),
  );
  report.catalog = listed.models;
  assert.ok(isDiscoverModelsResult(listed), "The preload decoder accepts the list.");
  assert.deepEqual(listed.models, [
    { id: "gateway-vision", inputs: ["image", "pdf"], contextWindow: 200_000, maxOutput: 32_000 },
    { id: "router-model", inputs: ["pdf"], contextWindow: 131_072, maxOutput: 65_536 },
    { id: "router-full-cap", inputs: ["image"], contextWindow: 163_840 },
    { id: "vllm-model", contextWindow: 32_768 },
    { id: "text-only", inputs: [] },
    { id: "odd-model" },
    { id: "flag-vision", inputs: ["image"], contextWindow: 262_144 },
    { id: "flag-text", inputs: [], contextWindow: 131_072 },
    { id: "flag-under-list", inputs: ["pdf"] },
    { id: "flag-over-odd-list", inputs: ["image"] },
    { id: "odd-flag" },
    { id: "bare-model" },
    { id: "gateway-speaker" },
    { id: "router-vectors", inputs: [] },
  ]);

  const option = (id: string): AgentModelOption => ({
    provider: "opencode",
    id,
    name: id,
    description: "",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["medium"],
  });
  const relayModels = ["speech-relay/byteplus-asr", "speech-relay/openai/whisper-1", "speech-relay/gpt-6-astra"].map(
    option,
  );
  const speechOnly = relayModels.slice(0, 2);
  const automatic = { provider: "opencode", model: null } as const;
  report.firstModels = {
    automatic: startingModel("opencode", relayModels, automatic)?.id,
    providerOnly: creationModel({ provider: "opencode" }, relayModels)?.model.id,
    savedByHand: startingModel("opencode", relayModels, { provider: "opencode", model: "speech-relay/byteplus-asr" })
      ?.id,
    speechOnly: startingModel("opencode", speechOnly, automatic)?.id,
  };
  assert.deepEqual(report.firstModels, {
    automatic: "speech-relay/gpt-6-astra",
    providerOnly: "speech-relay/gpt-6-astra",
    savedByHand: "speech-relay/byteplus-asr",
    speechOnly: "speech-relay/byteplus-asr",
  });

  const cache = join(root, "cache");
  const copy = join(cache, "opencode", "models.json");
  await mkdir(join(cache, "opencode"), { recursive: true });
  await writeFile(
    copy,
    JSON.stringify({
      google: { models: { "gemini-3.8-flash": { limit: { context: 1_048_576, output: 65_536 } } } },
      "relay-a": { models: { "gemini-3.8-flash": { limit: { context: 200_000, output: 8_000 } } } },
      "relay-b": { models: { "vendor/big.model": { limit: { context: 1_000_000, output: 64_000 } } } },
      "relay-c": { models: { "big-model": { limit: { context: 1_000_000, output: 64_000 } } } },
      "relay-d": { models: { "big-model": { limit: { context: 128_000, output: 8_000 } } } },
      "relay-e": { models: { "full-cap": { limit: { context: 200_000, output: 200_000 } } } },
    }),
  );
  const later = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await utimes(copy, later, later);
  const namesOnly = await fakeServer([
    "proxy/google/gemini-3.8-flash",
    "Big.Model",
    "full-cap",
    "unknown-model",
    { id: "local/big-model", context_length: 32_768 },
  ]);
  servers.push(namesOnly);
  const withCatalog = await Effect.runPromise(
    createProviderDetection({
      settings,
      customProviders: endpoints,
      customAgents: { configs: () => [] },
      probe: probeModels,
      catalog: new ModelReleaseCatalog({ XDG_CACHE_HOME: cache }, root),
    }),
  );
  detections.push(withCatalog);
  const filled = await Effect.runPromise(
    withCatalog.discoverModels({ baseUrl: namesOnly.baseUrl, apiKey: null, headers: [] }),
  );
  report.catalogLimits = filled.models;
  assert.ok(isDiscoverModelsResult(filled), "The preload decoder accepts the filled list.");
  assert.deepEqual(filled.models, [
    { id: "proxy/google/gemini-3.8-flash", contextWindow: 1_048_576, maxOutput: 65_536 },
    { id: "Big.Model", contextWindow: 1_000_000, maxOutput: 64_000 },
    { id: "full-cap", contextWindow: 200_000 },
    { id: "unknown-model" },
    { id: "local/big-model", contextWindow: 32_768 },
  ]);

  await writeFile(copy, '{"google": {"models": {"gemini-3.8-fl');
  const afterTear = new Date(later.getTime() + 60 * 1000);
  await utimes(copy, afterTear, afterTear);
  const torn = await Effect.runPromise(
    withCatalog.discoverModels({ baseUrl: namesOnly.baseUrl, apiKey: null, headers: [] }),
  );
  report.tornCatalog = torn.models;
  assert.deepEqual(torn.models, [
    { id: "proxy/google/gemini-3.8-flash" },
    { id: "Big.Model" },
    { id: "full-cap" },
    { id: "unknown-model" },
    { id: "local/big-model", contextWindow: 32_768 },
  ]);

  const ollama = await fakeOllama(
    [
      { id: "gpt-oss:latest", object: "model" },
      { id: "llava:latest", object: "model" },
      { id: "old-model:latest", object: "model" },
      { id: "missing:latest", object: "model" },
      { id: "listed-text:latest", modalities: { input: ["text"] } },
    ],
    {
      "gpt-oss:latest": ["completion", "tools", "thinking"],
      "llava:latest": ["completion", "vision"],
      "old-model:latest": null,
      "listed-text:latest": ["completion", "vision"],
    },
  );
  const hanging = await fakeOllama(
    [
      { id: "gpt-oss:latest", object: "model" },
      { id: "slow:latest", object: "model" },
    ],
    { "gpt-oss:latest": ["completion"], "slow:latest": ["completion", "vision"] },
    ["slow:latest"],
  );
  servers.push(ollama, hanging);
  const ollamaModels = await Effect.runPromise(
    detection.discoverModels({ baseUrl: ollama.baseUrl, apiKey: null, headers: [] }),
  );
  report.ollamaInputs = ollamaModels.models;
  assert.ok(isDiscoverModelsResult(ollamaModels), "The preload decoder accepts the Ollama list.");
  assert.deepEqual(ollamaModels.models, [
    { id: "gpt-oss:latest", inputs: [] },
    { id: "llava:latest", inputs: ["image"] },
    { id: "old-model:latest" },
    { id: "missing:latest" },
    { id: "listed-text:latest", inputs: [] },
  ]);
  assert.ok(
    !ollama.seen.some((entry) => entry.path === "/api/show" && entry.authorization !== null),
    "A discovery with no key sends no key to /api/show.",
  );
  const hangStarted = Date.now();
  const hangingModels = await Effect.runPromise(
    probeModels({ baseUrl: hanging.baseUrl, apiKey: null, headers: [] }, 1_000),
  );
  report.ollamaShowHangMs = Date.now() - hangStarted;
  assert.deepEqual(
    hangingModels,
    [{ id: "gpt-oss:latest", inputs: [] }, { id: "slow:latest" }],
    "A slow /api/show keeps the model list and the answers that came in time.",
  );
  assert.ok(report.ollamaShowHangMs < 1_500, "A slow /api/show ends at the discovery timeout.");

  const chatAtVersion = ["/models", "/v1/models", "/v1/chat/completions"];
  const bothPaths = await fakeServer(["root-and-v1"], undefined, chatAtVersion);
  const versionOnly = await fakeServer(["v1-only"], undefined, ["/v1/models", "/v1/chat/completions"]);
  const chatAtRoot = await fakeServer(["agent-model"], undefined, ["/v1/models", "/chat/completions"]);
  const listAtVersion = ["/v1/models", "/v1/chat/completions", "/chat/completions"];
  const listOnlyAtVersion = await fakeServer(["v1-list"], undefined, listAtVersion);
  const hangingRoot = await fakeServer(["slow-root"], undefined, listAtVersion, [], ["/models"]);
  const chatAtBoth = await fakeServer(["mirrored"], undefined, [...chatAtVersion, "/chat/completions"]);
  const rootOnly = await fakeServer(["root-only"], undefined, ["/models"]);
  const hiddenServer = await fakeServer(["hidden"], undefined, chatAtVersion);
  const keyed = await fakeServer([], undefined, [], ["/v1/models"]);
  servers.push(
    bothPaths,
    versionOnly,
    chatAtRoot,
    listOnlyAtVersion,
    hangingRoot,
    chatAtBoth,
    rootOnly,
    hiddenServer,
    keyed,
  );
  const bare = (server: FakeServer) => server.baseUrl.slice(0, -"/v1".length);
  const discoveredBoth = await Effect.runPromise(
    detection.discoverModels({ baseUrl: `${bare(bothPaths)}/`, apiKey: null, headers: [], readsBaseUrl: true }),
  );
  assert.ok(isDiscoverModelsResult(discoveredBoth), "The preload decoder accepts a list with an address.");
  assert.equal(discoveredBoth.baseUrl, bothPaths.baseUrl, "A bare address that also answers /v1 gets /v1.");
  const discoveredRoot = await Effect.runPromise(
    detection.discoverModels({ baseUrl: bare(rootOnly), apiKey: null, headers: [], readsBaseUrl: true }),
  );
  assert.equal(discoveredRoot.baseUrl, bare(rootOnly), "A bare address with no /v1 list stays as typed.");
  assert.deepEqual(
    discoveredRoot.models.map((model) => model.id),
    ["root-only"],
  );
  const keyedFailure = await Effect.runPromise(
    Effect.flip(
      detection.discoverModels({ baseUrl: bare(keyed), apiKey: "sk-wrong", headers: [], readsBaseUrl: true }),
    ),
  );
  assert.equal(keyedFailure._tag, "ModelServerRejected", "A refused key at /v1 beats a missing list at the root.");
  const discoveredVersionOnly = await Effect.runPromise(
    detection.discoverModels({ baseUrl: bare(versionOnly), apiKey: null, headers: [], readsBaseUrl: true }),
  );
  assert.equal(discoveredVersionOnly.baseUrl, versionOnly.baseUrl, "A server that answers only at /v1 gets /v1.");
  const chatAtRootFailure = await Effect.runPromise(
    Effect.flip(detection.discoverModels({ baseUrl: bare(chatAtRoot), apiKey: null, headers: [], readsBaseUrl: true })),
  );
  assert.equal(chatAtRootFailure._tag, "ModelListNotFound", "A server with chat only at the root never gets /v1.");
  const discoveredVersionList = await Effect.runPromise(
    detection.discoverModels({ baseUrl: bare(listOnlyAtVersion), apiKey: null, headers: [], readsBaseUrl: true }),
  );
  assert.equal(discoveredVersionList.baseUrl, listOnlyAtVersion.baseUrl, "A list only at /v1 with chat there is used.");
  const releasedClientFailure = await Effect.runPromise(
    Effect.flip(detection.discoverModels({ baseUrl: bare(listOnlyAtVersion), apiKey: null, headers: [] })),
  );
  assert.equal(
    releasedClientFailure._tag,
    "ModelListNotFound",
    "A client that cannot read an address gets no /v1 list.",
  );
  const askedBefore = bothPaths.seen.length;
  const releasedClientList = await Effect.runPromise(
    detection.discoverModels({ baseUrl: bare(bothPaths), apiKey: null, headers: [] }),
  );
  assert.equal(
    releasedClientList.baseUrl,
    bare(bothPaths),
    "A client that cannot read an address keeps the typed one.",
  );
  assert.deepEqual(
    bothPaths.seen.slice(askedBefore).map((entry) => entry.path),
    ["/models"],
    "For that client only the typed address is asked.",
  );
  const discoveredMirrored = await Effect.runPromise(
    detection.discoverModels({ baseUrl: bare(chatAtBoth), apiKey: null, headers: [], readsBaseUrl: true }),
  );
  assert.equal(discoveredMirrored.baseUrl, bare(chatAtBoth), "An address where chat works stays as typed.");
  assert.ok(
    [bothPaths, versionOnly, chatAtRoot, chatAtBoth]
      .flatMap((server) => server.seen)
      .filter((entry) => entry.path.endsWith("/chat/completions"))
      .every((entry) => entry.chatCheckBytes === String("{}".length)),
    "The chat check sends an empty request.",
  );
  assert.ok(
    !rootOnly.seen.some((entry) => entry.path.endsWith("/chat/completions")),
    "No chat check without a list at /v1.",
  );
  const explicit = await Effect.runPromise(
    detection.discoverModels({ baseUrl: bothPaths.baseUrl, apiKey: null, headers: [], readsBaseUrl: true }),
  );
  assert.equal(explicit.baseUrl, bothPaths.baseUrl, "An address with a path stays as typed.");
  await runCauseEffect(
    settings.set({
      enabled: true,
      addresses: [bare(bothPaths), bothPaths.baseUrl, bare(hiddenServer), bare(hangingRoot), bare(chatAtRoot)],
      folders: [],
      hiddenIds: [detectedModelServerKey(bare(hiddenServer))],
    }),
  );
  const versionedScan = await Effect.runPromise(detection.scanModelServers());
  const scannedBoth = versionedScan.filter((server) => server.baseUrl.startsWith(bare(bothPaths)));
  assert.deepEqual(
    scannedBoth.map((server) => server.baseUrl),
    [bothPaths.baseUrl],
    "The scan saves the /v1 address once.",
  );
  assert.ok(
    versionedScan.some((server) => server.baseUrl === hangingRoot.baseUrl),
    "A root list that hangs does not hide the server at /v1.",
  );
  assert.ok(
    !versionedScan.some((server) => server.baseUrl.startsWith(bare(chatAtRoot))),
    "The scan does not offer /v1 for a server with chat only at the root.",
  );
  assert.ok(
    versionedScan.some((server) => server.baseUrl === bare(hiddenServer)),
    "A hidden address keeps its key, so it stays hidden.",
  );
  let changing = settings.get();
  const changingDetection = await Effect.runPromise(
    createProviderDetection({
      settings: { get: () => changing },
      customProviders: endpoints,
      customAgents: { configs: () => [] },
      probe: probeModels,
    }),
  );
  detections.push(changingDetection);
  const scanWhileHidden = Effect.runPromise(changingDetection.scanModelServers());
  const joinedScan = Effect.runPromise(changingDetection.scanModelServers());
  changing = { ...changing, hiddenIds: [] };
  const scanAfterUnhide = await Effect.runPromise(changingDetection.scanModelServers());
  assert.ok(
    scanAfterUnhide.some((server) => server.baseUrl === hiddenServer.baseUrl),
    "A scan after a settings change does not reuse the running scan.",
  );
  assert.deepEqual(await joinedScan, await scanWhileHidden, "Two scans with the same settings give the same list.");
  report.versionedAddress = {
    unhiddenDuringScan: scanAfterUnhide.find((server) => server.baseUrl.startsWith(bare(hiddenServer)))?.baseUrl,
    discoveredBare: discoveredBoth.baseUrl,
    discoveredRootOnly: discoveredRoot.baseUrl,
    discoveredExplicit: explicit.baseUrl,
    keyedFailure: keyedFailure.message,
    discoveredVersionOnly: discoveredVersionOnly.baseUrl,
    chatAtRootFailure: chatAtRootFailure.message,
    releasedClientFailure: releasedClientFailure.message,
    releasedClientList: releasedClientList.baseUrl,
    discoveredVersionList: discoveredVersionList.baseUrl,
    discoveredMirrored: discoveredMirrored.baseUrl,
    scannedBare: scannedBoth[0]?.baseUrl,
    scannedHidden: versionedScan.find((server) => server.baseUrl.startsWith(bare(hiddenServer)))?.baseUrl,
  };

  const before = primary.seen.length;
  await runCauseEffect(settings.set({ ...settings.get(), enabled: false }));
  assert.deepEqual(await Effect.runPromise(detection.scanModelServers()), []);
  assert.deepEqual(await Effect.runPromise(detection.scanAgents()), []);
  assert.equal(primary.seen.length, before, "A disabled scan sends nothing.");
  const reloaded = new ProviderDetectionSettingsStore(join(root, "openbot-provider-detection-v1.json"));
  await runCauseEffect(reloaded.load());
  assert.equal(reloaded.get().enabled, false, "The switch survives a restart.");
  report.disabled = { requestsSent: 0, savedAcrossRestart: true };

  report.passed = true;
} finally {
  for (const detection of detections) await Effect.runPromise(detection.close());
  await Promise.all(servers.map((server) => server.close()));
  await rm(root, { recursive: true, force: true });
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
