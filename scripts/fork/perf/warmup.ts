// Fork perf harness: the local fake Auth API and the one-time sign-in of a fresh seed.
import { spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import { createOpenBotLogger } from "@openbot/logging";
import type { Page } from "playwright-core";
import { signInBenchAccount } from "../../dev-automation/bench-auth";
import { withoutElectronRuntimeFlags } from "../../electron-spawn-env";
import type { DataPlan } from "./data-shape";
import { freePort, launchPerfApp } from "./launch";
import { ACTIVE_USER_DATA, PERF_ROOT, PROJECT_ROOT, REGISTRY_ROOT } from "./paths";

const logger = createOpenBotLogger("perf-warmup", (line) => process.stderr.write(`${line}\n`), "info");
const english = translateFor("en");
const CENTRAL_AUTH_FILE = "openbot-central-auth-v1.bin";

declare global {
  interface Window {
    openbot: OpenBotDesktopApi;
  }
}

/** Every dev service the harness starts registers here, not in the shared dev registry. */
export function useIsolatedRegistry(): void {
  process.env.OPENBOT_DEV_REGISTRY_DIR = REGISTRY_ROOT;
}

export interface AuthApi {
  url: string;
  stop: () => Promise<void>;
}

/**
 * A local Auth API (the repo's dev server, local D1) with a fake account: no real account and no network
 * sign-in. Started directly with a long start deadline: on a busy machine it can take minutes.
 */
export async function startAuthApi(): Promise<AuthApi> {
  // Another worktree's dev server can hold its inspector port for a moment (EADDRINUSE): try again.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await startAuthApiOnce();
    } catch (error) {
      if (attempt >= 4) throw error;
      logger.warn(`${error instanceof Error ? error.message : String(error)} Trying again.`);
      await new Promise((done) => setTimeout(done, 3_000 * attempt));
    }
  }
}

async function startAuthApiOnce(): Promise<AuthApi> {
  useIsolatedRegistry();
  const port = await freePort();
  const logPath = join(PERF_ROOT, "logs", "auth-api.log");
  mkdirSync(dirname(logPath), { recursive: true });
  const log = openSync(logPath, "a", 0o600);
  logger.info(`starting the local Auth API on :${port} (log: ${logPath})`);
  const child = spawn(
    process.execPath,
    [
      join(PROJECT_ROOT, "scripts", "run-development.ts"),
      "api",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--strictPort",
    ],
    { cwd: PROJECT_ROOT, detached: true, stdio: ["ignore", log, log], env: withoutElectronRuntimeFlags(process.env) },
  );
  closeSync(log);
  const pid = child.pid;
  const stop = async () => {
    if (pid === undefined) return;
    try {
      process.kill(-pid, "SIGTERM");
    } catch {}
    const deadline = Date.now() + 10_000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline)
      await new Promise((done) => setTimeout(done, 200));
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  };
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 6 * 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The Auth API stopped during startup. See ${logPath}.`);
    try {
      const response = await fetch(`${url}/health/live`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) break;
    } catch {}
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`The Auth API did not start in 6 minutes. See ${logPath}.`);
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  logger.info(`Auth API ready on :${port}`);
  return { url, stop };
}

export async function dismissWhatsNew(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: english("update.whatsNew.title") });
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: english("update.whatsNew.done") }).click();
    await dialog.waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
  }
}

/** Closes one-time cards (the phone app card) that would cover the sidebar in every run. */
export async function dismissPromotions(page: Page): Promise<void> {
  for (const selector of [".sidebar-mobile-app-dismiss", 'button[aria-label="Dismiss the community invitation"]']) {
    const close = page.locator(selector).first();
    if (await close.isVisible().catch(() => false)) await close.click().catch(() => undefined);
  }
}

export async function waitForWorkspace(page: Page, timeoutMs = 180_000): Promise<void> {
  const sidebar = page.locator(".sidebar-agent-item").first();
  const deadline = Date.now() + timeoutMs;
  while (!(await sidebar.isVisible().catch(() => false))) {
    const status = await page
      .evaluate(async () => (await window.openbot.auth.getState()).status)
      .catch(() => "loading");
    if (status === "signed_out")
      throw new Error(
        "The seed's session is signed out. Rebuild it: bun scripts/fork/perf/seed.ts --scale=<scale> --force",
      );
    if (Date.now() > deadline) throw new Error(`The workspace did not show in ${timeoutMs} ms.`);
    await page.waitForTimeout(250);
  }
}

/**
 * The signed-in session of the local fake account, kept from the first sign-in. The app keeps a session
 * when the account server cannot be reached, so later seeds reuse this file and need no Auth API (whose
 * dev server can take many minutes to start on a busy machine).
 */
const SESSION_FILE = join(PERF_ROOT, "session", CENTRAL_AUTH_FILE);
const NO_AUTH_API = "http://127.0.0.1:9";

async function firstStart(
  plan: DataPlan,
  lastMessageIds: Record<string, string>,
  authApiUrl: string,
  signIn: boolean,
): Promise<void> {
  const app = await launchPerfApp({ authApiUrl, logPath: join(PERF_ROOT, "logs", `warmup-${plan.scale}.log`) });
  try {
    if (signIn) await signInBenchAccount(app.page, logger);
    await waitForWorkspace(app.page);
    // Let the first start finish its one-time work (migrations, indexes, provider checks).
    await app.page.waitForTimeout(15_000);
    await dismissWhatsNew(app.page);
    // Elias reads his chats: start with every chat read, so the sidebar shows sections, not "Unread".
    await app.page.evaluate(async (ids) => {
      for (const [agentId, throughMessageId] of Object.entries(ids)) {
        await window.openbot.agent.markConversationRead({ agentId, throughMessageId }).catch(() => undefined);
      }
    }, lastMessageIds);
    await dismissPromotions(app.page);
    // Leave the heaviest chart chat open, so a cold start reopens it (the chat Elias left open).
    await app.page.locator(`[data-chat-id="${plan.heaviestChartAgentId}"] button`).first().click();
    await app.page.waitForTimeout(5_000);
  } finally {
    await app.stop();
  }
}

export async function signInOnce(plan: DataPlan, lastMessageIds: Record<string, string>): Promise<true> {
  const target = join(ACTIVE_USER_DATA, CENTRAL_AUTH_FILE);
  if (existsSync(SESSION_FILE)) {
    copyFileSync(SESSION_FILE, target);
    try {
      await firstStart(plan, lastMessageIds, NO_AUTH_API, false);
      return true;
    } catch (error) {
      logger.warn(
        `the saved session did not open the workspace (${error instanceof Error ? error.message : String(error)}); signing in again`,
      );
      rmSync(target, { force: true });
    }
  }
  const auth = await startAuthApi();
  try {
    await firstStart(plan, lastMessageIds, auth.url, true);
  } finally {
    await auth.stop();
  }
  mkdirSync(dirname(SESSION_FILE), { recursive: true, mode: 0o700 });
  copyFileSync(target, SESSION_FILE);
  return true;
}
