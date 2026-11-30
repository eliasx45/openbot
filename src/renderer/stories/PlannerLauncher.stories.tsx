import { LAUNCHER_TABS, type LauncherTab, launcherCaptureTokens } from "@openbot/contracts/planner-launcher";
import {
  CalendarClock,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  ListTodo,
  Search,
  Sparkles,
  StickyNote,
  Sun,
} from "@openbot/ui";
import { LauncherCapture, LauncherPanel } from "@openbot/ui/features/planner/launcher/LauncherPanel";
import {
  LauncherAskHint,
  LauncherCheck,
  LauncherIcon,
  LauncherMenu,
  LauncherMonth,
  LauncherRow,
  LauncherSection,
} from "@openbot/ui/features/planner/launcher/LauncherRows";
import { launcherEnter } from "@openbot/ui/features/planner/launcher/launcher-motion";
import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

/**
 * Fork (docs/fork/FEATURES.md, "⌥Space launcher"): the floating launcher's parts. The tab pill is fused to the
 * capture capsule and slides in 83 ms (Tab to try it, or click); the body cross-blurs in 180 ms; the whole panel
 * plays its 117 ms enter on "Replay". The app's launcher window (LauncherSurface) feeds these with planner data.
 */

const TODAY = "2026-11-30";
const LABEL: Record<LauncherTab, string> = {
  search: "Search",
  today: "Today",
  tasks: "Tasks",
  events: "Events",
  calendar: "Calendar",
  notes: "Notes",
  ask: "Ask",
};
const PLACEHOLDER: Record<LauncherTab, string> = {
  search: "Search, or open anything…",
  today: "Add a task for today…",
  tasks: "Add a task…",
  events: "Add an event…",
  calendar: "Add a task for this day…",
  notes: "Add a note…",
  ask: "Ask a bot anything…",
};
const ICON: Record<LauncherTab, () => JSX.Element> = {
  search: () => <Search />,
  today: () => <Sun />,
  tasks: () => <ListTodo />,
  events: () => <CalendarClock />,
  calendar: () => <CalendarDays />,
  notes: () => <StickyNote />,
  ask: () => <Sparkles />,
};

function Rows(props: { titles: readonly [string, string][]; section: string; tasks?: boolean }) {
  const [active, setActive] = createSignal(0);
  const [done, setDone] = createSignal<ReadonlySet<number>>(new Set());
  return (
    <>
      <LauncherSection label={props.section} />
      <ul class="launcher-list">
        <For each={props.titles}>
          {(entry, index) => (
            <LauncherRow
              index={index()}
              active={active() === index()}
              done={done().has(index())}
              title={entry[0]}
              meta={<span data-late={entry[1].startsWith("Yesterday") ? "" : undefined}>{entry[1]}</span>}
              leading={
                props.tasks ? (
                  <LauncherCheck
                    checked={done().has(index())}
                    label={`Complete ${entry[0]}`}
                    onChange={(checked) =>
                      setDone((current) => {
                        const next = new Set(current);
                        if (checked) next.add(index());
                        else next.delete(index());
                        return next;
                      })
                    }
                  />
                ) : (
                  <span class="today-event-dot" aria-hidden="true" />
                )
              }
              hint={<CornerDownLeft />}
              onHover={setActive}
              onOpen={() => undefined}
            />
          )}
        </For>
      </ul>
    </>
  );
}

function body(tab: string): JSX.Element {
  if (tab === "calendar")
    return (
      <div class="launcher-body-scroll">
        <div class="launcher-calendar">
          <div>
            <Rows
              section="Thursday, December 3"
              tasks
              titles={[
                ["Pick up dry cleaning", "Thu, Dec 3"],
                ["Pushups ×100", "07:30"],
              ]}
            />
          </div>
          <LauncherMonth
            title="December 2026"
            weekdays={["M", "T", "W", "T", "F", "S", "S"]}
            offset={1}
            days={Array.from({ length: 31 }, (_, index) => ({
              date: `2026-12-${String(index + 1).padStart(2, "0")}`,
              day: index + 1,
            }))}
            selected="2026-12-03"
            today="2026-12-01"
            marked={new Set(["2026-12-01", "2026-12-03", "2026-12-08", "2026-12-15", "2026-12-24"])}
            previousLabel="Previous month"
            nextLabel="Next month"
            dayLabel={(date) => date}
            onSelect={() => undefined}
            onMonth={() => undefined}
            previousIcon={<ChevronLeft />}
            nextIcon={<ChevronRight />}
          />
        </div>
      </div>
    );
  if (tab === "notes")
    return (
      <div class="launcher-body-scroll">
        <LauncherSection label="Recent" />
        <ul class="launcher-list">
          <For each={["Welcome to the planner", "Product launch plan", "Weekend in Lisbon"]}>
            {(title, index) => (
              <LauncherRow
                index={index()}
                active={index() === 0}
                title={title}
                leading={
                  <LauncherIcon>
                    <StickyNote />
                  </LauncherIcon>
                }
                onHover={() => undefined}
                onOpen={() => undefined}
              />
            )}
          </For>
        </ul>
      </div>
    );
  return (
    <div class="launcher-body-scroll">
      <Rows
        section="Events"
        titles={[
          ["Design review · Anna", "10:00–11:00"],
          ["Dinner with Pete", "19:00–21:00"],
        ]}
      />
      <Rows
        section="Overdue"
        tasks
        titles={[
          ["Send the Q3 report to finance", "Yesterday 15:00"],
          ["Reply to Anna about the kickoff", "Yesterday"],
        ]}
      />
    </div>
  );
}

