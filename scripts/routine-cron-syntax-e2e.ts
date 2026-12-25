import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ChannelRoutine, Routine } from "@openbot/contracts/ipc";
import { RoutineInputError } from "@openbot/team-client/routine-schedule";
import { ChannelRoutineStore } from "../src/backend/channel-routine-store";
import { ChannelStore } from "../src/backend/channel-store";
import { databaseRows, requiredStringColumn } from "../src/backend/database/database-rows";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { fixtureText, openFixture } from "./routine-scheduler-fixture";

const ROOT = resolve(import.meta.dirname, "..");
const clock = new Date(Date.UTC(2035, 0, 1, 0, 1));
const firstDue = "2035-01-01T00:10:00.000Z";
const alternate = "10,30 * * * *";
const RELEASED_NEXT_RUN: Record<string, string> = {
  "*/10/garbage * * * *": "2035-01-01T00:20:00.000Z",
  ",10 * * * *": "2035-01-01T01:00:00.000Z",
  "/10 * * * *": "2035-01-01T01:00:00.000Z",
  "-10/10 * * * *": "2035-01-01T01:00:00.000Z",
  "0-/10 * * * *": "2035-01-01T01:00:00.000Z",
  "0x5 * * * *": "2035-01-01T01:05:00.000Z",
  "1e1 * * * *": "2035-01-01T01:10:00.000Z",
  "+5 * * * *": "2035-01-01T01:05:00.000Z",
  "5.0 * * * *": "2035-01-01T01:05:00.000Z",
  "0-0x32/10 * * * *": "2035-01-01T00:20:00.000Z",
  "*/1e1 * * * *": "2035-01-01T00:20:00.000Z",
  "0,+10 * * * *": "2035-01-01T01:00:00.000Z",
  "0 1.0 * * *": "2035-01-01T01:00:00.000Z",
};
const INVALID = Object.keys(RELEASED_NEXT_RUN);
const VALID = ["*/10 * * * *", "0,10 * * * *", "0-50/10 * * * *", "00-50/010 * * * *"];
const SOURCES = [
  "scripts/routine-cron-syntax-e2e.ts",
  "scripts/routine-due-revalidation-e2e.ts",
  "scripts/routine-scheduler-fixture.ts",
  "src/backend/routine-store.ts",
  "src/backend/agent-routine-store.ts",
  "src/backend/channel-routine-store.ts",
  "src/backend/channel-store.ts",
  "src/backend/routine-tables.ts",
  "packages/contracts/src/ipc-channel-routines.ts",
  "packages/contracts/src/ipc-chat-channels.ts",
  "src/backend/agent/routine-scheduler.ts",
  "src/backend/mailbox-store.ts",
  "src/backend/openbot-database.ts",
  "packages/team-client/src/routine-schedule.ts",
];

type Fixture = Awaited<ReturnType<typeof openFixture>>;
type Owner = "agent" | "channel";
const operations = ["create", "update", "record create", "record update"] as const;
type Operation = (typeof operations)[number];
type Scenario = { expression: string; action: Operation | "valid" | "released stored" };

function* scenarios(): Generator<Scenario> {
  for (const expression of INVALID) {
    for (const action of operations) yield { action, expression };
  }
  for (const expression of VALID) yield { action: "valid", expression };
  for (const expression of INVALID) yield { action: "released stored", expression };
}

const custom = (expression: string) => ({ kind: "custom", expression }) as const;
const initial = {
  instruction: "List the next scheduled checks.",
  name: "Schedule review",
  timezone: "UTC",
  active: true,
};

function createScheduleChannel(database: Fixture["database"]) {
  const store = new ChannelStore(database);
  const channel = store.create("schedule-checks", {
    leadAgentId: null,
    members: [],
    instructions: initial.instruction,
    title: "Scheduled tasks",
    name: "Schedule checks",
  });
  store.commit("add-schedule-checks", { channel, messages: [], assignments: [], tasks: [] });
  assert.ok(store.exists(channel.id));
  const saved = store.get(channel.id);
  assert.equal(saved.name, channel.name);
  return saved.id;
}

