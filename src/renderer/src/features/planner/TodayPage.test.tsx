// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the Today page's parts and the chat's planner item cards.
import { PLANNER_ITEMS_FENCE, plannerCarryOverChips, plannerSummaryChips } from "@openbot/contracts/planner-today";
import { messageFence } from "@openbot/ui/features/conversation/message-fences";
import { TodayPage, type TodayPageProps, todayTargets } from "@openbot/ui/features/planner/TodayPage";
import { carryOverTargets, todayAgendaRows } from "@openbot/ui/features/planner/today-agenda";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { Dynamic } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerPlannerItemCards } from "./planner-item-cards";
import { FIXTURE_TODAY, fixtureDay } from "./today-fixtures";

afterEach(() => {
  document.body.innerHTML = "";
});

function props(overrides: Partial<TodayPageProps> = {}): TodayPageProps {
  const day = fixtureDay();
  const strip = Array.from({ length: 14 }, (_, index) => `2026-11-${String(25 + index).padStart(2, "0")}`).map(
    (date) => (date > "2026-11-30" ? `2026-12-${String(Number(date.slice(8)) - 30).padStart(2, "0")}` : date),
  );
  return {
    today: FIXTURE_TODAY,
    selected: FIXTURE_TODAY,
    strip,
    agenda: day.agenda,
    done: day.done,
    week: day.week,
    summary: { lead: "Good afternoon, you have", empty: "Nothing.", chips: plannerSummaryChips(day.agenda.counts) },
    reveal: false,
    carry: {
      title: "From yesterday you still have",
      chips: plannerCarryOverChips(day.agenda.counts),
      tasks: day.agenda.overdue,
      total: day.agenda.counts.overdue,
      moveAllLabel: "Move all to today",
      moveOneLabel: (task) => `Move ${task.title} to today`,
      targets: todayTargets(FIXTURE_TODAY, carryOverTargets(FIXTURE_TODAY, "2026-11-26"), (to) => `Move all to ${to}`),
    },
    plate: null,
    busy: false,
    doneIds: new Set(),
    bots: [],
    briefings: [
      { kind: "morning", on: false },
      { kind: "evening", on: true },
      { kind: "weekly", on: false },
    ],
    briefingBusy: false,
    briefingBot: "agent-1",
    botChoices: [{ id: "agent-1", name: "Chief" }],
    agentName: () => undefined,
    onSelect: vi.fn(),
    onShiftStrip: vi.fn(),
    onMoveAll: vi.fn(),
    onMoveOne: vi.fn(),
    onHide: vi.fn(),
    onToggle: vi.fn(),
    onAdd: vi.fn(),
    onOpenBot: vi.fn(),
    onBriefing: vi.fn(),
    onBriefingBot: vi.fn(),
    ...overrides,
  };
}

