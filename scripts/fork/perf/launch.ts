// Fork perf harness: starts the built app (out/) on the isolated profile, with fake providers only.
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { type Browser, chromium, type Page } from "playwright-core";
import { verifyBrowserOwnership } from "../../dev-automation/cdp-client";
import { InspectorClient } from "../../dev-automation/inspector-client";
import { withoutElectronRuntimeFlags } from "../../electron-spawn-env";
import {
  ACTIVE_HOME,
  ACTIVE_USER_DATA,
  assertHarnessPath,
  ensureDirectory,
  PROJECT_ROOT,
  REGISTRY_ROOT,
  TOOLS_ROOT,
} from "./paths";

export const WINDOW = { x: 40, y: 40, width: 1440, height: 900 } as const;
const READY_TIMEOUT_MS = 180_000;

/**
 * Runs in the app window before its own scripts: the time of the first frame that shows the sidebar and
 * the first frame that shows a chat message row (performance.now(), since the window's navigation).
 */
const START_WATCHER = `(() => {
  if (window.__perfStart) return;
  const state = (window.__perfStart = { timeOrigin: performance.timeOrigin, workspaceAt: null, firstChatAt: null });
  const after = (key) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => { if (state[key] === null) state[key] = performance.now(); };
    channel.port2.postMessage(0);
  };
  const check = () => {
    if (state.workspaceAt === null && document.querySelector(".sidebar-agent-item")) after("workspaceAt");
    if (state.firstChatAt === null && document.querySelector('main[aria-label="Conversation"] [data-chat-search-message]')) after("firstChatAt");
    if (state.workspaceAt === null || state.firstChatAt === null) requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
})()`;

const INJECT_START_WATCHER = `(() => {
  const { app } = require("electron");
  const script = ${JSON.stringify(START_WATCHER)};
  const inject = (contents) => {
    const url = contents.getURL();
    if (url.startsWith("openbot-app://app/index.html") && !url.includes("surface=")) contents.executeJavaScript(script).catch(() => undefined);
  };
  app.on("web-contents-created", (_event, contents) => contents.on("dom-ready", () => inject(contents)));
  for (const contents of require("electron").webContents.getAllWebContents()) {
    contents.on("dom-ready", () => inject(contents));
    if (!contents.isLoading()) inject(contents);
  }
  return true;
})()`;

export interface PerfApp {
  pid: number;
  child: ChildProcess;
  cdpPort: number;
  inspectorPort: number;
  spawnedAt: number;
  browser: Browser;
  /** The connection that traces: made before the window for a cold start. */
  traceBrowser: Browser;
  inspector: InspectorClient | null;
  page: Page;
  stop: () => Promise<void>;
}