function domain(host: Fixture, owner: Owner) {
  const { database, runs, agentId } = host;
  const channelId = createScheduleChannel(database);
  const channelRuns = new ChannelRoutineStore(database);
  const isChannel = owner === "channel";
  const store = isChannel ? channelRuns : runs;
  const id = isChannel ? channelId : agentId;

  function create(expression: string) {
    const data = { ...initial, schedule: custom(expression) };
    return isChannel ? channelRuns.create({ ...data, channelId }, clock) : runs.create({ ...data, agentId }, clock);
  }

  function update(
    routineId: string,
    patch: { name?: string; instruction?: string; schedule?: ReturnType<typeof custom> },
  ) {
    const change = { ...patch, routineId };
    return isChannel ? channelRuns.update({ ...change, channelId }, clock) : runs.update({ ...change, agentId }, clock);
  }

  function save(expression: string, routineId?: string, name = initial.name) {
    const trigger = { kind: "schedule", schedule: custom(expression) } as const;
    return store.saveRecord(id, routineId, { ...initial, name, trigger }, clock);
  }

  async function restore(expression: string) {
    const saved = create("*/10 * * * *");
    const sql = isChannel
      ? "UPDATE projection_channel_routine_triggers SET schedule_json = ? WHERE routine_id = ?"
      : "UPDATE projection_routine_triggers SET schedule_json = ? WHERE routine_id = ?";
    database.connection.prepare(sql).run(JSON.stringify(custom(expression)), saved.id);
    database.close();
    await runCauseEffect(database.initialize());
    const loaded = store.list(id).find((candidate) => candidate.id === saved.id);
    assert.ok(loaded);
    assert.equal(loaded.trigger.id, saved.trigger.id);
    assert.deepEqual(loaded.trigger.schedule, custom(expression));
    assert.equal(loaded.trigger.nextRunAt, firstDue);
    return loaded;
  }

  return {
    create,
    update,
    save,
    restore,
    owner,
    host,
    channelRuns,
    list: () => store.list(id),
    get: (routineId: string) => store.get(id, routineId),
  };
}

type Domain = ReturnType<typeof domain>;
function describe({ id, name, instruction, active, timezone, trigger }: ChannelRoutine | Routine) {
  return { id, name, instruction, active, timezone, trigger };
}

type Summary = ReturnType<typeof describe>;
interface Result {
  name: string;
  passed: boolean;
  error?: string;
  teardown: { closed: boolean; removed: boolean; error?: string };
  rejected?: boolean;
  rejection?: { name: string; message: string; domainError: boolean };
  unchanged?: boolean;
  attemptedWriteCount?: number;
  persistedBefore?: string;
  persistedAfter?: string;
  routinesBefore?: Summary[];
  routinesAfter?: Summary[];
  loaded?: Summary;
  edited?: Summary;
  delivered?: { deliveryId: string; runId: string; nextRunAt: string; scheduledFor: string };
}

const roots = new Set<string>();
const details = (cause: unknown) =>
  fixtureText(cause instanceof Error ? cause.message : String(cause), roots).slice(0, 8192);
const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

