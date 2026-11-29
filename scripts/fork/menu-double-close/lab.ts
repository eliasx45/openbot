// Fork (docs/fork/FEATURES.md, "Menus close once"): a hidden fake test copy that opens and closes every kind of
// overlay and records each close (CDP screencast plus the overlay opacity in every frame). Built on the race and
// flicker lab. It never reads or writes live OpenBot data: everything stays under ~/Library/Caches/openbot-menu-double-close.
//
//   bun scripts/fork/menu-double-close/lab.ts seed                         build the fake profile once (fake account)
//   bun scripts/fork/menu-double-close/lab.ts open --app=<root> --name=a   start a copy, print its CDP port
//   bun scripts/fork/menu-double-close/lab.ts menus --app=<root> --label=before [--out=<dir>] [--cpu=4]
//
// `open` restores the template into its own profile (`--name`), starts the app from `<root>/out`, prints the CDP
// port and keeps running until killed. Two `open`s with different names are two test instances side by side.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import { type Browser, chromium, type Page } from "playwright-core";
import { ensureBenchAuthApi, signInBenchAccount } from "../../dev-automation/bench-auth";
import { verifyBrowserOwnership } from "../../dev-automation/cdp-client";
import { InspectorClient } from "../../dev-automation/inspector-client";
import { withoutElectronRuntimeFlags } from "../../electron-spawn-env";
import { runScenario, type Scenario, type ScenarioResult } from "./overlays";

const logger = createOpenBotLogger("menu-double-close-lab", (line) => process.stderr.write(`${line}\n`), "info");
const english = translateFor("en");
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ROOT = join(homedir(), "Library", "Caches", "openbot-menu-double-close");
const TEMPLATE = join(ROOT, "template");
const REGISTRY = join(ROOT, "dev-registry");
const LOGS = join(ROOT, "logs");
const READY_TIMEOUT_MS = 120_000;
const AGENT_MODEL = { provider: "codex", model: "gpt-5.5", reasoningEffort: "low" } as const;
const AGENTS = [
  { id: "flicker-charts", name: "Charts", count: 50, hue: 0 },
  { id: "flicker-notes", name: "Notes", count: 6, hue: 150 },
  { id: "flicker-launch", name: "Launch", count: 3, hue: 320 },
] as const;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/**
 * Runs in the test app's main process before its first line (`--inspect-brk`): the test copy never shows
 * on the real screen. No Dock icon, no activation, every window at opacity 0, click-through and not
 * focusable; frames still render, so CDP screencasts and captures work.
 */
const HIDE_TEST_APP = `(() => {
  const { app, BrowserWindow, Notification } = require("electron");
  Notification.prototype.show = function () {};
  const hide = (win) => {
    if (win.isDestroyed()) return;
    try {
      if (win.getOpacity() !== 0) win.setOpacity(0);
      win.setIgnoreMouseEvents(true);
      win.setFocusable(false);
      win.webContents.setBackgroundThrottling(false);
      win.webContents.setAudioMuted(true);
    } catch {}
  };
  const quiet = (win) => {
    hide(win);
    win.show = () => { hide(win); win.showInactive(); };
    win.focus = () => undefined;
    win.moveTop = () => undefined;
    win.on("show", () => hide(win));
  };
  app.on("browser-window-created", (_event, win) => quiet(win));
  app.focus = () => undefined;
  app.show = () => undefined;
  const policy = () => {
    try { app.setActivationPolicy?.("accessory"); } catch {}
    try { app.dock?.hide(); } catch {}
  };
  policy();
  app.whenReady().then(() => {
    policy();
    setInterval(() => { for (const win of BrowserWindow.getAllWindows()) hide(win); }, 250);
  });
  return true;
})()`;

async function hideBeforeStart(port: number): Promise<InspectorClient> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let connected: InspectorClient | undefined;
  while (!connected) {
    try {
      connected = await InspectorClient.connect(port);
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await wait(100);
    }
  }
  const inspector = connected;
  const paused = new Promise<void>((done) => inspector.on("Debugger.paused", () => done()));
  await inspector.send("Debugger.enable");
  await inspector.send("Runtime.runIfWaitingForDebugger");
  await paused;
  const result = await inspector.send("Runtime.evaluate", {
    expression: HIDE_TEST_APP,
    includeCommandLineAPI: true,
    returnByValue: true,
  });
  if (isDynamicRecord(result) && isDynamicRecord(result.exceptionDetails)) {
    throw new Error(`Could not hide the test app: ${JSON.stringify(result.exceptionDetails)}`);
  }
  await inspector.send("Debugger.resume");
  inspector.off("Debugger.paused");
  await inspector.send("Debugger.disable");
  return inspector;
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

