// Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): a hidden test copy of OpenBot with a fake
// Codex CLI that holds two ChatGPT accounts (the own sign-in and an added one). It opens the Usage card, then
// "goes offline" (the fake CLI stops answering usage reads, as a dropped Wi-Fi does) and takes CDP screenshots
// before the drop, while offline, and after the network is back.
//
//   bun scripts/fork/usage-accounts/offline-shot.ts <label> <appRoot> <outDirectory>
//
// The test app is invisible (OPENBOT_TEST_INVISIBLE=1 plus the hide script): no Dock icon, opacity 0, not
// focusable. It has its own data in ~/Library/Caches/openbot-usage-accounts and is killed when the run ends.
import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { type Browser, chromium, type Page } from "playwright-core";
import { ensureBenchAuthApi, signInBenchAccount } from "../../dev-automation/bench-auth";
import { verifyBrowserOwnership } from "../../dev-automation/cdp-client";
import { InspectorClient } from "../../dev-automation/inspector-client";
import { withoutElectronRuntimeFlags } from "../../electron-spawn-env";

const logger = createOpenBotLogger("usage-accounts-shot");
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ROOT = join(homedir(), "Library", "Caches", "openbot-usage-accounts");
const ACTIVE = join(ROOT, "active");
const USER_DATA = join(ACTIVE, "user-data");
const HOME = join(ACTIVE, "home");
const REGISTRY = join(ROOT, "dev-registry");
const LOGS = join(ROOT, "logs");
const FAKE_CODEX = join(ROOT, "tools", "codex");
const OFFLINE_FLAG = join(ROOT, "offline");
const READS = join(ROOT, "reads.jsonl");
const ADDED_ACCOUNT = "a05bcf23b017f169f";
const AGENT = { id: "usage-accounts-agent", name: "Cloner" } as const;
const WINDOW = { x: 40, y: 40, width: 1280, height: 820 } as const;
const READY_TIMEOUT_MS = 120_000;
// The backend reads an account's usage at most every 4 min and the app polls every 5 min.
const USAGE_READ_INTERVAL_MS = 4 * 60_000 + 15_000;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function forbidden(path: string): void {
  const target = realish(path);
  for (const live of [
    join(homedir(), "Library", "Application Support", "OpenBot"),
    join(homedir(), "OpenBot", "Agents"),
    join(homedir(), "Library", "Caches", "OpenBot"),
  ].map(realish)) {
    if (target === live || target.startsWith(live + sep) || live.startsWith(target + sep))
      throw new Error(`Refusing ${target}: it holds live OpenBot data.`);
  }
  const own = realish(ROOT);
  if (target !== own && !target.startsWith(own + sep)) throw new Error(`Refusing ${target}: outside ${own}.`);
}

function realish(path: string): string {
  let probe = resolve(path);
  const rest: string[] = [];
  while (!existsSync(probe) && dirname(probe) !== probe) {
    rest.unshift(probe.slice(dirname(probe).length + 1));
    probe = dirname(probe);
  }
  return join(realpathSync(probe), ...rest);
}

