/**
 * Fork (docs/fork/FEATURES.md #143): starts a separate OpenBot dev instance for the chat-entry bench and
 * keeps it open. Fake data only: a seeded profile with five busy chats, a fake Codex and the local Auth
 * API. The app's home folder is a temporary folder, so agent workspaces do not go into ~/OpenBot. It runs
 * with `OPENBOT_TEST_INVISIBLE=1` (no Dock icon, no window on the screen; CDP still renders it).
 *
 *   bunx tsx scripts/fork/chat-entry/serve.ts [--state <file>]
 *
 * It writes the CDP and inspector ports to the state file and runs until it gets SIGINT or SIGTERM.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { chromium, type Page } from "playwright-core";
import { developmentInstanceIdForWorktree, developmentUserDataName } from "../../../src/main/development-profile";
import { ensureBenchAuthApi, signInBenchAccount } from "../../dev-automation/bench-auth";
import { launchBenchApp } from "../../dev-automation/bench-launch";
import { InspectorClient } from "../../dev-automation/inspector-client";
import { resolveDevelopmentAppDataRoot } from "../../development-state-paths";
import { HIDE_TEST_APP } from "./connect";
import { writeChatEntryCodex } from "./fake-codex";
import { seedChatEntryProfile } from "./seed";

const logger = createOpenBotLogger("chat-entry", (line) => process.stderr.write(`${line}\n`), "info");
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const WORK = join(PROJECT_ROOT, ".openbot-build", "chat-entry");
const CENTRAL_AUTH_FILE = "openbot-central-auth-v1.bin";
const INSTANCE_ID = developmentInstanceIdForWorktree(`${PROJECT_ROOT}#chat-entry`);

const { values } = parseArgs({ options: { state: { type: "string" }, api: { type: "string" } } });
const statePath = values.state ?? join(WORK, "state.json");

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function appPage(port: number): Promise<Page> {
  for (let tries = 0; tries < 180; tries += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = response.ok ? await response.json() : null;
      if (
        Array.isArray(targets) &&
        targets.some(
          (target) =>
            isDynamicRecord(target) && isString(target.url) && target.url.startsWith("openbot-app://app/index.html"),
        )
      )
        break;
    } catch {}
    await wait(500);
  }
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  for (let tries = 0; tries < 180; tries += 1) {
    for (const page of browser.contexts().flatMap((context) => context.pages())) {
      const url = page.url();
      if (!url.startsWith("openbot-app://app/index.html") || url.includes("surface=")) continue;
      if ((await page.evaluate("typeof window.openbot").catch(() => "")) === "object") return page;
    }
    await wait(500);
  }
  throw new Error("No app window.");
}

await mkdir(WORK, { recursive: true });
const home = join(tmpdir(), "openbot-chat-entry-home");
await mkdir(home, { recursive: true });
const appDataRoot = resolveDevelopmentAppDataRoot(process.platform, process.env, homedir());
// The fake account's session outlives a new seed, as in the bench, so the app does not sign in again.
const sessionPath = join(appDataRoot, developmentUserDataName("app", INSTANCE_ID), CENTRAL_AUTH_FILE);
const SAVED_SESSION = join(WORK, CENTRAL_AUTH_FILE);
const session = (await readFile(SAVED_SESSION).catch(() => null)) ?? (await readFile(sessionPath).catch(() => null));
const profile = await seedChatEntryProfile({ appDataRoot, homeDirectory: home, instanceId: INSTANCE_ID });
if (session) await writeFile(sessionPath, session, { mode: 0o600 });
logger.info(`seeded ${profile}`);
const codex = await writeChatEntryCodex(join(WORK, "fake-codex"));
// `--api <url>`: a local Auth API that already runs (it can take minutes to start on a busy machine).
const authApi = values.api
  ? { url: values.api, stop: async () => undefined }
  : await ensureBenchAuthApi(PROJECT_ROOT, WORK, logger);
const app = await launchBenchApp({
  projectRoot: PROJECT_ROOT,
  instanceId: INSTANCE_ID,
  logger,
  logPath: join(WORK, "app.log"),
  environment: { ...codex, HOME: home, OPENBOT_AUTH_API_URL: authApi.url, OPENBOT_TEST_INVISIBLE: "1" },
});
const stop = async () => {
  await app.stop().catch(() => undefined);
  await authApi.stop().catch(() => undefined);
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
for (let tries = 0; tries < 120; tries += 1) {
  try {
    const inspector = await InspectorClient.connect(app.inspectorPort);
    await inspector.evaluate(HIDE_TEST_APP);
    inspector.close();
    break;
  } catch {
    await wait(250);
  }
}
try {
  const page = await appPage(app.remoteDebuggingPort);
  // A saved session opens the workspace with no Auth API: the app keeps it when the server cannot be reached.
  const workspace = page.locator(".sidebar-agent-item").first();
  const signedIn =
    session !== null &&
    (await workspace
      .waitFor({ state: "attached", timeout: 120_000 })
      .then(() => true)
      .catch(() => false));
  // The local Auth API can be slow on a busy machine: try the fake account's sign-in a few times.
  for (let attempt = 1; !signedIn; attempt += 1) {
    try {
      await signInBenchAccount(page, logger);
      break;
    } catch (error) {
      if (attempt >= 5) throw error;
      logger.warn(`sign-in attempt ${attempt} failed: ${String(error)}`);
      await wait(5_000);
    }
  }
  await workspace.waitFor({ state: "attached", timeout: 90_000 });
  await writeFile(SAVED_SESSION, await readFile(sessionPath), { mode: 0o600 }).catch(() => undefined);
  await writeFile(
    statePath,
    `${JSON.stringify({ pid: app.pid, cdp: app.remoteDebuggingPort, inspector: app.inspectorPort, codexLog: codex.OPENBOT_BENCH_CODEX_LOG })}\n`,
  );
  logger.info(`ready: ${statePath}`);
} catch (error) {
  logger.error(String(error));
  await stop();
}
for (;;) await wait(60_000);
