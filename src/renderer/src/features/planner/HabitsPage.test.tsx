// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Habits and Analytics pages' parts.
import { AnalyticsPage } from "@openbot/ui/features/planner/AnalyticsPage";
import { HabitsPage, type HabitsPageProps } from "@openbot/ui/features/planner/HabitsPage";
import { habitListRows, habitStripDays } from "@openbot/ui/features/planner/habits-model";
import { repeatEditorRule } from "@openbot/ui/features/planner/RepeatEditor";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureHabits, fixtureManyHabits, fixtureMonthStats, HABITS_TODAY } from "./habits-fixtures";
import { optimisticHabit } from "./habits-page";

afterEach(() => {
  document.body.innerHTML = "";
});

function props(overrides: Partial<HabitsPageProps> = {}): HabitsPageProps {
  const fixture = fixtureHabits();
  return {
    list: fixture.list,
    groupBy: "date",
    tag: null,
    selectedId: null,
    history: null,
    stripEnd: "2026-11-29",
    selectedDay: null,
    onGroupBy: vi.fn(),
    onTag: vi.fn(),
    onSelect: vi.fn(),
    onStrip: vi.fn(),
    onSelectDay: vi.fn(),
    onToggle: vi.fn(),
    onToggleDay: vi.fn(),
    onCreate: vi.fn(),
    onRename: vi.fn(),
    onSaveRule: vi.fn(),
    ...overrides,
  };
}

describe("habits model", () => {
  it("groups by date and by tag", () => {
    const { list } = fixtureHabits();
    const byDate = habitListRows(list.habits, "date", HABITS_TODAY);
    expect(byDate.filter((row) => row.kind === "group").map((row) => row.key)).toEqual([
      "group:today",
      "group:week",
      "group:completed",
    ]);
    const byTag = habitListRows(list.habits, "tag", HABITS_TODAY);
    expect(byTag.filter((row) => row.kind === "group").map((row) => row.key)).toEqual([
      "group:tag:health",
      "group:tag:home",
      "group:tag:",
    ]);
  });

  it("draws two weeks of history, Monday first", () => {
    const { list, history } = fixtureHabits();
    const stretch = list.habits.find((habit) => habit.task.id === "h-stretch");
    if (!stretch) throw new Error("no stretch");
    const days = habitStripDays(stretch.task, history.get("h-stretch") ?? [], "2026-11-29", HABITS_TODAY);
    expect(days).toHaveLength(14);
    expect(days[0]?.date).toBe("2026-11-16");
    expect(days.find((day) => day.date === "2026-11-27")?.state).toBe("done");
    expect(days.find((day) => day.date === "2026-11-28")?.state).toBe("off");
  });

  it("turns the editor's fields into a rule", () => {
    const fields = {
      unit: "day" as const,
      interval: 3,
      weekdays: [5, 1],
      monthDay: "due",
      ends: "after" as const,
      until: "",
      count: 20,
      target: 100,
      remind: true,
      remindAt: "07:30",
      agentCanComplete: false,
    };
    expect(repeatEditorRule({ every: "day", interval: 1, start: "2026-11-01" }, fields)).toEqual({
      every: "week",
      interval: 1,
      weekdays: [1, 5],
      start: "2026-11-01",
      count: 20,
      habit: { target: 100, remindAt: "07:30" },
    });
    expect(
      repeatEditorRule(undefined, { ...fields, unit: "month", monthDay: "15", weekdays: [], ends: "never" }),
    ).toEqual({ every: "month", interval: 3, monthDay: 15, habit: { target: 100, remindAt: "07:30" } });
  });

  it("shows a tick in the click's frame", () => {
    const { list } = fixtureHabits();
    const pushups = list.habits.find((habit) => habit.task.id === "h-pushups");
    if (!pushups) throw new Error("no pushups");
    const ticked = optimisticHabit(pushups, true, HABITS_TODAY);
    expect(ticked.stats).toMatchObject({ streak: pushups.stats.streak + 1, state: "done", doneToday: true });
    expect(ticked.stats.dots.at(-1)?.state).toBe("done");
  });
});

async function rowsShown(): Promise<void> {
  await waitFor(() => expect(screen.getAllByRole("checkbox").length).toBeGreaterThan(0));
}

