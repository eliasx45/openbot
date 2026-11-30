import {
  decodeMermaidRenderResult,
  type MermaidRenderRequest,
  type MermaidRenderResult,
} from "@openbot/contracts/chat-preview";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { app, BrowserWindow } from "electron";

const logger = createOpenBotLogger("mermaid-render");

const PAGE = "mermaid-render.html";
const LOAD_TIMEOUT_MS = 30_000;
// Fork #174: a draw is stuck when the diagram page has spent this much CPU time on it. Wall time alone can't
// tell a stuck draw from a busy Mac (load 100–300 here): there a 0.2 s draw took 14–17 s of wall time.
const RENDER_CPU_BUDGET_MS = 6_000;
// Upper bound in wall time, and the limit when the page's CPU time can't be read.
const RENDER_WALL_LIMIT_MS = 60_000;
const RENDER_WALL_LIMIT_NO_CPU_MS = 20_000;
const CPU_POLL_MS = 500;
const IDLE_CLOSE_MS = 120_000;
const TIMED_OUT = Symbol("timed-out");

/** Seconds of CPU time the process has used since it started, or undefined when unknown. */
export type ProcessCpuSeconds = (pid: number) => number | undefined;

export interface MermaidRenderWindowOptions {
  developmentUrl?: string | undefined;
  /** CPU time a single draw may use before it counts as stuck. */
  renderCpuBudgetMs?: number;
  /** Wall time a single draw may take, however little CPU it uses. */
  renderWallLimitMs?: number;
  /** Wall time a single draw may take when the page's CPU time can't be read. */
  renderWallLimitWithoutCpuMs?: number;
  cpuPollMs?: number;
  processCpuSeconds?: ProcessCpuSeconds;
}

function appProcessCpuSeconds(pid: number): number | undefined {
  return app.getAppMetrics().find((metric) => metric.pid === pid)?.cpu.cumulativeCPUUsage;
}

function within<T>(work: Promise<T>, milliseconds: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    work,
    new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), milliseconds);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Resolves with the work, or with TIMED_OUT once the work used `cpuBudgetMs` of the process's CPU time or took
 * `wallLimitMs` (`wallLimitWithoutCpuMs` when the CPU time can't be read). A draw that waits for the CPU on a
 * busy machine uses no CPU time, so it isn't cut short.
 */
export function withinCpuBudget<T>(
  work: Promise<T>,
  limits: {
    cpuSeconds: () => number | undefined;
    cpuBudgetMs: number;
    wallLimitMs: number;
    wallLimitWithoutCpuMs: number;
    pollMs: number;
  },
): Promise<T | typeof TIMED_OUT> {
  const start = limits.cpuSeconds();
  const started = Date.now();
  let timer: ReturnType<typeof setInterval> | undefined;
  return Promise.race([
    work,
    new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setInterval(() => {
        const now = limits.cpuSeconds();
        const cpuKnown = start !== undefined && now !== undefined;
        const elapsed = Date.now() - started;
        if (cpuKnown && (now - start) * 1000 >= limits.cpuBudgetMs) resolve(TIMED_OUT);
        else if (elapsed >= (cpuKnown ? limits.wallLimitMs : limits.wallLimitWithoutCpuMs)) resolve(TIMED_OUT);
      }, limits.pollMs);
    }),
  ]).finally(() => clearInterval(timer));
}

export class MermaidRenderWindow {
  readonly #options: MermaidRenderWindowOptions;
  #window: BrowserWindow | null = null;
  #opening: Promise<BrowserWindow> | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #idleTimer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;

  constructor(options: MermaidRenderWindowOptions = {}) {
    this.#options = options;
    const watch = (window: BrowserWindow) => window.once("closed", () => this.#closeWhenAlone());
    for (const window of BrowserWindow.getAllWindows()) watch(window);
    app.on("browser-window-created", (_event, created) => watch(created));
  }

  render(request: MermaidRenderRequest): Promise<MermaidRenderResult> {
    const drawn = this.#queue.then(() => this.#draw(request));
    this.#queue = drawn.catch(() => undefined);
    return drawn;
  }

  dispose(): void {
    this.#disposed = true;
    this.#close();
  }

  #pageUrl(): string {
    const development = this.#options.developmentUrl;
    return development ? new URL(PAGE, `${development}/`).toString() : `openbot-app://app/${PAGE}`;
  }