function snapshot(test: Domain) {
  const sql = test.host.database.connection;
  const data = [];
  const names = sql.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
  for (const row of databaseRows(names.all())) {
    const table = requiredStringColumn(row, "name");
    const query = sql.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`);
    const rows = databaseRows(query.all())
      .map((record) => JSON.stringify(record))
      .sort();
    data.push({ table, rows });
  }
  const routines = test.list().map(describe);
  const count = sql.prepare("SELECT total_changes() AS count").get()?.count;
  assert.ok(typeof count === "number");
  const raw = JSON.stringify(data);
  return { raw, count, routines, hash: digest(raw) };
}

function checkRejection(test: Domain, row: Result, expression: string, action: Operation) {
  const id = action.endsWith("update") ? test.create("*/10 * * * *").id : undefined;
  const before = snapshot(test);
  row.persistedBefore = before.hash;
  row.routinesBefore = before.routines;
  row.rejected = false;
  try {
    const name = "Must not persist";
    switch (action) {
      case "create":
        test.create(expression);
        break;
      case "update":
        assert.ok(id);
        test.update(id, { name, schedule: custom(expression) });
        break;
      default:
        test.save(expression, id, name);
    }
  } catch (reason) {
    row.rejected = true;
    row.rejection = {
      domainError: reason instanceof RoutineInputError,
      name: reason instanceof Error ? reason.name : "Non-error",
      message: details(reason),
    };
  }
  const after = snapshot(test);
  row.routinesAfter = after.routines;
  row.persistedAfter = after.hash;
  row.attemptedWriteCount = after.count - before.count;
  row.unchanged = after.raw === before.raw;
  assert.equal(
    row.rejected,
    true,
    test.owner === "channel"
      ? "Invalid schedule must be rejected by the channel domain store."
      : "Invalid schedule must be rejected by the domain store.",
  );
  assert.equal(row.rejection?.domainError, true, "Rejection must be a RoutineInputError.");
  assert.equal(row.unchanged, true, "Rejected input must leave all stored data unchanged.");
  assert.equal(row.attemptedWriteCount, 0, "Rejected input must not attempt database writes.");
}

async function checkDelivery(test: Domain, row: Result, routine: Summary, nextRunAt: string) {
  const { agentId, mailbox, runs, scheduler, errors } = test.host;
  const scheduledFor = routine.trigger.nextRunAt;
  assert.equal(scheduledFor, firstDue);
  for (let pass = 0; pass < 2; pass++) {
    await runCauseEffect(scheduler.processDue(new Date(scheduledFor)));
    const executions = runs.listRuns(agentId, routine.id);
    const deliveries = mailbox
      .taskRoutineDeliveries(agentId)
      .filter(({ sender }) => sender.kind === "routine" && sender.routineId === routine.id);
    assert.deepEqual([executions.length, deliveries.length], [1, 1]);
    const [run] = executions;
    assert.ok(run?.deliveryId);
    assert.deepEqual(
      { scheduledFor: run.scheduledFor, instruction: run.instruction, text: deliveries[0]?.text },
      { scheduledFor, instruction: routine.instruction, text: routine.instruction },
    );
    assert.ok(mailbox.queuedDeliveryIds(agentId).includes(run.deliveryId));
    assert.equal(test.get(routine.id)?.trigger.nextRunAt, nextRunAt);
    const delivered: Result["delivered"] = { scheduledFor, nextRunAt, runId: run.id, deliveryId: run.deliveryId };
    if (row.delivered) assert.deepEqual(delivered, row.delivered);
    row.delivered = delivered;
  }
  assert.deepEqual(errors, []);
}

async function checkReleased(test: Domain, row: Result, expression: string) {
  const existing = await test.restore(expression);
  row.loaded = describe(existing);
  const patch = { name: "Edited legacy cron", instruction: "Edited synthetic instruction" };
  const changed = test.update(existing.id, patch);
  row.edited = describe(changed);
  assert.equal(changed.name, patch.name);
  assert.equal(changed.instruction, patch.instruction);
  assert.deepEqual(changed.trigger, existing.trigger);
  assert.deepEqual(test.get(existing.id), changed);
  if (test.owner === "channel") {
    const due = test.channelRuns.due(new Date(firstDue));
    assert.equal(due.length, 1);
    assert.equal(due[0]?.routine.id, existing.id);
    assert.deepEqual(due[0]?.schedule, existing.trigger.schedule);
    return;
  }
  const expected = RELEASED_NEXT_RUN[expression];
  assert.ok(expected, "Each released stored case needs its next run.");
  await checkDelivery(test, row, changed, expected);
}

async function checkValid(test: Domain, row: Result, expression: string) {
  const created = test.create(expression);
  const revised = test.update(created.id, { schedule: custom(alternate) });
  const restored = test.update(revised.id, { schedule: custom(expression) });
  assert.deepEqual(test.get(restored.id), restored);
  assert.equal(restored.trigger.nextRunAt, firstDue);
  row.loaded = describe(restored);
  if (test.owner === "agent") {
    const next = expression === "0,10 * * * *" ? "2035-01-01T01:00:00.000Z" : "2035-01-01T00:20:00.000Z";
    await checkDelivery(test, row, restored, next);
    return;
  }
  const record = test.save(expression);
  const edit = test.save(alternate, record.id);
  assert.equal(edit.id, record.id);
  const read = test.get(record.id);
  assert.ok(read);
  assert.deepEqual(read.trigger.schedule, custom(alternate));
  row.edited = describe(read);
}

async function run(owner: Owner, { action, expression }: Scenario) {
  const name = `${owner === "channel" ? "channel " : ""}${action}: ${expression}`;
  const row: Result = { name, passed: false, teardown: { removed: false, closed: false } };
  let root: string | undefined;
  let host: Fixture | undefined;
  try {
    root = await mkdtemp(join(tmpdir(), "openbot-cron-syntax-"));
    roots.add(root);
    host = await openFixture(root);
    const test = domain(host, owner);
    if (action === "valid") await checkValid(test, row, expression);
    else if (action === "released stored") await checkReleased(test, row, expression);
    else checkRejection(test, row, expression, action);
    const integrity = host.database.connection.prepare("PRAGMA quick_check").get();
    assert.equal(integrity?.quick_check, "ok");
    row.passed = true;
  } catch (reason) {
    row.error = details(reason);
  } finally {
    try {
      host?.close();
      row.teardown.closed = true;
    } catch (reason) {
      row.teardown.error = details(reason);
    }
    try {
      if (root) {
        await rm(root, { force: true, recursive: true });
        await assert.rejects(stat(root), { code: "ENOENT" });
      }
      row.teardown.removed = true;
    } catch (reason) {
      row.teardown.error = details(reason);
    }
    row.passed &&= row.teardown.closed && row.teardown.removed;
  }
  process.stdout.write(`${row.passed ? "PASS" : "FAIL"} ${name}\n`);
  return row;
}

const argument = process.argv.find((arg) => arg.startsWith("--phase="))?.substring(8) ?? "before";
const phase = /^[a-zA-Z0-9_-]+$/.test(argument) ? argument : "invalid-phase";
const sources: { path: string; sha256: string }[] = [];
const cases: Result[] = [];
let fatal: string | undefined;
try {
  assert.notEqual(phase, "invalid-phase", "Phase must be a folder name.");
  for (const path of SOURCES) sources.push({ path, sha256: digest(await readFile(join(ROOT, path))) });
  for (const scenario of scenarios()) {
    cases.push(await run("channel", scenario));
    cases.push(await run("agent", scenario));
  }
} catch (reason) {
  fatal = details(reason);
}

const expectedCases = (VALID.length + INVALID.length * (1 + operations.length)) * 2;
const passed = !fatal && cases.length === expectedCases && cases.every((result) => result.passed);
const report = { phase, passed, fatal, sources, expectedCases, cases };
const directory = join(".openbot-build", "routine-cron-syntax-e2e", phase);
await mkdir(join(ROOT, directory), { recursive: true });
const output = join(directory, "report.json");
const json = fixtureText(JSON.stringify(report, null, 2), roots);
await writeFile(join(ROOT, output), json.concat("\n"), { mode: 0o600 });
process.stdout.write(`${passed ? "PASS" : "FAIL"}: ${output}\n`);
if (!passed) process.exitCode = 1;
