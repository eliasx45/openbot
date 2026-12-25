import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";
import { installFakeAgent } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/usage-read-pacing-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-usage-pacing-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const readLog = join(root, "reads.jsonl");
const failFlag = join(root, "fail");
const pastFlag = join(root, "past");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
const kimiHome = join(home, ".kimi-code");
const kimiPythonHome = join(home, ".kimi");
const kimiState = join(root, "kimi-state");
const kimiLog = join(root, "kimi.jsonl");
const fakeKimi = join(root, "bin", "kimi");
const renewedSignIn = join(kimiState, "renewed-sign-in.json");
process.env.OPENBOT_KIMI_PATH = fakeKimi;
process.env.KIMI_CODE_HOME = kimiHome;
process.env.KIMI_SHARE_DIR = kimiPythonHome;
delete process.env.KIMI_CODE_BASE_URL;
mkdirSync(home, { recursive: true });

const realNow = Date.now.bind(Date);
let skewMs = 0;
Date.now = () => realNow() + skewMs;
const MINUTE = 60_000;

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const resetsAt = Math.floor(Date.now() / 1000) + 30 * 86400;
let buffer = "";
let reads = 0;
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": {
      const failed = existsSync(${JSON.stringify(failFlag)});
      appendFileSync(${JSON.stringify(readLog)}, JSON.stringify({ pid: process.pid, failed }) + "\\n");
      if (failed) return write({ id: message.id, error: { code: -32000, message: "HTTP 429 Too Many Requests" } });
      reads += 1;
      return write({ id: message.id, result: {
        rateLimits: { limitId: "codex", primary: { usedPercent: reads, windowDurationMins: 300, resetsAt: existsSync(${JSON.stringify(pastFlag)}) ? 1 : resetsAt }, secondary: null },
        rateLimitsByLimitId: null,
      } });
    }
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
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

interface CaseReport {
  name: string;
  details: unknown;
  passed: boolean;
}

const report: { cases: CaseReport[]; passed: boolean; error?: string } = { cases: [], passed: false };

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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = realNow() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (realNow() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function reads(): { pid: number; failed: boolean }[] {
  if (!existsSync(readLog)) return [];
  return completeLines(readFileSync(readLog, "utf8"))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});

async function poll(): Promise<number | null> {
  const usage = await runCauseEffect(agents.getUsage());
  return usage.limits.find((limit) => limit.id === "codex")?.primary?.usedPercent ?? null;
}

async function pollAfter(minutes: number): Promise<{ sent: number; percent: number | null }> {
  skewMs += minutes * MINUTE;
  const before = reads().length;
  const percent = await poll();
  return { sent: reads().length - before, percent };
}

async function askAfter(minutes: number): Promise<{ sent: number; failed: boolean; percent: number | null }> {
  skewMs += minutes * MINUTE;
  const before = reads().length;
  const { failedAccountIds } = await runCauseEffect(agents.refreshUsage("codex"));
  const failed = failedAccountIds.length > 0;
  const percent = await poll();
  return { sent: reads().length - before, failed, percent };
}

const kimiSignInFile = (folder: string) => join(folder, "credentials", "kimi-code.json");
const kimiSignIn = (token: string, minutes: number) =>
  JSON.stringify({
    access_token: token,
    refresh_token: `renews-${token}`,
    expires_at: Math.floor(Date.now() / 1_000) + minutes * 60,
  });

function kimiEvents(): { event: string; method?: string; pid?: number }[] {
  if (!existsSync(kimiLog)) return [];
  return completeLines(readFileSync(kimiLog, "utf8"))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const kimiStarts = () => kimiEvents().filter((entry) => entry.event === "acp");

function processRuns(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function useKimi(version: string) {
  await installFakeAgent(fakeKimi, "kimi-code", {
    FAKE_LOG: kimiLog,
    FAKE_STATE: kimiState,
    FAKE_KIMI_VERSION: version,
  });
  const service = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "kimi",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "kimi"),
  });
  await runCauseEffect(service.initialize());
  return service;
}