describe("Habits page", () => {
  it("shows the summary, the rows with streak, rule, target, rate and dots", async () => {
    render(() => <HabitsPage {...props()} />);
    await rowsShown();
    expect(screen.getByRole("status").textContent).toBe("3 due today · 1 done today");
    const row = document.querySelector<HTMLElement>('.habit-row[data-id="h-pushups"]');
    if (!row) throw new Error("no row");
    expect(row.textContent).toContain("Pushups ×100");
    expect(row.textContent).toContain("Daily");
    expect(row.textContent).toMatch(/\d+\/100 · \d+%/u);
    expect(row.textContent).toMatch(/\d+% this month/u);
    const dots = within(row).getByRole("img", { name: /, .*: (done|missed|still to come|not a habit day)$/u });
    expect(dots.getAttribute("aria-label")?.match(/: (done|missed|still to come|not a habit day)/gu)).toHaveLength(7);
    // The weekday habit done today is checked; a habit whose day is ahead cannot be ticked.
    const stretch = document.querySelector<HTMLElement>('.habit-row[data-id="h-stretch"]');
    expect(stretch?.querySelector<HTMLInputElement>("input")?.checked).toBe(true);
    const water = document.querySelector<HTMLElement>('.habit-row[data-id="h-water"]');
    expect(water?.dataset.state).toBe("overdue");
    const rent = document.querySelector<HTMLElement>('.habit-row[data-id="h-rent"]');
    expect(rent?.querySelector<HTMLInputElement>("input")?.disabled).toBe(true);
  });

  it("ticks, opens a habit and back-fills a day from its strip", async () => {
    const onToggle = vi.fn();
    const onSelect = vi.fn();
    const { unmount } = render(() => <HabitsPage {...props({ onToggle, onSelect })} />);
    await rowsShown();
    const row = document.querySelector<HTMLElement>('.habit-row[data-id="h-pushups"]');
    const box = row?.querySelector<HTMLInputElement>("input");
    if (!row || !box) throw new Error("no row");
    fireEvent.click(box);
    expect(onToggle).toHaveBeenCalledWith(
      expect.objectContaining({ task: expect.objectContaining({ id: "h-pushups" }) }),
      true,
    );
    fireEvent.click(within(row).getByRole("button", { name: "Pushups ×100" }));
    expect(onSelect).toHaveBeenCalledWith("h-pushups");
    unmount();
    const fixture = fixtureHabits();
    const onSelectDay = vi.fn();
    const onToggleDay = vi.fn();
    render(() => (
      <HabitsPage
        {...props({
          selectedId: "h-read",
          history: fixture.history.get("h-read") ?? [],
          selectedDay: "2026-11-25",
          onSelectDay,
          onToggleDay,
        })}
      />
    ));
    const pane = document.querySelector<HTMLElement>(".habit-detail");
    if (!pane) throw new Error("no pane");
    const missed = pane.querySelector<HTMLElement>('.habit-strip-day[aria-pressed="true"]');
    expect(missed?.dataset.state).toBe("missed");
    const check = pane.querySelector<HTMLInputElement>(".habit-detail-head input[type='checkbox']");
    if (!check) throw new Error("no checkbox");
    fireEvent.click(check);
    expect(onToggleDay).toHaveBeenCalledWith(expect.anything(), "2026-11-25", true);
    const other = pane.querySelector<HTMLElement>('.habit-strip-day[data-state="done"]');
    if (other) fireEvent.click(other);
    expect(onSelectDay).toHaveBeenCalled();
  });

  it("renders only the visible rows of 500 habits", async () => {
    const fixture = fixtureManyHabits(500);
    render(() => <HabitsPage {...props({ list: fixture.list, groupBy: "none" })} />);
    await rowsShown();
    expect(screen.getAllByRole("checkbox").length).toBeLessThan(80);
  });
});

describe("Analytics page", () => {
  it("shows tiles with change, the bars, highlights and bots", () => {
    render(() => (
      <AnalyticsPage
        stats={fixtureMonthStats()}
        month="2026-11"
        thisMonth="2026-11"
        bot={(agentId) => ({ name: agentId === "agent-chief" ? "Chief" : "Scout" })}
        onMonth={vi.fn()}
        onShift={vi.fn()}
      />
    ));
    const overview = screen.getByRole("region", { name: "Month overview" });
    expect(within(overview).getAllByText(/last month$/u)).toHaveLength(6);
    expect(within(overview).getByText("Tasks created")).toBeTruthy();
    expect(within(overview).getByText("+23%").dataset.trend).toBe("up");
    expect(within(overview).getByText("−11%").dataset.trend).toBe("down");
    const bars = screen.getByRole("img", { name: "Tasks completed, habits ticked and tasks created each day" });
    expect(bars.children).toHaveLength(30);
    expect(screen.getByRole("region", { name: "Highlights" }).textContent).toContain("Pushups ×100: 12 in a row");
    const bots = within(screen.getByRole("region", { name: "Bots" })).getAllByRole("listitem");
    expect(bots.map((bot) => bot.textContent?.slice(0, 5))).toEqual(["Chief", "Scout"]);
    expect(bots[0]?.textContent).toContain("5 accepted · 1 discarded");
  });
});
