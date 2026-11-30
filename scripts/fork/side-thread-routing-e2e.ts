// Fork: isolated invisible Electron E2E test proving side-thread composer routing never leaks messages to
// the bot's main thread across:
//   1. Normal send inside a side thread
//   2. Rapid thread switching (main <-> side A <-> side B) + immediate send
//   3. Mid-turn sends (steering / queuing while side thread is busy)
//   4. Sending immediately after creating a new side thread
//   5. Sending immediately after reopening an archived side thread
//
// Uses OPENBOT_TEST_INVISIBLE=1 and fake Codex only (no real model calls, no network, isolated temp data).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentTask, ConversationSnapshot } from "@openbot/contracts/ipc";
import type { Page } from "playwright-core";
import { writePerfFakeCodex } from "./perf/fake-codex";
import { launchPerfApp, type PerfApp } from "./perf/launch";
import { ACTIVE_USER_DATA, PERF_ROOT, templateRoot } from "./perf/paths";
import { restoreTemplate } from "./perf/seed";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "./perf/warmup";

const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");

const AGENT_ID = "perf-agent-003";
const TITLE_A = "Routing E2E Thread A";
const TITLE_B = "Routing E2E Thread B";
const TITLE_ARCHIVED = "Routing E2E Archived C";
const UI_WAIT_MS = 20_000;
const NO_AUTH_API = "http://127.0.0.1:9";
const RUN_ID = crypto.randomUUID().slice(0, 8);

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const OUT = resolve(option("out") ?? join(PERF_ROOT, "out", "side-thread-routing-e2e"));
mkdirSync(OUT, { recursive: true });
const print = (line: string) => process.stdout.write(`${line}\n`);

interface Seeded {
  agentName: string;
  taskAId: string;
  taskBId: string;
  taskArchivedId: string;
}

async function seedThreads(): Promise<Seeded> {
  const { OpenBotDatabase } = await import("../../src/backend/openbot-database");
  const { AgentThreadStore } = await import("../../src/backend/agent-threads/agent-thread-store");
  const { runCauseEffect } = await import("../../src/backend/effect-boundary");
  const database = new OpenBotDatabase(ACTIVE_USER_DATA);
  await runCauseEffect(database.initialize());
  try {
    const agent = database.listAgents().find((candidate) => candidate.id === AGENT_ID);
    assert.ok(agent?.threadId, `The seed has no ${AGENT_ID} with a chat.`);
    const store = new AgentThreadStore(database);
    const makeThread = (title: string, seedText: string) => {
      const record = store.create({ agentId: AGENT_ID, origin: "user", title, titleSource: "auto" });
      const now = new Date().toISOString();
      database.persistConversation(
        {
          agentId: AGENT_ID,
          threadId: record.threadId,
          activeTurnId: null,
          revision: 0,
          messages: [
            {
              id: `seed-${record.taskId}-u`,
              author: "user",
              source: "user",
              text: seedText,
              createdAt: now,
              status: "completed",
            },
            {
              id: `seed-${record.taskId}-a`,
              author: "assistant",
              text: `Seeded reply for ${title}.`,
              createdAt: now,
              status: "completed",
              itemType: "final_answer",
            },
          ],
        },
        "dev-seed.routing-e2e",
        {},
        `dev-seed:routing-e2e:${record.taskId}`,
      );
      return record;
    };
    const threadA = makeThread(TITLE_A, "Initial prompt A");
    const threadB = makeThread(TITLE_B, "Initial prompt B");
    const threadArchived = makeThread(TITLE_ARCHIVED, "Initial prompt C");
    store.close(threadArchived.taskId);
    return {
      agentName: agent.name,
      taskAId: threadA.taskId,
      taskBId: threadB.taskId,
      taskArchivedId: threadArchived.taskId,
    };
  } finally {
    database.close();
  }
}

