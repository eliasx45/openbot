// Fork (docs/fork/FEATURES.md, "Race and flicker lab"): a fake test instance for the flicker and race
// checks. It never reads or writes live OpenBot data: everything stays under ~/Library/Caches/openbot-race-flicker.
//
//   bun scripts/fork/race-flicker/lab.ts seed                       build the fake profile once (signs in a fake account)
//   bun scripts/fork/race-flicker/lab.ts open --app=<root> --name=a [--x=1400 --y=60] [--env=KEY=VALUE]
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

const logger = createOpenBotLogger("race-flicker-lab", (line) => process.stderr.write(`${line}\n`), "info");
const english = translateFor("en");
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ROOT = join(homedir(), "Library", "Caches", "openbot-race-flicker");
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
  return ensureBenchAuthApi(PROJECT_ROOT, directory(LOGS), logger);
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

/** Per-frame probe in the app window: sidebar rows, the unread banner, the chat scroll, long tasks. */
const PROBE = `(() => {
  if (window.__lab) return true;
  const lab = (window.__lab = { frames: [], longTasks: [] });
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) lab.longTasks.push({ at: entry.startTime, ms: entry.duration });
    }).observe({ type: "longtask", buffered: false });
  } catch {}
  const tick = (now) => {
    const rows = [...document.querySelectorAll(".sidebar-agent-item")].map((row) => {
      const box = row.getBoundingClientRect();
      return {
        name: row.querySelector(".agent-row-name")?.textContent?.trim() ?? "",
        top: Math.round(box.top * 10) / 10,
        preview: row.querySelector(".agent-row-preview")?.textContent?.trim() ?? "",
      };
    });
    const scroller = document.querySelector(".conversation-scroll");
    const banner = document.querySelector(".unread-messages-banner");
    const unreadHeader = document.querySelector(".sidebar-unread-group header")?.textContent?.trim() ?? null;
    lab.frames.push({
      t: now,
      rows,
      unreadHeader,
      banner: banner ? banner.textContent.trim() : null,
      scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
      scrollHeight: scroller ? scroller.scrollHeight : null,
      divider: Boolean(document.querySelector(".unread-messages-divider")),
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;

async function screencast(page: Page, directoryPath: string) {
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  mkdirSync(directoryPath, { recursive: true });
  cdp.on("Page.screencastFrame", (frame) => {
    const file = join(directoryPath, `f${String(frames.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    frames.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000 });
    void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 85, everyNthFrame: 1 });
  return {
    stop: async (mp4: string, label: string) => {
      await cdp.send("Page.stopScreencast").catch(() => undefined);
      await cdp.detach().catch(() => undefined);
      if (frames.length < 2) return 0;
      const list = frames
        .map((frame, index) => {
          const next = frames[index + 1];
          const duration = next ? Math.max(0.001, next.at - frame.at) : 0.05;
          return `file '${frame.file}'\nduration ${duration.toFixed(4)}`;
        })
        .join("\n");
      const listFile = join(directoryPath, "frames.txt");
      writeFileSync(listFile, `${list}\nfile '${frames.at(-1)?.file}'\n`);
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
        "-vf",
        "fps=60,scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        "-crf",
        "20",
        mp4,
      ]);
      void label;
      return frames.length;
    },
  };
}

interface ProbeFrame {
  t: number;
  rows: { name: string; top: number; preview: string }[];
  unreadHeader: string | null;
  banner: string | null;
  scrollTop: number | null;
  scrollHeight: number | null;
  divider: boolean;
}

