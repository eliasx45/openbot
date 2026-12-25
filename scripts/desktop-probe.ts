import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { redactText } from "@openbot/logging";
import { withoutElectronRuntimeFlags } from "./electron-spawn-env";

export function electronPath(): string {
  const installation = join(import.meta.dirname, "..", "node_modules", "electron");
  const executable = readFileSync(join(installation, "path.txt"), "utf8").trim();
  return join(installation, "dist", executable);
}

export function buildDesktopProbe(name: string, bundle: string): void {
  const source = join(import.meta.dirname, `${name}-electron.ts`);
  const result = spawnSync(process.execPath, [
    "build",
    source,
    "--external=electron",
    "--target=node",
    "--format=esm",
    `--outfile=${bundle}`,
  ]);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `bun build failed: ${result.stderr.toString()}`);
}

export async function until<T>(
  probe: () => T | false | undefined | Promise<T | false | undefined>,
  what: string,
  limitMs = 30_000,
): Promise<T> {
  const started = Date.now();
  let state = await probe();
  while (state === false || state === undefined) {
    if (Date.now() - started > limitMs) throw new Error(`Timed out waiting for: ${what}`);
    await sleep(100);
    state = await probe();
  }
  return state;
}

interface ProbeOptions {
  bundle: string;
  userData: string;
  readyFile: string;
  log: string;
  append?: boolean;
  switches?: string[];
}

export function startDesktopProbe(options: ProbeOptions) {
  const { bundle, userData, readyFile, log } = options;
  const args = [bundle, `--user-data=${userData}`, `--ready-file=${readyFile}`, ...(options.switches ?? [])];
  const fd = openSync(log, options.append ? "a" : "w", 0o600);
  const child = (() => {
    try {
      return spawn(electronPath(), args, {
        stdio: ["pipe", fd, fd],
        env: withoutElectronRuntimeFlags(process.env),
      });
    } finally {
      closeSync(fd);
    }
  })();
  let failure: Error | undefined;
  child.once("error", (error) => {
    failure = error;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const ready = async <T>(decode: (value: unknown) => T): Promise<T> => {
    await until(() => {
      if (failure) throw failure;
      assert.ok(
        child.exitCode === null && child.signalCode === null,
        `Electron stopped before it was ready: see ${dirname(log)}`,
      );
      return existsSync(readyFile);
    }, "the app is ready");
    return decode(JSON.parse(readFileSync(readyFile, "utf8")));
  };
  return { child, ready, exited };
}

export async function reportDesktopProbe<T>(
  out: string,
  report: { passed: boolean; error: string | undefined } & ({ steps: T[] } | { results: T }),
): Promise<void> {
  const path = join(out, "report.json");
  const error = report.error && redactText(report.error);
  const body = JSON.stringify({ ...report, error }, null, 2);
  await writeFile(path, `${body}\n`);
  const status = report.passed ? "PASS" : "FAIL";
  const detail = error ? `: ${error}` : "";
  process.stdout.write(`${status}${detail}: report in ${path}\n`);
  if (!report.passed) process.exitCode = 1;
}
