// Fork (docs/fork/FEATURES.md, thread-bugs): screenshots of a Storybook story in headless Chrome (no
// window on screen). Usage: bun scripts/fork/thread-bugs/shots.ts --storybook=http://localhost:6006
//   --story=conversation-agent-threads--side-thread-subagents --out=/path/shot.png [--wait=Text]
import { chromium } from "playwright-core";

const print = (line: string) => process.stdout.write(`${line}\n`);

const option = (name: string) =>
  process.argv.find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const storybook = option("storybook") ?? "http://localhost:6006";
const story = option("story") ?? "conversation-agent-threads--side-thread-subagents";
const out = option("out") ?? "/tmp/thread-bugs.png";
const waitText = option("wait");
const clickText = option("click");

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`${storybook}/iframe.html?id=${story}&viewMode=story`, { waitUntil: "commit", timeout: 600_000 });
  if (clickText) {
    const tab = page.getByText(clickText).first();
    await tab.waitFor({ timeout: 600_000 });
    await page.waitForTimeout(1_500);
    // The chat header's tab, not the sidebar's row of the same thread.
    await page.getByText(clickText).last().click({ force: true });
  }
  if (waitText)
    await page
      .getByText(waitText)
      .first()
      .waitFor({ timeout: Number(option("timeout") ?? 600_000) })
      .catch((error: unknown) => print(`not seen: ${waitText} ${String(error).slice(0, 200)}`));
  await page.waitForTimeout(4_000);
  await page.screenshot({ path: out });
  const pills = await page.locator(".live-work-pill").allInnerTexts();
  const bodies = await page.locator("body").innerText();
  if (process.env.DUMP) print(bodies.slice(0, 4000));
  print(JSON.stringify({ out, pills, hasReply: bodies.includes("Yes — all 5 subagents") }));
} finally {
  await browser.close();
}
