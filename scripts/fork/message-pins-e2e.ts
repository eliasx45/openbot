// Fork (docs/fork/FEATURES.md, "Pin any message"): pins, unpins and jumps on an invisible, isolated copy of
// the app with fake data, through the hover "…" menu, the right-click menu and the header list, in the main
// chat and a side thread, then checks the pins after a reload and after a full restart.
//
//   OPENBOT_PERF_ROOT=<own dir> bun scripts/fork/perf/seed.ts --scale=smoke   (once, or copy a smoke template)
//   bun run build
//   OPENBOT_PERF_ROOT=<own dir> bun scripts/fork/message-pins-e2e.ts [--out <dir>] [--record]
//
// The copy runs with OPENBOT_TEST_INVISIBLE=1 (scripts/fork/perf/launch.ts): no Dock icon, windows at
// opacity 0 and click-through. Screenshots and the video come from CDP only.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import type { Locator, Page } from "playwright-core";
import { launchPerfApp, type PerfApp } from "./perf/launch";
import { ACTIVE_USER_DATA, PERF_ROOT } from "./perf/paths";
import { startRecording } from "./perf/recording";
import { restoreTemplate } from "./perf/seed";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "./perf/warmup";

const AGENT_ID = "perf-agent-003";
const TURN = "pins-e2e-long-turn";
const SIDE_TURN = "pins-e2e-side-turn";
const NARRATION = (n: number) => `${TURN}:assistant:${n}`;
const SIDE_NARRATION = (n: number) => `${SIDE_TURN}:assistant:${n}`;
const SIDE_TITLE = "Pins e2e side thread";
const UI_WAIT_MS = 20_000;
const NO_AUTH_API = "http://127.0.0.1:9";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const OUT = resolve(option("out") ?? "/Users/elias/OpenBot/Shared/gotham/perf/message-pins/after");
const RECORD = process.argv.includes("--record");
mkdirSync(OUT, { recursive: true });
const print = (line: string) => process.stdout.write(`${line}\n`);

interface Seeded {
  oldestId: string;
  oldestText: string;
  userId: string;
  answerId: string;
  taskId: string;
  agentName: string;
  totalMessages: number;
}

/** Adds a long turn of narration replies (the shape of Claude and Antigravity agents) and a side thread. */
async function seed(): Promise<Seeded> {
  const { OpenBotDatabase } = await import("../../src/backend/openbot-database");
  const { AgentThreadStore } = await import("../../src/backend/agent-threads/agent-thread-store");
  const { runCauseEffect } = await import("../../src/backend/effect-boundary");
  const { decodeConversationMessageJson } = await import("../../src/backend/database/database-rows");
  const database = new OpenBotDatabase(ACTIVE_USER_DATA);
  await runCauseEffect(database.initialize());
  try {
    const agent = database.listAgents().find((candidate) => candidate.id === AGENT_ID);
    assert.ok(agent?.threadId, `The seed has no ${AGENT_ID} with a chat.`);
    const existing = database.connection
      .prepare(
        `SELECT message_json FROM projection_thread_messages WHERE thread_id = ?
         ORDER BY created_at, ordinal, message_id`,
      )
      .all(agent.threadId)
      .flatMap((row) => decodeConversationMessageJson(String(row.message_json)));
    const oldest = existing.find((message) => message.author === "user" && message.text.trim().length > 8);
    assert.ok(oldest, "The seeded chat has no user message.");
    const last = Date.parse(existing.at(-1)?.createdAt ?? new Date().toISOString());
    const at = (index: number) => new Date(last + 60_000 + index * 20_000).toISOString();
    const userId = "pins-e2e-user";
    const answerId = "pins-e2e-answer";
    const turn: ConversationMessage[] = [
      {
        id: userId,
        author: "user",
        source: "user",
        text: "Go through the clone library and report as you go.",
        createdAt: at(0),
        status: "completed",
        turnId: TURN,
      },
      ...[1, 2, 3, 4, 5].map(
        (n): ConversationMessage => ({
          id: NARRATION(n),
          author: "assistant",
          text: `Update ${n}: checked batch ${n} of the clone library. ${n === 3 ? "Where to read them, and the honest migration status." : "Moving on to the next batch."}`,
          createdAt: at(n),
          status: "completed",
          turnId: TURN,
          itemType: "commentary",
        }),
      ),
      {
        id: answerId,
        author: "assistant",
        text: "All five batches are checked. The library is ready.",
        createdAt: at(6),
        status: "completed",
        turnId: TURN,
        itemType: "final_answer",
      },
    ];
    database.persistConversation(
      {
        agentId: AGENT_ID,
        threadId: agent.threadId,
        activeTurnId: null,
        revision: 0,
        messages: [...existing, ...turn],
      },
      "dev-seed.pins-e2e",
      {},
      "dev-seed:pins-e2e:main",
    );
    const thread = new AgentThreadStore(database).create({
      agentId: AGENT_ID,
      origin: "user",
      title: SIDE_TITLE,
      titleSource: "auto",
    });
    database.persistConversation(
      {
        agentId: AGENT_ID,
        threadId: thread.threadId,
        activeTurnId: null,
        revision: 0,
        messages: [
          {
            id: "pins-e2e-side-user",
            author: "user",
            source: "user",
            text: "Look into the side question.",
            createdAt: at(10),
            status: "completed",
            turnId: SIDE_TURN,
          },
          ...[1, 2, 3].map(
            (n): ConversationMessage => ({
              id: SIDE_NARRATION(n),
              author: "assistant",
              text: `Side update ${n}: the side question, part ${n}.`,
              createdAt: at(10 + n),
              status: "completed",
              turnId: SIDE_TURN,
              itemType: "commentary",
            }),
          ),
          {
            id: "pins-e2e-side-answer",
            author: "assistant",
            text: "The side question is answered.",
            createdAt: at(15),
            status: "completed",
            turnId: SIDE_TURN,
            itemType: "final_answer",
          },
        ],
      },
      "dev-seed.pins-e2e",
      {},
      "dev-seed:pins-e2e:side",
    );
    return {
      oldestId: oldest.id,
      oldestText: oldest.text.trim().slice(0, 40),
      userId,
      answerId,
      taskId: thread.taskId,
      agentName: agent.name,
      totalMessages: existing.length + turn.length,
    };
  } finally {
    database.close();
  }
}

