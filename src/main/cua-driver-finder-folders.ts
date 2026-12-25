import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { launchCallIn } from "./cua-driver-app-launch";
import { CuaDriverFailure, cuaIO, cuaSync } from "./cua-driver-effects";

const FINDER_BUNDLE_ID = "com.apple.finder";
const FINDER_NAME = /^(?:.*\/)?finder(?:\.app)?\/?$/iu;
const OTHER_LAUNCH_OPTIONS = [
  "additional_arguments",
  "cdp_debugging_port",
  "creates_new_application_instance",
  "webkit_inspector_port",
];
const OPEN_TIMEOUT_MS = 5_000;

const execute = promisify(execFile);

export type OpenFinderFolders = (folders: readonly string[]) => Effect.Effect<void, CuaDriverFailure>;

export interface FinderFolderLaunch {
  urls: string[];
  lineWithoutFolders: string;
}

export const openFoldersInFinder: OpenFinderFolders = Effect.fn("openFoldersInFinder")(function* (folders) {
  yield* cuaIO((signal) =>
    execute("/usr/bin/open", ["-g", "-b", FINDER_BUNDLE_ID, ...folders], { signal, timeout: OPEN_TIMEOUT_MS }),
  );
});

export function finderFolderLaunch(line: string): FinderFolderLaunch | null {
  const launch = launchCallIn(line);
  if (!launch || !isFinder(launch.args)) return null;
  const { urls, ...args } = launch.args;
  if (!Array.isArray(urls) || urls.length === 0) return null;
  const targets = urls.filter((url): url is string => typeof url === "string");
  if (targets.length !== urls.length || OTHER_LAUNCH_OPTIONS.some((option) => !isUnset(args[option]))) return null;
  return { urls: targets, lineWithoutFolders: JSON.stringify({ ...launch.call, args }) };
}

export const launchAfterOpeningFolders = Effect.fn("launchAfterOpeningFolders")(function* (
  launch: FinderFolderLaunch,
  open: OpenFinderFolders,
) {
  const folders = yield* cuaSync(() => launch.urls.map(localPath));
  for (const folder of folders)
    if (!isAbsolute(folder) || !(yield* isPlainFolder(folder)))
      return yield* new CuaDriverFailure({ cause: new Error("A Finder launch target is not a folder.") });
  yield* open(folders);
  return launch.lineWithoutFolders;
});

function isFinder({ bundle_id, name }: DynamicRecord): boolean {
  if (typeof bundle_id === "string") return bundle_id === FINDER_BUNDLE_ID;
  return typeof name === "string" && FINDER_NAME.test(name.trim());
}

function isUnset(value: unknown): boolean {
  return value === undefined || value === null || value === false || (Array.isArray(value) && value.length === 0);
}

function localPath(url: string): string {
  const path = url.startsWith("file://")
    ? decodeURIComponent(url.slice("file://".length).replace(/^localhost(?=\/)/u, ""))
    : url;
  return path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path;
}

const isPlainFolder = Effect.fn("isPlainFolder")(function* (path: string) {
  const target = yield* cuaIO(() => stat(path));
  if (!target.isDirectory() || extname(path) === "") return target.isDirectory();
  return yield* cuaIO(() => stat(join(path, "Contents", "Info.plist"))).pipe(
    Effect.match({ onFailure: () => true, onSuccess: () => false }),
  );
});
