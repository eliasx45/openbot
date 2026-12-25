import { join } from "node:path";
import { redactText } from "@openbot/logging";
import { app, BrowserWindow } from "electron";
import type { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";

export { argument, fixturePaths, listenOnLoopback, writeFixtureReport } from "./electron-fixture";

export async function launchFixture(root: string, start: () => Promise<void>) {
  try {
    app.setPath("userData", join(root, "profile"));
    app.setPath("sessionData", join(root, "session"));
    if (process.platform === "darwin") app.setActivationPolicy("accessory");
    await start();
  } catch (error) {
    process.stderr.write(`${redactText(String(error))}\n`);
    app.exit(1);
  }
}

export function hiddenFixtureWindow(width = 1024, height = 768, opacity?: number) {
  return new BrowserWindow({
    width,
    height,
    ...(opacity === undefined ? {} : { opacity }),
    show: false,
    focusable: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
}

export function fixtureProgress(runId: string) {
  const cases: string[] = [];
  let active = "entry";
  function send(update: { status: "passed"; case: string } | { status: "running"; phase: string }) {
    process.stdout.write(`${JSON.stringify({ runId, ...update })}\n`);
  }
  return {
    cases,
    currentPhase: () => active,
    phase(name: string) {
      active = name;
      send({ phase: name, status: "running" });
    },
    recordCases(...labels: string[]) {
      for (const label of labels) {
        cases.push(label);
        send({ case: label, status: "passed" });
      }
    },
  };
}

export async function destroyFixture(browser: BrowserHost | undefined, window: BrowserWindow | undefined) {
  if (browser) await runCauseEffect(browser.destroy());
  if (window?.isDestroyed() === false) window.destroy();
}

export function controlStarted(host: BrowserHost, callId: string) {
  return new Promise<void>((resolve) => {
    const stop = host.onControlChanged(({ sessions }) => {
      for (const session of sessions) {
        if (session.callId !== callId || session.phase !== "acting") continue;
        stop();
        resolve();
        return;
      }
    });
  });
}
