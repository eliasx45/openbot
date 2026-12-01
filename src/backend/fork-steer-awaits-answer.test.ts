// Fork (docs/fork/FEATURES.md #TBD, "A message steers in once a silent turn answers"). 1 Dec 2026, 14:19:
// Kizaru (Antigravity, Gemini 4 Neon high) showed nothing for 48 s; Devin's message to him came back to the
// queue as "Not steered" after the 10 s steer wait, and stayed there when the model answered. The ACP client
// now fails that quick try with its own error, and a patient try (the queue's background try) waits for the
// first update and steers. Drives the real Antigravity client over the fake `antigravity-steer` agent.
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readJsonl, startThread, stopClients } from "../../scripts/provider-fakes/host";
import type { AgentClient } from "./agent-client";
import { runCauseEffect } from "./effect-boundary";
import { type AppServerNotification, getRecord, getString, isRecord } from "./protocol";
import { NO_PROVIDER_CREDENTIALS, requireProviderDriver } from "./provider-drivers";
import { STEER_WAITS_FOR_FIRST_UPDATE, SteerAwaitsAnswerError, steerAwaitsAnswer } from "./steer-awaits-answer";

const FAKE_AGENT = resolve(import.meta.dirname, "../../scripts/provider-fakes/agents/antigravity-steer.ts");
const roots: string[] = [];
const clients: AgentClient[] = [];

afterEach(async () => {
  await stopClients(clients.splice(0));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function openSilentAntigravity() {
  const root = await mkdtemp(join(tmpdir(), "openbot-steer-awaits-answer-"));
  roots.push(root);
  process.env.GEMINI_HOME = join(root, "gemini");
  const release = join(root, "release", "first-update");
  await mkdir(join(root, "release"), { recursive: true });
  const executable = join(root, "bin", "antigravity");
  const log = join(root, "agent.jsonl");
  // The fake imports its helper without an extension, which bun resolves (vitest runs on node).
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(
    executable,
    [
      "#!/bin/sh",
      `export FAKE_LOG=${JSON.stringify(log)}`,
      `export FAKE_FIRST_UPDATE_RELEASE=${JSON.stringify(release)}`,
      `exec bun ${JSON.stringify(FAKE_AGENT)} "$@"`,
      "",
    ].join("\n"),
  );
  await chmod(executable, 0o755);
  const client = requireProviderDriver("antigravity").createClient(
    { executable, version: "1.5.4", source: "managed" },
    10_000,
    NO_PROVIDER_CREDENTIALS,
  );
  clients.push(client);
  client.start();
  const thread = await startThread(client, { cwd: root });
  let reply = "";
  const done = new Promise<{ reply: string; status: string | null }>((finish) => {
    const listener = (notification: AppServerNotification) => {
      if (getString(notification.params, "threadId") !== thread) return;
      if (notification.method === "item/completed" && isRecord(notification.params))
        reply += getString(notification.params.item, "text") ?? "";
      if (notification.method !== "turn/completed") return;
      client.off("notification", listener);
      finish({ reply, status: getString(getRecord(notification.params, "turn"), "status") });
    };
    client.on("notification", listener);
  });
  const response = await runCauseEffect(
    client.request(
      "turn/start",
      { threadId: thread, input: [{ type: "text", text: "slow start", text_elements: [] }] },
      (value) => value,
    ),
  );
  const turnId = getString(getRecord(response, "turn"), "id") ?? "";
  await vi.waitFor(
    async () => {
      if (!(await readJsonl<{ event: string }>(log)).some((entry) => entry.event === "prompt"))
        throw new Error("The fake agent got no prompt.");
    },
    { timeout: 10_000, interval: 25 },
  );
  const steer = (text: string, patient: boolean) =>
    runCauseEffect(
      client.request(
        "turn/steer",
        {
          threadId: thread,
          expectedTurnId: turnId,
          clientUserMessageId: `delivery-${text}`,
          input: [{ type: "text", text, text_elements: [] }],
          ...(patient ? { [STEER_WAITS_FOR_FIRST_UPDATE]: true } : {}),
        },
        (value) => getString(value, "turnId"),
      ),
    );
  const interrupt = () =>
    runCauseEffect(client.request("turn/interrupt", { threadId: thread, turnId }, (value) => value));
  return { turnId, done, steer, interrupt, release: () => writeFile(release, ""), log };
}

describe("a steer into a turn that has not answered yet", () => {
  it("fails the quick try with SteerAwaitsAnswerError, and a patient try steers at the first update", async () => {
    const run = await openSilentAntigravity();
    let patientSettled = false;
    const patient = run.steer("from Devin", true).finally(() => {
      patientSettled = true;
    });
    // The quick try gives up after 10 s of silence; the patient try is still waiting then.
    const quick = await run.steer("from Devin", false).then(
      () => null,
      (error: unknown) => error,
    );
    expect(quick).toBeInstanceOf(SteerAwaitsAnswerError);
    expect(steerAwaitsAnswer(quick)).toBe(true);
    expect(patientSettled).toBe(false);
    const before = await readJsonl<{ event: string; steer?: boolean }>(run.log);
    expect(before.filter((entry) => entry.event === "prompt" && entry.steer)).toHaveLength(0);
    await run.release();
    await expect(patient).resolves.toBe(run.turnId);
    const finished = await run.done;
    expect(finished.status).toBe("completed");
    expect(finished.reply).toMatch(/steered: from Devin/u);
  }, 30_000);

  it("ends a patient try when the turn stops before its first update", async () => {
    const run = await openSilentAntigravity();
    const patient = run.steer("late", true).then(
      () => null,
      (error: unknown) => error,
    );
    // A stop ends the wait at once; the queue then takes the message back and starts it as the next turn.
    await run.interrupt();
    // No 3-minute hang on the first-update limit (the test would time out first).
    const outcome = await patient;
    expect(outcome).toBeInstanceOf(Error);
    expect(steerAwaitsAnswer(outcome)).toBe(false);
  }, 30_000);
});

describe("steerAwaitsAnswer", () => {
  it("finds the error inside wrapping causes", () => {
    const wrapped = { cause: { cause: new SteerAwaitsAnswerError() } };
    expect(steerAwaitsAnswer(wrapped)).toBe(true);
    expect(steerAwaitsAnswer(new Error("Steer target changed."))).toBe(false);
    expect(steerAwaitsAnswer(null)).toBe(false);
  });
});