async function checkKimi() {
  for (const folder of [kimiHome, kimiPythonHome]) {
    mkdirSync(join(folder, "credentials"), { recursive: true });
    writeFileSync(
      join(folder, "config.toml"),
      '[providers."managed:kimi-code"]\nbase_url = "https://kimi.test/coding/v1"\noauth = { key = "oauth/kimi-code" }\n',
    );
  }
  mkdirSync(kimiState, { recursive: true });
  const requests: string[] = [];
  let hasQuota = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url !== "https://kimi.test/coding/v1/usages") throw new Error(`Unexpected request to ${url}.`);
      requests.push(new Headers(init?.headers).get("authorization")?.replace(/^Bearer /u, "") ?? "");
      if (!hasQuota) return Response.json({}, { status: 404 });
      return Response.json({ usage: { limit: 100, used: requests.length } });
    },
    { preconnect: realFetch.preconnect },
  );
  const signInFile = kimiSignInFile(kimiHome);
  writeFileSync(signInFile, kimiSignIn("first", 15));
  await runCauseEffect(agents.stop());
  let kimi = await useKimi("2.10.1");
  const percent = async () => {
    const usage = await runCauseEffect(kimi.getUsage());
    return usage.limits.find((limit) => limit.id === "kimi")?.secondary?.usedPercent ?? null;
  };
  const refresh = async () => (await runCauseEffect(kimi.refreshUsage("kimi"))).failedAccountIds.length > 0;
  try {
    const first = await percent();
    assert.equal(first, 1, "A valid Kimi sign-in gives a reading.");
    const starts = kimiStarts().length;
    const idle: (number | null)[] = [];
    for (const minutes of [16, 5, 5, 5, 5]) {
      skewMs += minutes * MINUTE;
      idle.push(await percent());
    }
    assert.deepEqual(idle, [1, 1, 1, 1, 1], "The last reading stays while the sign-in token has expired.");
    assert.equal(requests.length, 1, "An expired token sends no request.");
    assert.equal(kimiStarts().length, starts, "A poll does not start the Kimi CLI.");
    writeFileSync(signInFile, kimiSignIn("second", 15));
    skewMs += MINUTE;
    const renewed = await percent();
    assert.equal(renewed, 2, "The poll after the CLI renewed the token reads at once.");
    report.cases.push({
      name: "an expired Kimi token starts no wait and no process",
      details: { first, idle, renewed },
      passed: true,
    });

    skewMs += 20 * MINUTE;
    writeFileSync(renewedSignIn, JSON.stringify({ path: signInFile, text: kimiSignIn("third", 15) }));
    const eventsBefore = kimiEvents().length;
    const [failed, together] = await Promise.all([refresh(), refresh()]);
    const renewal = kimiEvents().slice(eventsBefore);
    const renewalStarts = renewal.filter((entry) => entry.event === "acp");
    assert.deepEqual([failed, together], [false, false], "A refresh renews the token and reads.");
    assert.equal(requests.at(-1), "third", "The read uses the token that the CLI saved.");
    assert.equal(renewalStarts.length, 1, "Two refreshes start one Kimi process.");
    assert.ok(!renewal.some((entry) => entry.method === "session/new"), "The renewal opens no session.");
    await waitFor("the renewal process to end", () => !processRuns(renewalStarts[0]?.pid));
    report.cases.push({
      name: "a refresh by the user lets the Kimi CLI renew an expired token",
      details: { events: renewal, percent: await percent() },
      passed: true,
    });

    skewMs += 20 * MINUTE;
    const kept = await percent();
    writeFileSync(renewedSignIn, JSON.stringify({}));
    const startsBefore = kimiStarts().length;
    const refused = [await refresh(), await refresh()];
    assert.deepEqual(refused, [true, true], "A refresh says that the token was not renewed.");
    assert.equal(kimiStarts().length - startsBefore, 1, "A second refresh in the same minute starts no process.");
    assert.equal(await percent(), kept, "A refresh that fails keeps the last reading.");
    await rm(renewedSignIn);
    report.cases.push({
      name: "a refresh that cannot renew the Kimi token fails and keeps the reading",
      details: { refused, kept },
      passed: true,
    });

    const pushed: number[] = [];
    const eventSizes: number[] = [];
    kimi.on("event", (event) => {
      if (event.type !== "usage-changed") return;
      eventSizes.push(event.usage.limits.length);
      const used = event.usage.limits.find((limit) => limit.id === "kimi")?.secondary?.usedPercent;
      if (used !== undefined) pushed.push(used);
    });
    const turn = async (agentId: string, text: string) => {
      const receipt = await runCauseEffect(kimi.sendMessage({ agentId, text }));
      const deliveryId = receipt.deliveries[0]?.id ?? "";
      await waitFor("the Kimi turn to end", () => mailbox.getDelivery(deliveryId)?.delivery.status === "completed");
    };
    const requestsBefore = requests.length;
    writeFileSync(signInFile, kimiSignIn("fourth", 15));
    const agent = await runCauseEffect(
      kimi.createAgent({
        name: "Kimi reader",
        description: "Checks the Kimi usage after a turn.",
        avatarSeed: "kimi-reader",
        avatarHue: null,
        initialMessage: "One message.",
        provider: "kimi",
        model: "kimi-for-coding",
      }),
    );
    await waitFor("the usage update after the turn", () => pushed.length > 0);
    assert.equal(requests.length - requestsBefore, 1, "A Kimi turn reads the usage one time.");
    assert.equal(pushed.at(-1), requests.length, "The new reading goes to the views without a poll.");
    await turn(agent.id, "Another message.");
    await percent();
    assert.equal(requests.length - requestsBefore, 1, "A second turn in the same minute sends no request.");
    report.cases.push({ name: "a Kimi turn reads the usage again", details: { pushed }, passed: true });

    skewMs += 2 * MINUTE;
    writeFileSync(signInFile, kimiSignIn("fifth", -1));
    writeFileSync(renewedSignIn, JSON.stringify({}));
    const requestsBeforeRefresh = requests.length;
    const refreshFailed = await refresh();
    await rm(renewedSignIn);
    assert.equal(refreshFailed, true, "A refresh fails while the token stays expired.");
    writeFileSync(signInFile, kimiSignIn("sixth", 15));
    const pushedBefore = pushed.length;
    await turn(agent.id, "A message right after the failed refresh.");
    await waitFor("the usage update after the failed refresh", () => pushed.length > pushedBefore);
    await turn(agent.id, "One more message in the same minute.");
    await percent();
    assert.deepEqual(
      requests.slice(requestsBeforeRefresh),
      ["sixth"],
      "A turn less than a minute after a failed refresh sends one request.",
    );
    assert.equal(pushed.at(-1), requests.length, "The reading after the failed refresh goes to the views.");
    report.cases.push({
      name: "a Kimi turn right after a failed refresh reads the usage",
      details: { refreshFailed, pushed: pushed.slice(pushedBefore) },
      passed: true,
    });

    skewMs += 5 * MINUTE;
    hasQuota = false;
    const requestsWithQuota = requests.length;
    const eventsWithQuota = eventSizes.length;
    await turn(agent.id, "A message on an account with no Kimi quota.");
    await waitFor("the read with no quota", () => requests.length > requestsWithQuota);
    await percent();
    assert.deepEqual(
      eventSizes.slice(eventsWithQuota),
      [],
      "A turn on an account with no quota sends no usage event, because an empty one clears all readings.",
    );
    report.cases.push({
      name: "a Kimi turn with no quota keeps the other readings",
      details: { requests: requests.length - requestsWithQuota },
      passed: true,
    });

    for (const [version, folder] of [
      ["2.9.1", kimiHome],
      ["1.52.0", kimiPythonHome],
    ] as const) {
      await runCauseEffect(kimi.stop());
      writeFileSync(kimiSignInFile(folder), kimiSignIn("old-cli", -1));
      kimi = await useKimi(version);
      const startsOfOldCli = kimiStarts().length;
      assert.equal(await refresh(), true, `A refresh with Kimi ${version} says that the usage could not be read.`);
      assert.equal(kimiStarts().length, startsOfOldCli, `A refresh does not start Kimi ${version}.`);
      report.cases.push({
        name: `a refresh does not start Kimi ${version}, which does not renew its token at the start`,
        details: null,
        passed: true,
      });
    }
  } finally {
    globalThis.fetch = realFetch;
    await runCauseEffect(kimi.stop()).catch(() => {});
  }
}

