import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger, toLogValue } from "@openbot/logging";
import {
  type DevServiceState,
  isDevAppService,
  readDevServiceState,
  stoppedDevService,
} from "./dev-automation/dev-ready";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";
import { verifyRecordedProcess } from "./dev-automation/registry-files";
import {
  type DevStackRecord,
  type DevStackService,
  isDevStackLive,
  isSameWorktree,
  readDevStackRecords,
} from "./dev-automation/stack-registry";
import { readScriptArguments } from "./script-arguments";

const logger = createOpenBotLogger("dev-wait", (line) => process.stderr.write(`${line}\n`));

const SERVICES: readonly DevStackService[] = ["api", "remote", "app", "test-client", "storybook"];
const DEFAULT_TIMEOUT_MS = 110_000;
const MAX_TIMEOUT_MS = 115_000;
const STACK_RECORD_LIMIT_MS = 15_000;
const QUIET_APP_LIMIT_MS = 15_000;
const POLL_MS = 300;

const USAGE = [
  "Usage: bun scripts/dev-wait.ts [<service>...] [--timeout=<ms>]",
  "",
  "Waits until the dev stacks of this worktree are usable, then prints their ports.",
  `Services: ${SERVICES.join(", ")}. With no service, it waits for each stack that runs.`,
  `Exit code 1 names the cause. The limit is ${MAX_TIMEOUT_MS} ms.`,
].join("\n");

const KEYCHAIN_HINT =
  process.platform === "darwin"
    ? " A macOS Keychain prompt can be the cause: it holds the app until a person answers it. " +
      "See docs/development-environment.md."
    : "";

class StackError extends Error {}

function readTimeout(value: string | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS;
  const timeout = Number(value);
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > MAX_TIMEOUT_MS) {
    throw new Error(`--timeout must be an integer of 1..${MAX_TIMEOUT_MS} ms.`);
  }
  return timeout;
}

function readServices(names: string[]): DevStackService[] {
  return names.map((name) => {
    if (!isOneOf(SERVICES, name)) throw new Error(`Unknown service: ${name}. Use ${SERVICES.join(", ")}.`);
    return name;
  });
}

function readOwnStacks(projectRoot: string, wanted: DevStackService[]): DevStackRecord[] {
  const own = readDevStackRecords(undefined, (record) => isSameWorktree(record, projectRoot) && isDevStackLive(record));
  if (wanted.length === 0) return own;
  return own.filter((record) => record.services.some((service) => wanted.includes(service)));
}

function assertStackRuns(record: DevStackRecord): void {
  const supervisor = { pid: record.supervisorPid, startedAt: record.startedAt };
  if (verifyRecordedProcess(supervisor) === "gone") {
    throw new StackError(
      `The runner ${record.supervisorPid} of this stack stopped, but its services still run. Use \`bun run dev:stop\`.`,
    );
  }
}

class QuietApp {
  #since: number | null = null;
  #reported = false;