/** Numbers from the probe: row teleports, order flips, banner flashes, scroll jumps, dropped frames. */
export function probeMetrics(frames: ProbeFrame[], longTasks: { at: number; ms: number }[]) {
  let rowTeleports = 0;
  let rowSlideFrames = 0;
  let orderChanges = 0;
  let bannerShows = 0;
  let bannerHides = 0;
  const bannerSpans: number[] = [];
  let bannerSince: number | null = null;
  let scrollJumps = 0;
  let maxScrollJump = 0;
  let droppedFrames = 0;
  let unreadHeaderChanges = 0;
  for (let index = 1; index < frames.length; index += 1) {
    const before = frames[index - 1];
    const now = frames[index];
    if (!before || !now) continue;
    if (now.t - before.t > 25) droppedFrames += 1;
    const tops = new Map(before.rows.map((row) => [row.name, row.top]));
    let moved = 0;
    for (const row of now.rows) {
      const top = tops.get(row.name);
      if (top === undefined) continue;
      const delta = Math.abs(row.top - top);
      if (delta >= 20) rowTeleports += 1;
      else if (delta >= 0.5) moved += 1;
    }
    if (moved > 0) rowSlideFrames += 1;
    if (before.rows.map((row) => row.name).join() !== now.rows.map((row) => row.name).join()) orderChanges += 1;
    if (before.unreadHeader !== now.unreadHeader) unreadHeaderChanges += 1;
    if (!before.banner && now.banner) {
      bannerShows += 1;
      bannerSince = now.t;
    }
    if (before.banner && !now.banner) {
      bannerHides += 1;
      if (bannerSince !== null) bannerSpans.push(Math.round(now.t - bannerSince));
      bannerSince = null;
    }
    if (before.scrollTop !== null && now.scrollTop !== null && before.scrollHeight === now.scrollHeight) {
      const jump = Math.abs(now.scrollTop - before.scrollTop);
      if (jump > 80) scrollJumps += 1;
      maxScrollJump = Math.max(maxScrollJump, jump);
    }
  }
  const last = frames.at(-1);
  return {
    frames: frames.length,
    droppedFrames,
    longTasks: longTasks.length,
    longTaskMs: Math.round(longTasks.reduce((sum, task) => sum + task.ms, 0)),
    rowTeleports,
    rowSlideFrames,
    orderChanges,
    unreadHeaderChanges,
    bannerShows,
    bannerHides,
    bannerShortestMs: bannerSpans.length ? Math.min(...bannerSpans) : null,
    scrollJumps,
    maxScrollJump,
    previews: last ? Object.fromEntries(last.rows.map((row) => [row.name, row.preview])) : {},
  };
}