  async #draw(request: MermaidRenderRequest): Promise<MermaidRenderResult> {
    if (this.#disposed) return { status: "unavailable" };
    if (this.#idleTimer !== undefined) clearTimeout(this.#idleTimer);
    try {
      const window = await this.#open();
      const contents = window.webContents;
      const pid = contents.getOSProcessId();
      const cpuSeconds = this.#options.processCpuSeconds ?? appProcessCpuSeconds;
      // The budget starts here: a diagram waiting in the queue behind others uses none of it.
      const drawn = await withinCpuBudget(
        contents.executeJavaScript(`globalThis.openbotRenderMermaid(${JSON.stringify(request)})`),
        {
          cpuSeconds: () => cpuSeconds(pid),
          cpuBudgetMs: this.#options.renderCpuBudgetMs ?? RENDER_CPU_BUDGET_MS,
          wallLimitMs: this.#options.renderWallLimitMs ?? RENDER_WALL_LIMIT_MS,
          wallLimitWithoutCpuMs: this.#options.renderWallLimitWithoutCpuMs ?? RENDER_WALL_LIMIT_NO_CPU_MS,
          pollMs: this.#options.cpuPollMs ?? CPU_POLL_MS,
        },
      );
      if (drawn === TIMED_OUT) {
        this.#close();
        return { status: "timeout" };
      }
      return decodeMermaidRenderResult(drawn);
    } catch (error) {
      logger.warn("The diagram window could not draw a diagram.", toLogValue(error));
      this.#close();
      return { status: "unavailable" };
    } finally {
      if (!this.#disposed) this.#idleTimer = setTimeout(() => this.#close(), IDLE_CLOSE_MS);
    }
  }

  #open(): Promise<BrowserWindow> {
    if (this.#window && !this.#window.isDestroyed()) return Promise.resolve(this.#window);
    this.#opening ??= this.#load().finally(() => {
      this.#opening = null;
    });
    return this.#opening;
  }

  async #load(): Promise<BrowserWindow> {
    const window = new BrowserWindow({
      show: false,
      width: 1200,
      height: 900,
      // Fork #174: must stay true. With false, Chromium counts this never-shown page as backgrounded and macOS
      // runs its renderer process at background priority (PRIO_DARWIN_BG, `ps` priority 4): on a busy Mac that
      // page then took 44–266 s to load and 14–17 s to draw a 5-node flowchart that takes 0.2 s at normal
      // priority, so diagrams showed "The diagram takes too long to draw." `backgroundThrottling: false` only
      // stops timer throttling; it doesn't keep the process priority.
      paintWhenInitiallyHidden: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        spellcheck: false,
      },
    });
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-redirect", (event) => event.preventDefault());
    contents.on("render-process-gone", () => {
      if (this.#window === window) this.#close();
    });
    this.#window = window;
    const loaded = await within(window.loadURL(this.#pageUrl()), LOAD_TIMEOUT_MS);
    const ready = loaded === TIMED_OUT ? false : await contents.executeJavaScript("globalThis.openbotMermaidReady");
    if (ready !== true) {
      this.#close();
      throw new Error("The diagram page did not start.");
    }
    return window;
  }

  #closeWhenAlone(): void {
    const own = this.#window;
    if (!own) return;
    const others = BrowserWindow.getAllWindows().filter((window) => window !== own && !window.isDestroyed());
    if (others.length === 0) this.#close();
  }

  #close(): void {
    if (this.#idleTimer !== undefined) clearTimeout(this.#idleTimer);
    this.#idleTimer = undefined;
    const window = this.#window;
    this.#window = null;
    if (window && !window.isDestroyed()) window.destroy();
  }
}
