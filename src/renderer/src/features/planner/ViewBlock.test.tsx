// Fork (docs/fork/FEATURES.md, WP-VIEWS): the note's view block and the page tabs, in the DOM, on an in-memory
// planner that runs the real view runner.
import type {
  PlannerApplyResult,
  PlannerChangedEvent,
  PlannerOp,
  PlannerTask,
  PlannerView,
} from "@openbot/contracts/planner";
import { plannerViewRun, plannerViewTemplate, runPlannerView } from "@openbot/contracts/planner-views";
import type { PlannerViewsHost } from "@openbot/ui/features/planner/planner-views-model";
import { ViewBlock } from "@openbot/ui/features/planner/ViewBlock";
import { ViewTabs } from "@openbot/ui/features/planner/ViewTabs";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";

const TODAY = "2026-11-30";
const AT = "2026-11-29T09:00:00.000Z";

function task(index: number): PlannerTask {
  return {
    id: `t${index}`,
    title: `Task ${index}`,
    status: "todo",
    priority: 0,
    due: { date: TODAY },
    tags: [],
    order: index,
    owner: { kind: "user" },
    assignees: [],
    drafts: [],
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: AT,
    updatedAt: AT,
  };
}

function host(count: number) {
  let tasks = Array.from({ length: count }, (_, index) => task(index));
  const view: PlannerView = {
    ...plannerViewTemplate("today"),
    id: "v-today",
    name: "Today",
    scope: "global",
    order: 1,
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: AT,
    updatedAt: AT,
  };
  const listeners = new Set<(event: PlannerChangedEvent) => void>();
  const ops: PlannerOp[] = [];
  const result: PlannerApplyResult = {
    status: "applied",
    change: {
      id: "c1",
      seq: 1,
      at: AT,
      actor: { kind: "user" },
      groupId: "g",
      op: { kind: "batch", ops: [] },
      inverse: { kind: "batch", ops: [] },
      summary: "",
      refs: [],
      undoable: true,
    },
    refs: [],
  };
  const value: PlannerViewsHost = {
    listViews: async () => [view],
    runView: async (input) => {
      if (input.id !== view.id)
        return {
          viewId: input.id ?? null,
          missing: true,
          today: TODAY,
          total: 0,
          groups: [],
          rows: [],
          offset: 0,
          more: false,
        };
      const run = runPlannerView(input.view ?? view, { tasks }, { today: TODAY });
      return plannerViewRun(run, { viewId: view.id, offset: input.offset, limit: input.limit });
    },
    apply: async (op) => {
      ops.push(op);
      if (op.kind === "complete")
        tasks = tasks.map((entry) => (entry.id === op.id ? { ...entry, status: op.done ? "done" : "todo" } : entry));
      return result;
    },
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    today: () => TODAY,
  };
  return { host: value, ops };
}

afterEach(() => vi.useRealTimers());

describe("the view block", () => {
  it("shows 5 rows, View more adds 15, Show less goes back, ticking completes the task", async () => {
    const { host: planner, ops } = host(40);
    const sound = vi.fn();
    render(() => (
      <ViewBlock
        host={planner}
        viewId="v-today"
        agents={[]}
        onOpenItem={() => undefined}
        onOpenView={() => undefined}
        onCompleteSound={sound}
      />
    ));
    const boxes = () => screen.queryAllByRole("checkbox");
    await waitFor(() => expect(boxes()).toHaveLength(5));
    expect(screen.getByRole("button", { name: "Open as full page" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "View more (35)" }));
    await waitFor(() => expect(boxes()).toHaveLength(20));
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    await waitFor(() => expect(boxes()).toHaveLength(5));
    const box = screen.getByRole("checkbox", { name: "Complete Task 0" });
    fireEvent.click(box);
    await waitFor(() => expect(ops).toContainEqual({ kind: "complete", id: "t0", done: true }));
    expect(sound).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: "Complete Task 0" })).toHaveProperty("checked", true),
    );
  });

  it("says when its view was deleted", async () => {
    const { host: planner } = host(3);
    render(() => (
      <ViewBlock
        host={planner}
        viewId="gone"
        title="Old view"
        agents={[]}
        onOpenItem={() => undefined}
        onOpenView={() => undefined}
      />
    ));
    await waitFor(() => expect(screen.getByText(/This view was deleted \(Old view\)/u)).toBeTruthy());
  });
});

describe("the tabs", () => {
  it("shows Save, Save as new and Revert only while the chosen tab has temporary edits", () => {
    const onSave = vi.fn();
    const onSelect = vi.fn();
    const props = {
      defaultLabel: "All",
      tabs: [{ id: "a", name: "Mine", icon: "sun" }],
      onSelect,
      onAdd: () => undefined,
      onRename: () => undefined,
      onDuplicate: () => undefined,
      onDelete: () => undefined,
      onSave,
      onSaveAsNew: () => undefined,
      onRevert: () => undefined,
    };
    const clean = render(() => <ViewTabs {...props} active="a" dirty={false} />);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    clean.unmount();
    render(() => <ViewTabs {...props} active="a" dirty />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Revert to the saved view" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });
});
