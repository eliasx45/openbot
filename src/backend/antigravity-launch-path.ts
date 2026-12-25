import { statSync } from "node:fs";
import { link, mkdtemp, readdir, rename, rmdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import { processRuns } from "./antigravity-app-data";
import type { AgentCliInfo } from "./cli";

const logger = createOpenBotLogger("antigravity-launch-path");

const CHARACTER_REFUSED_BY_CLI = "!";

const LINK_FOLDER_PREFIX = "OpenBot-gemini-";

const LINK_NAME = "openbot-gemini-cli.exe";

const launchLinks = new Map<string, string>();

const pendingLinks = new Map<string, Promise<void>>();

export const prepareAntigravityLaunchPath = Effect.fn("AntigravityLaunchPath.prepare")(function* (executable: string) {
  if (process.platform !== "win32" || !isRefusedProgram(executable) || currentLink(executable)) return;
  const pending =
    pendingLinks.get(executable) ?? saveLaunchLink(executable).finally(() => pendingLinks.delete(executable));
  pendingLinks.set(executable, pending);
  yield* Effect.promise(() => pending);
});

export function antigravityLaunchCli(cli: AgentCliInfo): AgentCliInfo {
  const executable = currentLink(cli.executable);
  return executable ? { ...cli, executable } : cli;
}

function isRefusedProgram(executable: string): boolean {
  return extname(executable).toLowerCase() === ".exe" && dirname(executable).includes(CHARACTER_REFUSED_BY_CLI);
}

function currentLink(executable: string): string | null {
  const saved = launchLinks.get(executable);
  return saved && isSameFile(saved, executable) ? saved : null;
}

function isSameFile(first: string, second: string): boolean {
  const a = statSync(first, { bigint: true, throwIfNoEntry: false });
  const b = statSync(second, { bigint: true, throwIfNoEntry: false });
  return a !== undefined && b !== undefined && a.ino === b.ino && a.dev === b.dev;
}

async function saveLaunchLink(executable: string): Promise<void> {
  try {
    const root = process.env.ProgramData?.trim() || "C:\\ProgramData";
    await removeAbandonedLinks(root);
    launchLinks.set(executable, await makePrivateLink(executable, root));
  } catch (error) {
    logger.warn("OpenBot could not link the Gemini CLI to a path without an exclamation mark.", {
      code: error instanceof Error && "code" in error ? String(error.code) : null,
    });
  }
}

async function makePrivateLink(executable: string, root: string): Promise<string> {
  const folder = await makePrivateFolder(root);
  const target = join(folder, LINK_NAME);
  try {
    await link(executable, target);
    return target;
  } catch (error) {
    await removeLinkFolder(folder);
    throw error;
  }
}

async function makePrivateFolder(root: string): Promise<string> {
  const made = await mkdtemp(join(homedir(), `${LINK_FOLDER_PREFIX}${process.pid}-`));
  const moved = join(root, basename(made));
  try {
    await rename(made, moved);
    return moved;
  } catch (error) {
    await removeLinkFolder(made);
    throw error;
  }
}

async function removeAbandonedLinks(root: string): Promise<void> {
  for (const name of await readdir(root)) {
    if (!name.startsWith(LINK_FOLDER_PREFIX)) continue;
    const pid = Number.parseInt(name.slice(LINK_FOLDER_PREFIX.length), 10);
    if (pid === process.pid || !Number.isInteger(pid) || processRuns(pid)) continue;
    await removeLinkFolder(join(root, name));
  }
}

async function removeLinkFolder(folder: string): Promise<void> {
  await unlink(join(folder, LINK_NAME)).catch(() => undefined);
  await rmdir(folder).catch(() => undefined);
}