try {
  await runCauseEffect(agents.initialize());
  const first = await poll();
  await waitFor("the reads of the start", () => reads().length >= 2);
  assert.ok(first !== null, "The first poll has a reading.");
  report.cases.push({ name: "the first poll reads", details: { first, reads: reads().length }, passed: true });

  skewMs += 4 * MINUTE + 1_000;
  const before = reads().length;
  const together = await Promise.all(Array.from({ length: 5 }, () => poll()));
  assert.equal(reads().length - before, 1, "Five polls at once send one read.");
  assert.ok(
    together.every((percent) => percent === together[0] && percent !== null),
    `Each poll has the same reading: ${together.join(", ")}`,
  );
  report.cases.push({ name: "polls at once share one read", details: { together }, passed: true });

  const soon = await pollAfter(1);
  assert.equal(soon.sent, 0, "A poll one minute after a read sends none.");
  assert.equal(soon.percent, together[0], "It answers with the last reading.");
  report.cases.push({ name: "a poll within the interval reads nothing", details: soon, passed: true });

  writeFileSync(failFlag, "");
  const failed = await pollAfter(4);
  assert.equal(failed.sent, 1, "The poll after the interval reads.");
  assert.equal(failed.percent, together[0], "A failed read keeps the last reading.");
  const waits: { minutes: number; early: number; due: number }[] = [];
  for (const minutes of [5, 10, 20, 40, 60, 60]) {
    const early = await pollAfter(minutes - 1);
    const due = await pollAfter(1);
    assert.equal(early.sent, 0, `No read during the ${minutes} minute wait.`);
    assert.equal(due.sent, 1, `A read after the ${minutes} minute wait.`);
    assert.equal(due.percent, together[0], "Each failed read keeps the last reading.");
    waits.push({ minutes, early: early.sent, due: due.sent });
  }
  assert.ok(
    reads()
      .slice(-7)
      .every((read) => read.failed),
    "The reads during the waits failed.",
  );
  report.cases.push({ name: "failed reads wait longer each time, up to an hour", details: { waits }, passed: true });

  await rm(failFlag);
  const recovered = await pollAfter(61);
  assert.equal(recovered.sent, 1);
  assert.ok(
    recovered.percent !== null && recovered.percent > (together[0] ?? 0),
    "A read that succeeds shows a new reading.",
  );
  const next = await pollAfter(4 + 1 / 60);
  assert.equal(next.sent, 1, "After a success, the interval is four minutes again.");
  report.cases.push({ name: "a read that succeeds ends the wait", details: { recovered, next }, passed: true });

  const askedSoon = await askAfter(0.5);
  assert.equal(askedSoon.sent, 0, "A refresh less than a minute after a reading reads nothing.");
  assert.equal(askedSoon.failed, false);
  assert.equal(askedSoon.percent, next.percent);
  const askedLater = await askAfter(0.6);
  assert.equal(
    askedLater.sent,
    1,
    "A refresh more than a minute after a reading reads, and the poll after it does not.",
  );
  assert.equal(askedLater.failed, false);
  assert.ok((askedLater.percent ?? 0) > (next.percent ?? 0), "A refresh shows a new reading inside the interval.");
  skewMs += 1.1 * MINUTE;
  const beforeTogether = reads().length;
  await Promise.all(Array.from({ length: 5 }, () => runCauseEffect(agents.refreshUsage("codex"))));
  const askedTogether = reads().length - beforeTogether;
  assert.equal(askedTogether, 1, "Five refreshes at once send one read.");
  const pollSoon = await pollAfter(1.1);
  assert.equal(pollSoon.sent, 0, "A poll keeps the four minute interval after a refresh.");
  report.cases.push({
    name: "a refresh by the user reads again after a minute, a poll does not",
    details: { askedSoon, askedLater, askedTogether, pollSoon },
    passed: true,
  });

  writeFileSync(failFlag, "");
  const askedFailed = await askAfter(1);
  assert.equal(askedFailed.sent, 1);
  assert.equal(askedFailed.failed, true, "A refresh says that its read failed.");
  assert.equal(askedFailed.percent, pollSoon.percent, "A failed refresh keeps the last reading.");
  await rm(failFlag);
  const askedWaiting = await askAfter(4);
  assert.equal(askedWaiting.sent, 0, "A refresh does not end the wait after a failed read.");
  assert.equal(askedWaiting.failed, true, "A refresh during the wait says that the usage could not be read.");
  assert.equal(askedWaiting.percent, pollSoon.percent);
  const askedAgain = await askAfter(1.1);
  assert.equal(askedAgain.sent, 1, "A refresh after the wait reads again.");
  assert.equal(askedAgain.failed, false);
  report.cases.push({
    name: "a refresh by the user keeps the wait after a failed read and says so",
    details: { askedFailed, askedWaiting, askedAgain },
    passed: true,
  });

  writeFileSync(pastFlag, "");
  const past = await pollAfter(4 + 1 / 60);
  const afterPast = await pollAfter(1);
  await rm(pastFlag);
  assert.equal(past.sent, 1);
  assert.equal(afterPast.sent, 0, "A window that had reset before the read does not ask for a read at each poll.");
  assert.equal(afterPast.percent, past.percent, "The reading stays on the rail until the next read.");
  const rolled = await pollAfter(4 + 1 / 60);
  assert.equal(rolled.sent, 1);
  report.cases.push({
    name: "a window that reset before the read does not start a read at each poll",
    details: { past, afterPast, rolled },
    passed: true,
  });

  const pid = reads().at(-1)?.pid;
  const oldPercent = (await poll()) ?? 0;
  writeFileSync(failFlag, "");
  await runCauseEffect(agents.changeProviderCredential("codex", () => Effect.void));
  await waitFor("the read of the new process", () => reads().some((read) => read.pid !== pid));
  const failedAfterChange = await poll();
  assert.equal(
    failedAfterChange,
    null,
    `A failed read after a credential change shows no old reading: ${failedAfterChange}`,
  );
  await rm(failFlag);
  const changed = await pollAfter(5 + 1 / 60);
  const newReads = reads().filter((read) => read.pid !== pid);
  assert.equal(changed.sent, 1, "After the wait, the new credential is read.");
  assert.ok(
    changed.percent !== null && changed.percent < oldPercent,
    `The new credential's reading shows: ${changed.percent}, before ${oldPercent}`,
  );
  report.cases.push({
    name: "after a credential change, no view shows the old credential's reading",
    details: { oldPercent, failedAfterChange, changed, newReads: newReads.length },
    passed: true,
  });
  await checkKimi();
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  Date.now = realNow;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
