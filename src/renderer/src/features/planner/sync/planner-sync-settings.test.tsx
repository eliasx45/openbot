// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Settings › Sync.
import type { PlannerSyncStatus } from "@openbot/contracts/planner-sync";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { mockPlannerSync, samplePlannerSyncStatus } from "../../../preview/mock-planner-sync";
import { type PlannerSyncPort, SettingsSyncTab } from "./SettingsSyncTab";

function port(status: PlannerSyncStatus = samplePlannerSyncStatus()): PlannerSyncPort & { calls: string[] } {
  const calls: string[] = [];
  const sync = mockPlannerSync(status);
  const log = <T,>(name: string, input: unknown, run: () => T): T => {
    calls.push(`${name} ${JSON.stringify(input ?? null)}`);
    return run();
  };
  const plannerSync: PlannerSyncPort["plannerSync"] = {
    status: () => sync.status(),
    configure: (input) => log("configure", input, () => sync.configure(input)),
    syncNow: (input) => log("syncNow", input, () => sync.syncNow(input)),
    requestAccess: (input) => log("requestAccess", input, () => sync.requestAccess(input)),
    connectGoogle: () => log("connectGoogle", null, () => sync.connectGoogle()),
    removeSource: (input) => log("removeSource", input, () => sync.removeSource(input)),
  };
  const agent: PlannerSyncPort["agent"] = { onScopedEvent: () => () => undefined };
  return { calls, plannerSync, agent };
}

describe("Settings › Sync", () => {
  it("shows a calendar turned off at once, with one change sent (a status update starts no loop)", async () => {
    const ports = port();
    render(() => <SettingsSyncTab port={ports} />);
    const toggle = await screen.findByRole("switch", { name: "Show Work" });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(ports.calls.filter((call) => call.startsWith("configure"))).toEqual([
      'configure {"source":"apple-calendar","calendars":{"work":false}}',
    ]);
  });

  it("picks a colour from the dot and closes the swatches", async () => {
    const ports = port();
    render(() => <SettingsSyncTab port={ports} />);
    const dot = await screen.findByRole("button", { name: "Colour of Work" });
    fireEvent.click(dot);
    fireEvent.click(await screen.findByRole("button", { name: "#34c759" }));
    await waitFor(() =>
      expect(ports.calls).toContain('configure {"source":"apple-calendar","colors":{"work":"#34c759"}}'),
    );
    expect(screen.queryByRole("group", { name: "Colour of Work" })).toBeNull();
    await waitFor(() => expect(dot.style.getPropertyValue("--planner-sync-dot")).toBe("#34c759"));
  });

  it("asks macOS for access only when the user turns a source on for the first time", async () => {
    const status = samplePlannerSyncStatus();
    status.sources = status.sources.map((source) =>
      source.kind === "google" ? source : { ...source, enabled: false, permission: "notDetermined", calendars: [] },
    );
    const ports = port(status);
    render(() => <SettingsSyncTab port={ports} />);
    await screen.findByText("macOS asks you once for access to your calendars.");
    expect(ports.calls.some((call) => call.startsWith("requestAccess"))).toBe(false);
    fireEvent.click(screen.getByRole("switch", { name: "Apple Calendar" }));
    await waitFor(() =>
      expect(ports.calls.filter((call) => /^(requestAccess|configure)/u.test(call))).toEqual([
        'requestAccess {"kind":"apple-calendar"}',
        'configure {"source":"apple-calendar","enabled":true}',
      ]),
    );
  });

  it("explains where to turn access back on when it is off", async () => {
    const status = samplePlannerSyncStatus();
    for (const source of status.sources) if (source.kind === "apple-reminders") source.permission = "denied";
    render(() => <SettingsSyncTab port={port(status)} />);
    expect(
      (await screen.findByText(/Reminders access is off/u)).textContent?.includes("Privacy & Security › Reminders"),
    ).toBe(true);
  });

  it("runs Sync now for one source", async () => {
    const ports = port();
    render(() => <SettingsSyncTab port={ports} />);
    const section = (await screen.findByRole("switch", { name: "Apple Calendar" })).closest("[data-sync-source]");
    const button = [...(section?.querySelectorAll("button") ?? [])].find((entry) => entry.textContent === "Sync now");
    if (!button) throw new Error("No Sync now button.");
    fireEvent.click(button);
    await waitFor(() => expect(ports.calls).toContain('syncNow {"source":"apple-calendar"}'));
  });
});
