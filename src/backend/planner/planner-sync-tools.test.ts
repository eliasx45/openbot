// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { GOOGLE_MEET_REQUEST_URL } from "@openbot/contracts/planner-sync";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../openbot-database-schema";
import { applyPlannerSchema } from "./planner-schema";
import { PlannerStore } from "./planner-store";
import { handlePlannerSyncTool, PLANNER_SYNC_TOOL_DEFINITIONS } from "./planner-sync-tools";
import { FakeEventKit } from "./sync/fake-eventkit";
import { PlannerSync } from "./sync/planner-sync";

let db: DatabaseSync;
let planner: PlannerStore;
let kit: FakeEventKit;
let sync: PlannerSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  const now = () => new Date(2026, 10, 29, 9, 0, 0);
  planner = new PlannerStore({ db: () => db, changed: () => undefined, now });
  kit = new FakeEventKit({
    calendars: [{ id: "home", title: "Home", color: "#1badf8", account: "iCloud", writable: true, isDefault: true }],
    events: [
      {
        id: "e1",
        key: "e1|2026-11-30T10:00",
        calendarId: "home",
        title: "Dentist",
        start: "2026-11-30T10:00",
        end: "2026-11-30T11:00",
        allDay: false,
        attendees: [],
        recurring: false,
      },
    ],
  });
  sync = new PlannerSync({ db: () => db, planner: () => planner, eventKit: () => kit, google: () => null, now });
});

afterEach(() => {
  sync.dispose();
  kit.dispose();
  db.close();
});

async function call(tool: string, args: unknown, agentId = "agent-ada") {
  const result = await Effect.runPromise(
    handlePlannerSyncTool(tool, args, {
      planner,
      sync,
      agentId,
      threadId: "thread-1",
      turnId: "turn-1",
      redact: (text) => text,
    }),
  );
  if (!result) throw new Error("not a sync tool");
  const first = result.contentItems[0];
  return { success: result.success, reply: JSON.parse(first && "text" in first ? first.text : "null") };
}

describe("planner sync tools", () => {
  it("are three deferred tools with small schemas", () => {
    expect(PLANNER_SYNC_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      "plan_sync_now",
      "plan_sync_status",
      "plan_add_meet_link",
    ]);
  });

  it("plan_sync_now runs what the user turned on, and says so when nothing is on", async () => {
    const empty = await call("plan_sync_now", {});
    expect(empty.reply.results).toEqual([]);
    expect(empty.reply.note).toMatch(/Settings › Sync/u);
    await sync.configure({ source: "apple-calendar", enabled: true }, { wait: false });
    const ran = await call("plan_sync_now", { source: "apple-calendar" });
    expect(ran.success).toBe(true);
    expect(ran.reply.results[0]).toMatchObject({ source: "apple-calendar", ok: true });
    expect(planner.listEvents({ from: "2026-11-30", to: "2026-11-30" }).map((event) => event.title)).toEqual([
      "Dentist",
    ]);
    expect((await call("plan_sync_now", { source: "outlook" })).success).toBe(false);
  });

  it("plan_sync_status lists the sources and never asks macOS for access", async () => {
    kit.data.access = { event: "notDetermined", reminder: "notDetermined" };
    const status = await call("plan_sync_status", {});
    expect(status.reply.sources.map((entry: { source: string }) => entry.source)).toEqual([
      "apple-calendar",
      "apple-reminders",
    ]);
    expect(status.reply.sources[0].permission).toBe("notDetermined");
    expect(kit.calls.some((entry) => entry.startsWith("requestAccess"))).toBe(false);
  });

  it("plan_add_meet_link asks before changing the user's event, and refuses a synced one", async () => {
    const made = planner.apply(
      {
        kind: "create",
        entity: "event",
        item: { title: "Review", start: "2026-11-30T13:00", end: "2026-11-30T14:00" },
      },
      { kind: "user" },
    );
    const id = made.status === "applied" ? (made.refs[0]?.id ?? "") : "";
    const pending = await call("plan_add_meet_link", { eventId: id, reason: "The user asked for a call." });
    expect(pending.reply.status).toBe("pending");
    expect(planner.event(id)?.links).toEqual([]);
    planner.decide({ proposalId: pending.reply.proposalId, approve: true });
    expect(planner.event(id)?.links).toEqual([{ kind: "url", url: GOOGLE_MEET_REQUEST_URL, title: "Google Meet" }]);

    await sync.configure({ source: "apple-calendar", enabled: true });
    const dentist = planner
      .listEvents({ from: "2026-11-30", to: "2026-11-30" })
      .find((event) => event.title === "Dentist");
    const refused = await call("plan_add_meet_link", { eventId: dentist?.id ?? "" });
    expect(refused.success).toBe(false);
  });
});