/** Refuses any path outside the lab root, and the live OpenBot folders above all. */
function guarded(path: string): string {
  const target = realish(path);
  for (const live of [
    join(homedir(), "Library", "Application Support", "OpenBot"),
    join(homedir(), "OpenBot"),
    join(homedir(), "Library", "Caches", "OpenBot"),
  ].map(realish)) {
    if (target === live || target.startsWith(live + sep)) throw new Error(`Refusing ${target}: live OpenBot data.`);
  }
  const own = realish(ROOT);
  if (target !== own && !target.startsWith(own + sep)) throw new Error(`Refusing ${target}: outside ${own}.`);
  return path;
}

function directory(path: string): string {
  mkdirSync(guarded(path), { recursive: true, mode: 0o700 });
  return path;
}

function profile(name: string) {
  const active = join(ROOT, `profile-${name}`);
  return { active, userData: join(active, "user-data"), home: join(active, "home") };
}

function mermaid(index: number): string {
  const steps = 3 + (index % 4);
  const lines = ["flowchart TD"];
  for (let step = 0; step < steps; step += 1)
    lines.push(`  S${step}[Step ${step + 1} of ${index + 1}] --> S${step + 1}`);
  lines.push(`  S${steps}[Done ${index + 1}]`);
  return lines.join("\n");
}

function messagesFor(agent: (typeof AGENTS)[number]): ConversationMessage[] {
  const start = Date.now() - 3 * 60 * 60_000;
  let clock = start;
  const at = () => {
    clock += 60_000;
    return new Date(clock).toISOString();
  };
  const messages: ConversationMessage[] = [
    {
      id: `${agent.id}-u0`,
      author: "user",
      source: "user",
      text: `Show me ${agent.count} updates, please.`,
      createdAt: at(),
      status: "completed",
    },
  ];
  for (let index = 0; index < agent.count; index += 1) {
    const diagram = agent.id === "flicker-charts" && index % 2 === 0;
    messages.push({
      id: `${agent.id}-a${index}`,
      turnId: `${agent.id}-t${index}`,
      author: "assistant",
      itemType: "agentMessage",
      text: diagram
        ? `**${index + 1}. Flow for update ${index + 1}**\n\nHere is the diagram.\n\n\`\`\`mermaid\n${mermaid(index)}\n\`\`\`\n\nNext, I check the parser and tell you what changed.`
        : `**${index + 1}. Update ${index + 1}** for ${agent.name}. The release note is ready; the parser check is next. ${"More detail follows. ".repeat(1 + (index % 5))}`,
      createdAt: at(),
      status: "completed",
    });
  }
  return messages;
}

