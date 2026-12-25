import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  AGENT_PROVIDERS,
  type AgentEvent,
  accountModelSpeed,
  DEFAULT_PROVIDER_ACCOUNT_ID,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-pool-workspace-credits-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-codex-pool-credits-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const accountsRoot = join(root, "provider-accounts");
const fakeCodex = join(root, "codex");
const turnLog = join(root, "codex-turns.jsonl");
const emptyAccountFile = join(root, "empty-account");
const releaseFile = join(root, "release-held-turn");
const usedPercentFile = join(root, "used-percent.json");
const RESETS_AT = Math.floor(Date.now() / 1000) + 5 * 24 * 60 * 60;

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ProviderAccountStore } = await import("../src/backend/agent/provider-account-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const USAGE_READ_PAUSE_MS = 5 * 60_000;
const systemNow = Date.now;
let clockOffsetMs = 0;
Date.now = () => systemNow() + clockOffsetMs;

const MARK = "CREDITS-OUT";
const CREDITS_TEXT = "Your workspace is out of credits. Add credits to continue.";
const SHOWN_CREDITS_TEXT = sourceText("error.provider.codexWorkspaceNoCredit");
const MEMBER_CREDITS_TEXT =
  "Your workspace is out of credits. Ask your workspace owner to refill in order to continue.";
const SHOWN_MEMBER_CREDITS_TEXT = sourceText("error.provider.codexWorkspaceMemberNoCredit");
const BACKED_MODEL = "gpt-6-sol";
const MEMBER_MODEL = "gpt-6-terra";
const HELD_MODEL = "gpt-6-nova";
const ROUTED_MODEL = "gpt-6-vega";
const BACKUP_MODEL = "gpt-6-astra";
const CATALOG = [
  { model: "gpt-6-luna", displayName: "GPT-6 Luna" },
  { model: BACKED_MODEL, displayName: "GPT-6 Sol" },
  { model: MEMBER_MODEL, displayName: "GPT-6 Terra" },
  { model: HELD_MODEL, displayName: "GPT-6 Nova" },
  { model: ROUTED_MODEL, displayName: "GPT-6 Vega" },
  { model: BACKUP_MODEL, displayName: "GPT-6 Astra" },
];
const FAST_TIER = { id: "priority", name: "Fast" };
const ULTRAFAST_TIER = { id: "ultrafast", name: "Ultrafast" };
const catalogWithSpeeds = (serviceTiers: { id: string; name: string }[]) =>
  CATALOG.map((item) => (item.model === BACKED_MODEL ? { ...item, serviceTiers } : item));
const ACCOUNT_CATALOGS = {
  default: catalogWithSpeeds([FAST_TIER]),
  second: catalogWithSpeeds([FAST_TIER, ULTRAFAST_TIER]),
};

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.172.0\\n");
  process.exit(0);
}
const account = process.env.CODEX_HOME.startsWith(${JSON.stringify(accountsRoot)}) ? "second" : "default";
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const emptyAccount = () => {
  try {
    return readFileSync(${JSON.stringify(emptyAccountFile)}, "utf8").trim();
  } catch {
    return "";
  }
};
const weeklyWindow = () => {
  try {
    const usedPercent = JSON.parse(readFileSync(${JSON.stringify(usedPercentFile)}, "utf8"))[account];
    return { usedPercent, windowDurationMins: 10080, resetsAt: ${RESETS_AT} };
  } catch {
    return null;
  }
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: account + "@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: weeklyWindow() }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: ${JSON.stringify(ACCOUNT_CATALOGS)}[account] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + account + "-" + process.pid + "-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + account + "-" + process.pid + "-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      const marked = text.includes(${JSON.stringify(MARK)});
      const empty = marked && emptyAccount() === account && params.model !== ${JSON.stringify(BACKUP_MODEL)};
      appendFileSync(${JSON.stringify(turnLog)}, JSON.stringify({ account, turnId, marked, empty }) + "\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      return setTimeout(() => {
        if (empty) {
          const error = params.model === ${JSON.stringify(MEMBER_MODEL)}
            ? { message: ${JSON.stringify(MEMBER_CREDITS_TEXT)} }
            : { message: ${JSON.stringify(CREDITS_TEXT)}, codexErrorInfo: "usageLimitExceeded" };
          write({ method: "error", params: { threadId: params.threadId, turnId, error, willRetry: false } });
          const fail = () => write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "failed", error } } });
          if (params.model !== ${JSON.stringify(HELD_MODEL)}) return fail();
          write({ method: "turn/plan/updated", params: { threadId: params.threadId, turnId, plan: [{ step: "Check the build", status: "pending" }] } });
          const released = setInterval(() => {
            if (!existsSync(${JSON.stringify(releaseFile)})) return;
            clearInterval(released);
            fail();
          }, 20);
          return;
        }
        const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, 20);
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface TurnLog {
  account: "default" | "second";
  turnId: string;
  marked: boolean;
  empty: boolean;
}

