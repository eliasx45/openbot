import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";

export const MAIN_STALLS_FILE = "main-stalls.ndjson";
export const MAIN_STALL_REPORT_MS = 10_000;
const HEARTBEAT_MS = 1_000;
const STALLS_FILE_LIMIT_BYTES = 512 * 1024;

const logger = createOpenBotLogger("main-stalls");

export const STALL_WATCHER = `
const { parentPort, workerData } = require("node:worker_threads");
const { Session } = require("node:inspector");
const { appendFileSync, statSync } = require("node:fs");
const { logPath, stallMs, limitBytes, heartbeatMs } = workerData;
let lastBeat = Date.now();
let stalledSince = null;
let session = null;
const write = (entry) => {
  try {
    let size = 0;
    try { size = statSync(logPath).size; } catch {}
    if (size > limitBytes) return;
    appendFileSync(logPath, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\\n", { mode: 0o600 });
  } catch {}
};
const place = (frame) => {
  const file = (frame.url || "").split("/").slice(-2).join("/");
  return (frame.functionName || "(anonymous)") + " " + file + ":" + (frame.location.lineNumber + 1) + ":" + (frame.location.columnNumber + 1);
};
const takeStack = () => {
  try {
    session = new Session();
    session.connectToMainThread();
    session.on("Debugger.paused", ({ params }) => {
      write({ kind: "stack", stalledMs: Date.now() - lastBeat, frames: params.callFrames.slice(0, 30).map(place) });
      session.post("Debugger.resume", () => {
        session.post("Debugger.disable", () => {
          session.disconnect();
          session = null;
        });
      });
    });
    session.post("Debugger.enable", () => session && session.post("Debugger.pause"));
  } catch (error) {
    write({ kind: "no-stack", error: error && error.name ? error.name : String(error) });
    session = null;
  }
};
parentPort.on("message", () => {
  const now = Date.now();
  if (stalledSince !== null) write({ kind: "recovered", stalledMs: now - lastBeat });
  stalledSince = null;
  lastBeat = now;
});
setInterval(() => {
  const stalled = Date.now() - lastBeat;
  if (stalled < stallMs || stalledSince !== null) return;
  stalledSince = lastBeat;
  write({ kind: "stalled", stalledMs: stalled });
  takeStack();
}, heartbeatMs);
`;

export interface MainStallReporter {
  stop: () => void;
  ready: Promise<void>;
}

export function startMainStallReporter(userDataPath: string, stallMs = MAIN_STALL_REPORT_MS): MainStallReporter {
  let worker: Worker;
  try {
    worker = new Worker(STALL_WATCHER, {
      eval: true,
      workerData: {
        logPath: join(userDataPath, "logs", MAIN_STALLS_FILE),
        stallMs,
        limitBytes: STALLS_FILE_LIMIT_BYTES,
        heartbeatMs: HEARTBEAT_MS,
      },
    });
  } catch (error) {
    logger.warn("Could not start the main-process stall reporter.", toLogValue(error));
    return { stop: () => {}, ready: Promise.resolve() };
  }
  const ready = new Promise<void>((resolve) => worker.once("online", () => resolve()));
  worker.unref();
  worker.on("error", (error) => logger.warn("The main-process stall reporter stopped.", toLogValue(error)));
  const beat = setInterval(() => worker.postMessage(0), HEARTBEAT_MS);
  beat.unref();
  return {
    ready,
    stop: () => {
      clearInterval(beat);
      void worker.terminate();
    },
  };
}
