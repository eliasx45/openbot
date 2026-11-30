// Fork (docs/fork/FEATURES.md #150): `/task`, drafts, the team board and the approval card on an invisible test
// copy (built app in out/, OPENBOT_TEST_INVISIBLE=1, own copy of the perf smoke seed, a fake Codex), with 5,000
// planner tasks, driven over CDP with real keys and clicks, and recorded with the CDP screencast.
// Run: `bun run build && bunx tsx scripts/fork/planner-slash-smoke.ts [outDir]`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-slash-smoke");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");
const { startRecording } = await import("./perf/recording");

const OUT = resolve(process.argv[2] ?? resolve(import.meta.dirname, "../../.openbot-build/planner-slash-smoke"));
const COMPOSER = '.composer-input-label [contenteditable="true"]';
const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  timings: Record<string, number | null>;
  screenshots: string[];
  video?: string;
  passed: boolean;
  error?: string;
} = { checks: [], timings: {}, screenshots: [], passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail && !condition ? { detail } : {}) });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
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
const fakeCodex = join(OWN_ROOT, "codex");
writeFileSync(
  fakeCodex,
  `#!/bin/sh\nexec node ${JSON.stringify(resolve(import.meta.dirname, "planner-slash-fake-codex.cjs"))} "$@"\n`,
  { mode: 0o755 },
);

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: {
    OPENBOT_CODEX_PATH: fakeCodex,
    PLANNER_FAKE_LOG: join(OWN_ROOT, "codex.jsonl"),
    PLANNER_FAKE_DELAY_MS: "4000",
  },
});
const { page } = app;
let step = 0;
const shot = async (name: string) => {
  step += 1;
  const path = join(OUT, `${String(step).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};
const card = () => page.locator("[data-planner-task]").last();

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: /What.s new in OpenBot/u })
    .waitFor({ timeout: 15_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const visible = await app.inspector?.evaluate(
    `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focusable: w.isFocusable(), focused: w.isFocused() })) }); })()`,
  );
  report.checks.push({ name: `invisible: ${String(visible)}`, passed: true });

  // Three bots with titles to match against, and 5,000 tasks already in the planner.
  const agents = await page.evaluate(async () => {
    const listed = await window.openbot.agent.listAgents();
    const roles = [
      ["Team lead", "Plans the week and answers questions."],
      ["Video editor", "Cuts film, exports video and fixes export presets."],
      ["Software engineer", "Writes TypeScript and fixes bugs."],
    ] as const;
    const picked = listed.slice(0, 3);
    for (const [index, agent] of picked.entries()) {
      const [title, description] = roles[index] ?? roles[0];
      await window.openbot.agent.updateAgent({ agentId: agent.id, title, description });
    }
    return picked.map((agent, index) => ({ id: agent.id, name: agent.name, title: roles[index]?.[0] ?? "" }));
  });
  pass("Three seed bots", agents.length === 3, JSON.stringify(agents));
  const seeded = await page.evaluate(async () => {
    const started = performance.now();
    for (let batch = 0; batch < 10; batch += 1) {
      const ops = Array.from({ length: 500 }, (_, index) => ({
        kind: "create" as const,
        entity: "task" as const,
        item: { title: `Seeded task ${batch * 500 + index}`, tags: [`seed${index % 12}`] },
      }));
      await window.openbot.planner.apply({ op: { kind: "batch", ops } });
    }
    const page = await window.openbot.planner.listTasks({ limit: 200 });
    return { ms: Math.round(performance.now() - started), listed: page.tasks.length };
  });
  report.timings.seed5000Ms = seeded.ms;
  pass("5,000 planner tasks seeded", seeded.listed === 200, JSON.stringify(seeded));

  const lead = agents[0];
  const editor = agents[1];
  assert.ok(lead && editor);
  await page.locator(`[data-chat-id="${lead.id}"] button`).first().click();
  const composer = page.locator(COMPOSER).first();
  await composer.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(800);

  const recording = await startRecording(page, join(OUT, "slash-task.mp4"), join(OWN_ROOT, "frames"));
  // 1. `/` lists the commands.
  await composer.click();
  await page.keyboard.type("/", { delay: 60 });
  const picker = page.getByRole("option", { name: /task/u }).first();
  await picker.waitFor({ timeout: 5_000 });
  pass("/ opens the command list with /task", true);
  await page.waitForTimeout(500);
  await shot("slash-commands");
  await page.keyboard.press("Enter");
  pass("Picking /task fills the line", ((await composer.textContent()) ?? "").startsWith("/task"));
  await page.keyboard.type("Ship export fix @friday #filmcraft !high", { delay: 45 });
  const badge = page.locator("[data-planner-composer-task]");
  await badge.waitFor({ timeout: 3_000 });
  const badgeText = (await badge.textContent()) ?? "";
  pass(
    "The composer shows the task badge and its tokens",
    badgeText.includes("Task") && badgeText.includes("filmcraft"),
    badgeText,
  );
  await page.waitForTimeout(600);
  await shot("composer-badge");

  // 2. Enter: the card in under 150 ms, no model turn.
  await page.evaluate(() => {
    const state = { pressed: 0, shown: 0 };
    const marks = document.documentElement.dataset;
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" || state.pressed) return;
        state.pressed = performance.now();
        marks.slashPressed = String(state.pressed);
      },
      { capture: true },
    );
    const known = new Set(
      [...document.querySelectorAll("[data-planner-task]")].map((node) => node.getAttribute("data-planner-task")),
    );
    const observer = new MutationObserver(() => {
      const fresh = [...document.querySelectorAll("[data-planner-task]")].some(
        (node) => !known.has(node.getAttribute("data-planner-task")),
      );
      if (fresh && !state.shown) {
        state.shown = performance.now();
        marks.slashShown = String(state.shown);
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press("Enter");
  await card().waitFor({ timeout: 5_000 });
  const timing = await page.evaluate(() => ({
    pressed: Number(document.documentElement.dataset.slashPressed ?? 0),
    shown: Number(document.documentElement.dataset.slashShown ?? 0),
  }));
  report.timings.cardMs = timing.shown && timing.pressed ? Math.round(timing.shown - timing.pressed) : null;
  pass(
    "The card shows in under 150 ms",
    report.timings.cardMs !== null && report.timings.cardMs < 150,
    String(report.timings.cardMs),
  );
  const cardText = (await card().textContent()) ?? "";
  pass(
    "The card has the title, date, tag and priority",
    /Ship export fix/u.test(cardText) && /filmcraft/u.test(cardText) && /High/u.test(cardText),
    cardText,
  );
  pass("The card names the picked bot", cardText.includes(editor.name), cardText);
  pass("The composer is empty again", ((await composer.textContent()) ?? "").trim() === "");
  await shot("task-card");

  // 3. The analysis runs on its own, then shows its plan.
  await card()
    .getByRole("status")
    .filter({ hasText: /looking into it|will look into it/u })
    .or(card().getByText(/Plan: fix the preset/u))
    .first()
    .waitFor({ timeout: 8_000 });
  pass("The assigned bot analyzes on its own", true);
  await shot("analyzing");
  await card()
    .getByText(/Plan: fix the preset/u)
    .waitFor({ timeout: 15_000 });
  pass("The analysis shows its plan and estimate", ((await card().textContent()) ?? "").includes("About 45 min"));
  await card().getByRole("button", { name: "Show plan" }).click();
  await page.waitForTimeout(400);
  await shot("plan-ready");

  // 4. Draft with ▾: two bots side by side.
  await card().getByRole("button", { name: "Draft with" }).click();
  const menu = page.getByRole("menu", { name: "Draft with" });
  await menu.waitFor();
  await menu.getByRole("menuitemcheckbox", { name: new RegExp(editor.name, "u") }).click();
  const third = agents[2];
  assert.ok(third);
  await menu.getByRole("menuitemcheckbox", { name: new RegExp(third.name, "u") }).click();
  await page.waitForTimeout(300);
  await shot("draft-with-menu");
  await menu.getByRole("menuitem", { name: "Start 2 drafts" }).click();
  await card().locator(".planner-draft").nth(1).waitFor({ timeout: 5_000 });
  pass("Two draft columns side by side", (await card().locator(".planner-draft").count()) === 2);

  // The team board shows both drafts.
  const teamButton = page.getByRole("button", { name: /Team board/u }).first();
  await teamButton.waitFor({ timeout: 10_000 });
  await teamButton.click();
  const boardDrafts = page.locator(".team-board-drafts .team-board-draft");
  await boardDrafts.nth(1).waitFor({ timeout: 10_000 });
  pass(
    "Both drafts are on the team board",
    (await page.locator('.team-board-drafts .team-board-draft:has-text("Draft for")').count()) >= 2,
  );
  await page.waitForTimeout(500);
  await shot("team-board");

  // 5. Accept one: the other is discarded and the task is done; ⌘Z brings it back.
  await card().getByRole("button", { name: "Accept" }).first().waitFor({ timeout: 20_000 });
  await card().locator('.planner-draft[data-state="ready"]').nth(1).waitFor({ timeout: 20_000 });
  await page.waitForTimeout(400);
  await shot("drafts-ready");
  await card().getByRole("button", { name: "Accept" }).first().click();
  await card().locator('.planner-draft[data-state="discarded"]').waitFor({ timeout: 5_000 });
  pass(
    "Accept discards the other draft",
    (await card().locator('.planner-draft[data-state="accepted"]').count()) === 1,
  );
  pass("Accept marks the task done", await card().getByRole("checkbox").isChecked());
  await page.waitForTimeout(500);
  await shot("accepted");
  await page.keyboard.press("Meta+z");
  await card().locator('.planner-draft[data-state="accepted"]').waitFor({ state: "detached", timeout: 5_000 });
  pass("⌘Z after Accept restores the task", !(await card().getByRole("checkbox").isChecked()));
  pass("…and both drafts are ready again", (await card().locator('.planner-draft[data-state="ready"]').count()) === 2);
  await page.waitForTimeout(500);
  await shot("undone");

  // 6. Make task from the message menu.
  const userRow = page
    .locator(".virtual-chat-row")
    .filter({ hasNot: page.locator("[data-planner-task]") })
    .last();
  await userRow.click({ button: "right" });
  const make = page.getByRole("menuitem", { name: "Make task" });
  await make.waitFor({ timeout: 5_000 });
  await shot("message-menu");
  const cardsBefore = await page.locator("[data-planner-task]").count();
  // Sample the menu's opacity every frame from the click on: it must fade out once and not come back (89564cebb0).
  await page.evaluate(`(() => {
    const samples = [];
    const started = performance.now();
    function sample() {
      const menu = document.querySelector('[role="menu"]');
      samples.push(menu ? Number(getComputedStyle(menu).opacity) : 0);
      if (performance.now() - started < 900) requestAnimationFrame(sample);
      else document.documentElement.dataset.menuSamples = samples.join(",");
    }
    requestAnimationFrame(sample);
  })()`);
  await make.click();
  await page.waitForFunction((count) => document.querySelectorAll("[data-planner-task]").length > count, cardsBefore, {
    timeout: 5_000,
  });
  pass("Make task posts a new card", true);
  await page.waitForFunction(() => document.documentElement.dataset.menuSamples !== undefined, undefined, {
    timeout: 3_000,
  });
  const samples = (await page.evaluate(() => document.documentElement.dataset.menuSamples ?? ""))
    .split(",")
    .map(Number);
  const rises = samples.filter((value, index) => index > 0 && value > (samples[index - 1] ?? 0) + 0.05).length;
  pass("The menu closed once (its opacity never rose again)", rises === 0 && samples.at(-1) === 0, samples.join(","));

  // 7. An agent's change to the user's task waits: the approval card in its chat.
  const taskId = (await card().getAttribute("data-planner-task")) ?? "";
  await composer.click();
  await page.keyboard.type(`PLANNER-CALL <<ARGS{"__tool":"plan_complete_task","id":"${taskId}"}ARGS>>`, { delay: 2 });
  await page.keyboard.press("Enter");
  const approval = page.locator(".planner-approval-card").first();
  await approval.waitFor({ timeout: 15_000 });
  pass(
    "The agent's change shows an approval card in its chat",
    ((await approval.textContent()) ?? "").includes("wants to change your planner"),
  );
  await page.waitForTimeout(500);
  await shot("approval-card");
  await approval.getByRole("button", { name: "More ways to apply" }).click();
  const always = page.getByRole("menuitem", { name: /Always allow/u });
  await always.waitFor({ timeout: 5_000 });
  await shot("approval-always-allow");
  await always.click();
  await approval.waitFor({ state: "detached", timeout: 5_000 });
  const decided = await page.evaluate(async (id) => {
    const [task] = await window.openbot.plannerSlash.tasks({ ids: [id] });
    const settings = await window.openbot.planner.settings();
    return { status: task?.status, allowed: Object.values(settings.approvals.alwaysAllow).flat() };
  }, taskId);
  pass("Apply ▾ Always allow applies it", decided.status === "done", JSON.stringify(decided));
  pass("…and remembers the choice for that bot", decided.allowed.includes("complete"), JSON.stringify(decided));
  await page.waitForTimeout(800);
  await shot("approved");

  const video = await recording.stop();
  report.video = join(OUT, "slash-task.mp4");
  report.timings.videoSeconds = video.seconds;
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  rmSync(join(OWN_ROOT, "frames"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const check of report.checks) process.stdout.write(`${check.passed ? "ok  " : "FAIL"} ${check.name}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