interface CaseResult {
  name: string;
  startAccount: string;
  endAccount: string;
  status: string;
  deliveryError: string | null;
  shownErrors: string[];
  switchErrors: string[];
  chatNotes: string[];
  markedTurns: TurnLog[];
}

const report: { cases: CaseResult[]; checks: { name: string; passed: boolean }[]; passed: boolean; error?: string } = {
  cases: [],
  checks: [],
  passed: false,
};

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(
  label: string,
  read: () => T | null | undefined | false | Promise<T | null | undefined | false>,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function turnLogs(): TurnLog[] {
  try {
    return completeLines(readFileSync(turnLog, "utf8"))
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function pass(name: string, condition: boolean, detail?: unknown) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, `${name}: ${JSON.stringify(detail)}`);
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const accounts = new ProviderAccountStore(join(userData, "openbot-provider-accounts-v1.json"), accountsRoot);
await runCauseEffect(accounts.load());
const second = await runCauseEffect(accounts.create("codex"));
assert.ok(second, "The second Codex account was not created.");
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  providerAccounts: accounts,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});
const events: AgentEvent[] = [];
agents.on("event", (event: AgentEvent) => events.push(event));

const accountOf = (agentId: string) => store.get(agentId)?.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
const fakeAccount = (accountId: string) => (accountId === second.id ? "second" : "default");
const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));

async function create(name: string, model?: string) {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description: name,
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "Hello.",
      ...(model ? { provider: "codex" as const, model } : {}),
    }),
  );
  await waitFor(`${name}'s first turn to end`, () => idle(agent.id));
  return agent.id;
}

const messagesOf = async (agentId: string) => (await runCauseEffect(agents.readConversation(agentId))).messages;

async function runEmptyWorkspaceTurn(
  name: string,
  agentId: string,
  whileHeld?: () => Promise<void>,
): Promise<CaseResult> {
  const startAccount = accountOf(agentId);
  writeFileSync(emptyAccountFile, fakeAccount(startAccount));
  const since = events.length;
  const before = turnLogs().length;
  const receipt = await runCauseEffect(agents.sendMessage({ agentId, text: `${MARK} Please check the build.` }));
  const deliveryId = receipt.deliveries[0]?.id;
  assert.ok(deliveryId, `${name}: no delivery`);
  await whileHeld?.();
  const status = await waitFor(`${name} to end`, () => {
    const value = mailbox.getDelivery(deliveryId)?.delivery.status;
    return value === "completed" || value === "failed" ? value : null;
  });
  await waitFor(`${name} queue to settle`, () => idle(agentId));
  const result: CaseResult = {
    name,
    startAccount,
    endAccount: accountOf(agentId),
    status,
    deliveryError: mailbox.getDelivery(deliveryId)?.delivery.error ?? null,
    shownErrors: events
      .slice(since)
      .flatMap((event) => (event.type === "error" && event.agentId === agentId ? [event.message] : [])),
    switchErrors: events
      .slice(since)
      .flatMap((event) => (event.type === "model-switch-error" && event.agentId === agentId ? [event.reason] : [])),
    chatNotes: (await messagesOf(agentId)).flatMap(({ id, text }) => (id.endsWith(":turn-failure") ? [text] : [])),
    markedTurns: turnLogs()
      .slice(before)
      .filter((turn) => turn.marked),
  };
  report.cases.push(result);
  return result;
}

const showsCreditsText = (result: CaseResult) =>
  result.shownErrors.some((text) => text.includes(SHOWN_CREDITS_TEXT)) ||
  (result.deliveryError ?? "").includes(SHOWN_CREDITS_TEXT);
const namesChatGptOnly = (result: CaseResult) =>
  result.deliveryError === SHOWN_CREDITS_TEXT &&
  ![...result.shownErrors, result.deliveryError].some((text) => text.includes(CREDITS_TEXT));