const results: { step: string; ok: boolean; detail?: string; ms?: number }[] = [];
function record(step: string, ok: boolean, detail?: string, ms?: number): void {
  results.push({ step, ok, ...(detail ? { detail } : {}), ...(ms === undefined ? {} : { ms }) });
  print(`${ok ? "PASS" : "FAIL"} ${step}${detail ? ` (${detail})` : ""}${ms === undefined ? "" : ` ${ms} ms`}`);
}

async function check(step: string, run: () => Promise<string | undefined>): Promise<void> {
  const started = Date.now();
  try {
    const detail = await run();
    record(step, true, detail, Date.now() - started);
  } catch (error) {
    await shot(app.page, `failed-${results.length + 1}`).catch(() => undefined);
    record(step, false, error instanceof Error ? error.message.split("\n")[0] : String(error), Date.now() - started);
  }
}

const shot = (page: Page, name: string) => page.screenshot({ path: join(OUT, `${name}.png`) });
const row = (page: Page, id: string) => page.locator(`[data-chat-search-message="${id}"]`).first();
const toggle = (page: Page) => page.locator("header .pinned-messages-toggle").first();

/** Waits for the header count before a step; the step itself checks it (a build without counts goes on). */
async function settleCount(page: Page, expected: number): Promise<void> {
  await waitCount(page, expected).catch(() => undefined);
}

async function waitCount(page: Page, expected: number): Promise<void> {
  await page.waitForFunction(
    (value) => document.querySelector("header .pinned-messages-toggle")?.getAttribute("data-count") === String(value),
    expected,
    { timeout: UI_WAIT_MS },
  );
}

async function hoverMenu(page: Page, target: Locator, item: "Pin" | "Unpin"): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await target.hover();
  await target.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

async function contextMenu(page: Page, target: Locator, item: "Pin" | "Unpin"): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await target.click({ button: "right", position: { x: 40, y: 12 } });
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

async function openAgent(page: Page): Promise<void> {
  // The seeded turn makes the chat unread: its sidebar row then sits in the Unread list.
  const byId = page.locator(`[data-chat-id="${AGENT_ID}"] button`).first();
  const item = (await byId.isVisible().catch(() => false))
    ? byId
    : page.locator(".sidebar-agent-item", { hasText: agentName }).first();
  await item.click();
  await row(page, NARRATION(5)).waitFor({ timeout: UI_WAIT_MS });
}

async function start(): Promise<PerfApp> {
  const app = await launchPerfApp({
    authApiUrl: NO_AUTH_API,
    logPath: join(PERF_ROOT, "logs", "message-pins-e2e.log"),
  });
  await waitForWorkspace(app.page);
  await dismissWhatsNew(app.page);
  await dismissPromotions(app.page);
  return app;
}

