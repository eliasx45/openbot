import { existsSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { redactText } from "@openbot/logging";
import type { Browser, Page } from "playwright-core";

export interface PageScriptContext {
  page: Page;
  browser: Browser;
}

function describeScriptError(error: unknown, file: string): string {
  if (!(error instanceof Error)) return `The script failed: ${String(error)}`;
  const [message = "The script failed.", ...details] = error.message.split("\n");
  const waitedFor = details.find((line) => line.trim().startsWith("- waiting for"))?.trim();
  const position = error.stack
    ?.split("\n")
    .find((line) => line.includes(file))
    ?.match(/:(\d+):\d+\)?$/u)?.[1];
  return [message, waitedFor, `at ${file}${position ? `:${position}` : ""}`].filter(Boolean).join("\n");
}

function defaultFunction(module: unknown) {
  if (!isDynamicRecord(module) || typeof module.default !== "function") {
    throw new Error("The file must export a default function: export default async ({ page, browser }) => { … }");
  }
  return module.default;
}

export async function runPageScript(context: PageScriptContext, file: string, timeoutMs: number): Promise<void> {
  if (!existsSync(file)) throw new Error(`No script at ${file}.`);
  context.page.setDefaultTimeout(timeoutMs);
  let result: unknown;
  try {
    const script = defaultFunction(await import(pathToFileURL(file).href));
    result = await script({ page: context.page, browser: context.browser });
  } catch (error) {
    throw new Error(redactText(describeScriptError(error, file)));
  }
  if (result !== undefined) process.stdout.write(`${redactText(JSON.stringify(result, null, 2))}\n`);
}