async function waitForCondition<T>(
  label: string,
  probe: () => Promise<T>,
  check: (value: T) => boolean,
  timeoutMs = UI_WAIT_MS,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await probe();
    if (check(last)) return last;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Timed out waiting for ${label}. Last value: ${JSON.stringify(last)}`);
}

async function readMain(page: Page): Promise<ConversationSnapshot> {
  return page.evaluate((id) => window.openbot.agent.readConversation(id), AGENT_ID);
}

async function readTask(page: Page, taskId: string): Promise<ConversationSnapshot> {
  return page.evaluate((input) => window.openbot.agent.readTask(input), { agentId: AGENT_ID, taskId });
}

async function listTasks(page: Page): Promise<AgentTask[]> {
  return page.evaluate((id) => window.openbot.agent.listTasks(id).then((snapshot) => snapshot.tasks), AGENT_ID);
}

function hasText(snapshot: ConversationSnapshot, token: string): boolean {
  return snapshot.messages.some((message) => message.text.includes(token));
}

function taskHasQueuedText(task: AgentTask | undefined, token: string): boolean {
  return Boolean(task?.queuedMessages.some((message) => message.text.includes(token)));
}

async function waitTaskReceived(page: Page, taskId: string, token: string): Promise<void> {
  await waitForCondition(
    `task ${taskId} to receive ${token}`,
    async () => {
      const [snapshot, tasks] = await Promise.all([readTask(page, taskId), listTasks(page)]);
      const task = tasks.find((entry) => entry.id === taskId);
      return hasText(snapshot, token) || taskHasQueuedText(task, token);
    },
    Boolean,
  );
}

async function waitMainReceived(page: Page, token: string): Promise<void> {
  await waitForCondition(
    `main thread to receive ${token}`,
    async () => {
      const [snapshot, queue] = await Promise.all([
        readMain(page),
        page.evaluate((id) => window.openbot.agent.listQueue(id), AGENT_ID),
      ]);
      return hasText(snapshot, token) || queue.deliveries.some((delivery) => delivery.text.includes(token));
    },
    Boolean,
  );
}

async function sendInThreadComposer(page: Page, text: string): Promise<void> {
  const editor = page.locator('form.agent-thread-composer [contenteditable="true"]').first();
  await editor.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await editor.click();
  await page.keyboard.insertText(text);
  await page.keyboard.press("Enter");
}

async function sendInMainComposer(page: Page, text: string): Promise<void> {
  const editor = page.locator('.composer-wrap:not(.conversation-covered) [contenteditable="true"]').first();
  await editor.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await editor.click();
  await page.keyboard.insertText(text);
  await page.keyboard.press("Enter");
}

async function openTab(page: Page, title: string): Promise<void> {
  const escaped = new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const tab = page.getByRole("tab", { name: escaped }).first();
  if (await tab.isVisible().catch(() => false)) {
    await tab.click();
    return;
  }
  const menuButton = page.locator(".agent-threads-menu-button, .agent-threads-switcher").first();
  await menuButton.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await menuButton.click();
  const item = page.locator(".agent-threads-menu-item", { hasText: title }).first();
  await item.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await item.click();
  await page
    .locator('form.agent-thread-composer [contenteditable="true"]')
    .waitFor({ state: "visible", timeout: UI_WAIT_MS });
}

async function openMainTab(page: Page): Promise<void> {
  const titleButton = page.locator("button.conversation-title").first();
  await titleButton.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  const selected = await titleButton.getAttribute("data-selected");
  if (selected === null) {
    await titleButton.click();
  }
  await page
    .locator('.composer-wrap:not(.conversation-covered) [contenteditable="true"]')
    .first()
    .waitFor({ state: "visible", timeout: UI_WAIT_MS });
}

const results: Array<{ step: string; ok: boolean; detail?: string }> = [];
function record(step: string, ok: boolean, detail?: string): void {
  results.push({ step, ok, ...(detail ? { detail } : {}) });
  print(`${ok ? "PASS" : "FAIL"} ${step}${detail ? ` (${detail})` : ""}`);
}

useIsolatedRegistry();
if (!existsSync(join(templateRoot("smoke"), "manifest.json"))) {
  assert.ok(existsSync(SHARED_TEMPLATE), "No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(PERF_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
const seeded = await seedThreads();
const fakeWork = join(PERF_ROOT, "work", "side-thread-routing-e2e");
rmSync(fakeWork, { recursive: true, force: true });
const codex = await writePerfFakeCodex(join(fakeWork, "fake-codex"));

const app: PerfApp = await launchPerfApp({
  authApiUrl: NO_AUTH_API,
  environment: codex.environment,
  logPath: join(PERF_ROOT, "logs", "side-thread-routing-e2e.log"),
});

try {
  const { page } = app;
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: /What.s new in OpenBot/u })
    .waitFor({ timeout: 5_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);

  const agentButton = page.locator(`[data-chat-id="${AGENT_ID}"] button`).first();
  await agentButton.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await agentButton.click();

  // Wait for side thread tabs to appear
  await openTab(page, TITLE_A);
  await page
    .locator('form.agent-thread-composer [contenteditable="true"]')
    .waitFor({ state: "visible", timeout: UI_WAIT_MS });

  // 1. Send inside Side Thread A -> must land ONLY in Side Thread A, never main thread
  const tokenA1 = `SIDE_A_ONLY_${RUN_ID}`;
  await sendInThreadComposer(page, tokenA1);
  await waitTaskReceived(page, seeded.taskAId, tokenA1);
  const mainAfterA1 = await readMain(page);
  assert.equal(hasText(mainAfterA1, tokenA1), false, "Side Thread A message leaked into main thread!");
  record("send-in-side-thread-only", true, tokenA1);

  // 2. Rapid thread switching (main <-> side A <-> side B) + immediate send
  const tokenRapidA = `RAPID_A_${RUN_ID}`;
  const tokenRapidB = `RAPID_B_${RUN_ID}`;
  const tokenRapidMain = `RAPID_MAIN_${RUN_ID}`;

  await openMainTab(page);
  await openTab(page, TITLE_B);
  await openTab(page, TITLE_A);
  await sendInThreadComposer(page, tokenRapidA);

  await openTab(page, TITLE_B);
  await sendInThreadComposer(page, tokenRapidB);

  await openMainTab(page);
  await sendInMainComposer(page, tokenRapidMain);

  await waitTaskReceived(page, seeded.taskAId, tokenRapidA);
  await waitTaskReceived(page, seeded.taskBId, tokenRapidB);
  await waitMainReceived(page, tokenRapidMain);

  const [mainAfterRapid, snapAAfterRapid, snapBAfterRapid] = await Promise.all([
    readMain(page),
    readTask(page, seeded.taskAId),
    readTask(page, seeded.taskBId),
  ]);
  assert.equal(hasText(mainAfterRapid, tokenRapidA), false, "RAPID_A leaked to main!");
  assert.equal(hasText(mainAfterRapid, tokenRapidB), false, "RAPID_B leaked to main!");
  assert.equal(hasText(snapAAfterRapid, tokenRapidB), false, "RAPID_B leaked to thread A!");
  assert.equal(hasText(snapAAfterRapid, tokenRapidMain), false, "RAPID_MAIN leaked to thread A!");
  assert.equal(hasText(snapBAfterRapid, tokenRapidA), false, "RAPID_A leaked to thread B!");
  assert.equal(hasText(snapBAfterRapid, tokenRapidMain), false, "RAPID_MAIN leaked to thread B!");
  record("rapid-thread-switching", true, `${tokenRapidA}, ${tokenRapidB}, ${tokenRapidMain}`);

  // 3. Mid-turn sends (steering / queuing while side thread is busy)
  const tokenBusy1 = `MIDTURN_1_${RUN_ID}`;
  const tokenBusy2 = `MIDTURN_2_${RUN_ID}`;
  await openTab(page, TITLE_A);
  await sendInThreadComposer(page, tokenBusy1);
  await sendInThreadComposer(page, tokenBusy2);
  await waitTaskReceived(page, seeded.taskAId, tokenBusy1);
  await waitTaskReceived(page, seeded.taskAId, tokenBusy2);
  const [mainAfterMid, snapBAfterMid] = await Promise.all([readMain(page), readTask(page, seeded.taskBId)]);
  assert.equal(hasText(mainAfterMid, tokenBusy1), false, "MIDTURN_1 leaked to main!");
  assert.equal(hasText(mainAfterMid, tokenBusy2), false, "MIDTURN_2 leaked to main!");
  assert.equal(hasText(snapBAfterMid, tokenBusy2), false, "MIDTURN_2 leaked to thread B!");
  record("mid-turn-side-thread-sends", true, `${tokenBusy1}, ${tokenBusy2}`);

  // 4. Sending right after creating a new side thread
  const tokenNew1 = `NEW_THREAD_1_${RUN_ID}`;
  const tokenNew2 = `NEW_THREAD_2_${RUN_ID}`;
  const newThreadButton = page.getByRole("button", { name: /new thread/i }).first();
  await newThreadButton.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await newThreadButton.click();
  await sendInThreadComposer(page, tokenNew1);

  const createdTask = await waitForCondition(
    "new side thread to be created",
    async () => (await listTasks(page)).find((task) => task.title.includes(tokenNew1)),
    (task): task is AgentTask => task !== undefined,
  );
  assert.ok(createdTask, "New side thread was not created.");
  await sendInThreadComposer(page, tokenNew2);
  await waitTaskReceived(page, createdTask.id, tokenNew2);

  const mainAfterNew = await readMain(page);
  assert.equal(hasText(mainAfterNew, tokenNew1), false, "NEW_THREAD_1 leaked to main!");
  assert.equal(hasText(mainAfterNew, tokenNew2), false, "NEW_THREAD_2 leaked to main!");
  record("send-after-create-new-thread", true, `${createdTask.id}: ${tokenNew1}, ${tokenNew2}`);

  // 5. Sending right after reopening an archived side thread
  const tokenReopened = `REOPENED_C_${RUN_ID}`;
  const menuButton = page.locator(".agent-threads-menu-button, .agent-threads-switcher").first();
  await menuButton.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await menuButton.click();
  const archivedTrigger = page.getByRole("menuitem", { name: /archived/i }).first();
  await archivedTrigger.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await archivedTrigger.focus();
  await page.keyboard.press("ArrowRight");
  const archivedItem = page
    .locator(".agent-threads-archived .agent-threads-menu-item", { hasText: TITLE_ARCHIVED })
    .first();
  await archivedItem.waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await archivedItem.focus();
  await page.keyboard.press("Enter");
  await page
    .locator('form.agent-thread-composer [contenteditable="true"]')
    .waitFor({ state: "visible", timeout: UI_WAIT_MS });
  await sendInThreadComposer(page, tokenReopened);
  await waitTaskReceived(page, seeded.taskArchivedId, tokenReopened);

  const mainAfterReopen = await readMain(page);
  assert.equal(hasText(mainAfterReopen, tokenReopened), false, "REOPENED_C leaked to main!");
  record("send-after-reopen-archived-thread", true, `${seeded.taskArchivedId}: ${tokenReopened}`);
} finally {
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ runId: RUN_ID, results }, null, 2)}\n`);
  await app.stop();
}

const failed = results.filter((entry) => !entry.ok);
if (failed.length > 0 || results.length < 5) {
  process.exitCode = 1;
}