/** The row is drawn, inside the visible part of the chat, and flashing. */
async function waitJumped(page: Page, id: string): Promise<void> {
  await page.waitForFunction(
    (messageId) => {
      const element = document.querySelector(`[data-chat-search-message="${CSS.escape(messageId)}"]`);
      const virtualRow = element?.closest<HTMLElement>(".virtual-chat-row");
      const scroller = element?.closest<HTMLElement>(".conversation-scroll, .agent-thread-scroll, [data-scroll]");
      if (!element || !virtualRow) return false;
      const box = element.getBoundingClientRect();
      const view = (scroller ?? document.documentElement).getBoundingClientRect();
      return virtualRow.dataset.replyFlash !== undefined && box.bottom > view.top && box.top < view.bottom;
    },
    id,
    { timeout: UI_WAIT_MS },
  );
}

useIsolatedRegistry();
restoreTemplate("smoke");
const seeded = await seed();
const agentName = seeded.agentName;
print(`Seeded ${seeded.totalMessages} messages in ${AGENT_ID}; oldest pin target ${seeded.oldestId}.`);

let app = await start();
let page = app.page;
const recording = RECORD
  ? await startRecording(page, join(OUT, "message-pins-e2e.mp4"), join(PERF_ROOT, "work", "pins-frames"))
  : null;