function Launcher(props: { tab?: LauncherTab; query?: string; ask?: "hint" | "asking"; picker?: boolean }) {
  const [tab, setTab] = createSignal<LauncherTab>(props.tab ?? "today");
  const [query, setQuery] = createSignal(props.query ?? "");
  let panel: HTMLDivElement | undefined;
  let mirror: HTMLDivElement | undefined;
  onSettled(() => {
    if (panel) launcherEnter(panel);
  });
  return (
    <div class="launcher-stage" style={{ position: "relative", "min-height": "620px" }}>
      <LauncherPanel
        ref={(element) => {
          panel = element;
        }}
        state="open"
        tab={tab()}
        tabs={LAUNCHER_TABS.map((id) => ({ id, label: LABEL[id] }))}
        tabsLabel="Launcher tabs"
        onTab={(id) => setTab(LAUNCHER_TABS.find((entry) => entry === id) ?? "search")}
        capture={
          <LauncherCapture
            value={query()}
            placeholder={PLACEHOLDER[tab()]}
            label="Launcher"
            icon={ICON[tab()]()}
            tokens={launcherCaptureTokens(tab(), query(), TODAY)}
            escapeLabel="Close the launcher"
            escapeKey="esc"
            onInput={(value) => setQuery(value)}
            onKeyDown={(event) => {
              if (event.key !== "Tab") return;
              event.preventDefault();
              const index = LAUNCHER_TABS.indexOf(tab());
              const step = event.shiftKey ? -1 : 1;
              setTab(LAUNCHER_TABS[(index + step + LAUNCHER_TABS.length) % LAUNCHER_TABS.length] ?? "search");
            }}
            onCaret={() => undefined}
            onEscape={() => undefined}
            inputRef={() => undefined}
            mirrorRef={(element) => {
              mirror = element;
            }}
          />
        }
        between={
          <Show when={props.ask}>
            <LauncherAskHint
              icon={<Sparkles />}
              asking={props.ask === "asking"}
              text={props.ask === "asking" ? "Asking Atlas…" : "Ask Atlas about your tasks, notes and calendar"}
              enterIcon={<CornerDownLeft />}
            />
          </Show>
        }
        hasBody={tab() !== "ask" && tab() !== "search"}
        body={body}
      />
      <LauncherMenu
        open={props.picker === true}
        label="Dates"
        items={[
          { id: "@today", label: "Today", detail: "Mon, Nov 30" },
          { id: "@tomorrow", label: "Tomorrow", detail: "Tue, Dec 1" },
          { id: "@next week", label: "Next week", detail: "Mon, Dec 7" },
          { id: "@someday", label: "Someday" },
        ]}
        active={1}
        getAnchorRect={() => {
          const box = mirror?.getBoundingClientRect();
          return box ? { x: box.x + 140, y: box.y, width: 0, height: box.height } : undefined;
        }}
        onOpenChange={() => undefined}
        onPick={() => undefined}
        onHover={() => undefined}
      />
    </div>
  );
}

const meta = {
  title: "Planner/Launcher",
  component: Launcher,
  parameters: { layout: "fullscreen" },
  decorators: [
    (Story) => (
      <main class="foundation-story" style={{ padding: "24px", "max-width": "760px" }}>
        <Story />
      </main>
    ),
  ],
} satisfies Meta<typeof Launcher>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Today: Story = { args: { tab: "today" } };
export const CalendarMonth: Story = { args: { tab: "calendar" } };
export const Notes: Story = { args: { tab: "notes" } };
export const DateChip: Story = { args: { tab: "today", query: "Call the dentist tomorrow" } };
export const DatePicker: Story = { args: { tab: "today", query: "Water the plants @", picker: true } };
export const AskHint: Story = { args: { tab: "ask", query: "plan tomorrow", ask: "hint" } };
export const Asking: Story = { args: { tab: "ask", query: "plan tomorrow", ask: "asking" } };
