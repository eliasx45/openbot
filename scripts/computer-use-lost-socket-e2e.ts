import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { McpServerConfig } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { CuaDriverActionTap } from "../src/main/cua-driver-action-tap";
import { CuaDriverRuntime } from "../src/main/cua-driver-runtime";
import { CUA_DRIVER_TARGETS, cuaDriverInstallRoot, cuaDriverTarget } from "./cua-driver-lock";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build/computer-use-lost-socket");
const REPAIR_DIAGNOSTIC = "one of its socket files is gone";
const CAPTURE_DIAGNOSTIC = "macOS did not finish a screenshot";
const CHECK_MS = 40;
const AGENT = "agent-1";
const OTHER_AGENT = "agent-2";

const FAKE_DRIVER = `
const { createServer } = require("node:net");
const { rmSync } = require("node:fs");
const socketPath = process.argv[process.argv.indexOf("--socket") + 1];
rmSync(socketPath, { force: true });
const blocked = new Set();
let heldAnswer = null;
const windowState = (args) => {
  if (args.include_screenshot === false) return { window_id: 7 };
  if (args.other_error) return { window_id: 7, screenshot_error: { code: "px_capture_unavailable", window_id: 7, reason: args.other_error } };
  if (!blocked.has("window")) return { window_id: 7, screenshot_width: 800 };
  return {
    window_id: 7,
    screenshot_error: {
      code: "px_capture_unavailable",
      window_id: 7,
      reason: "ScreenCaptureKit capture failed for window 7: a timed-out ScreenCaptureKit worker is still blocked after 2197900 ms; using shell fallback",
    },
  };
};
const answerOf = (name, args) => {
  const text = [{ type: "text", text: "pid " + process.pid }];
  if (name === "block") blocked.add(args.target);
  if (name === "unblock") blocked.delete(args.target);
  if (name === "get_window_state") return { content: text, structuredContent: windowState(args) };
  if (name === "run_steps") return { content: text, structuredContent: { observation: { state: windowState(args) } } };
  if (name === "get_desktop_state" && blocked.has("desktop"))
    return {
      content: [{ type: "text", text: "Desktop screenshot failed: a timed-out ScreenCaptureKit worker is still blocked after 9000 ms" }],
      isError: true,
    };
  return { content: text };
};
const server = createServer((socket) => {
  let pending = "";
  socket.on("error", () => {});
  socket.on("data", (chunk) => {
    pending += chunk.toString("utf8");
    let newline = pending.indexOf("\\n");
    while (newline >= 0) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\\n");
      let request = {};
      try { request = JSON.parse(line); } catch {}
      if (request.method === "shutdown") process.exit(0);
      const result = request.method === "list" ? { tools: [] } : answerOf(request.name, request.args ?? {});
      const send = () => socket.write(JSON.stringify({ ok: true, result }) + "\\n");
      if (request.name === "slow_action") {
        heldAnswer = send;
        continue;
      }
      if (request.name === "finish_action") heldAnswer?.();
      send();
    }
  });
});
server.listen(socketPath);
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
`;

interface DriverCallArguments {
  target?: string;
  other_error?: string;
  include_screenshot?: boolean;
}

type PermissionAnswer = "answers" | "times out" | "refuses";

interface Rig {
  runtime: CuaDriverRuntime;
  socketFolder: string;
  repairs: () => number;
  captureRestarts: () => number;
  waits: () => number;
  spawns: () => number;
  unavailableAnnouncements: () => number;
  states: string[];
  skew: (ms: number) => void;
  permission: (answer: PermissionAnswer) => void;
  close: () => Promise<void>;
}

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