async function buildDatabase(userData: string, home: string): Promise<void> {
  const { OpenBotDatabase } = await import("../../../src/backend/openbot-database");
  const { AgentStore } = await import("../../../src/backend/agent-store");
  const { MailboxStore } = await import("../../../src/backend/mailbox-store");
  const { runCauseEffect } = await import("../../../src/backend/effect-boundary");
  const { writeSetupState } = await import("../../../src/main/setup-store");
  const database = new OpenBotDatabase(userData);
  const agentStore = new AgentStore(userData, home, database);
  try {
    await runCauseEffect(agentStore.initialize());
    await runCauseEffect(new MailboxStore(userData, agentStore.sharedRoot, agentStore.database).initialize());
    for (const agent of AGENTS) {
      await runCauseEffect(agentStore.getOrCreate(agent.id, agent.name, "Flicker test agent"));
      await runCauseEffect(
        agentStore.updateAgent({
          agentId: agent.id,
          name: agent.name,
          title: "Flicker test agent",
          description: "Fake agent for the flicker lab.",
          provider: AGENT_MODEL.provider,
          model: AGENT_MODEL.model,
          reasoningEffort: AGENT_MODEL.reasoningEffort,
          avatarSeed: agent.id,
          avatarHue: agent.hue,
        }),
      );
      const threadId = await runCauseEffect(agentStore.ensureThreadId(agent.id));
      // Written straight to the database, as the perf seeds do: the stored preview stays empty.
      agentStore.database.persistConversation(
        { agentId: agent.id, threadId, activeTurnId: null, revision: 0, messages: messagesFor(agent) },
        "dev-seed.created",
        { raceFlicker: 1 },
        `race-flicker:${agent.id}`,
      );
    }
    await runCauseEffect(
      writeSetupState(join(userData, "openbot-setup-v2.json"), { preferredProvider: "codex", preferredModel: null }),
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

function isAppWindowUrl(url: string): boolean {
  return url.startsWith("openbot-app://app/index.html") && !url.includes("surface=");
}

async function waitFor<T>(what: string, timeoutMs: number, probe: () => Promise<T | null>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await probe();
      if (value !== null) return value;
    } catch {}
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}.`);
    await wait(100);
  }
}

interface App {
  inspector: InspectorClient | undefined;
  browser: Browser;
  page: Page;
  child: ChildProcess;
  cdpPort: number;
  stop: () => Promise<void>;
}

async function launch(
  appRoot: string,
  name: string,
  authApiUrl: string,
  extraEnv: Record<string, string>,
  window: { x: number; y: number; width: number; height: number },
): Promise<App> {
  const { userData, home } = profile(name);
  guarded(userData);
  writeFileSync(join(userData, "openbot-main-window-state-v1.json"), `${JSON.stringify({ version: 1, ...window })}\n`);
  const electron = createRequire(join(PROJECT_ROOT, "package.json"))("electron");
  if (!isString(electron)) throw new Error("No Electron binary.");
  if (!existsSync(join(appRoot, "out", "main", "index.js"))) throw new Error(`No built app in ${appRoot}/out.`);
  const cdpPort = await freePort();
  const inspectorPort = await freePort();
  directory(LOGS);
  const log = openSync(join(LOGS, `${name}.log`), "a", 0o600);
  const base = withoutElectronRuntimeFlags(process.env);
  for (const key of Object.keys(base)) {
    if (/^(ANTHROPIC|OPENAI|CLAUDE|CODEX|XAI|GROK|OPENROUTER|GEMINI|GOOGLE|MISTRAL|OPENBOT_)/u.test(key))
      delete base[key];
  }
  const child = spawn(
    electron,
    [
      `--inspect-brk=127.0.0.1:${inspectorPort}`,
      `--user-data-dir=${userData}`,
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
        HOME: home,
        PATH: sanitizedPath(),
        TMPDIR: directory(join(home, "tmp")),
        OPENBOT_DEV_REGISTRY_DIR: REGISTRY,
        OPENBOT_APP_VARIANT: "preview",
        OPENBOT_DEV_PROFILE: "app",
        OPENBOT_DEV_REMOTE_DEBUGGING_PORT: String(cdpPort),
        OPENBOT_AUTH_API_URL: authApiUrl,
        OPENBOT_CLAUDE_PATH: "/usr/bin/false",
        OPENBOT_FORK_RESTART_RESUME: "0",
        OPENBOT_FORK_FOLLOW_THROUGH: "0",
        OPENBOT_FORK_TEAM_WATCHDOG: "0",
        OPENBOT_FORK_TEAM_GUARDS: "0",
        OPENBOT_FORK_SKIP_TOUCH_ID: "1",
        OPENBOT_TEST_INVISIBLE: "1",
        ...extraEnv,
      },
    },
  );
  closeSync(log);
  const pid = child.pid;
  if (pid === undefined) throw new Error("Electron did not start.");
  let browser: Browser | undefined;
  let inspector: InspectorClient | undefined;
  const stop = async () => {
    await browser?.close().catch(() => undefined);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      const exited = await Promise.race([
        new Promise<boolean>((done) => child.once("exit", () => done(true))),
        wait(20_000).then(() => false),
      ]);
      if (!exited) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {}
      }
    }
  };
  try {
    inspector = await hideBeforeStart(inspectorPort);
    await waitFor("the CDP port", READY_TIMEOUT_MS, async () => {
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const targets = response.ok ? await response.json() : null;
      return Array.isArray(targets) &&
        targets.some((target) => isDynamicRecord(target) && isString(target.url) && isAppWindowUrl(target.url))
        ? true
        : null;
    });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: READY_TIMEOUT_MS });
    if (!(await verifyBrowserOwnership(browser, pid))) throw new Error("CDP is not the app this run started.");
    const connected = browser;
    const page = await waitFor("the app window", READY_TIMEOUT_MS, async () => {
      for (const candidate of connected.contexts().flatMap((context) => context.pages())) {
        if (!isAppWindowUrl(candidate.url())) continue;
        if ((await candidate.evaluate("typeof window.openbot").catch(() => "")) === "object") return candidate;
      }
      return null;
    });
    return { browser, page, child, cdpPort, inspector, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function startAuth() {
  // A local fake Auth API that already runs (another worktree's dev stack) can be reused: it only holds
  // the fake bench account.
  const reuse = process.env.LAB_AUTH_URL?.trim();
  if (reuse) return { url: reuse, stop: async () => undefined };
  process.env.OPENBOT_DEV_REGISTRY_DIR = directory(REGISTRY);
  // A cold Vite start of the Auth API can miss its 30 s readiness window: try again.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await ensureBenchAuthApi(PROJECT_ROOT, directory(LOGS), logger);
    } catch (error) {
      if (attempt >= 3) throw error;
      logger.info(`the Auth API did not start (attempt ${attempt}), trying again`);
    }
  }
}

async function dismissDialogs(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: english("update.whatsNew.title") });
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: english("update.whatsNew.done") }).click();
    await dialog.waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
  }
  const close = page.locator(".sidebar-mobile-app-dismiss").first();
  if (await close.isVisible().catch(() => false)) await close.click().catch(() => undefined);
}

function argument(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function seed(): Promise<void> {
  const { active, userData, home } = profile("seed");
  rmSync(guarded(active), { recursive: true, force: true });
  directory(userData);
  directory(home);
  await buildDatabase(userData, home);
  const auth = await startAuth();
  const app = await launch(PROJECT_ROOT, "seed", auth.url, {}, { x: 1400, y: 60, width: 1400, height: 900 });
  try {
    await signInBenchAccount(app.page, logger);
    await app.page.locator(".sidebar-agent-item").first().waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    await app.page.waitForTimeout(8_000);
    await dismissDialogs(app.page);
    await app.page.evaluate('window.openbot.setAppAppearancePreference({ appearance: "dark" }).catch(() => undefined)');
    await app.page.waitForTimeout(2_000);
  } finally {
    await app.stop();
    await auth.stop();
  }
  rmSync(guarded(TEMPLATE), { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", active, TEMPLATE]);
  logger.info(`template saved: ${TEMPLATE}`);
}

async function open(): Promise<void> {
  const appRoot = resolve(argument("app") ?? PROJECT_ROOT);
  const name = argument("name") ?? "a";
  const { active } = profile(name);
  if (!existsSync(TEMPLATE)) throw new Error("No template: run `seed` first.");
  rmSync(guarded(active), { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", TEMPLATE, active]);
  const extraEnv = Object.fromEntries(
    process.argv
      .filter((arg) => arg.startsWith("--env="))
      .map((arg) => {
        const [key = "", ...value] = arg.slice(6).split("=");
        return [key, value.join("=")];
      }),
  );
  const auth = await startAuth();
  const app = await launch(appRoot, name, auth.url, extraEnv, {
    x: Number(argument("x") ?? 1400),
    y: Number(argument("y") ?? 60),
    width: Number(argument("width") ?? 1300),
    height: Number(argument("height") ?? 860),
  });
  await app.page.locator(".sidebar-agent-item").first().waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
  await dismissDialogs(app.page);
  process.stdout.write(`${JSON.stringify({ name, cdpPort: app.cdpPort, pid: app.child.pid })}\n`);
  const shutdown = async () => {
    await app.stop();
    await auth.stop();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  await new Promise<void>((done) => app.child.once("exit", () => done()));
  await auth.stop();
}

const VIEWPORT = { width: 1300, height: 860 } as const;
const OUTSIDE = { x: 1150, y: 690 } as const;

/** A click as a hand makes it: the button stays down for a moment. */
async function click(page: Page, x: number, y: number, button: "left" | "right" = "left"): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  await page.waitForTimeout(70);
  await page.mouse.up({ button });
}

async function clickCenter(page: Page, locator: ReturnType<Page["locator"]>, button: "left" | "right" = "left") {
  const box = await locator.boundingBox({ timeout: 5_000 });
  if (!box) throw new Error("The control has no box.");
  await click(page, box.x + box.width / 2, box.y + box.height / 2, button);
}

const outside = (page: Page) => click(page, OUTSIDE.x, OUTSIDE.y);
const pressEscape = (page: Page) => page.keyboard.press("Escape");
const message = (page: Page, index: number) => page.locator('[data-slot="message"]').nth(index);
const rightClickMessage = async (page: Page, index = 3) => {
  const box = await message(page, index).boundingBox({ timeout: 5_000 });
  if (!box) throw new Error("No message row.");
  await click(page, box.x + 180, box.y + box.height / 2, "right");
};
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).first();
const hoverMessageButton = async (page: Page, name: string) => {
  const row = message(page, 3);
  const box = await row.boundingBox({ timeout: 5_000 });
  if (!box) throw new Error("No message row.");
  await page.mouse.move(box.x + 180, box.y + box.height / 2);
  await page.waitForTimeout(250);
  await clickCenter(page, row.getByRole("button", { name }).first());
};

function scenarios(): Scenario[] {
  return [
    { name: "message-menu", open: (page) => rightClickMessage(page), close: outside },
    { name: "message-menu-escape", open: (page) => rightClickMessage(page), close: pressEscape },
    {
      name: "message-menu-pick-item",
      open: (page) => rightClickMessage(page),
      close: (page) => clickCenter(page, page.getByRole("menuitem", { name: "Copy message" })),
    },
    {
      name: "message-menu-right-click-elsewhere",
      open: (page) => rightClickMessage(page, 3),
      close: (page) => rightClickMessage(page, 5),
      pixels: false,
    },
    {
      // Closed while its enter still plays: the exit goes on from what the menu shows, never back to full strength.
      name: "message-menu-close-during-enter",
      open: async (page) => {
        const box = await message(page, 3).boundingBox({ timeout: 5_000 });
        if (!box) throw new Error("No message row.");
        await page.mouse.click(box.x + 180, box.y + box.height / 2, { button: "right" });
      },
      close: (page) => page.mouse.click(OUTSIDE.x, OUTSIDE.y),
      holdMs: 30,
    },
    {
      name: "message-react-submenu",
      open: async (page) => {
        await rightClickMessage(page);
        await page.waitForTimeout(300);
        const react = page.getByRole("menuitem", { name: "React" });
        const box = await react.boundingBox({ timeout: 5_000 });
        if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
      },
      close: outside,
    },
    { name: "message-more-actions", open: (page) => hoverMessageButton(page, "More actions"), close: outside },
    { name: "reaction-picker", open: (page) => hoverMessageButton(page, "Add reaction"), close: outside },
    {
      name: "sidebar-agent-menu",
      open: (page) =>
        clickCenter(page, page.locator(".sidebar-agent-item").filter({ hasText: "Charts" }).first(), "right"),
      close: outside,
    },
    { name: "filter-chats", open: (page) => clickCenter(page, button(page, "Filter chats")), close: outside },
    {
      name: "new-menu",
      open: (page) => clickCenter(page, button(page, "New agent, channel or folder")),
      close: outside,
    },
    {
      name: "model-picker",
      open: (page) => clickCenter(page, page.locator(".provider-model-trigger").first()),
      close: outside,
    },
    { name: "pinned-messages", open: (page) => clickCenter(page, button(page, "Pinned messages")), close: outside },
    { name: "rail-more", open: (page) => clickCenter(page, button(page, "More")), close: outside },
    { name: "rail-help", open: (page) => clickCenter(page, button(page, "Help")), close: outside },
    {
      name: "server-menu",
      open: (page) => clickCenter(page, button(page, "Open server menu for Local")),
      close: outside,
    },
    {
      name: "rail-tooltip",
      open: async (page) => {
        const box = await button(page, "Workflows").boundingBox({ timeout: 5_000 });
        if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 3 });
      },
      close: (page) => page.mouse.move(OUTSIDE.x, OUTSIDE.y, { steps: 3 }),
    },
    { name: "delete-dialog-escape", open: openDeleteDialog, close: pressEscape },
    { name: "delete-dialog-outside", open: openDeleteDialog, close: (page) => click(page, 30, 520) },
    {
      name: "delete-dialog-cancel",
      open: openDeleteDialog,
      close: (page) => clickCenter(page, page.getByRole("button", { name: "Cancel" })),
    },
    {
      name: "search-dialog-escape",
      open: (page) => clickCenter(page, button(page, "Search OpenBot")),
      close: pressEscape,
    },
    {
      name: "search-dialog-outside",
      open: (page) => clickCenter(page, button(page, "Search OpenBot")),
      close: (page) => click(page, 40, 840),
    },
    // Last: these leave the chat for the settings page.
    { name: "settings-select", open: openSettingsSelect, close: (page) => click(page, 700, 820) },
    {
      name: "settings-select-pick",
      open: openSettingsSelect,
      close: (page) => clickCenter(page, page.getByRole("option").last()),
    },
  ];
}

async function openDeleteDialog(page: Page): Promise<void> {
  await rightClickMessage(page);
  await page.waitForTimeout(400);
  await clickCenter(page, page.getByRole("menuitem", { name: "Delete" }));
}

async function openSettingsSelect(page: Page): Promise<void> {
  if (!(await page.locator(".ui-select-trigger").first().isVisible())) {
    await clickCenter(page, button(page, "Settings"));
    await page.waitForTimeout(1_500);
  }
  await clickCenter(page, page.locator(".ui-select-trigger").first());
}

async function menus(): Promise<void> {
  const appRoot = resolve(argument("app") ?? PROJECT_ROOT);
  const label = argument("label") ?? "run";
  const only = argument("only")?.split(",");
  const cpu = Number(argument("cpu") ?? 1);
  const outDirectory = resolve(argument("out") ?? join(ROOT, "runs", label));
  const name = `menus-${label}`;
  const { active } = profile(name);
  if (!existsSync(TEMPLATE)) throw new Error("No template: run `seed` first.");
  rmSync(guarded(active), { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", TEMPLATE, active]);
  const auth = await startAuth();
  const app = await launch(appRoot, name, auth.url, {}, { x: 40, y: 40, ...VIEWPORT });
  const results: ScenarioResult[] = [];
  try {
    const page = app.page;
    await page.locator(".sidebar-agent-item").first().waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    await page.waitForTimeout(2_000);
    await dismissDialogs(page);
    await page.locator(".sidebar-agent-item").filter({ hasText: "Notes" }).first().click();
    await page.waitForTimeout(2_500);
    const cdp = await page.context().newCDPSession(page);
    if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
    // A busy app (agents streaming, IPC traffic, as in Elias's recording): some timer chains of short main-thread
    // tasks, so a zero-delay timer waits behind them for a frame or two.
    const busy = Number(argument("busy") ?? 0);
    const chains = Number(argument("chains") ?? 3);
    if (busy > 0)
      await page.evaluate(`(() => {
        const work = () => {
          const end = performance.now() + ${busy};
          while (performance.now() < end) {}
          setTimeout(work, 0);
        };
        for (let chain = 0; chain < ${chains}; chain += 1) setTimeout(work, 0);
      })()`);
    const rate = Number(argument("rate") ?? 1);
    if (rate !== 1) {
      await cdp.send("Animation.enable");
      await cdp.send("Animation.setPlaybackRate", { playbackRate: rate });
    }
    const framesRoot = join(ROOT, "frames", label);
    rmSync(guarded(framesRoot), { recursive: true, force: true });
    for (const scenario of scenarios()) {
      if (only && !only.includes(scenario.name)) continue;
      try {
        const result = await runScenario(page, scenario, framesRoot, VIEWPORT);
        results.push(result);
        logger.info(
          `${label} ${scenario.name}: dom rise ${result.domRise}, pixel rise ${result.pixelRise}, ${result.frames} frames, jumps ${result.oneFrameJumps}`,
        );
      } catch (error) {
        logger.info(`${label} ${scenario.name}: failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      await page.keyboard.press("Escape").catch(() => undefined);
      await page.mouse.move(OUTSIDE.x, OUTSIDE.y);
      await page.waitForTimeout(500);
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }).catch(() => undefined);
    mkdirSync(outDirectory, { recursive: true });
    writeFileSync(join(outDirectory, `${label}-results.json`), `${JSON.stringify({ label, cpu, results }, null, 2)}\n`);
  } finally {
    await app.stop();
    await auth.stop();
  }
  const failed = results.filter((result) => result.domRise > 0 || result.pixelRise > 0);
  process.stdout.write(
    `${JSON.stringify({ label, cpu, scenarios: results.length, failed: failed.map((result) => result.name) })}\n`,
  );
}

const command = process.argv[2];
if (command === "seed") await seed();
else if (command === "open") await open();
else if (command === "menus") await menus();
else {
  process.stderr.write("Usage: lab.ts seed | open --app=<root> --name=<name> | menus --app=<root> --label=<label>\n");
  process.exit(2);
}