function directory(path: string): string {
  forbidden(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

const FAKE_CODEX_SOURCE = `#!/usr/bin/env node
const { appendFileSync, existsSync } = require("node:fs");
const { basename } = require("node:path");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const home = process.env.CODEX_HOME || "";
const added = basename(home) === ${JSON.stringify(ADDED_ACCOUNT)} || home.includes(${JSON.stringify(ADDED_ACCOUNT)});
const email = added ? "hakifx91@gmail.com" : "blikkogame@gmail.com";
const now = () => Math.floor(Date.now() / 1000);
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (message) => {
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email, planType: "plus" }, requiresOpenaiAuth: true } });
    case "account/rateLimits/read": {
      const offline = existsSync(${JSON.stringify(OFFLINE_FLAG)});
      appendFileSync(${JSON.stringify(READS)}, JSON.stringify({ at: new Date().toISOString(), email, offline }) + "\\n");
      if (offline) return; // the request hangs, as it does when the network drops
      return write({ id: message.id, result: {
        rateLimits: {
          limitId: "codex",
          primary: { usedPercent: added ? 64 : 22, windowDurationMins: 300, resetsAt: now() + 3 * 3600 },
          secondary: { usedPercent: added ? 38 : 9, windowDurationMins: 10080, resetsAt: now() + 5 * 86400 },
        },
        rateLimitsByLimitId: null,
      } });
    }
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    default:
      if (message.id === undefined) return;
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
    if (line) answer(JSON.parse(line));
    newline = buffer.indexOf("\\n");
  }
});
`;

function messages(): ConversationMessage[] {
  const at = Date.now() - 60 * 60_000;
  return [
    {
      id: "usage-u1",
      author: "user",
      source: "user",
      text: "Show me how much of each plan is left.",
      createdAt: new Date(at).toISOString(),
      status: "completed",
    },
    {
      id: "usage-a1",
      turnId: "usage-t1",
      author: "assistant",
      itemType: "agentMessage",
      text: "Open the Usage card at the bottom left of the rail: it lists every account with its limits.",
      createdAt: new Date(at + 30_000).toISOString(),
      status: "completed",
    },
  ];
}

async function prepare(): Promise<void> {
  forbidden(ACTIVE);
  rmSync(ACTIVE, { recursive: true, force: true });
  rmSync(OFFLINE_FLAG, { force: true });
  rmSync(READS, { force: true });
  directory(USER_DATA);
  directory(join(HOME, ".codex"));
  directory(join(USER_DATA, "provider-accounts", ADDED_ACCOUNT));
  directory(dirname(FAKE_CODEX));
  writeFileSync(FAKE_CODEX, FAKE_CODEX_SOURCE);
  chmodSync(FAKE_CODEX, 0o755);
  writeFileSync(
    join(USER_DATA, "openbot-provider-accounts-v1.json"),
    `${JSON.stringify({ version: 1, accounts: [{ id: ADDED_ACCOUNT, provider: "codex", label: null }], defaultLabels: {} })}\n`,
  );
  const { OpenBotDatabase } = await import("../../../src/backend/openbot-database");
  const { AgentStore } = await import("../../../src/backend/agent-store");
  const { MailboxStore } = await import("../../../src/backend/mailbox-store");
  const { runCauseEffect } = await import("../../../src/backend/effect-boundary");
  const { writeSetupState } = await import("../../../src/main/setup-store");
  const database = new OpenBotDatabase(USER_DATA);
  const agentStore = new AgentStore(USER_DATA, HOME, database);
  try {
    await runCauseEffect(agentStore.initialize());
    const mailbox = new MailboxStore(USER_DATA, agentStore.sharedRoot, agentStore.database);
    await runCauseEffect(mailbox.initialize());
    await runCauseEffect(agentStore.getOrCreate(AGENT.id, AGENT.name, "Usage test agent"));
    await runCauseEffect(
      agentStore.updateAgent({
        agentId: AGENT.id,
        name: AGENT.name,
        title: "Usage test agent",
        description: "Fake agent for the usage card test.",
        provider: "codex",
        model: "gpt-5.5",
        reasoningEffort: "low",
        avatarSeed: AGENT.id,
        avatarHue: null,
      }),
    );
    const threadId = await runCauseEffect(agentStore.ensureThreadId(AGENT.id));
    agentStore.database.persistConversation(
      { agentId: AGENT.id, threadId, activeTurnId: null, revision: 0, messages: messages() },
      "dev-seed.created",
      { usageAccounts: 1 },
      `usage-accounts:${AGENT.id}`,
    );
    await runCauseEffect(
      writeSetupState(join(USER_DATA, "openbot-setup-v2.json"), { preferredProvider: "codex", preferredModel: null }),
    );
    writeFileSync(
      join(USER_DATA, "openbot-main-window-state-v1.json"),
      `${JSON.stringify({ version: 1, ...WINDOW })}\n`,
    );
  } finally {
    agentStore.database.close();
  }
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => done(port));
    });
  });
}

function sanitizedPath(): string {
  const bin = directory(join(ROOT, "tools", "bin"));
  const node = join(bin, "node");
  if (!existsSync(node)) {
    const real = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].find((candidate) => existsSync(candidate));
    if (real) symlinkSync(real, node);
  }
  return [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
}

const HIDE_TEST_APP = `(() => {
  const electron = require("electron");
  const { app, BrowserWindow } = electron;
  const hide = (window) => {
    try {
      window.setOpacity(0);
      window.setIgnoreMouseEvents(true);
      window.setFocusable(false);
      window.webContents.setBackgroundThrottling(false);
    } catch {}
  };
  const show = BrowserWindow.prototype.showInactive;
  BrowserWindow.prototype.show = function () { hide(this); show.call(this); };
  BrowserWindow.prototype.focus = function () {};
  BrowserWindow.prototype.moveTop = function () {};
  app.focus = () => {};
  app.show = () => {};
  electron.globalShortcut.register = () => false;
  electron.Notification.prototype.show = function () {};
  app.on("browser-window-created", (_event, window) => hide(window));
  app.whenReady().then(() => {
    app.dock?.hide();
    app.setActivationPolicy?.("accessory");
    for (const window of BrowserWindow.getAllWindows()) hide(window);
  });
  return true;
})()`;

