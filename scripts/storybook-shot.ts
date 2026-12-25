import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, redactText, toLogValue } from "@openbot/logging";
import { type Browser, chromium, type Page } from "playwright-core";
import { devStackPort } from "./dev-automation/dev-ready";
import { isDevStackLive, isSameWorktree, readDevStackRecords } from "./dev-automation/stack-registry";
import { readScriptArguments } from "./script-arguments";

const logger = createOpenBotLogger("storybook-shot", (line) => process.stderr.write(`${line}\n`));

const THEMES = ["light", "dark"] as const;
const DEFAULT_OUT = ".openbot-build/story-shots";
const STORY_LIMIT_MS = 30_000;
const STILL_LIMIT_MS = 6_000;
const STILL_POLL_MS = 500;
const MAX_STORIES = 100;
const SHOWN_STORY = "body.sb-show-main:not(.sb-show-preparing-story) #storybook-root > *";
const SHOWN_ERROR = "body.sb-show-errordisplay #error-message, body.sb-show-nopreview .sb-nopreview_main";

const USAGE = [
  "Usage: bun scripts/storybook-shot.ts <story-id>... [--theme=light,dark] [--size=1440x900] [--out=<folder>]",
  "",
  "Saves <story-id>-<theme>.png of each story from the running Storybook of this worktree.",
  "It waits until the story does not move. The picture is as tall as the story when the story is taller than --size.",
  `The default folder is ${DEFAULT_OUT}. Exit code 1 means that a story did not show.`,
].join("\n");

type Theme = (typeof THEMES)[number];

interface Size {
  width: number;
  height: number;
}

function readThemes(value: string): Theme[] {
  return value.split(",").map((theme) => {
    if (!isOneOf(THEMES, theme)) throw new Error(`Unknown theme: ${theme}. Use ${THEMES.join(" or ")}.`);
    return theme;
  });
}

function readSize(value: string): Size {
  const [, width, height] = /^(\d{2,4})x(\d{2,4})$/u.exec(value) ?? [];
  if (!width || !height) throw new Error("--size must be <width>x<height>, for example 1440x900.");
  return { width: Number(width), height: Number(height) };
}

function readStoryIds(ids: string[]): string[] {
  if (ids.length === 0) throw new Error(`Name at least one story ID.\n\n${USAGE}`);
  const invalid = ids.find((id) => !/^[\p{L}\p{N}-]+$/u.test(id));
  if (invalid !== undefined) throw new Error(`Not a story ID: ${invalid}. Example: app--expanded-sidebar.`);
  return ids;
}

function ownStorybookPort(): number {
  const projectRoot = resolve(process.cwd());
  const port = readDevStackRecords(undefined, (record) => isSameWorktree(record, projectRoot) && isDevStackLive(record))
    .map((record) => devStackPort(record, "storybook"))
    .find((entry) => entry !== null);
  if (port) return port;
  throw new Error(
    "No Storybook runs in this worktree. Start `bun run storybook --no-open` in the background, " +
      "then run `bun run dev:wait storybook`.",
  );
}

async function showStory(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  const story = page.locator(SHOWN_STORY).first();
  const failure = page.locator(SHOWN_ERROR).first();
  const shown = await Promise.race([
    story.waitFor({ state: "attached" }).then(() => true),
    failure.waitFor({ state: "attached" }).then(() => false),
  ]);
  if (!shown) throw new Error(await failure.innerText());
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function fitStoryHeight(page: Page, size: Size): Promise<boolean> {
  const height = await page.locator("#storybook-root").evaluate((root) => root.scrollHeight);
  if (height <= size.height) return false;
  await page.setViewportSize({ width: size.width, height });
  return true;
}

interface StoryPicture {
  picture: Buffer;
  still: boolean;
}

async function stillPicture(page: Page): Promise<StoryPicture> {
  const deadline = Date.now() + STILL_LIMIT_MS;
  let previous: Buffer | null = null;
  for (;;) {
    const picture = await page.screenshot({ animations: "disabled" });
    const still = previous?.equals(picture) ?? false;
    if (still || Date.now() >= deadline) return { picture, still };
    previous = picture;
    await delay(STILL_POLL_MS);
  }
}

async function wholeStoryPicture(page: Page, size: Size): Promise<StoryPicture> {
  const first = await stillPicture(page);
  if (!(await fitStoryHeight(page, size))) return first;
  return first.still
    ? stillPicture(page)
    : { picture: await page.screenshot({ animations: "disabled" }), still: false };
}

async function shootTheme(browser: Browser, port: number, theme: Theme, ids: string[], size: Size, out: string) {
  const page = await browser.newPage({ viewport: size, colorScheme: theme });
  page.setDefaultTimeout(STORY_LIMIT_MS);
  let story = "";
  page.on("pageerror", (error) => logger.warn(`${story} ${theme}: ${redactText(firstLine(error.message))}`));
  let failures = 0;
  for (const id of ids) {
    story = id;
    try {
      await page.setViewportSize(size);
      await showStory(
        page,
        `http://localhost:${port}/iframe.html?id=${id}&viewMode=story&globals=colorScheme:${theme}`,
      );
      const { picture, still } = await wholeStoryPicture(page, size);
      if (!still) logger.warn(`${id} ${theme}: the story still moves after ${STILL_LIMIT_MS / 1_000} s.`);
      const path = join(out, `${id}-${theme}.png`);
      writeFileSync(path, picture);
      process.stdout.write(`${path}\n`);
    } catch (error) {
      failures += 1;
      logger.error(`${id} ${theme}: ${redactText(firstLine(error instanceof Error ? error.message : String(error)))}`);
    }
  }
  await page.close();
  return failures;
}

function firstLine(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

async function main(): Promise<void> {
  const parsed = readScriptArguments({
    usage: USAGE,
    options: {
      theme: { type: "string", default: THEMES.join(",") },
      size: { type: "string", default: "1440x900" },
      out: { type: "string", default: DEFAULT_OUT },
    },
    maxPositionals: MAX_STORIES,
  });
  if (parsed === null) return;
  const ids = readStoryIds(parsed.positionals);
  const themes = readThemes(parsed.values.theme);
  const size = readSize(parsed.values.size);
  const port = ownStorybookPort();
  const out = resolve(parsed.values.out);
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const theme of themes) {
      if ((await shootTheme(browser, port, theme, ids, size, out)) > 0) process.exitCode = 1;
    }
  } finally {
    await browser.close();
  }
}

void main()
  .catch((error: unknown) => {
    logger.error(error instanceof Error ? error.message : toLogValue(error));
    process.exitCode = 1;
  })
  .finally(() => process.exit());
