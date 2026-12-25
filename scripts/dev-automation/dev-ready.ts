import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { connectToDevApp } from "./cdp-client";
import { isMainAppUrl } from "./page-url";
import { verifyRecordedProcess } from "./registry-files";
import type { DevStackProcess, DevStackRecord, DevStackService } from "./stack-registry";

const REPLY_LIMIT_MS = 2_000;
const WINDOW_LIMIT_MS = 5_000;

const silentLogger = createOpenBotLogger("dev-ready", () => undefined);

export type DevServiceState = "no-reply" | "no-window" | "ready";

export type DevAppService = Extract<DevStackService, "app" | "test-client">;

export function isDevAppService(service: DevStackService): service is DevAppService {
  return service === "app" || service === "test-client";
}

export function devStackPort(record: DevStackRecord, name: string): number | null {
  return record.ports.find((entry) => entry.name === name)?.port ?? null;
}

async function reply(url: string): Promise<Response | null> {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(REPLY_LIMIT_MS) });
  } catch {
    return null;
  }
}

async function repliesOk(url: string): Promise<DevServiceState> {
  const response = await reply(url);
  await response?.body?.cancel();
  return response?.ok ? "ready" : "no-reply";
}

function pageUrls(targets: unknown): string[] | null {
  if (!Array.isArray(targets)) return null;
  return targets
    .filter(isDynamicRecord)
    .filter((target) => target.type === "page")
    .flatMap((target) => (isString(target.url) ? [target.url] : []));
}

async function readPageUrls(debugPort: number): Promise<string[] | null> {
  const response = await reply(`http://127.0.0.1:${debugPort}/json/list`);
  return response?.ok ? pageUrls(await response.json().catch(() => null)) : null;
}

async function windowShowsControls(debugPort: number, rendererPort: number, ownerPid: number): Promise<boolean> {
  try {
    const session = await connectToDevApp(debugPort, silentLogger, { expectedRendererPort: rendererPort, ownerPid });
    try {
      return (await session.page.getByRole("button").count()) > 0;
    } finally {
      await session.close();
    }
  } catch {
    return false;
  }
}

async function settlesTrueWithin(work: Promise<boolean>, milliseconds: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<boolean>((settle) => {
    timer = setTimeout(() => settle(false), milliseconds);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function readAppState(record: DevStackRecord, service: DevAppService): Promise<DevServiceState> {
  const debugPort = devStackPort(record, `${service}-debug`);
  const rendererPort = devStackPort(record, `${service}-renderer`);
  const owner = record.processes.find((entry) => entry.name === service);
  if (debugPort === null || rendererPort === null || !owner) return "no-reply";
  const urls = await readPageUrls(debugPort);
  if (urls === null) return "no-reply";
  if (!urls.some((url) => isMainAppUrl(url, rendererPort))) return "no-window";
  const usable = await settlesTrueWithin(windowShowsControls(debugPort, rendererPort, owner.pid), WINDOW_LIMIT_MS);
  return usable ? "ready" : "no-window";
}

export async function readDevServiceState(record: DevStackRecord, service: DevStackService): Promise<DevServiceState> {
  if (isDevAppService(service)) return readAppState(record, service);
  if (service === "api") return repliesOk(`http://127.0.0.1:${devStackPort(record, "api")}/health/live`);
  if (service === "remote") return repliesOk(`http://127.0.0.1:${devStackPort(record, "signal-health")}/health/ready`);
  return repliesOk(`http://localhost:${devStackPort(record, "storybook")}/index.json`);
}

export function stoppedDevService(record: DevStackRecord): DevStackProcess | null {
  return (
    record.processes.find((entry) => entry.name !== "storybook" && verifyRecordedProcess(entry) === "gone") ?? null
  );
}
