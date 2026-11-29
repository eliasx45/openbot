// Fork perf harness (docs/fork/FEATURES.md, "UI perf harness"): every path the harness writes.
// The test instance never uses Elias's data: its own user data, HOME, dev registry and ports.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Shared by every worktree, so a fix branch reruns on the same seed as the baseline. */
export const PERF_ROOT = resolve(
  process.env.OPENBOT_PERF_ROOT?.trim() || join(homedir(), "Library", "Caches", "openbot-perf-harness"),
);
/** The one profile the app runs on. Attachment paths in the database point here, so it never moves. */
export const ACTIVE_ROOT = join(PERF_ROOT, "active");
export const ACTIVE_USER_DATA = join(ACTIVE_ROOT, "user-data");
export const ACTIVE_HOME = join(ACTIVE_ROOT, "home");
export const TEMPLATES_ROOT = join(PERF_ROOT, "templates");
export const REGISTRY_ROOT = join(PERF_ROOT, "dev-registry");
export const TOOLS_ROOT = join(PERF_ROOT, "tools");
export const DEFAULT_RESULTS_ROOT = join(homedir(), "OpenBot", "Shared", "gotham", "perf");

/** "smoke" is a small seed (a tenth of the heavy chats) to check the harness itself quickly. */
export type SeedScaleName = "1x" | "3x" | "smoke";
export const SEED_VERSION = 1;

export function templateRoot(scale: SeedScaleName): string {
  return join(TEMPLATES_ROOT, `${scale}-v${SEED_VERSION}`);
}

/** Paths the harness must never open, write or launch against. */
function forbiddenRoots(): string[] {
  const home = homedir();
  return [
    join(home, "Library", "Application Support", "OpenBot"),
    join(home, "OpenBot", "Agents"),
    join(home, "OpenBot", "Bots"),
    join(home, "OpenBot", "Servers"),
    join(home, "OpenBot", "Downloads"),
    join(home, "Library", "Caches", "OpenBot"),
  ];
}

function real(path: string): string {
  let probe = resolve(path);
  const rest: string[] = [];
  while (!existsSync(probe) && dirname(probe) !== probe) {
    rest.unshift(probe.slice(dirname(probe).length + 1));
    probe = dirname(probe);
  }
  return join(realpathSync(probe), ...rest);
}

export function assertHarnessPath(path: string): string {
  const target = real(path);
  for (const root of forbiddenRoots()) {
    const forbidden = real(root);
    if (target === forbidden || target.startsWith(forbidden + sep) || forbidden.startsWith(target + sep)) {
      throw new Error(`Refusing to use ${target}: it is (or holds) live OpenBot data (${forbidden}).`);
    }
  }
  const perfRoot = real(PERF_ROOT);
  if (target !== perfRoot && !target.startsWith(perfRoot + sep)) {
    throw new Error(`Refusing to use ${target}: the harness writes only under ${perfRoot}.`);
  }
  return target;
}

export function ensureDirectory(path: string): string {
  assertHarnessPath(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

/** Environment for every child the harness starts, and for this process. */
export function isolatedEnvironment(): Record<string, string> {
  return {
    HOME: ACTIVE_HOME,
    OPENBOT_DEV_REGISTRY_DIR: REGISTRY_ROOT,
  };
}

/**
 * One harness at a time: every worktree shares the active profile. The lock holds the owner's pid; a
 * lock of a dead process is taken over.
 */
export function acquireHarnessLock(what: string): () => void {
  mkdirSync(PERF_ROOT, { recursive: true, mode: 0o700 });
  const lock = join(PERF_ROOT, "harness.lock");
  for (;;) {
    try {
      writeFileSync(lock, `${process.pid}\n${what}\n${PROJECT_ROOT}\n`, { flag: "wx" });
      break;
    } catch {
      const [pid, owner, root] = readFileSync(lock, "utf8").split("\n");
      let alive = false;
      try {
        process.kill(Number(pid), 0);
        alive = true;
      } catch {}
      if (alive)
        throw new Error(`Another harness run holds ${lock}: pid ${pid} (${owner}, ${root}). Wait for it to end.`);
      rmSync(lock, { force: true });
    }
  }
  return () => rmSync(lock, { force: true });
}