  observe(quiet: boolean): void {
    if (!quiet) {
      this.#since = null;
      return;
    }
    this.#since ??= Date.now();
    if (this.#reported || !this.held) return;
    this.#reported = true;
    logger.warn(`Electron gives no CDP reply after ${QUIET_APP_LIMIT_MS / 1_000} s.${KEYCHAIN_HINT}`);
  }

  get held(): boolean {
    return this.#since !== null && Date.now() - this.#since >= QUIET_APP_LIMIT_MS;
  }
}

interface WaitedService {
  service: DevStackService;
  state: DevServiceState;
}

const STATE_TEXT: Record<DevServiceState, string> = {
  "no-reply": "gives no reply",
  "no-window": "has no usable window",
  ready: "is ready",
};

function describeWaiting(waited: WaitedService[]): string[] {
  return waited
    .filter((entry) => entry.state !== "ready")
    .map((entry) => `${entry.service} ${STATE_TEXT[entry.state]}`);
}

function absentStacks(stacks: DevStackRecord[], wanted: DevStackService[]): string[] {
  if (wanted.length === 0) return stacks.length === 0 ? ["no dev stack"] : [];
  return wanted
    .filter((service) => !stacks.some((record) => record.services.includes(service)))
    .map((service) => `no stack with ${service}`);
}

function assertStacksRemain(
  previous: DevStackRecord[],
  current: DevStackRecord[],
  stopped: ReadonlyMap<number, string>,
): void {
  const running = new Set(current.map((record) => record.supervisorPid));
  const lost = previous.find((record) => !running.has(record.supervisorPid));
  if (!lost) return;
  const service = stopped.get(lost.supervisorPid);
  throw new StackError(
    `${service ? `The ${service} service stopped, so the stack` : "The stack"} (${lost.services.join(", ")}) ended. ` +
      "The log of its start command has the cause.",
  );
}

async function waitForStacks(
  projectRoot: string,
  wanted: DevStackService[],
  timeoutMs: number,
): Promise<DevStackRecord[]> {
  const startedAt = Date.now();
  const quietApp = new QuietApp();
  const usable = new Set<string>();
  const stopped = new Map<number, string>();
  let previous: DevStackRecord[] = [];
  let waitingFor = "";
  for (;;) {
    const stacks = readOwnStacks(projectRoot, wanted);
    assertStacksRemain(previous, stacks, stopped);
    previous = stacks;
    const elapsed = Date.now() - startedAt;
    const absent = absentStacks(stacks, wanted);
    if (absent.length > 0 && elapsed >= STACK_RECORD_LIMIT_MS) {
      throw new StackError(
        `This worktree has ${absent.join(" and ")}. ` +
          "Start `bun run dev` or `bun run storybook --no-open` in the background, and read its log.",
      );
    }
    for (const record of stacks) {
      assertStackRuns(record);
      const gone = stoppedDevService(record)?.name;
      if (gone && stopped.get(record.supervisorPid) === gone) {
        throw new StackError(`The ${gone} service stopped. The log of the start command has the cause.`);
      }
      if (gone) stopped.set(record.supervisorPid, gone);
      else stopped.delete(record.supervisorPid);
    }
    const waited = await Promise.all(
      stacks.flatMap((record) =>
        record.services
          .filter((service) => wanted.length === 0 || wanted.includes(service))
          .map(async (service): Promise<WaitedService> => {
            const key = `${record.supervisorPid} ${service}`;
            const state = usable.has(key) ? "ready" : await readDevServiceState(record, service);
            if (state === "ready") usable.add(key);
            return { service, state };
          }),
      ),
    );
    if (absent.length === 0 && waited.every((entry) => entry.state === "ready")) return stacks;

    const others = waited.filter((entry) => !isDevAppService(entry.service));
    quietApp.observe(
      others.every((entry) => entry.state === "ready") &&
        waited.some((entry) => isDevAppService(entry.service) && entry.state === "no-reply"),
    );
    const now = [...describeWaiting(waited), ...absent].join(", ");
    if (now !== waitingFor) logger.info(`Waiting: ${now}.`);
    waitingFor = now;
    if (Date.now() - startedAt >= timeoutMs) {
      throw new StackError(`Not usable after ${timeoutMs} ms: ${now}.${quietApp.held ? KEYCHAIN_HINT : ""}`);
    }
    await delay(POLL_MS);
  }
}

function printStacks(stacks: DevStackRecord[], waitedMs: number): void {
  const instances = readDevInstanceRecords();
  const document = {
    usable: stacks.map((record) => ({
      services: record.services,
      ports: Object.fromEntries(record.ports.map((entry) => [entry.name, entry.port])),
      instances: instances
        .filter((instance) => record.processes.some((entry) => entry.pid === instance.pid))
        .map((instance) => ({ service: instance.service, instanceId: instance.instanceId })),
    })),
    waitedMs,
  };
  process.stdout.write(`${JSON.stringify(document, null, 2)}\n`);
}

async function main(): Promise<void> {
  const parsed = readScriptArguments({
    usage: USAGE,
    options: { timeout: { type: "string" } },
    maxPositionals: SERVICES.length,
  });
  if (parsed === null) return;
  const startedAt = Date.now();
  const stacks = await waitForStacks(
    resolve(process.cwd()),
    readServices(parsed.positionals),
    readTimeout(parsed.values.timeout),
  );
  printStacks(stacks, Date.now() - startedAt);
}

void main()
  .catch((error: unknown) => {
    logger.error(error instanceof Error ? error.message : toLogValue(error));
    process.exitCode = 1;
  })
  .finally(() => process.exit());
