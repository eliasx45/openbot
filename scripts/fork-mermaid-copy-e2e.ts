// Fork #145: Copy on a drawn Mermaid block writes the source as plain text and the drawing in the
// HTML (`data-svg`), in the color scheme the chat shows; a block that doesn't draw copies its
// source only. Drives the `Conversation/MessageBody` MermaidCopy story in headless Chrome, clicks
// every Copy, reads the clipboard back, switches to the light scheme and copies again.
//
// Usage: bun scripts/fork-mermaid-copy-e2e.ts --storybook=<url>
// Writes .openbot-build/fork-mermaid-copy-e2e/report.json, each copy's text and HTML (as
// .clipboard-html.txt: Vite reloads the story when an .html file in the worktree changes), and a
// screenshot of each drawn preview.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright-core";

const OUT = resolve(import.meta.dirname, "../.openbot-build/fork-mermaid-copy-e2e");
const STORY = "conversation-messagebody--mermaid-copy";
const BLOCKS = 9;
const DRAWN = 8;
const storybook = process.argv.find((arg) => arg.startsWith("--storybook="))?.slice("--storybook=".length);
assert.ok(storybook, "Pass --storybook=<url> with the URL that `bun run storybook` reports.");

interface Copied {
  scheme: string;
  index: number;
  types: string[];
  text: string;
  html: string;
  svgBytes: number;
  background: string | null;
  styleSheets: number;
  // The block showed why it has no drawing (a timeout on a busy machine, an invalid source).
  failureShown: boolean;
  svg: string;
}

const report: { story: string; copies: Copied[]; passed: boolean; error?: string } = {
  story: STORY,
  copies: [],
  passed: false,
};

// Diagrams draw when they come near the view (perf F1): bring block `index` into view and wait
// until it shows its drawing or the reason it has none.
async function waitForBlock(page: Page, scheme: string, index: number): Promise<void> {
  const block = page.locator(".message-code-block").nth(index);
  await block.scrollIntoViewIfNeeded();
  // A source that looks like it could load remote content waits for "Load diagram" (remote
  // content is off in Storybook); `\n` in labels is enough. Until then Copy gives the source only.
  const load = block.locator(".message-preview-remote button");
  if ((await load.count()) > 0) {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await block.locator(".message-code-copy").first().click({ timeout: 60_000 });
    await page.waitForFunction(async () => (await navigator.clipboard.readText()) !== "", null, { timeout: 60_000 });
    const [item] = await page.evaluate(async () => (await navigator.clipboard.read()).map((entry) => [...entry.types]));
    assert.deepEqual(item, ["text/plain"], "a diagram not drawn for remote content copies its source only");
    await load.click();
  }
  await page.waitForFunction(
    ([at, want]) => {
      const shown = document.querySelectorAll(".message-code-block")[at];
      const image = shown?.querySelector<HTMLImageElement>(".message-preview-diagram");
      return (
        document.documentElement.dataset.openbotColorScheme === want &&
        ((image?.complete ?? false) || shown?.querySelector(".message-preview-failure") !== null)
      );
    },
    [index, scheme] as const,
    { timeout: 600_000 },
  );
}

async function copyAll(page: Page, scheme: string): Promise<void> {
  await page
    .locator(".message-code-block")
    .nth(BLOCKS - 1)
    .waitFor();
  assert.equal(await page.locator(".message-code-block").count(), BLOCKS, "every diagram is a block");
  for (let index = 0; index < BLOCKS; index += 1) {
    // Storybook can reload the story while it settles (Vite's dependency optimiser): copy again.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await copyOne(page, scheme, index);
        break;
      } catch (error) {
        if (attempt >= 3) throw error;
      }
    }
  }
}