export interface LaunchOptions {
  authApiUrl: string;
  environment?: Record<string, string>;
  logPath: string;
  /** Runs once CDP answers, before the app window opens (a cold-start trace starts here). */
  beforeWindow?: (browser: Browser) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export function freePort(): Promise<number> {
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

function electronExecutable(): string {
  const resolved = createRequire(join(PROJECT_ROOT, "package.json"))("electron");
  if (!isString(resolved) || !existsSync(resolved)) throw new Error("No Electron binary. Run `bun install`.");
  return resolved;
}

/** PATH with node and the system tools only: no real claude, codex, grok or opencode can start. */
function sanitizedPath(): string {
  const bin = ensureDirectory(join(TOOLS_ROOT, "bin"));
  const node = join(bin, "node");
  if (!existsSync(node)) {
    const real = ["/opt/homebrew/bin/node", "/usr/local/bin/node"].find((candidate) => existsSync(candidate));
    if (!real) throw new Error("No node in /opt/homebrew/bin or /usr/local/bin for the fake provider.");
    symlinkSync(real, node);
  }
  return [bin, "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
}

export function appEnvironment(options: LaunchOptions, cdpPort: number): NodeJS.ProcessEnv {
  const base = withoutElectronRuntimeFlags(process.env);
  for (const key of Object.keys(base)) {
    // Real provider credentials and paths stay out of the test instance.
    if (/^(ANTHROPIC|OPENAI|CLAUDE|CODEX|XAI|GROK|OPENROUTER|GEMINI|GOOGLE|MISTRAL|OPENBOT_)/u.test(key))
      delete base[key];
  }
  return {
    ...base,
    HOME: ACTIVE_HOME,
    PATH: sanitizedPath(),
    TMPDIR: ensureDirectory(join(ACTIVE_HOME, "tmp")),
    OPENBOT_DEV_REGISTRY_DIR: REGISTRY_ROOT,
    OPENBOT_APP_VARIANT: "preview",
    OPENBOT_DEV_PROFILE: "app",
    OPENBOT_DEV_REMOTE_DEBUGGING_PORT: String(cdpPort),
    OPENBOT_AUTH_API_URL: options.authApiUrl,
    OPENBOT_CLAUDE_PATH: "/usr/bin/false",
    OPENBOT_FORK_RESTART_RESUME: "0",
    OPENBOT_FORK_FOLLOW_THROUGH: "0",
    OPENBOT_FORK_TEAM_WATCHDOG: "0",
    OPENBOT_FORK_TEAM_GUARDS: "0",
    OPENBOT_FORK_SKIP_TOUCH_ID: "1",
    // Never on Elias's screen: no Dock icon, windows at opacity 0, click-through, never focused, no
    // notch pill, edge heads, tray, notifications or sound (src/main/fork-test-invisible.ts).
    OPENBOT_TEST_INVISIBLE: "1",
    ...options.environment,
  };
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

async function findAppPage(browser: Browser): Promise<Page | null> {
  for (const page of browser.contexts().flatMap((context) => context.pages())) {
    if (!isAppWindowUrl(page.url())) continue;
    if ((await page.evaluate("typeof window.openbot").catch(() => "")) === "object") return page;
  }
  return null;
}

export async function launchPerfApp(options: LaunchOptions): Promise<PerfApp> {
  assertHarnessPath(ACTIVE_USER_DATA);
  assertHarnessPath(ACTIVE_HOME);
  if (!existsSync(join(PROJECT_ROOT, "out", "main", "index.js"))) throw new Error("No built app in out/.");
  const cdpPort = await freePort();
  const inspectorPort = await freePort();
  mkdirSync(dirname(options.logPath), { recursive: true });
  const log = openSync(options.logPath, "a", 0o600);
  const spawnedAt = Date.now();
  const child = spawn(
    electronExecutable(),
    [
      `--inspect=127.0.0.1:${inspectorPort}`,
      `--user-data-dir=${ACTIVE_USER_DATA}`,
      "--use-mock-keychain",
      "--enable-precise-memory-info",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      PROJECT_ROOT,
    ],
    { cwd: PROJECT_ROOT, detached: true, stdio: ["ignore", log, log], env: appEnvironment(options, cdpPort) },
  );
  closeSync(log);
  if (child.pid === undefined) throw new Error("Electron did not start.");
  const pid = child.pid;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await browser?.close().catch(() => undefined);
    await earlyBrowser?.close().catch(() => undefined);
    inspector?.close();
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
      process.kill(-pid, "SIGTERM");
    } catch {}
  };
  let browser: Browser | undefined;
  let earlyBrowser: Browser | undefined;
  let inspector: InspectorClient | null = null;
  try {
    // The main-process inspector answers first: it injects the start watcher into the app window when
    // its document is ready, long before the first chat can show.
    inspector = await connectInspector(inspectorPort);
    if (inspector) await inspector.evaluate(INJECT_START_WATCHER).catch(() => undefined);
    if (options.beforeWindow) {
      // A cold-start trace starts before the window opens (tracing covers processes created later).
      await waitFor("the CDP port", READY_TIMEOUT_MS, async () => {
        const response = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
        return response.ok ? true : null;
      });
      earlyBrowser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: READY_TIMEOUT_MS });
      if (!(await verifyBrowserOwnership(earlyBrowser, pid)))
        throw new Error(`CDP :${cdpPort} is not the app this run started.`);
      await options.beforeWindow(earlyBrowser);
    }
    // Pages of a session created after a CDP connection are not listed on it: connect again once the
    // app window exists.
    await waitFor("the app window target", READY_TIMEOUT_MS, async () => {
      const response = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
      const targets = response.ok ? await response.json() : null;
      return Array.isArray(targets) &&
        targets.some((target) => isDynamicRecord(target) && isString(target.url) && isAppWindowUrl(target.url))
        ? true
        : null;
    });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`, { timeout: READY_TIMEOUT_MS });
    if (!(await verifyBrowserOwnership(browser, pid)))
      throw new Error(`CDP :${cdpPort} is not the app this run started.`);
    const connected = browser;
    const page = await waitFor("the app window", READY_TIMEOUT_MS, () => findAppPage(connected));
    return {
      pid,
      child,
      cdpPort,
      inspectorPort,
      spawnedAt,
      browser,
      traceBrowser: earlyBrowser ?? browser,
      inspector,
      page,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function connectInspector(port: number): Promise<InspectorClient | null> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      return await InspectorClient.connect(port);
    } catch {
      await wait(100);
    }
  }
  return null;
}

/** Window bounds the app restores at start, so every run has the same viewport. */
export function writeWindowState(userData: string): void {
  writeFileSync(join(userData, "openbot-main-window-state-v1.json"), `${JSON.stringify({ version: 1, ...WINDOW })}\n`);
}