async function runScenario(): Promise<void> {
  const appRoot = resolve(argument("app") ?? PROJECT_ROOT);
  const name = argument("name") ?? "run";
  const label = argument("label") ?? name;
  const outDirectory = resolve(argument("out") ?? join(ROOT, "runs"));
  const { active } = profile(name);
  if (!existsSync(TEMPLATE)) throw new Error("No template: run `seed` first.");
  rmSync(guarded(active), { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", TEMPLATE, active]);
  const auth = await startAuth();
  const app = await launch(appRoot, name, auth.url, {}, { x: 40, y: 40, width: 1300, height: 860 });
  try {
    const page = app.page;
    await page.locator(".sidebar-agent-item").first().waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    await page.waitForTimeout(3_000);
    await dismissDialogs(page);
    await page.evaluate(PROBE);
    const cast = await screencast(page, join(ROOT, "frames", label));
    const step = async (what: string, run: () => Promise<unknown>, after: number) => {
      logger.info(`${label}: ${what}`);
      await run();
      await page.waitForTimeout(after);
    };
    const open = (agent: string) => page.locator(".sidebar-agent-item").filter({ hasText: agent }).first().click();
    const lastMessage: Record<string, number> = { "flicker-charts": 49, "flicker-notes": 5, "flicker-launch": 2 };
    const markRead = (agentId: string) =>
      page.evaluate(
        `window.openbot.agent.markConversationRead(${JSON.stringify({ agentId, throughMessageId: `${agentId}-a${lastMessage[agentId] ?? 0}` })})`,
      );
    await page.waitForTimeout(600);
    await step("open Charts (50 unread)", () => open("Charts"), 3_500);
    await step("Charts read from outside the view (as the seed did)", () => markRead("flicker-charts"), 1_500);
    await step("Notes read from outside", () => markRead("flicker-notes"), 2_000);
    for (const agent of ["Notes", "Launch", "Charts", "Notes", "Charts", "Launch", "Charts"]) {
      await step(`switch to ${agent}`, () => open(agent), 180);
    }
    await page.waitForTimeout(2_500);
    const probe = String(await page.evaluate("JSON.stringify(window.__lab)"));
    const data: { frames: ProbeFrame[]; longTasks: { at: number; ms: number }[] } = JSON.parse(probe);
    mkdirSync(outDirectory, { recursive: true });
    const frames = await cast.stop(join(outDirectory, `${label}.mp4`), label);
    const metrics = { label, screencastFrames: frames, ...probeMetrics(data.frames, data.longTasks) };
    writeFileSync(join(outDirectory, `${label}-metrics.json`), `${JSON.stringify(metrics, null, 2)}\n`);
    writeFileSync(join(ROOT, `${label}-probe.json`), probe);
    process.stdout.write(`${JSON.stringify(metrics)}\n`);
  } finally {
    await app.stop();
    await auth.stop();
  }
}

const ISLAND_PROBE = `(() => {
  if (window.__labIsland) return true;
  const lab = (window.__labIsland = { frames: [] });
  // The screencast sends a frame only when the page paints: a 1 px pixel that changes every frame keeps
  // it painting, so the video does not hold a half-faded frame after an animation ends.
  const pulse = document.createElement("div");
  pulse.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;pointer-events:none;opacity:0.02";
  document.body.append(pulse);
  const tick = (now) => {
    pulse.style.background = Math.round(now / 16) % 2 ? "#000" : "#010101";
    const names = [...document.querySelectorAll(".dynamic-island-surface-compact-name")].map((name) => {
      let opacity = 1;
      for (let node = name; node && node instanceof Element; node = node.parentElement) {
        opacity *= Number(getComputedStyle(node).opacity);
      }
      const clip = name.closest(".dynamic-island-shell, .dynamic-island") ?? document.body;
      const box = name.getBoundingClientRect();
      const bounds = clip.getBoundingClientRect();
      const shown = Math.max(0, Math.min(box.right, bounds.right) - Math.max(box.left, bounds.left));
      return {
        text: name.textContent.trim(),
        opacity: Math.round(opacity * 100) / 100,
        cut: name.scrollWidth > name.clientWidth + 1 || shown + 1 < box.width,
      };
    });
    lab.frames.push({ t: now, names });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;

async function islandScenario(): Promise<void> {
  const appRoot = resolve(argument("app") ?? PROJECT_ROOT);
  const label = argument("label") ?? "island";
  const outDirectory = resolve(argument("out") ?? join(ROOT, "runs"));
  const name = `island-${label}`;
  const { active } = profile(name);
  rmSync(guarded(active), { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", TEMPLATE, active]);
  const auth = await startAuth();
  // A test copy shows the island only when asked (the fix this lab checks); it stays hidden here too.
  const app = await launch(
    appRoot,
    name,
    auth.url,
    { OPENBOT_DEV_ABOVE_APPS: "1" },
    { x: 40, y: 40, width: 1300, height: 860 },
  );
  try {
    await app.page.locator(".sidebar-agent-item").first().waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
    const island = await waitFor("the Dynamic Island window", READY_TIMEOUT_MS, async () => {
      for (const candidate of app.browser.contexts().flatMap((context) => context.pages())) {
        if (candidate.url().includes("surface=dynamic-island")) return candidate;
      }
      return null;
    });
    await island.waitForTimeout(3_000);
    await island.evaluate(ISLAND_PROBE);
    const cast = await screencast(island, join(ROOT, "frames", `island-${label}`));
    const agents = [
      { id: "flicker-notes", name: "Notes", hue: 150 },
      { id: "flicker-launch", name: "Launch", hue: 320 },
      { id: "flicker-charts", name: "Charts", hue: 0 },
      { id: "flicker-launch", name: "Launch", hue: 320 },
      { id: "flicker-notes", name: "Notes", hue: 150 },
    ];
    for (const [index, agent] of agents.entries()) {
      const presentation = {
        serverId: "local",
        mode: "message",
        unreadCount: 1,
        message: {
          agent: { id: agent.id, name: agent.name, avatarSeed: agent.id, avatarHue: agent.hue, avatarUrl: null },
          messageId: `island-${index}`,
          text: `Update ${index + 1} from ${agent.name}.`,
          createdAt: new Date().toISOString(),
        },
      };
      await app.inspector?.evaluate(`(() => {
        const { webContents } = require("electron");
        for (const contents of webContents.getAllWebContents()) {
          if (contents.getURL().includes("surface=dynamic-island")) contents.send("dynamic-island:presentation", ${JSON.stringify(presentation)});
        }
        return true;
      })()`);
      await island.waitForTimeout(1_200);
    }
    const probe = String(await island.evaluate("JSON.stringify(window.__labIsland)"));
    const data: {
      frames: { t: number; names: { text: string; opacity: number; cut: boolean }[] }[];
    } = JSON.parse(probe);
    mkdirSync(outDirectory, { recursive: true });
    const frames = await cast.stop(join(outDirectory, `island-${label}.mp4`), label);
    const visibleCut = data.frames.filter((frame) => frame.names.some((item) => item.opacity > 0.4 && item.cut)).length;
    const both = data.frames.filter((frame) => frame.names.filter((item) => item.opacity > 0.05).length > 1).length;
    const metrics = {
      label,
      screencastFrames: frames,
      frames: data.frames.length,
      framesWithAVisibleCutName: visibleCut,
      framesWithTwoNamesFading: both,
      namesSeen: [...new Set(data.frames.flatMap((frame) => frame.names.map((item) => item.text)))],
    };
    writeFileSync(join(outDirectory, `island-${label}-metrics.json`), `${JSON.stringify(metrics, null, 2)}\n`);
    writeFileSync(join(ROOT, `island-${label}-probe.json`), probe);
    process.stdout.write(`${JSON.stringify(metrics)}\n`);
  } finally {
    await app.stop();
    await auth.stop();
  }
}

const command = process.argv[2];
if (command === "seed") await seed();
else if (command === "open") await open();
else if (command === "run") await runScenario();
else if (command === "island") await islandScenario();
else {
  process.stderr.write("Usage: lab.ts seed | open --app=<root> --name=<name>\n");
  process.exit(2);
}
