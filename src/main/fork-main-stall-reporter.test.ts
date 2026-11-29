import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { STALL_WATCHER } from "./main-stall-reporter";

const BLOCKED_PROCESS = `
const { Worker } = require("node:worker_threads");
const worker = new Worker(process.env.STALL_WATCHER, {
  eval: true,
  workerData: { logPath: process.env.STALLS_FILE, stallMs: 300, limitBytes: 1e6, heartbeatMs: 100 },
});
const beat = setInterval(() => worker.postMessage(0), 100);
worker.once("online", () => {
  setTimeout(() => {
    const end = Date.now() + 6000;
    (function busyMainThreadFor() { while (Date.now() < end) {} })();
    const done = setInterval(() => {
      let text = "";
      try { text = require("node:fs").readFileSync(process.env.STALLS_FILE, "utf8"); } catch {}
      if (!text.includes('"recovered"')) return;
      clearInterval(done);
      clearInterval(beat);
      worker.terminate().catch(() => undefined).finally(() => process.exit(0));
    }, 100);
  }, 300);
});
`;

it("writes when the main thread is blocked, with the blocking function on the stack", { timeout: 60_000 }, () => {
  const stallsFile = join(mkdtempSync(join(tmpdir(), "openbot-stalls-")), "main-stalls.ndjson");
  const run = spawnSync(process.execPath, ["-e", BLOCKED_PROCESS], {
    env: { PATH: process.env.PATH, STALL_WATCHER, STALLS_FILE: stallsFile },
    encoding: "utf8",
    timeout: 50_000,
  });
  expect(run.status).toBe(0);
  const entries = readFileSync(stallsFile, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(entries.map((entry) => entry.kind)).toEqual(expect.arrayContaining(["stalled", "stack", "recovered"]));
  const stack = entries.find((entry) => entry.kind === "stack");
  expect(stack.frames[0]).toContain("busyMainThreadFor");
});