async function copyOne(page: Page, scheme: string, index: number): Promise<void> {
  const blocks = page.locator(".message-code-block");
  const block = blocks.nth(index);
  await waitForBlock(page, scheme, index);
  const failureShown = (await block.locator(".message-preview-failure").count()) > 0;
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await block.locator(".message-code-copy").first().click({ timeout: 60_000 });
  await page.waitForFunction(async () => (await navigator.clipboard.readText()) !== "", null, { timeout: 60_000 });
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    if (!item) return { types: [], text: "", html: "" };
    const read = async (type: string) => (item.types.includes(type) ? await (await item.getType(type)).text() : "");
    return { types: [...item.types], text: await read("text/plain"), html: await read("text/html") };
  });
  const url = /data-svg="data:image\/svg\+xml;base64,([^"]+)"/u.exec(copied.html)?.[1];
  const svg = url ? Buffer.from(url, "base64").toString("utf8") : "";
  const background = /<rect id="Background"[^>]*style="fill:\s*([^;"]+)/u.exec(svg)?.[1] ?? null;
  report.copies.push({
    failureShown,
    scheme,
    index,
    types: copied.types,
    text: copied.text,
    html: copied.html,
    svgBytes: svg.length,
    background,
    styleSheets: (svg.match(/<style/gu) ?? []).length,
    svg: svg.slice(0, 2000),
  });
  writeFileSync(resolve(OUT, `${scheme}-${index}.txt`), copied.text);
  writeFileSync(resolve(OUT, `${scheme}-${index}.clipboard-html.txt`), copied.html);
  if (svg) {
    writeFileSync(resolve(OUT, `${scheme}-${index}.svg`), svg);
    // The diagram as the chat shows it (best effort: a tall preview scrolls inside its card).
    await block
      .locator(".message-preview-diagram")
      .screenshot({ path: resolve(OUT, `${scheme}-${index}.png`), timeout: 60_000 })
      .catch(() => undefined);
  }
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 900 }, deviceScaleFactor: 2 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(storybook).origin });
  const page = await context.newPage();
  // Generous: Mermaid draws each diagram in turn, and a busy machine slows that a lot.
  page.setDefaultTimeout(300_000);
  await page.goto(`${storybook}/iframe.html?id=${STORY}&viewMode=story`, { timeout: 600_000 });
  await copyAll(page, "dark");
  // The scheme changes while the story is open, as the app's theme does (the same attribute):
  // the next Copy follows it.
  await page.evaluate(() => document.documentElement.setAttribute("data-openbot-color-scheme", "light"));
  await copyOne(page, "light", 0);

  const failures: string[] = [];
  for (const copy of report.copies) {
    // A diagram the chat couldn't draw copies its source only, like the invalid one.
    const drawn = copy.index < DRAWN && !copy.failureShown;
    if (!copy.text.trim()) failures.push(`${copy.scheme} ${copy.index}: no plain text`);
    if (drawn && copy.svgBytes === 0) failures.push(`${copy.scheme} ${copy.index}: no drawing in the HTML`);
    if (drawn && copy.styleSheets > 0) failures.push(`${copy.scheme} ${copy.index}: the drawing keeps a style sheet`);
    if (drawn && !/^rgb\(/u.test(copy.background ?? ""))
      failures.push(`${copy.scheme} ${copy.index}: background ${copy.background}`);
    if (
      drawn &&
      /color\(|oklch|color-mix/u.test(
        copy.html.length ? Buffer.from(/base64,([^"]+)/u.exec(copy.html)?.[1] ?? "", "base64").toString("utf8") : "",
      )
    ) {
      failures.push(`${copy.scheme} ${copy.index}: a colour SVG readers don't take`);
    }
    // The page's own style sheets stay out (an app rule for `svg` once gave every label a black outline).
    if (drawn && /<svg[^>]*style="[^"]*stroke:\s*rgb\(0, 0, 0\)/u.test(copy.svg)) {
      failures.push(`${copy.scheme} ${copy.index}: the drawing took a stroke from the page`);
    }
    if (!drawn && copy.html.includes("data-svg"))
      failures.push(`${copy.scheme} ${copy.index}: an invalid diagram carries a drawing`);
  }
  const dark = report.copies.find((copy) => copy.scheme === "dark" && copy.index === 0)?.background;
  const light = report.copies.find((copy) => copy.scheme === "light" && copy.index === 0)?.background;
  if (!dark || dark === light) failures.push(`the background did not follow the scheme: ${dark} / ${light}`);
  report.passed = failures.length === 0;
  if (!report.passed) report.error = failures.join("\n");
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await browser.close();
  writeFileSync(resolve(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
assert.ok(report.passed, report.error);
