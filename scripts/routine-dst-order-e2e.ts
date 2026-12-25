import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { RoutineSchedule } from "@openbot/contracts/ipc";
import { redactText } from "@openbot/logging";
import { AgentRoutineStore } from "../src/backend/agent-routine-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";

const interval: RoutineSchedule = {
  kind: "interval",
  amount: 20,
  unit: "minutes",
  anchorAt: "2026-11-01T05:00:00.000Z",
};
const list: RoutineSchedule = { kind: "custom", expression: "0,20,40 * * * *" };
const daily = (time: string): RoutineSchedule => ({ kind: "daily", time });
const ny = "America/New_York";
const lordHowe = "Australia/Lord_Howe";
const casey = "Antarctica/Casey";

function transition(timezone: string, date: string) {
  const instant = (clock: string, offset = 0) => {
    const utc = Date.parse(`${date}T${clock}:00Z`) + offset * 86_400_000;
    return new Date(utc).toISOString();
  };
  return (
    name: string,
    from: string,
    next: string,
    schedule: RoutineSchedule = { kind: "custom", expression: "*/20 * * * *" },
    days = 0,
  ) => ({
    name,
    timezone,
    after: instant(from),
    expected: instant(next, days),
    schedule,
  });
}

const fall = transition(ny, "2026-11-01");
const spring = transition(ny, "2026-03-08");
const halfHour = transition(lordHowe, "2026-04-04");
const threeHours = transition(casey, "2023-03-08");
const matrix = [
  transition(ny, "2026-10-14")("ordinary-date", "05:30", "05:40"),
  fall("ny-first-occurrence", "05:30", "05:40"),
  fall("ny-second-occurrence", "06:30", "06:40"),
  fall("ny-first-minute-list", "05:30", "05:40", list),
  fall("ny-second-minute-list", "06:30", "06:40", list),
  fall("ny-strict-after-first", "05:40", "06:00"),
  fall("ny-strict-after-second", "06:40", "07:00"),
  fall("ny-daily-second-occurrence", "05:30", "06:20", daily("01:20")),
  fall("ny-before-fold", "04:50", "05:00"),
  spring("ny-spring-forward", "06:50", "07:00"),
  spring("ny-spring-missing-daily-time", "05:00", "06:20", daily("02:20"), 1),
  halfHour("lord-howe-first-minute-list", "14:35", "14:50", { kind: "custom", expression: "30,50 1 * * *" }),
  halfHour("lord-howe-end-first-occurrence", "14:45", "15:10"),
  halfHour("lord-howe-second-occurrence", "15:05", "15:10"),
  threeHours("casey-first-occurrence", "14:30", "14:40"),
  threeHours("casey-end-first-occurrence", "15:50", "16:00"),
  threeHours("casey-earlier-wall-hour", "15:50", "16:20", daily("00:20")),
  threeHours("casey-second-occurrence", "16:30", "16:40"),
  fall("interval-across-fold", "05:40", "06:00", interval),
  fall("interval-before-anchor", "04:30", "05:00", interval),
];

const sandbox = await mkdtemp(join(tmpdir(), "openbot-routine-dst-order-"));
async function withStore<T>(read: (store: AgentRoutineStore) => T) {
  const database = new OpenBotDatabase(sandbox);
  try {
    await runCauseEffect(database.initialize());
    return read(new AgentRoutineStore(database));
  } finally {
    database.close();
  }
}

async function inspectSchedule() {
  const records = await withStore((store) =>
    matrix.map(({ schedule, name, timezone, after, expected }) => {
      const { id, trigger } = store.create(
        {
          timezone,
          schedule,
          name,
          agentId: name,
          active: true,
          instruction: "Check the scheduled time.",
        },
        new Date(after),
      );
      return { id, name, timezone, after, expected, created: trigger.nextRunAt };
    }),
  );
  return withStore((store) =>
    records.map(({ id, ...record }) => {
      const persisted = store.get(record.name, id)?.trigger.nextRunAt ?? null;
      const passed = [persisted, record.created].every((time) => time === record.expected);
      return { ...record, persisted, passed };
    }),
  );
}

let results: Awaited<ReturnType<typeof inspectSchedule>> = [];
let failure: string | null = null;
try {
  results = await inspectSchedule();
  const wrong = results.flatMap(({ passed, name }) => (passed ? [] : [name]));
  if (wrong.length) failure = `Unexpected scheduled times: ${wrong.join(", ")}`;
} catch (error) {
  failure = redactText(error instanceof Error ? error.message : String(error)).replaceAll(sandbox, "[private-root]");
} finally {
  await rm(sandbox, { force: true, recursive: true });
}

const out = resolve(import.meta.dirname, "../.openbot-build");
await mkdir(out, { recursive: true });
const path = join(out, "routine-dst-order-e2e.json");
await writeFile(path, `${JSON.stringify({ passed: failure === null, failure, results }, null, 2)}\n`);
process.stdout.write(`${path}\n`);
if (failure !== null) {
  process.stderr.write(`${failure}\n`);
  process.exitCode = 1;
}
