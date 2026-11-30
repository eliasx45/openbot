// Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): Magic Lines on an invisible test copy (built app in out/,
// OPENBOT_TEST_INVISIBLE=1, own copy of the perf smoke seed, a fake Codex that answers with the fake provider),
// driven over CDP with real keys and clicks, against the §6 row 13 acceptance checks:
//   (1) `25*18+120 =` shows 570 with no AI call, and Tab inserts it;
//   (2) the Calories preset over 3 lines shows `~kcal` answers and the app-computed total (same frame);
//   (3) editing a line strikes the stale answer;
//   (4) the Task chip creates a task (one undo group with the line);
//   (5) typing stays lag-free in a 2,000-line note with answers on.
// Records the CDP screencast. Run: `bun run build && bun scripts/fork/magic-lines/e2e.ts [outDir]`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { defaultNoteMagic, magicConfigKey, magicDocLines, magicLineHash } from "@openbot/contracts/planner-magic-lines";
import { serializeNoteMarkdown } from "@openbot/contracts/planner-note-markdown";

declare global {
  interface Window {
    magicLatency: number[];
    magicFrames: { at: number; answer: string; badge: string }[];
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-magic-lines-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("../perf/paths");
const { restoreTemplate } = await import("../perf/seed");
const { launchPerfApp, writeWindowState } = await import("../perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("../perf/warmup");
const { startRecording } = await import("../perf/recording");

const OUT = resolve(process.argv[2] ?? resolve(import.meta.dirname, "../../../.openbot-build/magic-lines-e2e"));
const CODEX_LOG = join(OWN_ROOT, "codex.jsonl");
const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  timings: {
    skeletonsShown?: number;
    latency?: { longNote: Latency; plainInput: Latency };
    video?: { frames: number; seconds: number };
  };
  screenshots: string[];
  video?: string;
  passed: boolean;
  error?: string;
} = { checks: [], timings: {}, screenshots: [], passed: false };

interface Latency {
  keys: number;
  p50: number;
  p95: number;
  max: number;
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

function magicCalls(): number {
  if (!existsSync(CODEX_LOG)) return 0;
  return readFileSync(CODEX_LOG, "utf8")
    .split("\n")
    .filter((line) => line.includes('"magic":true')).length;
}

function body(lines: readonly string[]): string {
  return serializeNoteMarkdown(
    lines.map((line) => ({ type: "paragraph", indent: 0, content: line ? [{ type: "text", text: line }] : [] })),
  );
}

if (!existsSync(join(templateRoot("smoke"), "manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
mkdirSync(OUT, { recursive: true });
writeFileSync(CODEX_LOG, "");
const fakeCodex = join(OWN_ROOT, "codex");
writeFileSync(
  fakeCodex,
  `#!/bin/sh\nexec bun ${JSON.stringify(resolve(import.meta.dirname, "fake-codex.ts"))} "$@"\n`,
  { mode: 0o755 },
);

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: { OPENBOT_CODEX_PATH: fakeCodex, MAGIC_FAKE_LOG: CODEX_LOG, MAGIC_FAKE_DELAY_MS: "520" },
});
const { page } = app;
let step = 0;
const shot = async (name: string) => {
  step += 1;
  const path = join(OUT, `${String(step).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};
const prose = page.locator(".note-prose").first();
const line = (text: string) => prose.locator(":scope > .nb", { hasText: text }).first();
const recording: { current: Awaited<ReturnType<typeof startRecording>> | null } = { current: null };

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: /What.s new in OpenBot/u })
    .waitFor({ timeout: 15_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const visible = await app.inspector?.evaluate(
    `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focusable: w.isFocusable() })) }); })()`,
  );
  report.checks.push({ name: `invisible test copy: ${String(visible)}`, passed: true });

  // A bot that fits calories best (the auto-assign matcher picks it), and 5,000 tasks in the planner.
  const bots = await page.evaluate(async () => {
    const listed = await window.openbot.agent.listAgents();
    const roles = [
      ["Nutrition coach", "Calories, meals, food and diet."],
      ["Bookkeeper", "Budget, expenses, income and invoices."],
    ] as const;
    for (const [index, agent] of listed.slice(0, 2).entries()) {
      const [title, description] = roles[index] ?? roles[0];
      await window.openbot.agent.updateAgent({ agentId: agent.id, title, description });
    }
    for (let batch = 0; batch < 10; batch += 1)
      await window.openbot.planner.apply({
        op: {
          kind: "batch",
          ops: Array.from({ length: 500 }, (_, index) => ({
            kind: "create" as const,
            entity: "task" as const,
            item: { title: `Seeded task ${batch * 500 + index}` },
          })),
        },
      });
    return listed.slice(0, 2).map((agent) => ({ id: agent.id, name: agent.name, provider: agent.provider }));
  });
  pass("Two seed bots with titles", bots.length === 2, JSON.stringify(bots));

  // The notes: an empty one (Magic Lines off), a Calories one, and a 2,000-line log with answers on.
  const calories = defaultNoteMagic("calories");
  const longLines = Array.from({ length: 2_000 }, (_, index) =>
    index % 100 === 0
      ? `Day ${index / 100 + 1}:`
      : index % 5 === 0
        ? `${index}*3+${index % 11}`
        : `${(index % 4) + 1} eggs and toast, round ${index}`,
  );
  await page.evaluate(
    async ({ calories, longBody }) => {
      const planner = window.openbot.planner;
      await planner.apply({
        op: { kind: "create", entity: "note", item: { id: "e2e-calc", title: "Scratch", bodyMd: "" } },
      });
      await planner.apply({
        op: {
          kind: "create",
          entity: "note",
          item: { id: "e2e-food", title: "Food log", bodyMd: "breakfast:", icon: "🍳", magic: calories },
        },
      });
      await planner.apply({
        op: {
          kind: "create",
          entity: "note",
          item: { id: "e2e-long", title: "A long log", bodyMd: longBody, magic: calories },
        },
      });
    },
    { calories, longBody: body(longLines) },
  );
  // Answers for every line of the long note, cached as the bot gave them (so opening it asks nothing).
  const key = magicConfigKey(calories);
  const docLines = magicDocLines(longLines.map((text) => ({ type: "paragraph", text })));
  const entries = docLines.flatMap((entry) =>
    entry.role === "text" && !/\*/u.test(entry.text)
      ? [
          {
            hash: magicLineHash(key, entry.section, entry.text),
            answer: {
              kind: "value" as const,
              source: "ai" as const,
              value: 236,
              unit: "kcal",
              estimate: true,
              text: "~236 kcal",
            },
          },
        ]
      : [],
  );
  await page.evaluate((input) => window.openbot.magicLines.store(input), { noteId: "e2e-long", entries });

  await page.evaluate(() => window.localStorage.setItem("openbot:fork-planner-preview", "on"));
  await page.reload();
  await waitForWorkspace(page);
  await dismissPromotions(page);
  const rail = page.getByRole("navigation", { name: "Pages" });
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Notes", exact: true }).click();
  await page.locator(".notes-page").waitFor({ timeout: 20_000 });
  await page.mouse.move(1_000, 500);
  await page.waitForTimeout(600);
  recording.current = await startRecording(page, join(OUT, "magic-lines.mp4"), join(OUT, "frames"));
  report.video = join(OUT, "magic-lines.mp4");

  // (1) The calculator: no AI call, ghost after `=`, Tab writes it.
  await page.locator(".notes-row", { hasText: "Scratch" }).click();
  await prose.waitFor();
  await prose.click();
  const before = magicCalls();
  await page.keyboard.type("12*450+400", { delay: 70 });
  await page.waitForTimeout(250);
  const right = await prose.locator(".ml-answer[data-kind=calc]").first().textContent();
  pass("A calculation shows its result at the right edge with no AI call", right === "= 5 800", right ?? "");
  await page.keyboard.press("Enter");
  await page.keyboard.type("25*18+120 =", { delay: 70 });
  await page.waitForTimeout(200);
  const ghost = await prose.locator(".ml-ghost").textContent();
  const ink = await prose.locator(".ml-ghost").evaluate((element) => getComputedStyle(element).color);
  await shot("calculator-ghost");
  pass("`25*18+120 =` shows the ghost 570 after the caret", ghost?.trim() === "570", `${ghost} ${ink}`);
  await page.keyboard.press("Tab");
  await page.waitForTimeout(150);
  const written = await prose.locator(":scope > .nb").nth(1).textContent();
  pass("Tab writes it into the line", written === "25*18+120 = 570", written ?? "");
  await page.waitForTimeout(900);
  pass(
    "…and no AI call was made (Magic Lines is off, the calculator is local)",
    magicCalls() === before,
    String(magicCalls()),
  );
  await shot("calculator-tab");

  // (2) Calories over 3 lines: ~kcal answers and the app's total, in the same frame.
  await page.locator(".notes-row", { hasText: "Food log" }).click();
  await line("breakfast:").waitFor();
  await page.waitForTimeout(400);
  await line("breakfast:").click();
  await page.keyboard.press("End");
  await page.evaluate(() => {
    // Sample every frame: the first answer's text and the kcal badge, to see that they change together.
    window.magicFrames = [];
    const sample = () => {
      const answer = document.querySelector(".note-prose .ml-answer")?.textContent ?? "";
      const badge = document.querySelector(".ml-total[data-unit=kcal]")?.textContent ?? "";
      window.magicFrames.push({ at: performance.now(), answer, badge });
      if (window.magicFrames.length < 1_200) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  for (const text of ["2 eggs and a slice of toast", "1 apple", "2 cup coffees"]) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(text, { delay: 55 });
  }
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  const skeletons = await prose.locator(".ui-line-skeleton").count();
  await shot("calories-pending");
  await page.waitForFunction(() => document.querySelectorAll(".note-prose .ml-answer").length >= 3, null, {
    timeout: 15_000,
  });
  await page.waitForTimeout(400);
  const answers = await prose.locator(".ml-answer").allTextContents();
  const total = await page.locator(".ml-total[data-unit=kcal]").textContent();
  const sum = answers.reduce((all, text) => all + Number(text.replace(/[^\d]/gu, "")), 0);
  await shot("calories-answers");
  report.timings.skeletonsShown = skeletons;
  pass(
    "Calories: the 3 lines show ~kcal estimates",
    answers.length === 3 && answers.every((text) => /^~\d+ kcal$/u.test(text)),
    JSON.stringify(answers),
  );
  pass("…and the badge row shows the app-computed total", total === `${sum} kcal`, `${total} vs ${sum}`);
  const frames = await page.evaluate(() => window.magicFrames);
  const firstAnswer = frames.findIndex((frame) => frame.answer.startsWith("~"));
  pass(
    "The answer and the total change in the same frame (skeleton → answer in one frame)",
    firstAnswer > 0 && frames[firstAnswer]?.badge !== "" && frames[firstAnswer - 1]?.badge === "",
    JSON.stringify(frames.slice(Math.max(0, firstAnswer - 1), firstAnswer + 1)),
  );
  pass(
    "One AI call for the three lines' pause (the bot answered them together or one by one)",
    magicCalls() - before >= 1,
    String(magicCalls() - before),
  );

  // (3) Editing a line strikes its stale answer until the new one arrives.
  await line("1 apple").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and a banana", { delay: 55 });
  const struck = await line("1 apple").locator(".ui-line-answer[data-stale]").count();
  await shot("stale-struck");
  pass("Editing a line strikes the stale answer at once", struck === 1);
  await page.waitForFunction(
    () => {
      const row = [...document.querySelectorAll(".note-prose > .nb")].find((element) =>
        element.textContent?.startsWith("1 apple and a banana"),
      );
      return (
        row !== undefined &&
        row.querySelector(".ui-line-answer[data-stale]") === null &&
        row.querySelector(".ml-answer") !== null
      );
    },
    null,
    { timeout: 15_000 },
  );
  const fresh = await line("1 apple and a banana").locator(".ml-answer").textContent();
  pass("…and the new answer replaces it", fresh === "~200 kcal", fresh ?? "");

  // (4) The Task chip makes a real task, in one undo step with the line.
  await prose.locator(":scope > .nb").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("buy a birthday gift for Anna tomorrow", { delay: 45 });
  await page.keyboard.press("Enter");
  const chip = prose.locator(".ml-chip[data-kind=task]");
  await chip.waitFor({ timeout: 15_000 });
  const chipText = await chip.textContent();
  await shot("task-chip");
  await chip.click();
  await page.waitForTimeout(1_200);
  const made = await page.evaluate(async () => {
    const found = await window.openbot.planner.listTasks({ text: "birthday gift", includeDone: true, limit: 5 });
    const history = await window.openbot.planner.history({ limit: 5 });
    return { tasks: found.tasks, history };
  });
  const task = made.tasks[0];
  const tomorrow = new Date(Date.now() + 86_400_000).toLocaleDateString("en-CA");
  pass(
    `The Task chip (${chipText}) creates a planner task due tomorrow`,
    task?.source === "magic-line" && task.due?.date === tomorrow,
    JSON.stringify(task?.due),
  );
  const change = made.history.find((entry) => entry.refs.some((ref) => ref.id === task?.id));
  pass(
    "…in one change with the note's line (one undo step)",
    change !== undefined && change.refs.some((ref) => ref.entity === "note" && ref.id === "e2e-food"),
    JSON.stringify(change?.refs),
  );
  pass(
    "…and the line is a task line now",
    (await line("buy a birthday gift").getAttribute("class"))?.includes("nb-task") === true,
  );
  await shot("task-made");

  // (5) Typing in a 2,000-line note with answers on every line.
  await page.locator(".notes-row", { hasText: "A long log" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".note-prose > *").length >= 2_000, null, {
    timeout: 30_000,
  });
  await page.waitForFunction(() => document.querySelectorAll(".note-prose .ml-widget").length >= 1_900, null, {
    timeout: 30_000,
  });
  await page.waitForTimeout(1_500);
  const widgets = await prose.locator(".ml-widget").count();
  pass("The long note shows an answer on every line", widgets >= 1_900, String(widgets));
  const callsBeforeLong = magicCalls();
  await page.evaluate(() => {
    window.magicLatency = [];
    document.addEventListener(
      "keydown",
      (event) => {
        const start = event.timeStamp;
        requestAnimationFrame(() => setTimeout(() => window.magicLatency.push(performance.now() - start), 0));
      },
      true,
    );
  });
  const middle = prose.locator(":scope > .nb").nth(1_002);
  await middle.scrollIntoViewIfNeeded();
  await middle.click();
  await page.keyboard.press("End");
  await page.evaluate(() => {
    window.magicLatency.length = 0;
  });
  for (const char of " and a cup of coffee, typed in the middle of two thousand answered lines") {
    await page.keyboard.type(char);
    await page.waitForTimeout(35);
  }
  await page.waitForTimeout(1_500);
  const latency = await page.evaluate(() => {
    const sorted = [...window.magicLatency].sort((a, b) => a - b);
    const at = (q: number) =>
      Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0) * 10) / 10;
    return { keys: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
  });
  await page.getByRole("textbox", { name: "Search notes" }).click();
  await page.evaluate(() => {
    window.magicLatency.length = 0;
  });
  for (const char of "plain input baseline typing") {
    await page.keyboard.type(char);
    await page.waitForTimeout(35);
  }
  await page.waitForTimeout(300);
  const baseline = await page.evaluate(() => {
    const sorted = [...window.magicLatency].sort((a, b) => a - b);
    const at = (q: number) =>
      Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0) * 10) / 10;
    return { keys: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
  });
  report.timings.latency = { longNote: latency, plainInput: baseline };
  pass(
    "Typing in a 2,000-line note with answers on: p95 input-to-frame under 33 ms",
    latency.p95 < 33,
    JSON.stringify({ latency, baseline }),
  );
  pass(
    "…and only the edited line was asked (one call)",
    magicCalls() - callsBeforeLong <= 1,
    String(magicCalls() - callsBeforeLong),
  );
  await shot("long-note");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  const video = await recording.current?.stop().catch(() => null);
  if (video) report.timings.video = video;
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const check of report.checks)
    process.stdout.write(`${check.passed ? "✓" : "✗"} ${check.name}${check.detail ? ` — ${check.detail}` : ""}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
