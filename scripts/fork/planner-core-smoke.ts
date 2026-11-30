// Fork (docs/fork/FEATURES.md #146): the planner stub pages on an invisible test copy with fake data.
// Copies the perf harness's smoke seed into its own cache folder (never the shared active profile),
// starts the built app (out/) with OPENBOT_TEST_INVISIBLE=1, and drives it over CDP only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-core-smoke");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-core-smoke");
const PAGES = ["Today", "Tasks", "Calendar", "Habits", "Analytics", "Notes", "Collections", "Views"];
const report: { checks: { name: string; passed: boolean }[]; screenshots: string[]; passed: boolean; error?: string } =
  { checks: [], screenshots: [], passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition });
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

const app = await launchPerfApp({ authApiUrl: "http://127.0.0.1:9", logPath: join(OUT, "app.log") });
const { page } = app;
const shot = async (name: string) => {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};
const rail = page.getByRole("navigation", { name: "Pages" });
const openMore = async () => {
  await rail.getByRole("button", { name: "More", exact: true }).click();
  return page.getByRole("menu", { name: "More" });
};

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: "What’s new in OpenBot" })
    .or(page.getByRole("dialog", { name: "What's new in OpenBot" }))
    .waitFor({ timeout: 20_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const visible = await app.inspector?.evaluate(
    `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focusable: w.isFocusable(), focused: w.isFocused() })) }); })()`,
  );
  report.checks.push({ name: `invisible: ${String(visible)}`, passed: true });

  let menu = await openMore();
  await menu.waitFor();
  pass(
    "With the setting off, the More menu has no planner pages",
    (await menu.getByRole("menuitem", { name: "Today" }).count()) === 0,
  );
  await shot("01-more-menu-off");
  await page.keyboard.press("Escape");

  await rail.getByRole("button", { name: "Settings", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Planner (preview)" });
  await toggle.scrollIntoViewIfNeeded();
  pass("The setting is off by default", (await toggle.getAttribute("aria-checked")) !== "true");
  await page.locator("label.ui-switch-label", { hasText: "Planner (preview)" }).click();
  await page.waitForFunction(() => window.localStorage.getItem("openbot:fork-planner-preview") === "on");
  pass("The setting turns on", (await toggle.getAttribute("aria-checked")) === "true");
  await shot("02-setting-on");
  await rail.getByRole("button", { name: "Agents", exact: true }).click();

  for (const [index, name] of PAGES.entries()) {
    menu = await openMore();
    const item = menu.getByRole("menuitem", { name, exact: true });
    await item.waitFor({ timeout: 10_000 });
    await item.click();
    const heading = page.getByRole("heading", { name, exact: true }).first();
    await heading.waitFor({ timeout: 10_000 });
    // Fork: Tasks (#149), Today (#151), Calendar (#153), Collections (#154) and Notes (#155) are built; the
    // others are still placeholders. A built page shows its heading (checked above) and no placeholder.
    const built = name === "Collections" || name === "Notes";
    if (built) await page.waitForTimeout(300);
    if (built) assert.equal(await page.getByRole("status").filter({ hasText: "Coming soon" }).count(), 0);
    else if (name === "Today") await page.locator(".today-page").waitFor({ timeout: 10_000 });
    else if (name === "Tasks") await page.getByRole("textbox", { name: "New task" }).waitFor({ timeout: 10_000 });
    else if (name === "Calendar") await page.locator(".cal").waitFor({ timeout: 10_000 });
    // Fork (WP-HABITS): Habits and Analytics are built.
    else if (name === "Habits") await page.locator(".habits-page").waitFor({ timeout: 10_000 });
    else if (name === "Analytics") await page.locator(".analytics-page").waitFor({ timeout: 10_000 });
    else await page.getByRole("status").filter({ hasText: "Coming soon" }).waitFor({ timeout: 10_000 });
    pass(`${name} opens from the rail and shows its page`, true);
    await shot(`${String(index + 3).padStart(2, "0")}-${name.toLowerCase()}`);
  }

  menu = await openMore();
  await menu.getByRole("menuitemcheckbox", { name: "Pin Today to the rail" }).click();
  await page.keyboard.press("Escape");
  const pinned = rail.getByRole("button", { name: "Today", exact: true });
  await pinned.waitFor({ timeout: 10_000 });
  await rail.getByRole("button", { name: "Agents", exact: true }).click();
  await pinned.click();
  await page.getByRole("heading", { name: "Today", exact: true }).first().waitFor();
  pass("A pinned planner page opens from its own rail button", true);
  await shot("11-today-pinned");

  await rail.getByRole("button", { name: "Settings", exact: true }).click();
  await page.locator("label.ui-switch-label", { hasText: "Planner (preview)" }).click();
  await page.waitForFunction(() => window.localStorage.getItem("openbot:fork-planner-preview") === null);
  await rail.getByRole("button", { name: "Agents", exact: true }).click();
  pass(
    "With the setting off again, the pinned page leaves the rail",
    (await rail.getByRole("button", { name: "Today", exact: true }).count()) === 0,
  );
  menu = await openMore();
  pass("…and the More menu", (await menu.getByRole("menuitem", { name: "Calendar" }).count()) === 0);
  await page.keyboard.press("Escape");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