async function waitFor<T>(what: string, timeoutMs: number, probe: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await probe();
      if (value !== null) return value;
    } catch {}
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}.`);
    await wait(250);
  }
}

interface App {
  browser: Browser;
  page: Page;
  child: ChildProcess;
  stop: () => Promise<void>;
}

const isAppWindowUrl = (url: string) => url.startsWith("openbot-app://app/index.html") && !url.includes("surface=");

async function launch(appRoot: string, authApiUrl: string, logName: string): Promise<App> {
  forbidden(USER_DATA);
  const electron = createRequire(join(appRoot, "package.json"))("electron");
  if (!isString(electron)) throw new Error("No Electron binary.");
  if (!existsSync(join(appRoot, "out", "main", "index.js"))) throw new Error(`No built app in ${appRoot}/out.`);
  const cdpPort = await freePort();
  const inspectPort = await freePort();
  directory(LOGS);
  const log = openSync(join(LOGS, logName), "a", 0o600);
  const base = withoutElectronRuntimeFlags(process.env);
  for (const key of Object.keys(base))
    if (/^(ANTHROPIC|OPENAI|CLAUDE|CODEX|XAI|GROK|OPENROUTER|GEMINI|GOOGLE|MISTRAL|OPENBOT_)/u.test(key))
      delete base[key];
  const child = spawn(
    electron,
    [
      `--inspect-brk=127.0.0.1:${inspectPort}`,
      `--user-data-dir=${USER_DATA}`,
      "--use-mock-keychain",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      appRoot,
    ],
    {
      cwd: appRoot,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...base,
        HOME,
        PATH: sanitizedPath(),
        TMPDIR: directory(join(HOME, "tmp")),
        OPENBOT_DEV_REGISTRY_DIR: REGISTRY,
        OPENBOT_APP_VARIANT: "preview",
        OPENBOT_DEV_PROFILE: "app",
        OPENBOT_DEV_REMOTE_DEBUGGING_PORT: String(cdpPort),
        OPENBOT_AUTH_API_URL: authApiUrl,
        OPENBOT_CLAUDE_PATH: "/usr/bin/false",
        OPENBOT_CODEX_PATH: FAKE_CODEX,
        OPENBOT_FORK_RESTART_RESUME: "0",
        OPENBOT_FORK_FOLLOW_THROUGH: "0",
        OPENBOT_FORK_TEAM_WATCHDOG: "0",
        OPENBOT_FORK_TEAM_GUARDS: "0",
        OPENBOT_FORK_SKIP_TOUCH_ID: "1",
        OPENBOT_TEST_INVISIBLE: "1",
      },
    },
  );
  closeSync(log);
  const pid = child.pid;
  if (pid === undefined) throw new Error("Electron did not start.");
  let browser: Browser | undefined;
  let inspector: InspectorClient | undefined;
  const stop = async () => {
    inspector?.close();
    await browser?.close().catch(() => undefined);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const exited = await Promise.race([
        new Promise<boolean>((done) => child.once("exit", () => done(true))),
        wait(20_000).then(() => false),
      ]);
      if (!exited)
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  };
  try {
    inspector = await waitFor("the main-process inspector", READY_TIMEOUT_MS, () =>
      InspectorClient.connect(inspectPort),
    );
    const paused = new Promise<void>((done) => inspector?.on("Debugger.paused", () => done()));
    await inspector.send("Debugger.enable");
    await inspector.send("Runtime.runIfWaitingForDebugger");
    await paused;
    const hidden = await inspector.send("Runtime.evaluate", {
      expression: HIDE_TEST_APP,
      includeCommandLineAPI: true,
      returnByValue: true,
    });
    inspector.off("Debugger.paused");
    await inspector.send("Debugger.resume");
    await inspector.send("Debugger.disable");
    if (!isDynamicRecord(hidden) || !isDynamicRecord(hidden.result) || hidden.result.value !== true)
      throw new Error("The test app could not be hidden.");
    await waitFor("the CDP port", READY_TIMEOUT_MS, async () => {
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const targets = response.ok ? await response.json() : null;
      return Array.isArray(targets) &&
        targets.some((target) => isDynamicRecord(target) && isString(target.url) && isAppWindowUrl(target.url))
        ? true
        : null;
    });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: 180_000 });
    if (!(await verifyBrowserOwnership(browser, pid))) throw new Error("CDP is not the app this run started.");
    const connected = browser;
    const page = await waitFor("the app window", READY_TIMEOUT_MS, async () => {
      for (const candidate of connected.contexts().flatMap((context) => context.pages())) {
        if (!isAppWindowUrl(candidate.url())) continue;
        if ((await candidate.evaluate("typeof window.openbot").catch(() => "")) === "object") return candidate;
      }
      return null;
    });
    const windows = await inspector.evaluate(
      'require("electron").BrowserWindow.getAllWindows().map((window) => [window.getOpacity(), window.isFocusable()])',
    );
    logger.info(`test windows (opacity, focusable): ${JSON.stringify(windows)}`);
    return { browser, page, child, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function usageCard(page: Page) {
  const button = page.getByRole("button", { name: /usage: .*Open usage$/ });
  await button.waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
  await button.hover();
  const card = page.locator(".window-rail-usage-card");
  await card.waitFor({ state: "visible", timeout: 10_000 });
  return card;
}

async function shot(page: Page, outDirectory: string, name: string): Promise<string[]> {
  await page.getByRole("button", { name: /usage: .*Open usage$/ }).hover();
  const card = page.locator(".window-rail-usage-card");
  await card.waitFor({ state: "visible", timeout: 10_000 });
  await page.waitForTimeout(600);
  const full = join(outDirectory, `${name}.png`);
  await page.screenshot({ path: full });
  const text = (await card.innerText()).replace(/\s+/g, " ").trim();
  logger.info(`${name}: ${text}`);
  writeFileSync(join(outDirectory, `${name}.txt`), `${text}\n`);
  return [full];
}

async function run(label: string, appRoot: string, outDirectory: string): Promise<void> {
  mkdirSync(outDirectory, { recursive: true });
  await prepare();
  process.env.OPENBOT_DEV_REGISTRY_DIR = directory(REGISTRY);
  // With a saved fake bench session (mock keychain), the app starts signed in and needs no Auth API: it
  // points at a closed port and keeps the stored session. Otherwise this starts the dev Auth API and signs in.
  const session = process.env.OPENBOT_USAGE_SHOT_SESSION?.trim();
  if (session) copyFileSync(session, join(USER_DATA, "openbot-central-auth-v1.bin"));
  const auth = session
    ? { url: "http://127.0.0.1:9", stop: async () => undefined }
    : await ensureBenchAuthApi(PROJECT_ROOT, directory(LOGS), logger);
  const app = await launch(appRoot, auth.url, `${label}.log`);
  const startedAt = Date.now();
  try {
    if (!session) await signInBenchAccount(app.page, logger);
    await app.page.locator(".sidebar-agent-item").first().waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    await app.page.evaluate(() => window.openbot.setAppAppearancePreference({ appearance: "dark" })).catch(() => null);
    const promo = app.page.locator(".sidebar-mobile-app-dismiss").first();
    if (await promo.isVisible().catch(() => false)) await promo.click().catch(() => undefined);
    const card = await usageCard(app.page);
    await waitFor("both ChatGPT accounts in the Usage card", 3 * 60_000, async () => {
      await app.page.getByRole("button", { name: /usage: .*Open usage$/ }).hover();
      const text = await card.innerText();
      return text.includes("hakifx91") && text.includes("blikkogame") ? true : null;
    });
    await shot(app.page, outDirectory, `${label}-1-online`);
    // Wait until the backend would read usage again, then drop the network for the fake CLI.
    const offlineAt = startedAt + USAGE_READ_INTERVAL_MS;
    await wait(Math.max(0, offlineAt - Date.now()));
    writeFileSync(OFFLINE_FLAG, "offline\n");
    logger.info("offline: usage reads now hang");
    // The app polls usage every 5 min; a hanging read runs out of time after 25-30 s.
    // The own sign-in is read first (30 s deadline), then the added account; wait for the added account's
    // hanging read, then past its deadline.
    await waitFor("an offline usage read of the added account", 4 * 60_000, async () => {
      const reads = existsSync(READS) ? (await Bun.file(READS).text()).trim().split("\n") : [];
      return reads.some((line) => line.includes('"offline":true') && line.includes("hakifx91")) ? true : null;
    });
    await wait(45_000);
    await shot(app.page, outDirectory, `${label}-2-offline`);
    rmSync(OFFLINE_FLAG, { force: true });
    logger.info("online again");
    await wait(150_000);
    await shot(app.page, outDirectory, `${label}-3-back-online`);
  } finally {
    await app.stop();
    await auth.stop();
  }
}

const [label, appRoot, outDirectory] = process.argv.slice(2);
if (!label || !appRoot || !outDirectory) {
  logger.error("Usage: bun scripts/fork/usage-accounts/offline-shot.ts <label> <appRoot> <outDirectory>");
  process.exit(2);
}
await run(label, resolve(appRoot), resolve(outDirectory));
