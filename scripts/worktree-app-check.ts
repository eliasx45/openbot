import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import type { Page } from "playwright-core";
import { developmentUserDataName, readDevelopmentInstanceId } from "../src/main/development-profile";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";

export function checkArgument(key: string) {
  const marker = `--${key}=`;
  return process.argv.find((arg) => arg.startsWith(marker))?.slice(marker.length);
}

function appForCheck(command: string) {
  const requested = checkArgument("instance");
  const target = readDevelopmentInstanceId(requested);
  assertMutationAllowed({
    command,
    instanceNamed: Boolean(target && target === requested),
    allowMutations: process.argv.includes("--allow-mutations"),
  });
  assert(target && target === requested);
  const apps = readDevInstanceRecords().filter(({ service, instanceId }) => service === "app" && target === instanceId);
  assert.equal(apps.length, 1, "Specify one running development app.");
  const match = apps[0];
  assert(match);
  const root = resolve(import.meta.dirname, "..");
  assert.equal(resolve(match.projectRoot), root);
  assert.equal(realpathSync(root), realpathSync(match.projectRoot));
  assert.equal(match.profile, developmentUserDataName("app", target));
  const { instanceId, remoteDebuggingPort, rendererPort, pid, profile } = match;
  return { instanceId, remoteDebuggingPort, rendererPort, pid, profile };
}

export async function checkWorktreeApp<T extends object>(
  command: string,
  report: T,
  run: (page: Page, directory: string) => Promise<void>,
  phase?: "before" | "after",
) {
  const directory = join(import.meta.dirname, "..", ".openbot-build", command, phase ?? "");
  await mkdir(directory, { recursive: true });
  const errors: string[] = [];
  let instance: ReturnType<typeof appForCheck> | null = null;
  try {
    instance = appForCheck(command);
    const session = await connectToDevApp(instance.remoteDebuggingPort, createOpenBotLogger(command), {
      ownerPid: instance.pid,
      expectedRendererPort: instance.rendererPort,
    });
    try {
      session.page.setDefaultTimeout(15000);
      await run(session.page, directory);
    } finally {
      await session.close();
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.name : "Check failed");
    throw error;
  } finally {
    const path = join(directory, "report.json");
    const result = { ...report, phase, instance, errors, passed: errors.length === 0 };
    await writeFile(path, JSON.stringify(result, null, 2));
    process.stdout.write(`${result.passed ? "PASS" : "FAIL"} ${path}\n`);
  }
}
