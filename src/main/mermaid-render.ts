import {
  decodeMermaidRenderResult,
  type MermaidRenderRequest,
  type MermaidRenderResult,
} from "@openbot/contracts/chat-preview";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import { app, BrowserWindow } from "electron";

const logger = createOpenBotLogger("mermaid-render");

const PAGE = "mermaid-render.html";
const LOAD_TIMEOUT_MS = 20_000;
const RENDER_TIMEOUT_MS = 6_000;
const IDLE_CLOSE_MS = 120_000;
const TIMED_OUT = Symbol("timed-out");

export interface MermaidRenderWindowOptions {
  developmentUrl?: string | undefined;
  renderTimeoutMs?: number;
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
      const drawn = await within(
        window.webContents.executeJavaScript(`globalThis.openbotRenderMermaid(${JSON.stringify(request)})`),
        this.#options.renderTimeoutMs ?? RENDER_TIMEOUT_MS,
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
      paintWhenInitiallyHidden: false,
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
