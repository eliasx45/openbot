// Fork (docs/fork/FEATURES.md, "#TBD A sent message never comes back at the end of the chat"): sends a message
// from the composer and switches to another chat before its receipt, lets the chat get more than a page of new
// rows while it is in the background, opens it again, and checks that the sent message is not drawn a second
// time (its "sending" row) below the latest reply. Invisible, isolated copy with fake data and a fake Codex.
//
//   OPENBOT_PERF_ROOT=<own dir> bun scripts/fork/selected-row-end/pending-e2e.ts --out <dir> [--record]
import { mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Page } from "playwright-core";
import { writePerfFakeCodex } from "../perf/fake-codex";
import { launchPerfApp, type PerfApp } from "../perf/launch";
import { PERF_ROOT } from "../perf/paths";
import { startRecording } from "../perf/recording";
import { restoreTemplate } from "../perf/seed";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "../perf/warmup";

const AGENT_ID = "perf-agent-002";
const NO_AUTH_API = "http://127.0.0.1:9";
const COMPOSER = '.composer-input-label [contenteditable="true"]';
const SENT_TEXT = "Example of where I can't see. I never asked for this, keep the contrast.";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
const OUT = resolve(option("out") ?? join(PERF_ROOT, "out-pending"));
const RECORD = process.argv.includes("--record");
const TURNS = Number(option("turns") ?? "30");
mkdirSync(OUT, { recursive: true });
const print = (line: string) => process.stdout.write(`${line}\n`);

const codex = await writePerfFakeCodex(join(PERF_ROOT, "work", "fake-codex"));
async function start(): Promise<PerfApp> {
  const app = await launchPerfApp({
    authApiUrl: NO_AUTH_API,
    // A short answer, streamed fast: each turn adds its rows in a second or two.
    environment: { ...codex.environment, OPENBOT_PERF_CODEX_CHARS: "4000", OPENBOT_BENCH_CODEX_DELTA_MS: "5" },
    logPath: join(PERF_ROOT, "logs", "selected-row-end-pending.log"),
  });
  await waitForWorkspace(app.page);
  await dismissWhatsNew(app.page);
  await dismissPromotions(app.page);
  return app;
}

const sidebarItem = (page: Page, id: string) => page.locator(`[data-chat-id="${id}"] button`).first();

async function openAgent(page: Page, id: string): Promise<void> {
  await dismissWhatsNew(page);
  const byId = sidebarItem(page, id);
  const name = id === AGENT_ID ? "Nova" : "Juniper";
  const item = (await byId.isVisible().catch(() => false))
    ? byId
    : page.locator(".sidebar-agent-item", { hasText: name }).first();
  await item.click();
  await page.waitForTimeout(1200);
}

const endedTurns = async () =>
  (await readFile(codex.logPath, "utf8")).split("\n").filter((line) => line.includes('"turnEnded"')).length;

async function waitTurns(count: number): Promise<void> {
  for (let i = 0; i < 240 && (await endedTurns()) < count; i += 1) await new Promise((done) => setTimeout(done, 500));
}

interface EndCheck {
  pendingRows: string[];
  lastRows: string[];
  sentTextRows: number;
}

/** The rows drawn at the end of the chat, and any "pending:" (sending) row. */
function endCheck(page: Page): Promise<EndCheck> {
  return page.evaluate((sentText) => {
    const rows = [...document.querySelectorAll<HTMLElement>("main .virtual-chat-list > .virtual-chat-row")]
      .map((row) => ({
        index: Number(row.dataset.index),
        id: row.querySelector("[data-chat-search-message]")?.getAttribute("data-chat-search-message") ?? "",
        text: (row.textContent ?? "").replace(/\s+/g, " ").slice(0, 60),
      }))
      .sort((left, right) => left.index - right.index);
    return {
      pendingRows: rows.filter((row) => row.id.startsWith("pending:")).map((row) => `#${row.index} ${row.text}`),
      lastRows: rows.slice(-3).map((row) => `#${row.index} ${row.id.slice(0, 24)} ${row.text}`),
      sentTextRows: rows.filter((row) => row.text.includes(sentText.slice(0, 40))).length,
    };
  }, SENT_TEXT);
}

const results: { step: string; bug: boolean; check: EndCheck }[] = [];
async function checkStep(page: Page, step: string): Promise<void> {
  const check = await endCheck(page);
  const bug = check.pendingRows.length > 0;
  results.push({ step, bug, check });
  print(`${bug ? "BUG " : "ok  "} ${step}: ${JSON.stringify(check)}`);
  await page.screenshot({ path: join(OUT, `${String(results.length).padStart(2, "0")}-${step}.png`) });
}

useIsolatedRegistry();
restoreTemplate("smoke");
const app = await start();
const page = app.page;
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    void app.stop().finally(() => process.exit(1));
  });
const recording = RECORD
  ? await startRecording(page, join(OUT, "pending-row-end.mp4"), join(PERF_ROOT, "work", "frames-pending"))
  : null;
try {
  await page.waitForTimeout(3000);
  await openAgent(page, AGENT_ID);
  for (let i = 0; i < 120; i += 1) {
    const ready = await page
      .evaluate(async () => (await window.openbot.agent.listModels()).some((model) => model.provider === "codex"))
      .catch(() => false);
    if (ready) break;
    await page.waitForTimeout(500);
  }
  await checkStep(page, "opened");
  // A big screenshot with the message, as in the report (its upload makes the receipt come later).
  await page
    .locator("main input[type=file]")
    .first()
    .setInputFiles(join(PERF_ROOT, "work", "shot.png"));
  await page.waitForTimeout(4000);
  const editor = page.locator(COMPOSER).first();
  await editor.click();
  await editor.pressSequentially(SENT_TEXT, { delay: 5 });
  // Send, and switch to another chat in the same task: the receipt arrives while the chat is in the background.
  const otherByName = page.locator(".sidebar-agent-item", { hasText: "Juniper" }).first();
  const box = await otherByName.boundingBox();
  if (!box) throw new Error("No Juniper row in the sidebar.");
  await Promise.all([page.keyboard.press("Enter"), page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)]);
  await page.waitForTimeout(800);
  await checkStep(page, "switched-away-after-send");
  await waitTurns(1);
  // More than a page of new rows in the background chat (each fake turn: a message, thoughts, commands, a reply).
  for (let turn = 2; turn <= TURNS + 1; turn += 1) {
    await page.evaluate(
      ({ agentId, n }) => window.openbot.agent.sendMessage({ agentId, text: `Background question ${n}` }),
      { agentId: AGENT_ID, n: turn },
    );
    await waitTurns(turn);
  }
  print(`Background turns ended: ${await endedTurns()}`);
  await page.waitForTimeout(1500);
  await openAgent(page, AGENT_ID);
  await page.waitForTimeout(1500);
  await checkStep(page, "back-to-chat");
  await page.waitForTimeout(3000);
  await checkStep(page, "back-to-chat-later");
} finally {
  if (recording) {
    const video = await recording.stop().catch(() => null);
    if (video) print(`Video: ${video.frames} frames, ${video.seconds.toFixed(1)} s`);
  }
  writeFileSync(join(OUT, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  await app.stop();
}
print(`${results.filter((entry) => entry.bug).length} bug steps of ${results.length}`);
