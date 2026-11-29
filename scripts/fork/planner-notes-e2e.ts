// Fork (docs/fork/FEATURES.md #155): the Notes page on an invisible test copy with fake data,
// driven over CDP only (real pointer and keyboard events), against the WP-NOTES acceptance checks:
// `[] Buy milk` makes a task; `/view` embeds a live list and ticking a row completes the task; the Markdown
// round trip is lossless (a 2,000-block note opens and saves back byte for byte); ⌘Z undoes typing first;
// typing in a 2,000-block note over 5,000 tasks has no lag. Records a screencast (frames → mp4).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

declare global {
  interface Window {
    notesLatency: number[];
    notesEvents: number[];
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-notes-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-notes-e2e");
const FRAMES = join(OUT, "frames");
const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  latency?: unknown;
  passed: boolean;
  error?: string;
} = { checks: [], passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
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
rmSync(OUT, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const app = await launchPerfApp({ authApiUrl: "http://127.0.0.1:9", logPath: join(OUT, "app.log") });
const { page } = app;
const shot = (name: string) => page.screenshot({ path: join(OUT, `${name}.png`) });
const cdp = await page.context().newCDPSession(page);
let frame = 0;
const frameTimes: { file: string; at: number }[] = [];
cdp.on("Page.screencastFrame", (event: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
  frame += 1;
  const file = `${String(frame).padStart(5, "0")}.jpg`;
  writeFileSync(join(FRAMES, file), Buffer.from(event.data, "base64"));
  frameTimes.push({ file, at: event.metadata.timestamp ?? Date.now() / 1000 });
  void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => undefined);
});
const prose = page.locator(".note-prose").first();
const plannerTasks = (text: string) =>
  page.evaluate((query) => window.openbot.planner.listTasks({ text: query, includeDone: true, limit: 20 }), text);

try {
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);

  // Fake data through the planner's own write path: 5,000 tasks and a 2,000-block note.
  const seeded = await page.evaluate(async () => {
    const planner = window.openbot.planner;
    for (let start = 0; start < 5_000; start += 500) {
      const ops = Array.from({ length: 500 }, (_, offset) => {
        const index = start + offset;
        return {
          kind: "create" as const,
          entity: "task" as const,
          item: {
            id: `e2e-task-${index}`,
            title: `Seeded task ${index}`,
            ...(index % 3 === 0
              ? { due: { date: new Date(Date.now() + ((index % 21) - 10) * 86_400_000).toISOString().slice(0, 10) } }
              : {}),
          },
        };
      });
      await planner.apply({ op: { kind: "batch", ops } });
    }
    const lines: string[] = [];
    for (let index = 0; index < 2_000; index++) {
      if (index % 10 === 0) lines.push(`- [ ] Seeded task ${index} @task:e2e-task-${index}`);
      else lines.push(`Paragraph ${index}: the quick brown fox jumps over the lazy dog, with **bold** and \`code\`.`);
    }
    const body = lines
      .map((line, index) =>
        index > 0 && !(line.startsWith("- [") && lines[index - 1]?.startsWith("- [")) ? `\n${line}` : line,
      )
      .join("\n");
    await planner.apply({
      op: {
        kind: "create",
        entity: "note",
        item: { id: "e2e-long-note", title: "A long note", bodyMd: body, icon: "📚" },
      },
    });
    const note = await planner.note({ id: "e2e-long-note" });
    return { body, stored: note?.bodyMd === body };
  });
  pass(
    "Fake data: 5,000 tasks and a 2,000-block note are in the planner",
    seeded.stored,
    `${seeded.body.length} bytes`,
  );

  await page.evaluate(() => window.localStorage.setItem("openbot:fork-planner-preview", "on"));
  await page.reload();
  await waitForWorkspace(page);
  await dismissPromotions(page);
  const rail = page.getByRole("navigation", { name: "Pages" });
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Notes", exact: true }).click();
  await page.locator(".notes-page").waitFor({ timeout: 20_000 });
  // Leave the rail: hovering its edge peeks the agent sidebar over the page.
  await page.mouse.move(1_000, 500);
  await page.waitForTimeout(600);
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, everyNthFrame: 1 });
  await page.waitForTimeout(800);
  await shot("01-notes-page");

  // (1) `[] Buy milk` makes a real task.
  await page.getByRole("button", { name: "New note" }).click();
  const title = page.getByRole("textbox", { name: "Title" });
  await title.waitFor();
  await page.waitForTimeout(300);
  await page.keyboard.type("Groceries", { delay: 45 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
  await page.keyboard.type("Weekly shop #home for the week", { delay: 35 });
  await page.keyboard.press("Enter");
  await page.keyboard.type("[] Buy milk", { delay: 60 });
  await page.waitForTimeout(1_600);
  const milk = (await plannerTasks("Buy milk")).tasks.find((task) => task.title === "Buy milk");
  pass(
    "`[] Buy milk` makes a real planner task (source note, linked to the note)",
    milk?.source === "note",
    JSON.stringify(milk?.links),
  );
  await shot("02-buy-milk");

  // (4) ⌘Z inside a block undoes the typing first.
  await page.keyboard.type(" and eggs", { delay: 45 });
  await page.waitForTimeout(150);
  await page.keyboard.press("Meta+z");
  await page.waitForTimeout(300);
  const line = await prose.locator(".nb-task .nb-text").first().textContent();
  pass("⌘Z in the block undoes the typing (the task line is back to “Buy milk”)", line === "Buy milk", line ?? "");
  pass(
    "…and leaves the planner task in place",
    (await plannerTasks("Buy milk")).tasks.some((task) => task.title === "Buy milk" && !task.trashedAt),
  );
  await page.keyboard.press("Meta+ArrowRight");

  // `@` link and `#` tag.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ask ", { delay: 40 });
  await page.keyboard.type("@", { delay: 40 });
  await page.waitForTimeout(250);
  await page.keyboard.type("Seeded task 4", { delay: 40 });
  await page.waitForTimeout(700);
  await shot("03-mention-menu");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  pass("`@` inserts a link to a task", (await prose.locator(".nb-mention-pill").count()) === 1);

  // (2) `/view` embeds a live list; ticking a row completes the task.
  await page.keyboard.press("Enter");
  await page.keyboard.type("/view", { delay: 70 });
  await page.waitForTimeout(400);
  await shot("04-slash-view");
  await page.keyboard.press("Enter");
  await page.locator(".nb-view-option", { hasText: "Today" }).first().click();
  const rows = prose.locator(".nb-view-block .nb-view-row");
  await rows.first().waitFor({ timeout: 10_000 });
  pass(
    "The View block shows 5 rows and “View more”",
    (await rows.count()) === 5 && (await prose.locator(".nb-view-more").count()) > 0,
  );
  const rowTitle = (await rows.first().locator(".ui-check-complete-label").textContent()) ?? "";
  await page.waitForTimeout(500);
  await rows.first().locator(".ui-check-complete-input").click();
  await page.waitForTimeout(900);
  const ticked = (await plannerTasks(rowTitle)).tasks.find((task) => task.title === rowTitle);
  pass("Ticking a row in the View block completes the planner task", ticked?.status === "done", rowTitle);
  await shot("05-view-ticked");

  // Six-dot handle: convert the first line to a heading.
  const first = prose.locator(":scope > *").first();
  const box = await first.boundingBox();
  if (box) await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.waitForTimeout(250);
  await page.locator(".nb-handle").click();
  await page.waitForTimeout(250);
  await shot("06-block-menu");
  await page.locator(".note-menu-item", { hasText: "Heading" }).click();
  await page.waitForTimeout(1_500);
  const groceries = await page.evaluate(async () => {
    const list = await window.openbot.planner.notes({ text: "Groceries" });
    const id = list.notes.find((note) => note.title === "Groceries")?.id;
    return id ? window.openbot.planner.note({ id }) : null;
  });
  pass(
    "The note's body is saved as Woday Markdown",
    groceries?.bodyMd.startsWith("# Weekly shop #home for the week") === true,
    groceries?.bodyMd,
  );
  pass(
    "…with the task line bound to its task",
    groceries?.bodyMd.includes(`- [ ] Buy milk @task:${milk?.id}`) === true,
  );
  pass("…and the view block", groceries?.bodyMd.includes("@view:builtin:today Today") === true);
  await shot("07-groceries");

  // (3) + (5): the 2,000-block note round-trips and typing in it has no lag.
  await page.locator(".notes-row", { hasText: "A long note" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".note-prose > *").length >= 2_000, null, {
    timeout: 30_000,
  });
  await page.waitForTimeout(2_500);
  const original = seeded.body;
  const unchanged = await page.evaluate(
    async () => (await window.openbot.planner.note({ id: "e2e-long-note" }))?.bodyMd,
  );
  const opened = (unchanged ?? "").split("\n");
  const differing = opened.filter((text, index) => text !== original.split("\n")[index]);
  // The only allowed difference: the line of the task ticked in the View block follows its task (live state).
  pass(
    "Opening a 2,000-block note round-trips it: the saved body equals the stored one but for the ticked task's box",
    opened.length === original.split("\n").length &&
      differing.every((text) => text === `- [x] ${rowTitle} @task:${ticked?.id}`),
    `${differing.length} line(s) differ: ${differing.slice(0, 2).join(" | ")}`,
  );
  await page.evaluate(() => {
    const scope = window;
    scope.notesLatency = [];
    scope.notesEvents = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (entry.name === "keydown") scope.notesEvents.push(entry.duration);
    }).observe({ type: "event", buffered: false, ...{ durationThreshold: 16 } });
    document.addEventListener(
      "keydown",
      (event) => {
        const start = event.timeStamp;
        requestAnimationFrame(() => setTimeout(() => scope.notesLatency.push(performance.now() - start), 0));
      },
      true,
    );
  });
  const middle = prose.locator(":scope > p").nth(900);
  await middle.scrollIntoViewIfNeeded();
  await middle.click();
  await page.keyboard.press("Meta+ArrowRight");
  await page.evaluate(() => {
    const scope = window;
    scope.notesLatency.length = 0;
    scope.notesEvents.length = 0;
  });
  const profiling = process.env.NOTES_E2E_PROFILE === "1";
  if (profiling) {
    await cdp.send("Performance.enable");
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.start");
  }
  const metricsBefore = profiling ? await cdp.send("Performance.getMetrics") : null;
  for (const char of " typing in the middle of a two thousand block note, measured per key") {
    await page.keyboard.type(char);
    await page.waitForTimeout(35);
  }
  if (profiling && metricsBefore) {
    const after = await cdp.send("Performance.getMetrics");
    const pick = (list: { name: string; value: number }[], name: string) =>
      list.find((m) => m.name === name)?.value ?? 0;
    const delta = Object.fromEntries(
      [
        "ScriptDuration",
        "RecalcStyleDuration",
        "LayoutDuration",
        "TaskDuration",
        "RecalcStyleCount",
        "LayoutCount",
      ].map((name) => [
        name,
        Math.round((pick(after.metrics, name) - pick(metricsBefore.metrics, name)) * 1000) / 1000,
      ]),
    );
    const { profile } = await cdp.send("Profiler.stop");
    const self = new Map<string, number>();
    const byId = new Map(profile.nodes.map((node) => [node.id, node]));
    profile.samples?.forEach((id, index) => {
      const node = byId.get(id);
      if (!node) return;
      const key = `${node.callFrame.functionName || "(anon)"} ${node.callFrame.url.split("/").at(-1)}:${node.callFrame.lineNumber}`;
      self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas?.[index] ?? 0));
    });
    report.checks.push({
      name: "profile",
      passed: true,
      detail: JSON.stringify({
        delta,
        top: [...self]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 18)
          .map(([key, us]) => `${(us / 1000).toFixed(1)}ms ${key}`),
      }),
    });
  }
  await page.waitForTimeout(1_500);
  for (const char of " and again after a save") {
    await page.keyboard.type(char);
    await page.waitForTimeout(35);
  }
  await page.waitForTimeout(1_500);
  const latency = await page.evaluate(() => {
    const scope = window;
    const sorted = [...scope.notesLatency].sort((left, right) => left - right);
    const at = (q: number) =>
      Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0) * 10) / 10;
    return { keys: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1), eventsOver16ms: scope.notesEvents };
  });
  // Baseline in the same window: the same keys into a plain input (the notes search field).
  await page.getByRole("textbox", { name: "Search notes" }).click();
  await page.evaluate(() => {
    const scope = window;
    scope.notesLatency.length = 0;
    scope.notesEvents.length = 0;
  });
  for (const char of "plain input baseline typing") {
    await page.keyboard.type(char);
    await page.waitForTimeout(35);
  }
  await page.waitForTimeout(300);
  const baseline = await page.evaluate(() => {
    const scope = window;
    const sorted = [...scope.notesLatency].sort((left, right) => left - right);
    const at = (q: number) =>
      Math.round((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0) * 10) / 10;
    return { keys: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1), eventsOver16ms: scope.notesEvents };
  });
  report.latency = { note: latency, plainInputBaseline: baseline };
  pass(
    "Typing in a 2,000-block note: p95 input-to-frame under 33 ms (two frames)",
    latency.p95 < 33,
    JSON.stringify(latency),
  );
  const after = await page.evaluate(
    async () => (await window.openbot.planner.note({ id: "e2e-long-note" }))?.bodyMd ?? "",
  );
  const before = (unchanged ?? "").split("\n");
  const changedLines = after.split("\n").filter((text, index) => text !== before[index]);
  pass(
    "Saving the long note changes only the typed line (lossless round trip)",
    after.split("\n").length === before.length &&
      changedLines.length === 1 &&
      changedLines[0]?.endsWith("measured per key and again after a save") === true,
    `${changedLines.length} line(s) changed: ${changedLines.join(" | ").slice(0, 300)}`,
  );
  await shot("08-long-note");
  await cdp.send("Page.stopScreencast");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  await cdp.send("Page.stopScreencast").catch(() => undefined);
  process.exitCode = 1;
} finally {
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(FRAMES, "times.json"), JSON.stringify(frameTimes));
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")} (${frame} frames)\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