try {
  // Agent replies inside a turn show as chat rows with the "natural" response style (Elias's setting).
  await page.evaluate(() => window.openbot.hostAdmin.setPersonality({ responseStyle: "natural" }, "local"));
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await openAgent(page);
  await page.evaluate(async (agentId) => {
    const { pins } = await window.openbot.agent.listPinnedMessages(agentId);
    for (const pin of pins)
      await window.openbot.agent.setMessagePinned({
        agentId,
        ...(pin.taskId ? { taskId: pin.taskId } : {}),
        messageId: pin.messageId,
        pinned: false,
      });
  }, AGENT_ID);
  await settleCount(page, 0);
  await shot(page, "01-chat-before-pins");

  await check("hover menu of an agent reply inside a turn offers Pin", async () => {
    const target = row(page, NARRATION(3));
    await target.scrollIntoViewIfNeeded();
    await target.hover();
    await target.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Pin", exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await shot(page, "02-narration-hover-menu");
    await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
    await target.locator(".message-pin-mark").waitFor({ timeout: UI_WAIT_MS });
    await waitCount(page, 1);
    return "pin mark shown, header count 1";
  });
  await page.waitForTimeout(400);
  await shot(page, "03-narration-pinned");

  await check("right-click menu pins the user's message", async () => {
    await contextMenu(page, row(page, seeded.userId), "Pin");
    await row(page, seeded.userId).locator(".message-pin-mark").waitFor({ timeout: UI_WAIT_MS });
    await waitCount(page, 2);
    return "header count 2";
  });

  await check("right-click menu of an agent reply inside a turn offers Pin", async () => {
    const target = row(page, NARRATION(5));
    await target.scrollIntoViewIfNeeded();
    await target.click({ button: "right", position: { x: 40, y: 12 } });
    await page.getByRole("menuitem", { name: "Pin", exact: true }).waitFor({ timeout: UI_WAIT_MS });
    await shot(page, "04-narration-context-menu");
    await page.keyboard.press("Escape");
    return undefined;
  });

  await check("hover menu pins the agent's final answer", async () => {
    await hoverMenu(page, row(page, seeded.answerId), "Pin");
    await waitCount(page, 3);
    return "header count 3";
  });

  await page.evaluate(
    ({ agentId, messageId }) => window.openbot.agent.setMessagePinned({ agentId, messageId, pinned: true }),
    { agentId: AGENT_ID, messageId: seeded.oldestId },
  );
  await settleCount(page, 4);

  await check("the header list jumps to the oldest message, far up in history, and highlights it", async () => {
    const before = await page.evaluate(
      (id) => Boolean(document.querySelector(`[data-chat-search-message="${CSS.escape(id)}"]`)),
      seeded.oldestId,
    );
    await toggle(page).click();
    await page.locator(".pinned-messages-item").first().waitFor({ timeout: UI_WAIT_MS });
    await page.waitForTimeout(300);
    await shot(page, "05-header-pinned-list");
    const started = Date.now();
    await page
      .locator(".pinned-messages-item", { hasText: seeded.oldestText })
      .locator(".pinned-messages-jump")
      .click();
    await waitJumped(page, seeded.oldestId);
    const ms = Date.now() - started;
    await shot(page, "06-jumped-to-oldest");
    return `row was ${before ? "loaded" : "not loaded"} before the jump; shown and flashing after ${ms} ms`;
  });

  await check("the header list unpins an entry (it slides out, the mark leaves)", async () => {
    await page.keyboard.press("Escape");
    // After the jump the chat holds the old page: the jump-to-latest button brings the recent rows back.
    const latest = page.locator(".scroll-to-latest-button").first();
    if (await latest.isVisible().catch(() => false)) await latest.click();
    await row(page, NARRATION(3)).waitFor({ timeout: UI_WAIT_MS });
    await row(page, NARRATION(3)).scrollIntoViewIfNeeded();
    await toggle(page).click();
    const entry = page.locator(".pinned-messages-item", { hasText: "honest migration status" });
    await entry.waitFor({ timeout: UI_WAIT_MS });
    await entry.hover();
    await entry.locator(".pinned-messages-unpin").click();
    await waitCount(page, 3);
    await page.waitForTimeout(250);
    await shot(page, "07a-unpinned-from-list");
    await page.keyboard.press("Escape");
    await row(page, NARRATION(3)).locator(".message-pin-mark").waitFor({ state: "detached", timeout: UI_WAIT_MS });
    return "count 3, mark gone";
  });

  await check("hover menu offers Unpin on a pinned message and unpins it", async () => {
    await hoverMenu(page, row(page, seeded.userId), "Unpin");
    await row(page, seeded.userId).locator(".message-pin-mark").waitFor({ state: "detached", timeout: UI_WAIT_MS });
    await waitCount(page, 2);
    return "count 2";
  });

  await page.evaluate(
    ({ agentId, taskId }) =>
      window.openbot.agent.setMessagePinned({ agentId, taskId, messageId: "pins-e2e-side-answer", pinned: true }),
    { agentId: AGENT_ID, taskId: seeded.taskId },
  );
  await settleCount(page, 3);

  await check("a pin of a side thread opens the thread at its message", async () => {
    await toggle(page).click();
    await page
      .locator(".pinned-messages-item", { hasText: "The side question is answered" })
      .locator(".pinned-messages-jump")
      .click();
    await row(page, "pins-e2e-side-answer").waitFor({ timeout: UI_WAIT_MS });
    await shot(page, "07-side-thread-opened-from-pin");
    return undefined;
  });

  await check("in a side thread, the hover menu pins the user's message", async () => {
    const target = row(page, "pins-e2e-side-user");
    await hoverMenu(page, target, "Pin");
    await target.locator(".message-pin-mark").waitFor({ timeout: UI_WAIT_MS });
    await waitCount(page, 4);
    await page.waitForTimeout(300);
    await shot(page, "08-side-thread-user-pinned");
    return "count 4";
  });

  await check("in a side thread, the right-click menu unpins and pins again", async () => {
    const target = row(page, "pins-e2e-side-user");
    await contextMenu(page, target, "Unpin");
    await waitCount(page, 3);
    await contextMenu(page, target, "Pin");
    await waitCount(page, 4);
    return undefined;
  });

  await check("the pins stay after a reload", async () => {
    await page.reload();
    await waitForWorkspace(page);
    await dismissWhatsNew(page);
    await openAgent(page);
    await waitCount(page, 4);
    await row(page, seeded.answerId).locator(".message-pin-mark").waitFor({ timeout: UI_WAIT_MS });
    await shot(page, "09-after-reload");
    return "count 4, answer still marked";
  });
} finally {
  if (recording) {
    const video = await recording.stop().catch(() => null);
    if (video) print(`Video: ${video.frames} frames, ${video.seconds.toFixed(1)} s`);
  }
  await app.stop();
}

app = await start();
page = app.page;
try {
  await check("the pins stay after a full restart of the app", async () => {
    await openAgent(page);
    await waitCount(page, 4);
    const listed = await page.evaluate(
      async (agentId) => (await window.openbot.agent.listPinnedMessages(agentId)).pins,
      AGENT_ID,
    );
    const ids = listed.map((pin) => pin.messageId).sort();
    assert.deepEqual(ids, [seeded.answerId, seeded.oldestId, "pins-e2e-side-answer", "pins-e2e-side-user"].sort());
    await row(page, seeded.answerId).locator(".message-pin-mark").waitFor({ timeout: UI_WAIT_MS });
    await shot(page, "10-after-restart");
    return `${ids.length} pins`;
  });
} finally {
  await app.stop();
}

writeFileSync(join(OUT, "message-pins-e2e.json"), `${JSON.stringify({ seeded, results }, null, 2)}\n`);
const failed = results.filter((result) => !result.ok);
print(`${results.length - failed.length}/${results.length} passed. Screenshots and report: ${OUT}`);
process.exit(failed.length > 0 ? 1 : 0);