describe("Today page", () => {
  it("says the summary with the chips of plan_agenda's counts", () => {
    render(() => <TodayPage {...props()} />);
    const summary = screen.getByRole("status", { name: "Summary" });
    expect(summary.textContent).toBe("Good afternoon, you have2 events1 habitand2 important");
  });

  it("selects a day by click and by arrow keys; only the selected day is pressed", () => {
    const onSelect = vi.fn();
    render(() => <TodayPage {...props({ onSelect })} />);
    const strip = screen.getByRole("toolbar", { name: "Days" });
    const pressed = within(strip)
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed.map((button) => button.dataset.day)).toEqual([FIXTURE_TODAY]);
    fireEvent.click(within(strip).getByRole("button", { name: "Friday, November 27" }));
    expect(onSelect).toHaveBeenLastCalledWith("2026-11-27");
    fireEvent.keyDown(within(strip).getByRole("button", { name: "Wednesday, November 25" }), { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith("2026-11-26");
  });

  it("offers Move all, the ▾ days, one-row moves and Hide on the carry-over card", async () => {
    const onMoveAll = vi.fn();
    const onMoveOne = vi.fn();
    const onHide = vi.fn();
    render(() => <TodayPage {...props({ onMoveAll, onMoveOne, onHide })} />);
    const card = screen.getByRole("region", { name: "From yesterday you still have" });
    expect(card.textContent).toContain("1 important");
    expect(card.textContent).toContain("1 task");
    fireEvent.click(within(card).getByRole("button", { name: /Move all to today/u }));
    expect(onMoveAll).toHaveBeenCalledWith("carry", undefined);
    fireEvent.click(within(card).getByRole("button", { name: "Move Pick up dry cleaning to today" }));
    expect(onMoveOne).toHaveBeenCalledWith("carry", expect.objectContaining({ title: "Pick up dry cleaning" }));
    fireEvent.click(within(card).getByRole("button", { name: "Hide" }));
    expect(onHide).toHaveBeenCalledWith("carry");
  });

  it("lists the day: all-day and timed by time, then untimed by importance, done last", () => {
    render(() => <TodayPage {...props()} />);
    const agenda = screen.getByRole("region", { name: "Agenda" });
    const rows = within(agenda).getAllByRole("listitem");
    const titles = [
      "Pushups ×100",
      "Design review · Anna",
      "Reply to Anna about the kickoff",
      "Review Mark's pull request",
      "Dinner with Pete",
      "Make pasta for dinner",
    ];
    expect(rows.map((row, index) => row.textContent?.startsWith(titles[index] ?? "-"))).toEqual(titles.map(() => true));
    expect(within(agenda).getByRole("checkbox", { name: /^Make pasta for dinner/u })).toHaveProperty("checked", true);
  });

  it("ticks a task and adds one from the capture line", () => {
    const onToggle = vi.fn();
    const onAdd = vi.fn();
    render(() => <TodayPage {...props({ onToggle, onAdd })} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Pushups ×100/u }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ title: "Pushups ×100" }), true);
    const input = screen.getByRole("textbox", { name: "Add a to-do" });
    fireEvent.input(input, { target: { value: "Buy milk" } });
    fireEvent.submit(input);
    expect(onAdd).toHaveBeenCalledWith("Buy milk");
  });

  it("shows bots with work and waiting drafts, and the briefing switches", () => {
    const onOpenBot = vi.fn();
    const onBriefing = vi.fn();
    render(() => (
      <TodayPage
        {...props({
          onOpenBot,
          onBriefing,
          bots: [
            {
              agentId: "agent-1",
              name: "Chief",
              activity: "working",
              worked: 2,
              waiting: [{ taskId: "t1", title: "Plan the launch", kind: "analysis" }],
            },
          ],
        })}
      />
    ));
    const bots = screen.getByRole("region", { name: "Bots today" });
    expect(bots.textContent).toContain("Working");
    expect(bots.textContent).toContain("1 waits for you");
    fireEvent.click(within(bots).getByRole("button", { name: "Open Chief" }));
    expect(onOpenBot).toHaveBeenCalledWith("agent-1");
    const briefings = screen.getByRole("region", { name: "Briefings" });
    const evening = within(briefings).getByRole("switch", { name: "Evening review" });
    expect(
      evening instanceof HTMLInputElement ? evening.checked : evening.getAttribute("aria-checked") === "true",
    ).toBe(true);
    fireEvent.click(within(briefings).getByRole("switch", { name: "Morning briefing" }));
    expect(onBriefing).toHaveBeenCalledWith("morning", true);
  });

  it("shows the selected day's note in place of the capture line, opened again for another day", () => {
    const opened: string[] = [];
    const dayNote = (date: string) => {
      opened.push(date);
      return <p>{`Note of ${date}`}</p>;
    };
    const day = fixtureDay();
    const view = render(() => <TodayPage {...props({ dayNote })} />);
    const note = screen.getByRole("region", { name: "Day note" });
    expect(note.textContent).toBe(`Note of ${FIXTURE_TODAY}`);
    expect(screen.queryByRole("textbox", { name: "Add a to-do" })).toBeNull();
    view.unmount();
    render(() => (
      <TodayPage {...props({ dayNote, agenda: { ...day.agenda, from: "2026-11-27", to: "2026-11-27" } })} />
    ));
    expect(screen.getByRole("region", { name: "Day note" }).textContent).toBe("Note of 2026-11-27");
    expect(opened).toEqual([FIXTURE_TODAY, "2026-11-27"]);
  });

  it("orders agenda rows without the page", () => {
    const day = fixtureDay();
    const rows = todayAgendaRows(FIXTURE_TODAY, day.agenda.events, day.agenda.due, day.done);
    expect(rows.map((row) => row.kind)).toEqual(["task", "event", "task", "task", "event", "task"]);
    expect(carryOverTargets(FIXTURE_TODAY, "2026-11-27").at(-1)).toBe("someday");
    expect(carryOverTargets(FIXTURE_TODAY, "2026-11-27")[0]).toBe("2026-11-27");
  });
});

describe("planner item cards in chat", () => {
  it("shows the items of an openbot-planner block live, and a tick completes the task", async () => {
    const day = fixtureDay();
    const [task] = day.agenda.due;
    const [event] = day.agenda.events;
    if (!task || !event) throw new Error("fixture");
    const apply = vi.fn(async () => ({ status: "applied" }));
    const items = vi.fn(async () => [task, event, null]);
    Object.assign(window, {
      openbot: { planner: { items, apply }, agent: { onEvent: () => () => {}, onScopedEvent: () => () => {} } },
    });
    registerPlannerItemCards();
    const fence = messageFence(PLANNER_ITEMS_FENCE);
    expect(fence).not.toBeNull();
    const code = JSON.stringify({
      title: "Today",
      items: [
        { entity: "task", id: task.id },
        { entity: "event", id: event.id },
        { entity: "task", id: "gone" },
      ],
    });
    render(() => <Dynamic component={fence ?? undefined} code={code} streaming={false} />);
    await waitFor(() => expect(screen.getByText(task.title)).toBeTruthy());
    expect(screen.getByText(event.title)).toBeTruthy();
    expect(screen.getByText("This item is gone.")).toBeTruthy();
    expect(items).toHaveBeenCalledWith([
      { entity: "task", id: task.id },
      { entity: "event", id: event.id },
      { entity: "task", id: "gone" },
    ]);
    fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(`^${task.title}`, "u") }));
    expect(apply).toHaveBeenCalledWith({ op: { kind: "complete", id: task.id, done: true } });
  });

  it("a streaming or broken block does not read the planner", () => {
    registerPlannerItemCards();
    const fence = messageFence(PLANNER_ITEMS_FENCE);
    render(() => <Dynamic component={fence ?? undefined} code="{not json" streaming={false} />);
    expect(screen.getByText("These planner items cannot be read.")).toBeTruthy();
  });
});