try {
  await runCauseEffect(agents.initialize());

  const codexAccounts = () => agents.getStatus().providers?.find((row) => row.id === "codex")?.accounts;
  await waitFor("the model list of the second account", () => codexAccounts()?.some((account) => account.models));
  const sharedModel = agents.listModels().find((model) => model.provider === "codex" && model.id === BACKED_MODEL);
  const speeds = [DEFAULT_PROVIDER_ACCOUNT_ID, second.id].map((id) =>
    accountModelSpeed(codexAccounts(), id, BACKED_MODEL),
  );
  pass(
    "the second account has its own Ultrafast speed for a model that the first account serves without it",
    sharedModel?.fastServiceTier === FAST_TIER.id &&
      sharedModel.ultrafastServiceTier === undefined &&
      isDeepStrictEqual(speeds, [
        undefined,
        { id: BACKED_MODEL, fastServiceTier: FAST_TIER.id, ultrafastServiceTier: ULTRAFAST_TIER.id },
      ]),
    { sharedModel, speeds },
  );

  const withRoom = () => agents.getRuntimeSnapshot().agentsWithPoolRoom ?? [];
  const announced = () => {
    const last = events.findLast((event) => event.type === "runtime-snapshot");
    return last?.type === "runtime-snapshot" ? (last.snapshot.agentsWithPoolRoom ?? []) : [];
  };
  const readUsage = async (defaultUsed: number, secondUsed: number) => {
    writeFileSync(usedPercentFile, JSON.stringify({ default: defaultUsed, second: secondUsed }));
    clockOffsetMs += USAGE_READ_PAUSE_MS;
    await waitFor(`usage ${defaultUsed}% and ${secondUsed}%`, async () => {
      const { limits } = await runCauseEffect(agents.getUsage());
      const used = (accountId: string | undefined) =>
        limits.find((limit) => limit.id === "codex" && limit.accountId === accountId)?.secondary?.usedPercent;
      return used(undefined) === defaultUsed && used(second.id) === secondUsed;
    });
  };
  const place = async (name: string, pinnedAccountId: string | null) => {
    const agentId = await create(name);
    await runCauseEffect(store.updateAgent({ agentId, providerAccountId: null, pinnedAccountId }));
    return agentId;
  };
  await runCauseEffect(accounts.setPool("codex", { leftOut: [] }));
  const idlePooled = await place("IdlePooled", null);
  const idlePinned = await place("IdlePinned", DEFAULT_PROVIDER_ACCOUNT_ID);
  await readUsage(100, 10);
  pass(
    "An idle pooled agent on a spent account is announced as an agent with room in the pool, and does not move",
    withRoom().includes(idlePooled) &&
      announced().includes(idlePooled) &&
      accountOf(idlePooled) === DEFAULT_PROVIDER_ACCOUNT_ID,
    { withRoom: withRoom(), announced: announced(), account: accountOf(idlePooled) },
  );
  pass("An agent pinned to the spent account has no room", !withRoom().includes(idlePinned), withRoom());
  await readUsage(100, 97);
  pass("An account near its limit still has room", announced().includes(idlePooled), announced());
  await readUsage(100, 100);
  pass(
    "When all pooled accounts are spent, no agent has room and clients get the change",
    withRoom().length === 0 && announced().length === 0,
    { withRoom: withRoom(), announced: announced() },
  );
  await readUsage(100, 10);
  await runCauseEffect(agents.sendMessage({ agentId: idlePooled, text: "Please check the build." }));
  await waitFor("the pooled message to end", () => idle(idlePooled) && accountOf(idlePooled) === second.id);
  pass(
    "The next message runs on the account with room, and the agent stays in the list",
    withRoom().includes(idlePooled),
    {
      withRoom: withRoom(),
      account: accountOf(idlePooled),
    },
  );
  await runCauseEffect(agents.sendMessage({ agentId: idlePinned, text: "Please check the build." }));
  await waitFor("the pinned message to end", () => idle(idlePinned));
  pass(
    "The message of the pinned agent stays on the pinned account",
    accountOf(idlePinned) === DEFAULT_PROVIDER_ACCOUNT_ID,
    accountOf(idlePinned),
  );
  const snapshots = () => events.filter((event) => event.type === "runtime-snapshot").length;
  const before = snapshots();
  await readUsage(100, 11);
  pass("A usage reading that changes nothing sends no snapshot", snapshots() === before, {
    before,
    after: snapshots(),
  });
  await runCauseEffect(agents.setProviderAccountPool("codex", false, []));
  pass("With the pool off, no agent is in the list and clients get the change", announced().length === 0, announced());
  await readUsage(0, 0);

  const alone = await create("Alone");
  const aloneResult = await runEmptyWorkspaceTurn("Pool off", alone);
  pass(
    "With Pool accounts off, the agent stays on its account and the chat shows the credits text",
    aloneResult.status === "failed" &&
      aloneResult.endAccount === aloneResult.startAccount &&
      showsCreditsText(aloneResult) &&
      aloneResult.markedTurns.length === 1,
    aloneResult,
  );

  const backupModels = { automatic: true, order: [{ provider: "codex" as const, model: BACKUP_MODEL }] };
  const backed = await create("Backed", BACKED_MODEL);
  await runCauseEffect(agents.updateAgent({ agentId: backed, backupModels }));
  const backedResult = await runEmptyWorkspaceTurn("Backup model", backed);
  pass(
    "The switch to the backup model names the ChatGPT workspace in place of the raw provider text",
    backedResult.status === "completed" &&
      backedResult.switchErrors.length > 0 &&
      backedResult.switchErrors.every((text) => text === SHOWN_CREDITS_TEXT),
    backedResult,
  );

  const member = await create("Member", MEMBER_MODEL);
  await runCauseEffect(agents.updateAgent({ agentId: member, backupModels }));
  const memberResult = await runEmptyWorkspaceTurn("Member with a backup model", member);
  pass(
    "The switch to the backup model tells a workspace member to ask the workspace owner",
    memberResult.status === "completed" &&
      memberResult.switchErrors.length > 0 &&
      memberResult.switchErrors.every((text) => text === SHOWN_MEMBER_CREDITS_TEXT),
    memberResult,
  );

  const held = await create("Held", HELD_MODEL);
  await runCauseEffect(agents.updateAgent({ agentId: held, backupModels }));
  const heldResult = await runEmptyWorkspaceTurn("Backup removed while the error is held", held, async () => {
    await waitFor("the plan after the held error", async () =>
      (await messagesOf(held)).some(({ id }) => id.endsWith(":plan")),
    );
    await runCauseEffect(agents.updateAgent({ agentId: held, backupModels: { ...backupModels, automatic: false } }));
    writeFileSync(releaseFile, "");
  });
  pass(
    "A held error that no backup takes names the ChatGPT workspace in the chat note",
    heldResult.status === "failed" &&
      heldResult.chatNotes.length === 1 &&
      heldResult.chatNotes.every((text) => text === SHOWN_CREDITS_TEXT),
    heldResult,
  );

  const lead = await create("Lead", ROUTED_MODEL);
  await runCauseEffect(agents.updateAgent({ agentId: lead, backupModels }));
  const channelId = randomUUID();
  const author = { id: "local", name: "Alex" };
  const operation = () => ({ channelId, operationId: randomUUID() });
  const draft = {
    name: "Build",
    title: "",
    instructions: "Answer.",
    leadAgentId: lead,
    members: [{ agentId: lead }, { agentId: alone }],
  };
  await runCauseEffect(agents.channels.command({ ...operation(), type: "save", draft }, author));
  const target = { recipientAgentId: null, replyToMessageId: null, attachmentDraftIds: [] };
  const text = `${MARK} Who checks the build?`;
  await runCauseEffect(agents.channels.command({ ...operation(), type: "send", text, ...target }, author));
  const routingSwitches = () =>
    events.flatMap((event) => (event.type === "model-switch-error" && event.agentId === lead ? [event.reason] : []));
  await waitFor("the refused routing to move the lead", () => routingSwitches().length > 0);
  await waitFor("the channel work to end", () =>
    agents.channels.store.tasks(channelId).every((task) => !["queued", "running"].includes(task.state)),
  );
  pass(
    "A channel lead whose routing meets an empty workspace names the ChatGPT workspace in the switch",
    store.get(lead)?.model === BACKUP_MODEL && routingSwitches().every((reason) => reason === SHOWN_CREDITS_TEXT),
    { model: store.get(lead)?.model, reasons: routingSwitches() },
  );

  await runCauseEffect(accounts.setPool("codex", { leftOut: [] }));

  const pinned = await create("Pinned");
  await runCauseEffect(store.updateAgent({ agentId: pinned, pinnedAccountId: accountOf(pinned) }));
  const pinnedResult = await runEmptyWorkspaceTurn("Pool on, pinned account", pinned);
  pass(
    "With Pool accounts on, an agent that keeps a pinned account stays on it and the chat shows the credits text",
    pinnedResult.status === "failed" &&
      pinnedResult.endAccount === pinnedResult.startAccount &&
      showsCreditsText(pinnedResult) &&
      pinnedResult.markedTurns.length === 1,
    pinnedResult,
  );
  pass(
    "The chat and the failed request name the ChatGPT workspace in place of the raw provider text",
    namesChatGptOnly(aloneResult) && namesChatGptOnly(pinnedResult),
    { aloneResult, pinnedResult },
  );

  const pooled = await create("Pooled");
  const pooledResult = await runEmptyWorkspaceTurn("Pool on", pooled);
  const otherAccount = pooledResult.startAccount === second.id ? "default" : "second";
  pass(
    "With Pool accounts on, an empty workspace moves the agent to the other account and the message is answered",
    pooledResult.status === "completed" &&
      pooledResult.endAccount !== pooledResult.startAccount &&
      pooledResult.markedTurns.some((turn) => turn.account === otherAccount && !turn.empty),
    pooledResult,
  );
  pass("The chat does not show the credits text after the move", !showsCreditsText(pooledResult), pooledResult);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
