import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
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
import type { ConversationMessage, OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import { ensureBenchAuthApi, signInBenchAccount } from "../../dev-automation/bench-auth";
import { verifyBrowserOwnership } from "../../dev-automation/cdp-client";
import { InspectorClient } from "../../dev-automation/inspector-client";
import { withoutElectronRuntimeFlags } from "../../electron-spawn-env";
import { CAMERA_DIAGRAM, CHART_KINDS, chartMessage, chartSource, Random } from "./fixtures";

interface ProbeState {
  longtasks: [number, number][];
  frames: number[];
  lastTaskEnd: number;
}

interface PhaseMetrics {
  longTasks: number;
  longTaskMs: number;
  longestTaskMs: number;
  blockingMs: number;
  frames: number;
  droppedFrames: number;
  framesOver50ms: number;
  p95FrameMs: number;
  worstFrameMs: number;
  layoutShift: number;
  drawingPlaceholdersShown: number;
  drawingInViewMs: number;
}

interface PhaseExtra {
  visibleDiagramsReadyMs?: number | null;
  allDiagramsSettledMs?: number | null;
  visibleReadyMs?: number | null;
  visibleReadyAfterScrollMs?: number | null;
  scrollMs?: number;
  failureText?: string | null;
}

interface PhaseReport extends PhaseMetrics, PhaseExtra {
  heap: { usedMb: number; totalMb: number };
  view: View | null;
}

interface RunReport {
  label: string;
  appRoot: string;
  startedAt: string;
  phases: Record<string, PhaseReport>;
  heapIdle?: { usedMb: number; totalMb: number };
  heapEnd?: { usedMb: number; totalMb: number };
  video?: string | null;
}

interface ProbeMermaid {
  initialize(config: {
    startOnLoad: boolean;
    securityLevel: string;
    theme: string;
    htmlLabels: boolean;
    suppressErrorRendering: boolean;
  }): void;
  render(id: string, source: string): Promise<{ svg: string }>;
}

declare global {
  interface Window {
    openbot: OpenBotDesktopApi;
    __chartsFast?: ProbeState;
    __probeInit?: boolean;
    mermaid?: ProbeMermaid;
  }
}

const logger = createOpenBotLogger("charts-fast", (line) => process.stderr.write(`${line}\n`), "info");
const english = translateFor("en");
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const ROOT = resolve(
  process.env.OPENBOT_CHARTS_FAST_ROOT?.trim() || join(homedir(), "Library", "Caches", "openbot-charts-fast"),
);
const ACTIVE = join(ROOT, "active");
const USER_DATA = join(ACTIVE, "user-data");
const HOME = join(ACTIVE, "home");
const TEMPLATE = join(ROOT, "template");
const REGISTRY = join(ROOT, "dev-registry");
const LOGS = join(ROOT, "logs");
const WINDOW = { x: 40, y: 40, width: 1440, height: 900 } as const;
const CHARTS_AGENT = { id: "charts-fast-charts", name: "Charts" } as const;
const NOTES_AGENT = { id: "charts-fast-notes", name: "Notes" } as const;
const AGENT_MODEL = { provider: "codex", model: "gpt-5.5", reasoningEffort: "low" } as const;
const READY_TIMEOUT_MS = 120_000;
const CAMERA_HEADING = "D. 3-Minute Engineering Mini-Lesson";
// Fork #174: keep Chromium's renderer priority as in the real app (a hidden window's renderer is lowered).
const PRODUCTION_PRIORITY = process.env.OPENBOT_CHARTS_FAST_PRODUCTION_PRIORITY === "1";

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

function forbidden(path: string): void {
  const target = realish(path);
  const live = [
    join(homedir(), "Library", "Application Support", "OpenBot"),
    join(homedir(), "OpenBot", "Agents"),
    join(homedir(), "Library", "Caches", "OpenBot"),
  ].map(realish);
  for (const root of live) {
    if (target === root || target.startsWith(root + sep) || root.startsWith(target + sep)) {
      throw new Error(`Refusing ${target}: it holds live OpenBot data.`);
    }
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

function chartsMessages(): ConversationMessage[] {
  const random = new Random(4_242);
  const messages: ConversationMessage[] = [];
  const start = Date.now() - 3 * 60 * 60_000;
  let clock = start;
  const at = () => {
    clock += 60_000;
    return new Date(clock).toISOString();
  };
  for (const [index, kind] of CHART_KINDS.entries()) {
    if (index % 5 === 0) {
      messages.push({
        id: `charts-u${index}`,
        author: "user",
        source: "user",
        text: `Draw the next five diagrams (${index + 1} to ${index + 5}), please.`,
        createdAt: at(),
        status: "completed",
      });
    }
    messages.push({
      id: `charts-a${index}`,
      turnId: `charts-t${Math.floor(index / 5)}`,
      author: "assistant",
      itemType: "agentMessage",
      text: chartMessage(random, kind, index),
      createdAt: at(),
      status: "completed",
    });
  }
  if (process.argv.includes("--with-camera")) {
    messages.push({
      id: "charts-camera",
      turnId: "charts-camera-turn",
      author: "assistant",
      itemType: "agentMessage",
      text: [
        `### ${CAMERA_HEADING}: "Fix the Camera Before Tuning the Prompt"`,
        "",
        "When a vision critic misses subtle polish, fix what it sees first:",
        "",
        "```mermaid",
        CAMERA_DIAGRAM.trimEnd(),
        "```",
        "",
        "Why those optical fixes unlocked two more catches.",
      ].join("\n"),
      createdAt: at(),
      status: "completed",
    });
  }
  return messages;
}

function notesMessages(): ConversationMessage[] {
  const start = Date.now() - 2 * 60 * 60_000;
  return Array.from({ length: 12 }, (_, index) => ({
    id: `notes-${index}`,
    author: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    ...(index % 2 === 0
      ? { source: "user" as const }
      : { itemType: "agentMessage" as const, turnId: `notes-t${index}` }),
    text: index % 2 === 0 ? `Short question ${index}?` : `A short answer for question ${index - 1}.`,
    createdAt: new Date(start + index * 60_000).toISOString(),
    status: "completed" as const,
  }));
}

async function buildDatabase(): Promise<Record<string, string>> {
  forbidden(ACTIVE);
  rmSync(ACTIVE, { recursive: true, force: true });
  directory(USER_DATA);
  directory(HOME);
  const { OpenBotDatabase } = await import("../../../src/backend/openbot-database");
  const { AgentStore } = await import("../../../src/backend/agent-store");
  const { MailboxStore } = await import("../../../src/backend/mailbox-store");
  const { runCauseEffect } = await import("../../../src/backend/effect-boundary");
  const { writeSetupState } = await import("../../../src/main/setup-store");
  const database = new OpenBotDatabase(USER_DATA);
  const agentStore = new AgentStore(USER_DATA, HOME, database);
  const lastIds: Record<string, string> = {};
  try {
    await runCauseEffect(agentStore.initialize());
    const mailbox = new MailboxStore(USER_DATA, agentStore.sharedRoot, agentStore.database);
    await runCauseEffect(mailbox.initialize());
    for (const [agent, messages] of [
      [CHARTS_AGENT, chartsMessages()],
      [NOTES_AGENT, notesMessages()],
    ] as const) {
      await runCauseEffect(agentStore.getOrCreate(agent.id, agent.name, "Charts test agent"));
      await runCauseEffect(
        agentStore.updateAgent({
          agentId: agent.id,
          name: agent.name,
          title: "Charts test agent",
          description: "Fake agent with generated diagrams.",
          provider: AGENT_MODEL.provider,
          model: AGENT_MODEL.model,
          reasoningEffort: AGENT_MODEL.reasoningEffort,
          avatarSeed: agent.id,
          avatarHue: null,
        }),
      );
      const threadId = await runCauseEffect(agentStore.ensureThreadId(agent.id));
      agentStore.database.persistConversation(
        { agentId: agent.id, threadId, activeTurnId: null, revision: 0, messages: [...messages] },
        "dev-seed.created",
        { chartsFast: 1 },
        `charts-fast:${agent.id}`,
      );
      const last = messages[messages.length - 1];
      if (last) lastIds[agent.id] = last.id;
    }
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
  return lastIds;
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

interface App {
  browser: Browser;
  page: Page;
  child: ChildProcess;
  stop: () => Promise<void>;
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
  BrowserWindow.prototype.show = function () {
    hide(this);
    show.call(this);
  };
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

async function startHidden(inspectPort: number): Promise<InspectorClient> {
  const inspector = await waitFor("the main-process inspector", READY_TIMEOUT_MS, () =>
    InspectorClient.connect(inspectPort),
  );
  const paused = new Promise<void>((resolve) => inspector.on("Debugger.paused", () => resolve()));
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
  if (!isDynamicRecord(hidden) || !isDynamicRecord(hidden.result) || hidden.result.value !== true) {
    throw new Error(`The test app could not be hidden: ${JSON.stringify(hidden).slice(0, 300)}`);
  }
  return inspector;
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

interface AppProcess {
  child: ChildProcess;
  pid: number;
  inspector: InspectorClient;
  stop: (browser?: Browser) => Promise<void>;
}

// `cdpPort` null: no remote debugging at all. A CDP client (Playwright) attached to the app keeps every page,
// even a hidden one, at normal process priority, so a test that needs the real priority runs without one.
async function startApp(
  appRoot: string,
  authApiUrl: string,
  logName: string,
  cdpPort: number | null,
): Promise<AppProcess> {
  forbidden(USER_DATA);
  const electron = createRequire(join(appRoot, "package.json"))("electron");
  if (!isString(electron)) throw new Error("No Electron binary.");
  if (!existsSync(join(appRoot, "out", "main", "index.js"))) throw new Error(`No built app in ${appRoot}/out.`);
  const inspectPort = await freePort();
  directory(LOGS);
  const log = openSync(join(LOGS, logName), "a", 0o600);
  const base = withoutElectronRuntimeFlags(process.env);
  for (const key of Object.keys(base)) {
    if (/^(ANTHROPIC|OPENAI|CLAUDE|CODEX|XAI|GROK|OPENROUTER|GEMINI|GOOGLE|MISTRAL|OPENBOT_)/u.test(key))
      delete base[key];
  }
  const child = spawn(
    electron,
    [
      `--inspect-brk=127.0.0.1:${inspectPort}`,
      `--user-data-dir=${USER_DATA}`,
      "--use-mock-keychain",
      ...(PRODUCTION_PRIORITY ? [] : ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"]),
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
        ...(cdpPort === null ? {} : { OPENBOT_DEV_REMOTE_DEBUGGING_PORT: String(cdpPort) }),
        OPENBOT_AUTH_API_URL: authApiUrl,
        OPENBOT_CLAUDE_PATH: "/usr/bin/false",
        OPENBOT_FORK_RESTART_RESUME: "0",
        OPENBOT_FORK_FOLLOW_THROUGH: "0",
        OPENBOT_FORK_TEAM_WATCHDOG: "0",
        OPENBOT_FORK_TEAM_GUARDS: "0",
        OPENBOT_FORK_SKIP_TOUCH_ID: "1",
        OPENBOT_TEST_INVISIBLE: "1",
        ...(PRODUCTION_PRIORITY ? { OPENBOT_TEST_RENDERER_BACKGROUNDING: "1" } : {}),
      },
    },
  );
  closeSync(log);
  const pid = child.pid;
  if (pid === undefined) throw new Error("Electron did not start.");
  let inspector: InspectorClient | undefined;
  const stop = async (browser?: Browser) => {
    inspector?.close();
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
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  };
  try {
    inspector = await startHidden(inspectPort);
    return { child, pid, inspector, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function launch(appRoot: string, authApiUrl: string, logName: string): Promise<App> {
  const cdpPort = await freePort();
  const { child, pid, inspector, stop: stopApp } = await startApp(appRoot, authApiUrl, logName, cdpPort);
  let browser: Browser | undefined;
  const stop = () => stopApp(browser);
  try {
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
      'require("electron").BrowserWindow.getAllWindows().map((window) => [window.getOpacity(), window.isFocusable(), window.webContents.getURL().slice(0, 60)])',
    );
    logger.info(`test windows (opacity, focusable, url): ${JSON.stringify(windows)}`);
    return { browser, page, child, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function startAuth() {
  const fixed = process.env.OPENBOT_CHARTS_FAST_AUTH_URL?.trim();
  if (fixed) return { url: fixed, stop: async () => undefined };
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

async function waitForWorkspace(page: Page): Promise<void> {
  await page.locator(".sidebar-agent-item").first().waitFor({ state: "visible", timeout: READY_TIMEOUT_MS });
}

async function seed(): Promise<void> {
  const lastIds = await buildDatabase();
  const auth = await startAuth();
  const app = await launch(PROJECT_ROOT, auth.url, "seed.log");
  try {
    await signInBenchAccount(app.page, logger);
    await waitForWorkspace(app.page);
    await app.page.waitForTimeout(15_000);
    await dismissDialogs(app.page);
    await app.page.evaluate(async (ids) => {
      const api = window.openbot;
      for (const [agentId, throughMessageId] of Object.entries(ids)) {
        await api.agent.markConversationRead({ agentId, throughMessageId }).catch(() => undefined);
      }
      await api.setAppAppearancePreference({ appearance: "dark" }).catch(() => undefined);
    }, lastIds);
    await app.page.waitForTimeout(2_000);
  } finally {
    await app.stop();
    await auth.stop();
  }
  forbidden(TEMPLATE);
  rmSync(TEMPLATE, { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", ACTIVE, TEMPLATE]);
  logger.info(`template saved: ${TEMPLATE}`);
}

function restore(): void {
  if (!existsSync(TEMPLATE)) throw new Error("No template. Run: bun scripts/fork/charts-fast/bench.ts seed");
  forbidden(ACTIVE);
  rmSync(ACTIVE, { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", TEMPLATE, ACTIVE]);
}

const MONITOR = `(() => {
  if (window.__chartsFast) return;
  const state = { longtasks: [], frames: [], shifts: [], drawing: 0, drawingInView: 0, failures: 0, lastTaskEnd: 0, last: performance.now() };
  window.__chartsFast = state;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      state.longtasks.push([entry.startTime, entry.duration]);
      state.lastTaskEnd = entry.startTime + entry.duration;
    }
  }).observe({ type: "longtask" });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) state.shifts.push([entry.startTime, entry.value]);
  }).observe({ type: "layout-shift" });
  const frame = (time) => {
    state.frames.push(time - state.last);
    state.last = time;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  setInterval(() => {
    const scroller = document.querySelector(".conversation-scroll");
    if (!scroller) return;
    const box = scroller.getBoundingClientRect();
    const shown = [...scroller.querySelectorAll(".message-preview-status")].some((node) => {
      const rect = node.getBoundingClientRect();
      return rect.bottom > box.top && rect.top < box.bottom && rect.height > 0;
    });
    if (shown) state.drawingInView += 100;
  }, 100);
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(".message-preview-status")) state.drawing += 1;
        state.drawing += node.querySelectorAll(".message-preview-status").length;
      }
  }).observe(document.body, { childList: true, subtree: true });
})()`;

const TAKE = `(() => {
  const state = window.__chartsFast;
  const longtasks = state.longtasks.splice(0);
  const frames = state.frames.splice(0);
  const shifts = state.shifts.splice(0);
  const drawing = state.drawing;
  const drawingInView = state.drawingInView;
  state.drawing = 0;
  state.drawingInView = 0;
  const sorted = [...frames].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0;
  const dropped = frames.reduce((sum, delta) => sum + Math.max(0, Math.round(delta / 16.667) - 1), 0);
  return {
    longTasks: longtasks.length,
    longTaskMs: Math.round(longtasks.reduce((sum, [, d]) => sum + d, 0)),
    longestTaskMs: Math.round(Math.max(0, ...longtasks.map(([, d]) => d))),
    blockingMs: Math.round(longtasks.reduce((sum, [, d]) => sum + Math.max(0, d - 50), 0)),
    frames: frames.length,
    droppedFrames: dropped,
    framesOver50ms: frames.filter((d) => d > 50).length,
    p95FrameMs: Math.round(pick(0.95) * 10) / 10,
    worstFrameMs: Math.round(Math.max(0, ...frames)),
    layoutShift: Math.round(shifts.reduce((sum, [, v]) => sum + v, 0) * 1000) / 1000,
    drawingPlaceholdersShown: drawing,
    drawingInViewMs: drawingInView,
  };
})()`;

const VIEW = `(() => {
  const scroller = document.querySelector(".conversation-scroll");
  if (!scroller) return null;
  const box = scroller.getBoundingClientRect();
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > box.top && rect.top < box.bottom && rect.height > 0;
  };
  const bodies = [...scroller.querySelectorAll('.message-preview-body[data-preview-kind="mermaid"]')];
  const shown = bodies.filter(visible);
  const pending = shown.filter((body) => body.querySelector(".message-preview-status") || !body.querySelector("img.message-preview-diagram"));
  const images = [...scroller.querySelectorAll("img.message-preview-diagram")];
  return {
    scrollTop: Math.round(scroller.scrollTop),
    scrollHeight: scroller.scrollHeight,
    clientHeight: scroller.clientHeight,
    mermaidBlocks: bodies.length,
    visibleBlocks: shown.length,
    visiblePending: pending.length,
    images: images.length,
    imagesDecoded: images.filter((image) => image.complete && image.naturalWidth > 0).length,
    failures: scroller.querySelectorAll(".message-preview-failure").length,
    domNodes: document.getElementsByTagName("*").length,
  };
})()`;

interface View {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  mermaidBlocks: number;
  visibleBlocks: number;
  visiblePending: number;
  images: number;
  imagesDecoded: number;
  failures: number;
  domNodes: number;
}

async function view(page: Page): Promise<View | null> {
  return page.evaluate<View | null>(VIEW);
}

async function visibleReady(page: Page, timeoutMs: number): Promise<number | null> {
  const started = Date.now();
  for (;;) {
    const state = await view(page).catch(() => null);
    if (state && state.visibleBlocks > 0 && state.visiblePending === 0) return Date.now() - started;
    if (Date.now() - started > timeoutMs) return null;
    await wait(50);
  }
}

async function allSettled(page: Page, timeoutMs: number): Promise<number | null> {
  const started = Date.now();
  for (;;) {
    const quietMs = await page
      .evaluate(() => {
        const end = window.__chartsFast?.lastTaskEnd ?? 0;
        return performance.now() - end;
      })
      .catch(() => 0);
    const state = await view(page).catch(() => null);
    if (Date.now() - started > 2_000 && quietMs > 1_500 && state && state.visiblePending === 0)
      return Date.now() - started - 1_500;
    if (Date.now() - started > timeoutMs) return null;
    await wait(100);
  }
}

async function heap(cdp: CDPSession): Promise<{ usedMb: number; totalMb: number }> {
  await cdp.send("HeapProfiler.collectGarbage");
  const usage = await cdp.send("Runtime.getHeapUsage");
  return { usedMb: Math.round(usage.usedSize / 1e5) / 10, totalMb: Math.round(usage.totalSize / 1e5) / 10 };
}

interface Screencast {
  stop: () => Promise<string | null>;
}

async function screencast(cdp: CDPSession, target: string): Promise<Screencast> {
  const frames = directory(join(ROOT, "frames", String(Date.now())));
  const times: number[] = [];
  cdp.on("Page.screencastFrame", (frame) => {
    const index = times.length;
    times.push(frame.metadata.timestamp ?? Date.now() / 1000);
    writeFileSync(join(frames, `${String(index).padStart(6, "0")}.jpg`), Buffer.from(frame.data, "base64"));
    void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 70,
    maxWidth: 1440,
    maxHeight: 900,
    everyNthFrame: 1,
  });
  return {
    stop: async () => {
      await cdp.send("Page.stopScreencast").catch(() => undefined);
      await wait(300);
      if (times.length < 2) return null;
      const list = readdirSync(frames).sort();
      const lines: string[] = [];
      for (const [index, name] of list.entries()) {
        const next = times[index + 1] ?? (times[index] ?? 0) + 1 / 30;
        lines.push(
          `file '${join(frames, name)}'`,
          `duration ${Math.max(1 / 120, next - (times[index] ?? 0)).toFixed(4)}`,
        );
      }
      lines.push(`file '${join(frames, list[list.length - 1] ?? "")}'`);
      const concat = join(frames, "frames.txt");
      writeFileSync(concat, `${lines.join("\n")}\n`);
      mkdirSync(dirname(target), { recursive: true });
      execFileSync("ffmpeg", [
        "-y",
        "-loglevel",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        concat,
        "-vf",
        "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        "-crf",
        "26",
        target,
      ]);
      rmSync(frames, { recursive: true, force: true });
      return target;
    },
  };
}

async function openAgent(page: Page, name: string): Promise<void> {
  await page.locator(".sidebar-agent-item").filter({ hasText: name }).first().click({ timeout: 180_000 });
}

async function waitForChat(page: Page, name: string): Promise<void> {
  await waitFor(`the ${name} chat`, 30_000, async () => {
    const state = await view(page);
    return state && state.scrollHeight > state.clientHeight * (name === CHARTS_AGENT.name ? 3 : 0) ? true : null;
  });
}

async function scrollerCentre(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator(".conversation-scroll").boundingBox();
  if (!box) throw new Error("No chat scroller.");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function run(label: string, appRoot: string, outDirectory: string): Promise<void> {
  restore();
  const auth = await startAuth();
  const app = await launch(appRoot, auth.url, `run-${label}.log`);
  const page = app.page;
  const phases: Record<string, PhaseReport> = {};
  const report: RunReport = { label, appRoot, startedAt: new Date().toISOString(), phases };
  let cast: Screencast | undefined;
  try {
    await waitForWorkspace(page);
    await page.waitForTimeout(6_000);
    await dismissDialogs(page);
    await openAgent(page, NOTES_AGENT.name);
    await waitForChat(page, NOTES_AGENT.name);
    await page.waitForTimeout(1_000);
    await page.reload();
    await waitForWorkspace(page);
    await page.waitForTimeout(6_000);
    await dismissDialogs(page);
    const cdp = await page.context().newCDPSession(page);
    await page.evaluate(MONITOR);
    report.heapIdle = await heap(cdp);
    cast = await screencast(cdp, join(outDirectory, `${label}.mp4`));
    await page.waitForTimeout(500);
    await page.evaluate(TAKE);

    const markPhase = async (name: string, extra: PhaseExtra = {}) => {
      const metrics = await page.evaluate<PhaseMetrics>(TAKE);
      const state = await view(page);
      phases[name] = { ...metrics, ...extra, heap: await heap(cdp), view: state };
      logger.info(`${name}: ${JSON.stringify(phases[name])}`);
      await page.evaluate(TAKE);
    };

    const opened = Date.now();
    await openAgent(page, CHARTS_AGENT.name);
    await waitForChat(page, CHARTS_AGENT.name);
    const firstVisible = await visibleReady(page, 60_000);
    const coldVisibleMs = firstVisible === null ? null : Date.now() - opened;
    const coldAll = await allSettled(page, 90_000);
    await page.waitForTimeout(2_000);
    await markPhase("coldOpen", {
      visibleDiagramsReadyMs: coldVisibleMs,
      allDiagramsSettledMs: coldAll === null ? null : Date.now() - opened,
    });

    const centre = await scrollerCentre(page);
    await page.mouse.move(centre.x, centre.y);
    for (let step = 0; step < 6; step += 1) {
      await page.evaluate(() => {
        const scroller = document.querySelector(".conversation-scroll");
        if (scroller) scroller.scrollTop = 0;
      });
      await page.waitForTimeout(1_500);
    }
    await visibleReady(page, 30_000);
    await page.waitForTimeout(2_000);
    await markPhase("jumpToTop");

    const scrollStarted = Date.now();
    for (let step = 0; step < 600; step += 1) {
      await page.mouse.wheel(0, 240);
      await page.waitForTimeout(8);
      if (step % 8 !== 7) continue;
      const state = await view(page);
      if (state && state.scrollTop + state.clientHeight >= state.scrollHeight - 2) break;
    }
    const scrollMs = Date.now() - scrollStarted;
    const settled = await visibleReady(page, 30_000);
    await page.waitForTimeout(2_000);
    await markPhase("fastScrollToBottom", { scrollMs, visibleReadyAfterScrollMs: settled });

    const toggleTheme = async (appearance: "light" | "dark") => {
      const started = Date.now();
      await page.evaluate((next) => window.openbot.setAppAppearancePreference({ appearance: next }), appearance);
      await waitFor("the scheme", 10_000, async () =>
        (await page.evaluate(() => document.documentElement.getAttribute("data-openbot-color-scheme"))) === appearance
          ? true
          : null,
      );
      const ready = await visibleReady(page, 30_000);
      const visibleMs = ready === null ? null : Date.now() - started;
      const all = await allSettled(page, 90_000);
      return { visibleReadyMs: visibleMs, allDiagramsSettledMs: all === null ? null : Date.now() - started };
    };
    const light = await toggleTheme("light");
    await page.waitForTimeout(2_000);
    await markPhase("themeToLight", light);
    const dark = await toggleTheme("dark");
    await page.waitForTimeout(2_000);
    await markPhase("themeToDark", dark);

    await openAgent(page, NOTES_AGENT.name);
    await waitForChat(page, NOTES_AGENT.name);
    await page.waitForTimeout(1_000);
    const back = Date.now();
    await openAgent(page, CHARTS_AGENT.name);
    await waitForChat(page, CHARTS_AGENT.name);
    const backReady = await visibleReady(page, 30_000);
    await allSettled(page, 90_000);
    await page.waitForTimeout(2_000);
    await markPhase("chatSwitchBack", { visibleReadyMs: backReady === null ? null : Date.now() - back });

    const visibleToggle = await page.evaluateHandle(() => {
      const scroller = document.querySelector(".conversation-scroll");
      const box = scroller?.getBoundingClientRect();
      const cards = [...document.querySelectorAll(".message-preview")].filter((card) => {
        const rect = card.getBoundingClientRect();
        return (
          box &&
          rect.top > box.top + 40 &&
          rect.top < box.bottom - 160 &&
          card.querySelector("img.message-preview-diagram")
        );
      });
      return cards[0] ?? null;
    });
    const card = visibleToggle.asElement();
    if (card) {
      for (let round = 0; round < 3; round += 1) {
        const triggers = await card.$$(".ui-sliding-tabs-trigger");
        await triggers[1]?.click();
        await page.waitForTimeout(600);
        await triggers[0]?.click();
        await page.waitForTimeout(600);
      }
      await markPhase("previewCodeToggle");
      const expand = await card.$(".message-preview-expand");
      await expand?.click();
      await page.locator(".message-preview-canvas-image[data-ready]").waitFor({ state: "visible", timeout: 10_000 });
      await page.waitForTimeout(800);
      await markPhase("expandOpen");
      const canvas = await page.locator(".message-preview-canvas-viewport").boundingBox();
      if (canvas) {
        const middle = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
        await page.mouse.move(middle.x, middle.y);
        await page.keyboard.down("Control");
        for (let step = 0; step < 60; step += 1) {
          await page.mouse.wheel(0, step < 30 ? -40 : 30);
          await page.waitForTimeout(8);
        }
        await page.keyboard.up("Control");
        await page.waitForTimeout(400);
        await page.mouse.down();
        for (let step = 0; step < 60; step += 1) {
          await page.mouse.move(middle.x + Math.sin(step / 6) * 220, middle.y + Math.cos(step / 6) * 140);
          await page.waitForTimeout(8);
        }
        await page.mouse.up();
        for (let step = 0; step < 40; step += 1) {
          await page.mouse.wheel(step % 2 ? 30 : -30, 50);
          await page.waitForTimeout(8);
        }
        await page.waitForTimeout(500);
      }
      await markPhase("expandZoomPan");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(900);
      await markPhase("expandClose");
    }

    await page.evaluate(() => {
      const failure = document.querySelector(".message-preview-failure");
      failure?.scrollIntoView({ block: "center" });
    });
    await page.waitForTimeout(2_000);
    const malformed = await page.evaluate(() => {
      const failure = document.querySelector(".message-preview-failure");
      return failure ? (failure.textContent ?? "").slice(0, 200) : null;
    });
    await page.screenshot({ path: join(outDirectory, `${label}-malformed.png`) }).catch(() => undefined);
    await markPhase("malformed", { failureText: malformed });
    report.heapEnd = await heap(cdp);
    report.video = await cast.stop();
    cast = undefined;
  } finally {
    await cast?.stop().catch(() => null);
    await app.stop();
    await auth.stop();
  }
  mkdirSync(outDirectory, { recursive: true });
  writeFileSync(join(outDirectory, `${label}-report.json`), `${JSON.stringify(report, null, 2)}\n`);
  logger.info(`report: ${join(outDirectory, `${label}-report.json`)}`);
}

function argument(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function probe(appRoot: string, outDirectory: string): Promise<void> {
  restore();
  const auth = await startAuth();
  const app = await launch(appRoot, auth.url, "probe.log");
  const page = app.page;
  try {
    await waitForWorkspace(page);
    await page.waitForTimeout(5_000);
    await dismissDialogs(page);
    await page.evaluate(MONITOR);
    await openAgent(page, CHARTS_AGENT.name);
    await waitForChat(page, CHARTS_AGENT.name);
    await allSettled(page, 120_000);
    const cdp = await page.context().newCDPSession(page);
    const bundle = readFileSync(join(PROJECT_ROOT, "node_modules", "mermaid", "dist", "mermaid.min.js"), "utf8");
    await cdp.send("Runtime.evaluate", { expression: bundle });
    const random = new Random(99);
    const sources = (["flowchart", "huge-flowchart", "sequence", "class", "gantt", "flowchart"] as const).map(
      (kind) => ({
        kind,
        source: chartSource(random, kind),
      }),
    );
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      frame.name = "charts-fast-probe";
      frame.style.cssText = "position:fixed;left:-10000px;top:0;width:1200px;height:900px;border:0;visibility:hidden";
      document.body.append(frame);
    });
    await page.waitForTimeout(300);
    const probeFrame = page.frames().find((frame) => frame.name() === "charts-fast-probe");
    if (!probeFrame) throw new Error("No probe frame.");
    await probeFrame.evaluate(
      bundle
        .replace('"use strict";var __esbuild_esm_mermaid_nm;', '"use strict";')
        .replaceAll("globalThis.__esbuild_esm_mermaid_nm", "__esbuild_esm_mermaid_nm")
        .replaceAll("__esbuild_esm_mermaid_nm", "globalThis.__esbuild_esm_mermaid_nm"),
    );
    const measureIn = (target: Page | import("playwright-core").Frame, id: string, source: string) =>
      target.evaluate(
        async ({ id, source }) => {
          const api = window.mermaid;
          const top = window.top ?? window;
          const state = top.__chartsFast;
          if (!api || !state) throw new Error("The probe is not installed.");
          if (!window.__probeInit) {
            api.initialize({
              startOnLoad: false,
              securityLevel: "strict",
              theme: "dark",
              htmlLabels: false,
              suppressErrorRendering: true,
            });
            window.__probeInit = true;
          }
          state.longtasks.splice(0);
          const started = performance.now();
          const { svg } = await api.render(id, source);
          const wall = performance.now() - started;
          await new Promise((done) => setTimeout(done, 80));
          const tasks: [number, number][] = state.longtasks.splice(0);
          return { wall: Math.round(wall), longest: Math.round(Math.max(0, ...tasks.map(([, d]) => d))), svg };
        },
        { id, source },
      );
    const result = [];
    let index = 0;
    for (const item of sources) {
      index += 1;
      const main = await measureIn(page, `probe-main-${index}`, item.source);
      const isolated = await measureIn(probeFrame, `probe-frame-${index}`, item.source);
      const codec = await page.evaluate(async (svg) => {
        const encodeStart = performance.now();
        const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        const encodeMs = performance.now() - encodeStart;
        const blobStart = performance.now();
        const blobUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        const blobMs = performance.now() - blobStart;
        const decode = async (url: string) => {
          const image = new Image();
          const started = performance.now();
          image.src = url;
          await image.decode().catch(() => undefined);
          return Math.round((performance.now() - started) * 10) / 10;
        };
        const dataDecodeMs = await decode(dataUrl);
        const blobDecodeMs = await decode(blobUrl);
        URL.revokeObjectURL(blobUrl);
        return {
          svgKb: Math.round(svg.length / 1024),
          dataUrlKb: Math.round(dataUrl.length / 1024),
          encodeMs: Math.round(encodeMs * 10) / 10,
          blobMs: Math.round(blobMs * 10) / 10,
          dataDecodeMs,
          blobDecodeMs,
        };
      }, main.svg);
      result.push({
        kind: item.kind,
        mainDocWallMs: main.wall,
        mainDocLongestTaskMs: main.longest,
        iframeWallMs: isolated.wall,
        iframeLongestTaskMs: isolated.longest,
        ...codec,
      });
    }
    mkdirSync(outDirectory, { recursive: true });
    writeFileSync(join(outDirectory, "render-cost-probe.json"), `${JSON.stringify(result, null, 2)}\n`);
    logger.info(JSON.stringify(result, null, 1));
  } finally {
    await app.stop();
    await auth.stop();
  }
}

const CAMERA_STATE = `(() => {
  const heading = [...document.querySelectorAll("h1, h2, h3, h4")].find((node) =>
    (node.textContent ?? "").startsWith(${JSON.stringify(CAMERA_HEADING)}),
  );
  let holder = heading?.parentElement ?? null;
  while (holder && !holder.querySelector(".message-preview")) holder = holder.parentElement;
  const card = holder?.querySelector(".message-preview");
  if (!card) return { state: "absent", controls: [] };
  const image = card.querySelector("img.message-preview-diagram");
  const failure = card.querySelector(".message-preview-failure, .message-preview-diagram-failure");
  const status = card.querySelector(".message-preview-status");
  const controls = [...card.querySelectorAll("button, [role=tab]")]
    .map((node) => (node.textContent ?? "").trim())
    .filter(Boolean);
  const state = image && image.complete && image.naturalWidth > 0
    ? "drawn"
    : failure
      ? "failed: " + (failure.textContent ?? "").trim().slice(0, 60)
      : status
        ? "status: " + (status.textContent ?? "").trim().slice(0, 60)
        : "other";
  return { state, controls };
})()`;

interface CameraState {
  state: string;
  controls: string[];
}

interface DiagramPhase {
  diagramWindowsBefore: number;
  loadAverage: string;
  drawnMs: number | null;
  timeline: (CameraState & { ms: number; priority: string | null })[];
  metrics: Awaited<ReturnType<InspectorClient["evaluate"]>>;
  video: string;
}

interface DiagramPhases {
  cold?: DiagramPhase;
  idle?: DiagramPhase;
  idlePriorities?: { ms: number; priority: string | null }[];
  timeoutCard?: { failed: CameraState; retryClicked: boolean; retryMs: number; after: CameraState };
}

function cameraState(value: unknown): CameraState {
  if (!isDynamicRecord(value) || !isString(value.state)) return { state: "error", controls: [] };
  const controls = Array.isArray(value.controls) ? value.controls.filter(isString) : [];
  return { state: value.state, controls };
}

const APP_WINDOW = `require("electron").BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().startsWith("openbot-app://app/index.html") && !window.webContents.getURL().includes("surface="))`;
const DIAGRAM_WINDOWS = `require("electron").BrowserWindow.getAllWindows().filter((window) => window.webContents.getURL().includes("mermaid-render"))`;

async function diagramWindowPriority(inspector: InspectorClient): Promise<string | null> {
  const pid = await inspector
    .evaluate(`${DIAGRAM_WINDOWS}.map((window) => window.webContents.getOSProcessId())[0]`)
    .catch(() => null);
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    return execFileSync("ps", ["-o", "pri=", "-p", String(pid)])
      .toString()
      .trim();
  } catch {
    return null;
  }
}

// Fork #174: time the camera flowchart in the chart chat (51 diagrams, it is the last one, in view), twice:
// "cold" with a new diagram window, then "idle" through the same window after it sat unused for --idle ms
// (default 30 s), as when Elias scrolls to a diagram minutes after the last one. No CDP client: Playwright
// attached to the app would keep the hidden diagram window at normal priority and hide the bug. The page is
// driven and captured from the main process (executeJavaScript, capturePage).
async function diagram(label: string, appRoot: string, outDirectory: string): Promise<void> {
  restore();
  const auth = await startAuth();
  const app = await startApp(appRoot, auth.url, `diagram-${label}.log`, null);
  const inspector = app.inspector;
  mkdirSync(outDirectory, { recursive: true });
  const limitMs = Number(argument("limit") ?? 90_000);
  const idleMs = Number(argument("idle") ?? 30_000);
  const phases: DiagramPhases = {};
  const inPage = (expression: string) =>
    inspector.evaluate(`${APP_WINDOW}?.webContents.executeJavaScript(${JSON.stringify(expression)})`);
  const capture = (path: string) =>
    inspector.evaluate(
      `(() => { const fs = require("fs"); return ${APP_WINDOW}?.webContents.capturePage().then((image) => { fs.writeFileSync(${JSON.stringify(path)}, image.toPNG()); return true; }); })()`,
    );
  const openChat = (name: string) =>
    inPage(
      `(() => { const item = [...document.querySelectorAll(".sidebar-agent-item")].find((node) => (node.textContent ?? "").includes(${JSON.stringify(name)})); const button = item?.querySelector("button"); button?.click(); return Boolean(button); })()`,
    );
  const ready = async () => {
    await waitFor("the app window", READY_TIMEOUT_MS, async () =>
      (await inPage('typeof window.openbot === "object" && Boolean(document.querySelector(".sidebar-agent-item"))')) ===
      true
        ? true
        : null,
    );
    await inPage(
      `(() => { const done = [...document.querySelectorAll('[role="dialog"] button')].find((node) => (node.textContent ?? "").trim() === ${JSON.stringify(english("update.whatsNew.done"))}); done?.click(); return true; })()`,
    );
  };
  const freshChartChat = async () => {
    if ((await openChat(NOTES_AGENT.name)) !== true) throw new Error("No Notes chat in the sidebar.");
    await waitFor("the Notes chat", 30_000, async () =>
      (await inPage(CAMERA_STATE).then(cameraState)).state === "absent" ? true : null,
    );
    await wait(1_500);
    await inspector.evaluate(`${APP_WINDOW}?.webContents.reload()`);
    await wait(1_000);
    await ready();
    await wait(5_000);
    await inPage(MONITOR);
  };
  const measure = async (phase: "cold" | "idle") => {
    const frames = directory(join(ROOT, "frames", `${label}-${phase}`));
    // Frames from the main process, 5 a second, while the chat opens and the diagram draws.
    await inspector.evaluate(
      `(() => { const fs = require("fs"); const target = ${APP_WINDOW}; let index = 0; globalThis.__diagramFrames = setInterval(() => { target?.webContents.capturePage().then((image) => fs.writeFileSync(${JSON.stringify(frames)} + "/" + String(index++).padStart(5, "0") + ".jpg", image.toJPEG(70))).catch(() => undefined); }, 200); return true; })()`,
    );
    await inPage(TAKE);
    const windowsBefore = Number(await inspector.evaluate(`${DIAGRAM_WINDOWS}.length`));
    const initial = cameraState(await inPage(CAMERA_STATE));
    if (initial.state !== "absent") throw new Error(`The chart chat is already open (${initial.state}).`);
    const opened = Date.now();
    await openChat(CHARTS_AGENT.name);
    const timeline: (CameraState & { ms: number; priority: string | null })[] = [];
    let last = "";
    let shot = 0;
    while (Date.now() - opened < limitMs) {
      const current = cameraState(await inPage(CAMERA_STATE).catch(() => null));
      const key = `${current.state}|${current.controls.join(",")}`;
      if (key !== last) {
        last = key;
        timeline.push({ ms: Date.now() - opened, priority: await diagramWindowPriority(inspector), ...current });
        logger.info(`${label} ${phase} +${Date.now() - opened} ms: ${current.state} [${current.controls.join(", ")}]`);
        if (current.state !== "absent") {
          shot += 1;
          await capture(join(outDirectory, `${label}-${phase}-${shot}-${current.state.split(":")[0]}.png`));
        }
      }
      if (current.state === "drawn") break;
      await wait(100);
    }
    await wait(1_000);
    const metrics = await inPage(TAKE);
    await inspector.evaluate("clearInterval(globalThis.__diagramFrames)");
    await wait(500);
    const video = join(outDirectory, `${label}-${phase}.mp4`);
    try {
      execFileSync("ffmpeg", [
        ...["-y", "-loglevel", "error", "-framerate", "5", "-pattern_type", "glob", "-i", join(frames, "*.jpg")],
        ...["-vf", "scale=trunc(iw/4)*2:trunc(ih/4)*2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-crf", "26", video],
      ]);
    } catch (error) {
      logger.warn(`no video for ${phase}: ${String(error)}`);
    }
    rmSync(frames, { recursive: true, force: true });
    const drawnMs = timeline.find((entry) => entry.state === "drawn")?.ms ?? null;
    phases[phase] = {
      diagramWindowsBefore: windowsBefore,
      loadAverage: execFileSync("sysctl", ["-n", "vm.loadavg"]).toString().trim(),
      drawnMs,
      timeline,
      metrics,
      video,
    };
    logger.info(`${label} ${phase}: ${JSON.stringify({ drawnMs, metrics })}`);
  };
  try {
    await ready();
    await wait(5_000);
    // Start from a chat without diagrams and with no diagram window.
    await openChat(NOTES_AGENT.name);
    await wait(1_500);
    await inspector.evaluate(`${DIAGRAM_WINDOWS}.forEach((window) => window.destroy())`);
    await freshChartChat();
    await measure("cold");
    const priorities: { ms: number; priority: string | null }[] = [];
    const idleStart = Date.now();
    while (Date.now() - idleStart < idleMs) {
      priorities.push({ ms: Date.now() - idleStart, priority: await diagramWindowPriority(inspector) });
      await wait(Math.min(5_000, idleMs));
    }
    phases.idlePriorities = priorities;
    logger.info(`${label} diagram window priority while idle: ${JSON.stringify(priorities)}`);
    await freshChartChat();
    await measure("idle");
    if (process.argv.includes("--show-timeout")) {
      // The camera diagram as "hung" (as one timeout left it before #174): how its card looks, then Retry.
      await inPage(
        `(() => { let hash = 0x811c9dc5; const source = ${JSON.stringify(CAMERA_DIAGRAM.trimEnd())}; for (let index = 0; index < source.length; index += 1) { hash ^= source.charCodeAt(index); hash = Math.imul(hash, 0x01000193); } const key = JSON.stringify([(hash >>> 0).toString(36) + "." + source.length.toString(36)]); localStorage.setItem("openbot.mermaidHung.v1", key); localStorage.setItem("openbot.mermaidHung.v2", key); return key; })()`,
      );
      await freshChartChat();
      await openChat(CHARTS_AGENT.name);
      await wait(3_000);
      const failed = cameraState(await inPage(CAMERA_STATE));
      logger.info(`${label} timed-out card: ${failed.state} [${failed.controls.join(", ")}]`);
      await capture(join(outDirectory, `${label}-timeout-card.png`));
      const retried = await inPage(
        `(() => { const heading = [...document.querySelectorAll("h1, h2, h3, h4")].find((node) => (node.textContent ?? "").startsWith(${JSON.stringify(CAMERA_HEADING)})); let holder = heading?.parentElement ?? null; while (holder && !holder.querySelector(".message-preview")) holder = holder.parentElement; const retry = [...(holder?.querySelectorAll(".message-preview button") ?? [])].find((node) => (node.textContent ?? "").trim() === "Retry"); retry?.click(); return Boolean(retry); })()`,
      );
      const retryStart = Date.now();
      await waitFor("the retried diagram", 60_000, async () =>
        cameraState(await inPage(CAMERA_STATE)).state === "drawn" ? true : null,
      ).catch(() => undefined);
      const after = cameraState(await inPage(CAMERA_STATE));
      logger.info(
        `${label} after Retry (${retried === true ? "clicked" : "no Retry"}, ${Date.now() - retryStart} ms): ${after.state}`,
      );
      await capture(join(outDirectory, `${label}-timeout-card-after-retry.png`));
      phases.timeoutCard = { failed, retryClicked: retried === true, retryMs: Date.now() - retryStart, after };
    }
    const report = { label, appRoot, productionPriority: PRODUCTION_PRIORITY, idleMs, phases };
    writeFileSync(join(outDirectory, `${label}.json`), `${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await inspector.evaluate("clearInterval(globalThis.__diagramFrames)").catch(() => undefined);
    await app.stop();
    await auth.stop();
  }
}

async function isolation(appRoot: string): Promise<void> {
  restore();
  const auth = await startAuth();
  const app = await launch(appRoot, auth.url, "isolation.log");
  const page = app.page;
  try {
    await waitForWorkspace(page);
    await page.waitForTimeout(4_000);
    await page.evaluate(MONITOR);
    const blob = await page.evaluate(async () => {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30" viewBox="0 0 40 30"><rect width="40" height="30" fill="red"/></svg>';
      const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
      const image = new Image();
      image.src = url;
      const ok = await image.decode().then(
        () => true,
        () => false,
      );
      return { ok, width: image.naturalWidth };
    });
    logger.info(`blob img: ${JSON.stringify(blob)}`);
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      frame.name = "charts-fast-sandbox";
      frame.setAttribute("sandbox", "allow-scripts");
      frame.srcdoc = "<!doctype html><title>x</title><body>x</body>";
      frame.style.cssText = "position:fixed;left:-10000px;width:400px;height:300px";
      document.body.append(frame);
    });
    await page.waitForTimeout(800);
    const cdp = await page.context().newCDPSession(page);
    const targets = await cdp.send("Target.getTargets").catch(() => ({ targetInfos: [] }));
    logger.info(`targets: ${JSON.stringify(targets.targetInfos.map((t) => [t.type, t.url.slice(0, 60)]))}`);
    const frame = page.frames().find((candidate) => candidate.name() === "charts-fast-sandbox");
    logger.info(`frame found: ${Boolean(frame)}`);
    if (frame) {
      await frame.evaluate(() => {
        addEventListener("message", () => {
          const until = performance.now() + 800;
          while (performance.now() < until) {}
          parent.postMessage("charts-fast-done", "*");
        });
      });
      for (let trial = 0; trial < 3; trial += 1) {
        const sandboxed = await page.evaluate(
          () =>
            new Promise<{ count: number; worst: number }>((done) => {
              const target = document.querySelector<HTMLIFrameElement>('iframe[name="charts-fast-sandbox"]');
              const gaps: number[] = [];
              let last = performance.now();
              let running = true;
              const tick = (time: number) => {
                gaps.push(time - last);
                last = time;
                if (running) requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
              addEventListener(
                "message",
                () => {
                  setTimeout(() => {
                    running = false;
                    done({ count: gaps.length, worst: Math.round(Math.max(...gaps)) });
                  }, 100);
                },
                { once: true },
              );
              target?.contentWindow?.postMessage("go", "*");
            }),
        );
        const local = await page.evaluate(
          () =>
            new Promise<{ count: number; worst: number }>((done) => {
              const gaps: number[] = [];
              let last = performance.now();
              let running = true;
              const tick = (time: number) => {
                gaps.push(time - last);
                last = time;
                if (running) requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
              setTimeout(() => {
                const until = performance.now() + 800;
                while (performance.now() < until) {}
                setTimeout(() => {
                  running = false;
                  done({ count: gaps.length, worst: Math.round(Math.max(...gaps)) });
                }, 100);
              }, 16);
            }),
        );
        logger.info(
          `trial ${trial}: sandbox busy -> main ${JSON.stringify(sandboxed)}; main busy -> main ${JSON.stringify(local)}`,
        );
      }
    }
  } finally {
    await app.stop();
    await auth.stop();
  }
}

const command = process.argv[2];
if (command === "seed") {
  await seed();
} else if (command === "run") {
  const label = argument("label") ?? "run";
  await run(
    label,
    resolve(argument("app") ?? PROJECT_ROOT),
    resolve(argument("out") ?? join(homedir(), "OpenBot", "Shared", "gotham", "perf", "charts-fast", label)),
  );
} else if (command === "diagram") {
  const label = argument("label") ?? "diagram";
  await diagram(
    label,
    resolve(argument("app") ?? PROJECT_ROOT),
    resolve(argument("out") ?? join(homedir(), "OpenBot", "Shared", "gotham", "perf", "mermaid-timeout", label)),
  );
} else if (command === "isolation") {
  await isolation(resolve(argument("app") ?? PROJECT_ROOT));
} else if (command === "probe") {
  await probe(
    resolve(argument("app") ?? PROJECT_ROOT),
    resolve(argument("out") ?? join(homedir(), "OpenBot", "Shared", "gotham", "perf", "charts-fast")),
  );
} else {
  process.stderr.write(
    "Usage: bun scripts/fork/charts-fast/bench.ts seed [--with-camera] | run --label=<name> [--app=<root>] [--out=<dir>] | diagram --label=<name> [--app=<root>] [--out=<dir>] [--limit=<ms>]\n",
  );
  process.exitCode = 1;
}
process.exit();
