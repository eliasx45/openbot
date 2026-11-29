import { readFile } from "node:fs/promises";
import { isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";
import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import { InspectorClient } from "../../dev-automation/inspector-client";

/** Fork (docs/fork/FEATURES.md #144): the parts of the chat-entry bench that talk to the running dev instance. */
export interface ChatEntryApp {
  browser: Browser;
  page: Page;
  inspector: InspectorClient;
  codexLog: string;
  close: () => Promise<void>;
}

function readState(text: string): { cdp: number; inspector: number; codexLog: string } {
  const value = JSON.parse(text);
  if (!isDynamicRecord(value) || !isNumber(value.cdp) || !isNumber(value.inspector) || !isString(value.codexLog))
    throw new Error("The chat-entry state file is not valid.");
  return { cdp: value.cdp, inspector: value.inspector, codexLog: value.codexLog };
}

export async function connectChatEntryApp(statePath: string): Promise<ChatEntryApp> {
  const state = readState(await readFile(statePath, "utf8"));
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${state.cdp}`);
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find(
      (candidate) =>
        candidate.url().startsWith("openbot-app://app/index.html") && !candidate.url().includes("surface="),
    );
  if (!page) throw new Error("No app window.");
  const inspector = await InspectorClient.connect(state.inspector);
  return {
    browser,
    page,
    inspector,
    codexLog: state.codexLog,
    close: async () => {
      inspector.close();
      await browser.close();
    },
  };
}

const MAIN_WINDOW = `require("electron").BrowserWindow.getAllWindows().find((window) => {
  const url = window.webContents.getURL();
  return url.startsWith("openbot-app://app/index.html") && !url.includes("surface=");
})`;

export async function setWindowSize(app: ChatEntryApp, width: number, height: number): Promise<void> {
  await app.inspector.evaluate(`(() => {
    const window = ${MAIN_WINDOW};
    window.setBounds({ x: 20, y: 30, width: ${width}, height: ${height} });
    return true;
  })()`);
  await app.page.waitForTimeout(400);
}

export async function setZoom(app: ChatEntryApp, factor: number): Promise<void> {
  await app.inspector.evaluate(`(() => {
    const window = ${MAIN_WINDOW};
    window.webContents.setZoomFactor(${factor});
    return true;
  })()`);
  await app.page.waitForTimeout(400);
}

export function agentRow(page: Page, name: string) {
  return page
    .locator(".sidebar-agent-item")
    .filter({ has: page.getByText(name, { exact: true }) })
    .first();
}

export async function agentName(page: Page, agentId: string): Promise<string> {
  return page.evaluate<string>(
    `window.openbot.agent.listAgents().then((agents) => agents.find((agent) => agent.id === ${JSON.stringify(agentId)})?.name ?? ${JSON.stringify(agentId)})`,
  );
}

export async function openAgent(page: Page, agentId: string): Promise<void> {
  const name = await agentName(page, agentId);
  // A click in the page: the sidebar reorders while agents stream, so a pointer click can land on the next row.
  await page.evaluate(
    `[...document.querySelectorAll(".sidebar-agent-item")].find((row) => [...row.querySelectorAll("*")].some((node) => node.childElementCount === 0 && node.textContent === ${JSON.stringify(name)}))?.querySelector("button")?.click()`,
  );
  await page.locator('main[aria-label="Conversation"] .conversation-scroll').waitFor();
  await page
    .locator('main[aria-label="Conversation"] header')
    .getByText(name, { exact: true })
    .first()
    .waitFor({ timeout: 60_000 });
}

export async function sendTo(page: Page, agentId: string, text: string): Promise<void> {
  await page.evaluate(`window.openbot.agent.sendMessage(${JSON.stringify({ agentId, text })}).then(() => null)`);
}

export async function markRead(page: Page, agentId: string, throughMessageId: string): Promise<void> {
  await page.evaluate(
    `window.openbot.agent.markConversationRead(${JSON.stringify({ agentId, throughMessageId })}).then(() => null)`,
  );
}

export interface ScreencastFrame {
  at: number;
  data: Buffer;
}

export async function startScreencast(page: Page): Promise<{ stop: () => Promise<ScreencastFrame[]> }> {
  const session: CDPSession = await page.context().newCDPSession(page);
  const frames: ScreencastFrame[] = [];
  session.on("Page.screencastFrame", (event) => {
    frames.push({ at: event.metadata.timestamp ?? Date.now() / 1000, data: Buffer.from(event.data, "base64") });
    void session.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
  });
  await session.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
  return {
    stop: async () => {
      await session.send("Page.stopScreencast").catch(() => undefined);
      await session.detach().catch(() => undefined);
      return frames;
    },
  };
}

/**
 * Fork (FIXER-RULES hard rule, 29 Nov): the test copy never shows on the screen. No Dock icon, every window
 * transparent, not focusable and not clickable, frames still drawn for CDP screencasts. New windows (the
 * notch pill, agent heads) get the same at once.
 */
export const HIDE_TEST_APP = `(() => {
  const { app, BrowserWindow } = require("electron");
  app.setActivationPolicy?.("accessory");
  app.dock?.hide();
  const hide = (window) => {
    try {
      window.setOpacity(0);
      window.setIgnoreMouseEvents(true);
      window.setFocusable(false);
      window.setSkipTaskbar?.(true);
      window.webContents.setBackgroundThrottling(false);
      window.webContents.setAudioMuted(true);
    } catch {}
  };
  for (const window of BrowserWindow.getAllWindows()) hide(window);
  if (!globalThis.__chatEntryHidden) {
    globalThis.__chatEntryHidden = true;
    app.on("browser-window-created", (_event, window) => hide(window));
  }
  return BrowserWindow.getAllWindows().length;
})()`;
