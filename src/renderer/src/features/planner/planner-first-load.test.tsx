// Fork (ux sweep): planner pages never show an empty first frame that jumps to the real data. Today, Analytics and
// the Calendar keep their body hidden (data-first-load) until the first read answers; a later read keeps it shown.
import { CalendarGrid, type CalendarGridProps } from "@openbot/ui/features/calendar/CalendarGrid";
import { type CalendarItem, DEFAULT_CALENDAR_FILTER } from "@openbot/ui/features/calendar/calendar-model";
import { AnalyticsPage, type AnalyticsPageProps } from "@openbot/ui/features/planner/AnalyticsPage";
import { TodayPage, type TodayPageProps } from "@openbot/ui/features/planner/TodayPage";
import { render, screen, within } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureMonthStats } from "./habits-fixtures";
import { FIXTURE_TODAY, fixtureDay } from "./today-fixtures";

afterEach(() => {
  document.body.innerHTML = "";
});

function todayProps(overrides: Partial<TodayPageProps> = {}): TodayPageProps {
  return {
    today: FIXTURE_TODAY,
    selected: FIXTURE_TODAY,
    strip: [FIXTURE_TODAY],
    agenda: null,
    done: [],
    week: null,
    summary: { lead: "Good afternoon,", empty: "nothing is planned yet.", chips: [] },
    reveal: false,
    carry: null,
    plate: null,
    busy: false,
    doneIds: new Set(),
    bots: null,
    briefings: [],
    briefingBusy: false,
    briefingBot: null,
    botChoices: [],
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

describe("Today: first load", () => {
  it("hides the body and the sections after it until the first read answers", () => {
    const [loading, setLoading] = createSignal(true);
    const [agenda, setAgenda] = createSignal<TodayPageProps["agenda"]>(null);
    render(() => (
      <TodayPage {...todayProps()} loading={loading()} agenda={agenda()} week={agenda() ? fixtureDay().week : null} />
    ));
    const held = screen.getByRole("status", { name: "Summary" }).closest("[data-first-load]");
    expect(held).not.toBeNull();
    // Bots today and Briefings follow the body; the CSS hides them with it (`.today-body[data-first-load] ~ *`).
    const bots = screen.getByRole("region", { name: "Bots today" });
    expect((held?.compareDocumentPosition(bots) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    setAgenda(fixtureDay().agenda);
    setLoading(false);
    flush();
    expect(screen.getByRole("status", { name: "Summary" }).closest("[data-first-load]")).toBeNull();
  });

  it("shows at once when the page is given its data (no hold without a pending read)", () => {
    render(() => <TodayPage {...todayProps({ agenda: fixtureDay().agenda })} />);
    expect(screen.getByRole("status", { name: "Summary" }).closest("[data-first-load]")).toBeNull();
  });
});

function analyticsProps(overrides: Partial<AnalyticsPageProps> = {}): AnalyticsPageProps {
  return {
    stats: null,
    month: "2026-11",
    thisMonth: "2026-11",
    error: null,
    bot: (agentId) => ({ name: agentId, agent: undefined }),
    onMonth: vi.fn(),
    onShift: vi.fn(),
    ...overrides,
  };
}

describe("Analytics: first load", () => {
  it("hides the tiles until the first month answers, then keeps them shown", () => {
    const [stats, setStats] = createSignal<AnalyticsPageProps["stats"]>(null);
    render(() => <AnalyticsPage {...analyticsProps()} stats={stats()} />);
    const overview = () => screen.getByRole("region", { name: "Month overview" });
    expect(overview().closest("[data-first-load]")).not.toBeNull();
    setStats({ ...fixtureMonthStats(), month: "2026-11" });
    flush();
    expect(overview().closest("[data-first-load]")).toBeNull();
  });

  it("shows the error instead of a hidden body when the read fails", () => {
    render(() => <AnalyticsPage {...analyticsProps({ error: "Could not load" })} />);
    expect(screen.getByText("Could not load").closest("[data-first-load]")).toBeNull();
  });
});

const INBOX_ITEM: CalendarItem = {
  key: "task:inbox-1",
  kind: "task",
  id: "inbox-1",
  title: "Call the plumber",
  start: "2026-11-26",
  end: "2026-11-26",
  allDay: true,
  checkable: true,
  done: false,
  inbox: true,
};

function gridProps(overrides: Partial<CalendarGridProps> = {}): CalendarGridProps {
  return {
    view: "week",
    daysCount: 3,
    anchor: "2026-11-26",
    items: [],
    now: new Date(2026, 10, 26, 10, 40),
    workingHours: { start: 9 * 60, end: 18 * 60 },
    tintWeekends: true,
    filter: DEFAULT_CALENDAR_FILTER,
    inboxOpen: true,
    onNavigate: vi.fn(),
    onFilterChange: vi.fn(),
    ...overrides,
  };
}

const INBOX_EMPTY = "Nothing in the Inbox. Tasks without a date land here; drag one onto the calendar to schedule it.";

describe("Calendar: first load", () => {
  it("hides the grid until the first read, and keeps it shown through later reloads", () => {
    const [state, setState] = createSignal<"ready" | "loading" | "error">("loading");
    const { container } = render(() => <CalendarGrid {...gridProps()} state={state()} />);
    const held = () => container.querySelector("[data-first-load]");
    expect(held()).not.toBeNull();
    setState("ready");
    flush();
    expect(held()).toBeNull();
    // A week switch reloads: the grid stays on screen with the old week until the new one answers.
    setState("loading");
    flush();
    expect(held()).toBeNull();
  });

  it("the Inbox says neither 0 nor 'Nothing in the Inbox' before its first read", () => {
    const [loading, setLoading] = createSignal(true);
    const [inbox, setInbox] = createSignal<CalendarItem[]>([]);
    render(() => <CalendarGrid {...gridProps({ state: "ready" })} inbox={inbox()} inboxLoading={loading()} />);
    // The side pane and the Inbox inside it are both "Inbox" asides; the Inbox is the inner one.
    const [, pane] = screen.getAllByRole("complementary", { name: "Inbox" });
    if (!pane) throw new Error("no Inbox");
    expect(within(pane).queryByText(INBOX_EMPTY)).toBeNull();
    expect(within(pane).getByRole("heading").textContent).toBe("Inbox");
    setInbox([INBOX_ITEM]);
    setLoading(false);
    flush();
    expect(within(pane).getByRole("heading").textContent).toBe("Inbox1");
    expect(within(pane).getAllByRole("listitem")).toHaveLength(1);
  });

  it("an Inbox that answered empty says so", () => {
    render(() => <CalendarGrid {...gridProps({ state: "ready" })} inbox={[]} />);
    expect(screen.getByText(INBOX_EMPTY)).not.toBeNull();
  });
});