async function until(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${message}`);
    await delay(10);
  }
}

function connects(address: string): Promise<void> {
  return new Promise((done, fail) => {
    const socket = connect(address);
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.destroy();
      done();
    });
  });
}

async function callPid(address: string): Promise<number> {
  return Number(/pid (\d+)/.exec(await callDriver(address, "list_windows"))?.[1] ?? Number.NaN);
}

function callDriver(address: string, name: string, args: DriverCallArguments = {}): Promise<string> {
  return new Promise((done, fail) => {
    const socket = connect(address);
    let received = "";
    socket.on("error", fail);
    socket.on("close", () => fail(new Error("The driver connection closed with no answer.")));
    socket.on("data", (chunk: Buffer) => {
      received += chunk.toString("utf8");
      if (!received.includes("\n")) return;
      done(received);
      socket.destroy();
    });
    socket.write(`${JSON.stringify({ method: "call", name, args })}\n`);
  });
}

function socketOf(config: McpServerConfig | null): string {
  const address = config?.args.at(-1);
  if (!address) throw new Error("Computer Use has no address for the agent.");
  return address;
}

async function openRig(socketCheckMs: number, platform: "linux" | "darwin" = "linux"): Promise<Rig> {
  const directory = await mkdtemp(join(tmpdir(), "obls-"));
  const fakeDriver = join(directory, "fake-cua-driver.cjs");
  writeFileSync(fakeDriver, FAKE_DRIVER);
  const socketFolder = join(directory, "e");
  const diagnostics: string[] = [];
  const states: string[] = [];
  let skew = 0;
  let clockReads = 0;
  let spawns = 0;
  let unavailable = 0;
  let permission: PermissionAnswer = "answers";
  const runtime = new CuaDriverRuntime({
    executable: fakeDriver,
    endpoint: { kind: "unix-socket", directory: socketFolder },
    stateDirectory: join(directory, "home"),
    supported: true,
    hostBundleId: "run.openbot.computer-use-lost-socket-e2e",
    platform,
    drawsCursor: false,
    actionTap: new CuaDriverActionTap(() => Date.now() + skew),
    spawnProcess: (_command, args, options) => {
      spawns += 1;
      return spawn(process.execPath, [fakeDriver, ...args], options);
    },
    readPermissions: async (config) => {
      if (permission === "times out") throw new Error("The operation was aborted due to timeout");
      if (permission === "refuses") throw new Error("connect ECONNREFUSED");
      await connects(socketOf(config));
      if (platform === "linux") return [];
      return [
        { id: "screen-recording", granted: true },
        { id: "accessibility", granted: true },
      ];
    },
    now: () => {
      clockReads += 1;
      return Date.now() + skew;
    },
    socketCheckMs,
    onDiagnostic: (line) => diagnostics.push(line),
  });
  runtime.onStateChanged((state) => states.push(state.status));
  runtime.onMcpServerChanged(() => {
    if (runtime.mcpServerForProviders() === null) unavailable += 1;
  });
  const first = await Effect.runPromise(runtime.state());
  assert(first.status === "ready", `The fake driver did not become ready: ${first.status}`);
  states.length = 0;
  return {
    runtime,
    socketFolder,
    repairs: () => diagnostics.filter((line) => line.includes(REPAIR_DIAGNOSTIC)).length,
    captureRestarts: () => diagnostics.filter((line) => line.includes(CAPTURE_DIAGNOSTIC)).length,
    waits: () => clockReads,
    spawns: () => spawns,
    unavailableAnnouncements: () => unavailable,
    states,
    skew: (ms) => {
      skew += ms;
    },
    permission: (answer) => {
      permission = answer;
    },
    close: async () => {
      await Effect.runPromise(runtime.stop()).catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function settingsChecks(): Promise<Record<string, boolean>> {
  const rig = await openRig(3_600_000);
  try {
    const { runtime, socketFolder } = rig;
    const address = socketOf(runtime.mcpServerForProviders(AGENT));
    const firstPid = await callPid(address);

    await rm(socketFolder, { recursive: true, force: true });
    const answers = await Promise.all([1, 2, 3].map(() => Effect.runPromise(runtime.state())));
    assert(
      answers.every((state) => state.status === "ready"),
      "A Settings check did not recover the driver.",
    );
    assert(rig.repairs() === 1 && rig.spawns() === 2, "Three checks at once did not restart the driver exactly once.");
    assert(socketOf(runtime.mcpServerForProviders(AGENT)) === address, "The agent address changed.");
    const secondPid = await callPid(address);
    assert(secondPid !== firstPid, "The agent still reached the old driver.");
    assert(rig.states.length === 0, `The repair published ${rig.states.join(", ")}.`);
    assert(rig.unavailableAnnouncements() === 0, "The repair announced that Computer Use is unavailable.");

    await rm(address);
    await Effect.runPromise(runtime.state());
    assert(rig.repairs() === 2, "A lost agent socket did not restart the driver.");
    const thirdPid = await callPid(address);
    assert(thirdPid !== secondPid, "The agent did not get a new driver after its socket was lost.");

    for (const answer of ["times out", "refuses"] as const) {
      rig.permission(answer);
      const state = await Effect.runPromise(runtime.state());
      assert(state.status === "error", `A driver that ${answer} did not show an error.`);
    }
    rig.permission("answers");
    await Effect.runPromise(runtime.state());
    assert((await callPid(address)) === thirdPid, "A slow or refused answer restarted the driver.");
    assert(rig.repairs() === 2, "A slow or refused answer counted as a lost socket.");
    return {
      settingsCheckRecoversLostFolder: true,
      concurrentChecksRestartOnce: true,
      agentAddressStaysTheSame: true,
      repairDoesNotAnnounceUnavailable: true,
      lostAgentSocketIsRepaired: true,
      slowOrRefusedAnswerDoesNotRestart: true,
    };
  } finally {
    await rig.close();
  }
}

async function backgroundChecks(): Promise<Record<string, boolean>> {
  const rig = await openRig(CHECK_MS);
  try {
    const { runtime, socketFolder } = rig;
    const address = socketOf(runtime.mcpServerForProviders(AGENT));
    socketOf(runtime.mcpServerForProviders(OTHER_AGENT));
    const observeWaits = async (repairs: number, message: string) => {
      const before = rig.waits();
      await until(() => rig.waits() >= before + 3, "the background check did not run");
      assert(rig.repairs() === repairs, message);
    };
    const repaired = async (repairs: number) => {
      await until(() => rig.repairs() === repairs && rig.spawns() === repairs + 1, `repair ${repairs}`);
      await Effect.runPromise(runtime.state());
      assert(rig.repairs() === repairs, "The driver restarted again after a repair.");
    };

    await rm(socketFolder, { recursive: true, force: true });
    await repaired(1);

    const secondPid = await callPid(address);
    runtime.agentTurnStarted(AGENT, "thread-1");
    runtime.agentTurnEnded(AGENT, "thread-1");
    rig.skew(150_000);
    assert((await callPid(address)) === secondPid, "The driver changed with all its files in place.");
    runtime.agentTurnEnded(AGENT, "thread-1");
    await rm(join(socketFolder, "tap.sock"));
    await observeWaits(1, "The driver restarted while an agent used Computer Use.");
    assert((await callPid(address)) === secondPid, "The running agent lost its driver.");
    rig.skew(61_000);
    await repaired(2);

    rig.skew(61_000);
    await rm(socketFolder, { recursive: true, force: true });
    await observeWaits(2, "The driver restarted again before the gap ended.");
    rig.skew(240_000);
    await repaired(3);

    rig.skew(600_000);
    await callPid(address);
    await rm(join(socketFolder, "driver.sock"));
    await observeWaits(3, "The driver restarted during recent use.");
    rig.skew(50_000);
    assert((await callPid(address).catch(() => null)) === null, "A call worked with no driver socket.");
    rig.skew(11_000);
    await repaired(4);

    rig.skew(1_200_000);
    const busyPid = await callPid(address);
    await rm(join(socketFolder, "tap.sock"));
    for (let minute = 0; minute < 5; minute += 1) {
      assert((await callPid(address)) === busyPid, "The driver restarted while an agent kept using it.");
      await observeWaits(4, "The driver restarted while an agent kept using it.");
      rig.skew(55_000);
    }
    await callPid(address);
    rig.skew(30_000);
    await repaired(5);

    await Effect.runPromise(runtime.stop());
    const spawns = rig.spawns();
    await rm(socketFolder, { recursive: true, force: true });
    rig.skew(7_200_000);
    await delay(CHECK_MS * 5);
    assert(rig.spawns() === spawns && !runtime.running(), "The driver started again after it was stopped.");
    return {
      backgroundCheckRepairsLostFolder: true,
      recentUseDelaysRepairAlsoAfterTurnEnd: true,
      repeatedRepairsWaitForTheGap: true,
      failedCallsDoNotDelayRepair: true,
      constantUseDelaysRepairAtMostFiveMinutes: true,
      noRestartAfterStop: true,
    };
  } finally {
    await rig.close();
  }
}

async function captureChecks(): Promise<Record<string, boolean>> {
  const rig = await openRig(CHECK_MS, "darwin");
  const linux = await openRig(CHECK_MS);
  try {
    const { runtime } = rig;
    const address = socketOf(runtime.mcpServerForProviders(AGENT));
    const otherAddress = socketOf(runtime.mcpServerForProviders(OTHER_AGENT));
    const keepsDriver = async (restarts: number, message: string) => {
      await delay(CHECK_MS * 5);
      assert(rig.captureRestarts() === restarts && rig.spawns() === restarts + 1, message);
    };
    const restarted = async (restarts: number) => {
      await until(
        () => rig.captureRestarts() === restarts && rig.spawns() === restarts + 1,
        `capture restart ${restarts}`,
      );
      await Effect.runPromise(runtime.state());
      assert(socketOf(runtime.mcpServerForProviders(AGENT)) === address, "The agent address changed.");
    };
    const block = (target: string) => callDriver(address, "block", { target });
    const shows = async (name: string, image: string) => (await callDriver(address, name)).includes(image);

    await callDriver(address, "get_window_state", { other_error: "ScreenCaptureKit capture timed out after 3000 ms" });
    await callDriver(address, "get_window_state", { other_error: "ScreenCaptureKit capture already in flight" });
    rig.skew(400_000);
    await keepsDriver(0, "A capture error that is not a blocked worker restarted the driver.");

    await block("window");
    assert(await shows("get_window_state", "still blocked"), "The stand-in driver did not block.");
    await callDriver(address, "unblock", { target: "window" });
    await callDriver(address, "get_window_state");
    rig.skew(400_000);
    await keepsDriver(0, "The driver restarted after a later screenshot worked.");

    const firstPid = await callPid(address);
    await block("window");
    await callDriver(address, "get_window_state");
    await callDriver(address, "get_window_state", { include_screenshot: false });
    await callDriver(address, "get_desktop_state");
    for (let step = 0; step < 3; step += 1) {
      rig.skew(50_000);
      assert((await callPid(otherAddress)) === firstPid, "The driver restarted while another agent used it.");
      await keepsDriver(0, "The driver restarted while another agent used it.");
    }
    const startSlowAction = async () => {
      const sent = new Promise<void>((done) => {
        const stop = runtime.onToolCall(() => {
          stop();
          done();
        });
      });
      const answer = callDriver(address, "slow_action");
      await sent;
      return { answer };
    };
    const shortAction = await startSlowAction();
    rig.skew(70_000);
    await callDriver(runtime.socketPath(), "finish_action");
    assert((await shortAction.answer).includes(`pid ${firstPid}`), "The action lost its answer.");
    await keepsDriver(0, "The driver restarted immediately after an action.");
    const longAction = await startSlowAction();
    rig.skew(400_000);
    await keepsDriver(0, "The driver restarted during an action.");
    await callDriver(runtime.socketPath(), "finish_action");
    assert((await longAction.answer).includes(`pid ${firstPid}`), "The action lost its answer.");
    await restarted(1);
    assert(rig.unavailableAnnouncements() === 0, "The restart announced that Computer Use is unavailable.");
    assert(rig.states.length === 0, `The restart published ${rig.states.join(", ")}.`);
    assert(await shows("get_window_state", "screenshot_width"), "Screenshots did not work after the restart.");

    await block("window");
    await callDriver(address, "run_steps");
    rig.skew(61_000);
    await keepsDriver(1, "The driver restarted again before the gap ended.");
    rig.skew(240_000);
    await restarted(2);

    rig.skew(600_000);
    await block("desktop");
    assert(await shows("get_desktop_state", "still blocked"), "The stand-in driver did not block the desktop.");
    await callDriver(address, "get_window_state");
    rig.skew(61_000);
    await restarted(3);

    rig.skew(1_200_000);
    await block("window");
    await callDriver(address, "get_window_state");
    for (let step = 0; step < 5; step += 1) {
      rig.skew(55_000);
      await callPid(address);
      await keepsDriver(3, "The driver restarted before the maximum wait.");
    }
    rig.skew(30_000);
    await callPid(address).catch(() => undefined);
    await restarted(4);

    const linuxAddress = socketOf(linux.runtime.mcpServerForProviders(AGENT));
    await callDriver(linuxAddress, "block", { target: "window" });
    await callDriver(linuxAddress, "get_window_state");
    linux.skew(400_000);
    await delay(CHECK_MS * 5);
    assert(linux.spawns() === 1, "The Linux driver restarted for a macOS capture error.");
    return {
      blockedCaptureRestartsIdleDriver: true,
      screenshotsWorkAfterCaptureRestart: true,
      otherCaptureErrorsDoNotRestart: true,
      laterScreenshotCancelsRestart: true,
      otherAgentAndRunningActionDelayRestart: true,
      quietTimeStartsAfterTheAnswer: true,
      repeatedCaptureRestartsWaitForTheGap: true,
      blockedDesktopCaptureRestartsDriver: true,
      constantUseDelaysCaptureRestartAtMostFiveMinutes: true,
      captureRestartIsMacOnly: true,
    };
  } finally {
    await Promise.all([rig.close(), linux.close()]);
  }
}

async function openAgentSession(): Promise<Record<string, boolean | string>> {
  const target = cuaDriverTarget();
  const file = CUA_DRIVER_TARGETS[target].files.find((candidate) => candidate.executable);
  const executable = file ? join(cuaDriverInstallRoot(ROOT, target), file.path) : "";
  if (!existsSync(executable) || !process.env.DISPLAY)
    return { openAgentSessionRecovers: "skipped: needs `bun run prepare:cua-driver` and a display" };
  const directory = await mkdtemp(join(tmpdir(), "obls-"));
  const socketFolder = join(directory, "e");
  const runtime = new CuaDriverRuntime({
    executable,
    endpoint: { kind: "unix-socket", directory: socketFolder },
    stateDirectory: join(directory, "home"),
    supported: true,
    hostBundleId: "run.openbot.computer-use-lost-socket-e2e",
    platform: "linux",
    drawsCursor: false,
  });
  const client = new Client({ name: "computer-use-lost-socket-e2e", version: "1" }, { capabilities: {} });
  const screenSize = async () => {
    const result = await client.callTool({ name: "get_screen_size", arguments: {} }, undefined, { timeout: 10_000 });
    return result.isError !== true;
  };
  try {
    await Effect.runPromise(runtime.state());
    const config = runtime.mcpServerForProviders(AGENT);
    if (!config) throw new Error("The real driver is not ready.");
    await client.connect(
      new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: {
          ...getDefaultEnvironment(),
          DISPLAY: process.env.DISPLAY,
          ...Object.fromEntries(config.env.map(({ key, value }) => [key, value])),
        },
        stderr: "ignore",
      }),
    );
    assert(await screenSize(), "The open agent session did not work before the loss.");
    await rm(socketFolder, { recursive: true, force: true });
    assert(!(await screenSize().catch(() => false)), "The open agent session worked with no socket.");
    const state = await Effect.runPromise(runtime.state());
    assert(state.status === "ready", `The real driver did not recover: ${state.message ?? state.status}`);
    assert(await screenSize(), "The open agent session did not work after the repair.");
    return { openAgentSessionRecovers: true };
  } finally {
    await client.close().catch(() => undefined);
    await Effect.runPromise(runtime.stop()).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  if (process.platform !== "linux") {
    process.stdout.write("Skipped: this check runs on Linux only.\n");
    return;
  }
  mkdirSync(OUT, { recursive: true });
  const [settings, background, capture, session] = await Promise.all([
    settingsChecks(),
    backgroundChecks(),
    captureChecks(),
    openAgentSession(),
  ]);
  const report = `${JSON.stringify({ ok: true, checks: { ...settings, ...background, ...capture, ...session } }, null, 2)}\n`;
  writeFileSync(join(OUT, "report.json"), report);
  process.stdout.write(report);
}

main().catch((error: unknown) => {
  mkdirSync(OUT, { recursive: true });
  const message = error instanceof Error ? error.message : String(error);
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
