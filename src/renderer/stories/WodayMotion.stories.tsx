import { Toaster, toast } from "@openbot/ui";
import { CalendarDays, Filter, ListTodo, NotebookPen, Search, Sparkles, StickyNote, Sun } from "@openbot/ui/icons";
import { AnchoredPopover } from "@openbot/ui/planner-motion/AnchoredPopover";
import { CheckboxComplete, ProgressPie } from "@openbot/ui/planner-motion/CheckboxComplete";
import { CrossBlur } from "@openbot/ui/planner-motion/CrossBlur";
import { EdgePanel } from "@openbot/ui/planner-motion/EdgePanel";
import { FadeToast } from "@openbot/ui/planner-motion/FadeToast";
import { FilterBarReveal } from "@openbot/ui/planner-motion/FilterBarReveal";
import { type FusedTab, FusedTabs } from "@openbot/ui/planner-motion/FusedTabs";
import { GroupCollapse } from "@openbot/ui/planner-motion/GroupCollapse";
import { LineSkeleton } from "@openbot/ui/planner-motion/LineSkeleton";
import { SidePane } from "@openbot/ui/planner-motion/SidePane";
import type { JSX } from "@solidjs/web";
import { createSignal, For, onCleanup, onSettled } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { actionToast } from "../src/action-toast";
import { playTaskCompletionSound, prepareCompletionSound } from "../src/completion-sound";
import "./WodayMotion.css";

/**
 * WP-MOTION: the planner's motion components, each with Woday's measured timing (lab RE-woday REPORT.md §3b).
 * `scripts/fork/planner-motion/measure.ts` records every story at 60 fps and checks it against §3b (±1 frame).
 * The elements it drives carry `data-measure` / `data-testid`.
 */
const meta = {
  title: "Planner/Woday motion",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function Stage(props: { title: string; note: string; children: JSX.Element }) {
  return (
    <main class="planner-motion-story">
      <header class="planner-motion-story-head">
        <h1>{props.title}</h1>
        <p>{props.note}</p>
      </header>
      {props.children}
    </main>
  );
}

// #4 ─ AnchoredPopover ─────────────────────────────────────────────────────────

const BILLING = ["Monthly", "Yearly", "Weekly", "Daily"];
const DUE = [
  ["Today", "Sun, Nov 29"],
  ["Tomorrow", "Mon, Nov 30"],
  ["Tonight", "8:00 PM"],
  ["Next week", "Mon, Dec 7"],
  ["Monday", "Nov 30"],
  ["Saturday", "Dec 5"],
];

export const Popover: Story = {
  render: () => {
    const [billing, setBilling] = createSignal(false);
    const [due, setDue] = createSignal(false);
    const [card, setCard] = createSignal(false);
    const [picked, setPicked] = createSignal("Billing");
    const [pill, setPill] = createSignal<HTMLButtonElement>();
    const [caret, setCaret] = createSignal<HTMLSpanElement>();
    const [correction, setCorrection] = createSignal<HTMLButtonElement>();
    return (
      <Stage
        title="Anchored popover"
        note="Grows from its tail tip: scale 0.5 → 1 in 100 ms, no overshoot. Closes in the click frame. The @ picker sits near the bottom, so it flips and grows upward."
      >
        <div class="planner-motion-story-row">
          <button
            ref={setPill}
            type="button"
            class="planner-motion-story-pill"
            data-testid="popover-pill"
            aria-expanded={billing() ? "true" : "false"}
            onClick={() => setBilling((open) => !open)}
          >
            {picked()}
          </button>
          <AnchoredPopover open={billing()} onOpenChange={setBilling} anchor={pill()} label="Billing">
            <div data-measure="popover">
              <For each={BILLING}>
                {(option, index) => (
                  <button
                    type="button"
                    class="ui-anchored-popover-row"
                    data-highlighted={index() === 0 ? "" : undefined}
                    data-testid={`popover-option-${option}`}
                    onClick={() => {
                      setPicked(option);
                      setBilling(false);
                    }}
                  >
                    {option}
                  </button>
                )}
              </For>
            </div>
          </AnchoredPopover>
          <button
            ref={setCorrection}
            type="button"
            class="planner-motion-story-correction"
            data-testid="popover-correction"
            onClick={() => setCard((open) => !open)}
          >
            Bitcoin is ~$61,000 today, not $10,000
          </button>
          <AnchoredPopover
            open={card()}
            onOpenChange={setCard}
            anchor={correction()}
            size="large"
            label="Wodie's correction"
          >
            <div data-measure="popover-large" class="planner-motion-story-card">
              <strong>Wodie's correction</strong>
              <p>Bitcoin trades at about $60,900–63,400 today. The line says $10,000.</p>
              <div class="planner-motion-story-row">
                <button type="button" class="ui-anchored-popover-row" onClick={() => setCard(false)}>
                  Dismiss
                </button>
                <button type="button" class="ui-anchored-popover-row" onClick={() => setCard(false)}>
                  Apply fix
                </button>
              </div>
            </div>
          </AnchoredPopover>
        </div>
        <div class="planner-motion-story-bottom">
          <p class="planner-motion-story-line">
            one more task <span ref={setCaret}>@</span>
          </p>
          <button
            type="button"
            class="planner-motion-story-pill"
            data-testid="popover-caret"
            aria-expanded={due() ? "true" : "false"}
            onClick={() => setDue((open) => !open)}
          >
            Type @
          </button>
          <AnchoredPopover
            open={due()}
            onOpenChange={setDue}
            getAnchorRect={() => {
              const rect = caret()?.getBoundingClientRect();
              return rect ? { x: rect.right, y: rect.top, width: 0, height: rect.height } : undefined;
            }}
            placement="bottom-start"
            keepFocus
            label="Due"
          >
            <div data-measure="popover-flip">
              <For each={DUE}>
                {([name, date], index) => (
                  <button
                    type="button"
                    class="ui-anchored-popover-row"
                    data-highlighted={index() === 0 ? "" : undefined}
                    onClick={() => setDue(false)}
                  >
                    {name}
                    <span class="ui-anchored-popover-row-meta">{date}</span>
                  </button>
                )}
              </For>
            </div>
          </AnchoredPopover>
        </div>
      </Stage>
    );
  },
};

// #2 + #3 ─ FusedTabs and the cross-blur ─────────────────────────────────────────

const TABS: FusedTab[] = [
  { id: "search", label: "Search", icon: <Search /> },
  { id: "today", label: "Today", icon: <Sun /> },
  { id: "tasks", label: "Tasks", icon: <ListTodo /> },
  { id: "events", label: "Events", icon: <CalendarDays /> },
  { id: "calendar", label: "Calendar", icon: <CalendarDays /> },
  { id: "notes", label: "Notes", icon: <StickyNote /> },
  { id: "ask", label: "Ask", icon: <Sparkles /> },
];

const TAB_ROWS: Record<string, string[]> = {
  search: ["Recent: Design review", "Recent: Product launch plan", "Recent: Renew car insurance"],
  today: ["Design review · Anna · 10:00", "Dinner with Pete · 19:00", "Pushups ×100", "Renew car insurance"],
  tasks: ["Pick up dry cleaning", "Create invoice", "Gumroad payout", "Morning run", "Call the bank"],
  events: ["Design review · 10:00", "Kickoff call · 14:00"],
  calendar: ["Pick up dry cleaning", "Welcome to the planner", "Pushups ×100", "Design review"],
  notes: ["Welcome to the planner", "Product launch plan", "Weekend in Lisbon", "App ideas"],
  ask: ["Ask anything about your tasks, notes and calendar"],
};

export const TabsCrossBlur: Story = {
  render: () => {
    const [tab, setTab] = createSignal("today");
    return (
      <Stage
        title="Fused tabs and cross-blur"
        note="The fused pill slides in 83 ms whether it moves one tab or six. The content cross-blurs: opacity, blur 6 → 0 and y 12 → 0 over 180 ms."
      >
        <div class="planner-motion-story-launcher" data-measure="tabs">
          <FusedTabs tabs={TABS} value={tab()} onChange={setTab} label="Launcher tabs">
            <div class="planner-motion-story-field">
              {TABS.find((candidate) => candidate.id === tab())?.label ?? ""}…
            </div>
            <CrossBlur value={tab()}>
              {(value) => (
                <ul class="planner-motion-story-list" data-measure={`tab-content-${value}`}>
                  <For each={TAB_ROWS[value] ?? []}>{(row) => <li>{row}</li>}</For>
                </ul>
              )}
            </CrossBlur>
          </FusedTabs>
        </div>
      </Stage>
    );
  },
};

// #5 ─ EdgePanel ──────────────────────────────────────────────────────────────

export const ScreenEdgePanel: Story = {
  render: () => {
    const [open, setOpen] = createSignal(false);
    return (
      <Stage
        title="Screen-edge panel"
        note="Translate only: in on a spring in 267 ms (16 frames), out in 220 ms ease-in (13 frames)."
      >
        <button
          type="button"
          class="planner-motion-story-pill"
          data-testid="edge-toggle"
          onClick={() => setOpen((v) => !v)}
        >
          {open() ? "Hide panel" : "Show panel"}
        </button>
        <div class="planner-motion-story-screen">
          <EdgePanel open={open()} contained label="Today panel">
            <div class="planner-motion-story-panel" data-measure="edge-panel">
              <h2>Today</h2>
              <p>Sunday, November 29</p>
              <ul class="planner-motion-story-list">
                <For each={TAB_ROWS.today}>{(row) => <li>{row}</li>}</For>
              </ul>
            </div>
          </EdgePanel>
        </div>
      </Stage>
    );
  },
};

// #6 ─ SidePane ───────────────────────────────────────────────────────────────

const NOTES = [
  { id: "launch", title: "Product launch plan", body: "Goals, open questions, owners and the kickoff call." },
  { id: "lisbon", title: "Weekend in Lisbon", body: "Flights, the hotel near Alfama, and a list of places to eat." },
  { id: "ideas", title: "App ideas", body: "A planner that bots can work in, and an undo that covers them." },
];

export const InWindowSidePane: Story = {
  render: () => {
    const [selected, setSelected] = createSignal<string>();
    const note = (id: string) => NOTES.find((candidate) => candidate.id === id);
    return (
      <Stage
        title="In-window side pane"
        note="Fades in place in 80 ms while the list narrows in the same frame; closes with a 40 ms fade; a new item cross-fades in 100 ms."
      >
        <div class="planner-motion-story-split">
          <ul class="planner-motion-story-cards">
            <For each={NOTES}>
              {(item) => (
                <li>
                  <button
                    type="button"
                    data-testid={`pane-row-${item.id}`}
                    data-selected={selected() === item.id ? "" : undefined}
                    onClick={() => setSelected(item.id)}
                  >
                    {item.title}
                  </button>
                </li>
              )}
            </For>
          </ul>
          <SidePane open={selected() !== undefined} itemKey={selected() ?? ""} label="Note preview">
            {(id) => (
              <div class="planner-motion-story-panel" data-measure="side-pane">
                <button
                  type="button"
                  data-testid="pane-close"
                  class="planner-motion-story-pill"
                  onClick={() => setSelected()}
                >
                  Close
                </button>
                <h2>{note(id)?.title}</h2>
                <p>{note(id)?.body}</p>
              </div>
            )}
          </SidePane>
        </div>
      </Stage>
    );
  },
};

// #7 ─ GroupCollapse ──────────────────────────────────────────────────────────

const GROUPS = [
  { id: "overdue", title: "Overdue", rows: ["Renew car insurance", "Send the contract"] },
  { id: "today", title: "Today", rows: ["Design review", "Pushups ×100", "Create invoice", "Morning run"] },
  { id: "tomorrow", title: "Tomorrow", rows: ["Pick up dry cleaning", "Call the bank"] },
  { id: "someday", title: "Someday", rows: ["Learn Portuguese"] },
];

export const CollapseGroups: Story = {
  render: () => {
    const [closed, setClosed] = createSignal<string[]>([]);
    const toggle = (id: string) =>
      setClosed((all) => (all.includes(id) ? all.filter((other) => other !== id) : [...all, id]));
    return (
      <Stage
        title="Group collapse"
        note="The groups below slide together in 133 ms (8 frames, ease-in-out) while the rows fade in 67 ms."
      >
        <div class="planner-motion-story-groups">
          <For each={GROUPS}>
            {(group) => (
              <GroupCollapse
                open={!closed().includes(group.id)}
                onToggle={() => toggle(group.id)}
                title={group.title}
                count={group.rows.length}
              >
                <ul class="planner-motion-story-list" data-measure={`rows-${group.id}`}>
                  <For each={group.rows}>{(row) => <li>{row}</li>}</For>
                </ul>
              </GroupCollapse>
            )}
          </For>
        </div>
      </Stage>
    );
  },
};

// #8 ─ FilterBarReveal ────────────────────────────────────────────────────────

export const FilterBar: Story = {
  render: () => {
    const [open, setOpen] = createSignal(false);
    return (
      <Stage
        title="Filter bar reveal"
        note="The list is pushed the last 14 px in 83 ms (5 frames); the pills fade in over 3 frames."
      >
        <button
          type="button"
          class="planner-motion-story-pill"
          data-testid="filter-toggle"
          aria-expanded={open() ? "true" : "false"}
          onClick={() => setOpen((v) => !v)}
        >
          <Filter aria-hidden="true" /> Filter
        </button>
        <FilterBarReveal
          open={open()}
          bar={
            <>
              <span class="planner-motion-story-chip">Type: Tasks</span>
              <span class="planner-motion-story-chip">Due: This week</span>
              <span class="planner-motion-story-chip">Owner: Me</span>
            </>
          }
        >
          <ul class="planner-motion-story-list" data-measure="filter-content">
            <For each={TAB_ROWS.tasks}>{(row) => <li>{row}</li>}</For>
          </ul>
        </FilterBarReveal>
      </Stage>
    );
  },
};

// #9 ─ CheckboxComplete ───────────────────────────────────────────────────────

const SUBTASKS = ["Draft the brief", "Collect the numbers", "Book the room", "Send the invite"];

export const CompleteTask: Story = {
  render: () => {
    const [done, setDone] = createSignal<string[]>(["Draft the brief"]);
    // As the app does at idle: the first sound does not create its audio context on the click.
    onSettled(() => prepareCompletionSound());
    const count = () => done().length;
    const set = (task: string, checked: boolean) =>
      setDone((all) => (checked ? [...all, task] : all.filter((other) => other !== task)));
    return (
      <Stage
        title="Checkbox complete"
        note="The box fills in 67 ms (4 frames); the strike-through, the parent's n/m and its pie change in the click frame; the task sound plays."
      >
        <div class="planner-motion-story-tasks">
          <CheckboxComplete
            checked={count() === SUBTASKS.length}
            onChange={(checked) => setDone(checked ? [...SUBTASKS] : [])}
            onComplete={() => playTaskCompletionSound()}
            label="Prepare the kickoff"
            meta={
              <>
                <span data-measure="parent-count">
                  {count()}/{SUBTASKS.length}
                </span>
                <ProgressPie done={count()} total={SUBTASKS.length} label={`${count()} of ${SUBTASKS.length} done`} />
              </>
            }
          />
          <ul class="planner-motion-story-subtasks">
            <For each={SUBTASKS}>
              {(task, index) => (
                <li data-measure={`subtask-${index()}`}>
                  <CheckboxComplete
                    checked={done().includes(task)}
                    onChange={(checked) => set(task, checked)}
                    onComplete={() => playTaskCompletionSound()}
                    label={task}
                  />
                </li>
              )}
            </For>
          </ul>
        </div>
      </Stage>
    );
  },
};

// #10 ─ LineSkeleton ──────────────────────────────────────────────────────────

const LINES = [
  { text: "2 eggs and a slice of toast", answer: "~280 kcal" },
  { text: "50 usd gas", answer: "-50 $" },
  { text: "25*18+120 =", answer: "570" },
];

/** Woday's answer came after about 530 ms; the frame-by-frame recording holds it longer (`?answerAfterMs=`). */
function answerAfterMs(): number {
  const asked = Number(new URLSearchParams(window.location.search).get("answerAfterMs"));
  return Number.isFinite(asked) && asked > 0 ? asked : 530;
}

export const PendingAnswer: Story = {
  render: () => {
    const [pending, setPending] = createSignal(false);
    let timer: ReturnType<typeof setTimeout> | undefined;
    onCleanup(() => clearTimeout(timer));
    const ask = () => {
      clearTimeout(timer);
      setPending(true);
      timer = setTimeout(() => setPending(false), answerAfterMs());
    };
    return (
      <Stage
        title="Line skeleton"
        note="A shimmer pill fades in over 167 ms (10 frames); after about 530 ms the answer replaces it in one frame."
      >
        <button type="button" class="planner-motion-story-pill" data-testid="skeleton-ask" onClick={ask}>
          Recalculate
        </button>
        <div class="planner-motion-story-lines">
          <For each={LINES}>
            {(line, index) => (
              <div class="planner-motion-story-line-row">
                <span>{line.text}</span>
                <span data-measure={`answer-${index()}`}>
                  <LineSkeleton pending={pending()} pendingLabel="Working out the answer">
                    {line.answer}
                  </LineSkeleton>
                </span>
              </div>
            )}
          </For>
        </div>
      </Stage>
    );
  },
};

// #11 ─ FadeToast ─────────────────────────────────────────────────────────────

export const UndoToast: Story = {
  render: () => {
    const [shown, setShown] = createSignal(0);
    onCleanup(() => toast.dismiss());
    return (
      <Stage
        title="Fade toast"
        note="Fades in place from 45 % to 100 % in 133 ms (8 frames), no slide or scale. The second button is the app's action toast, which now fades the same way."
      >
        <div class="planner-motion-story-row">
          <button
            type="button"
            class="planner-motion-story-pill"
            data-testid="toast-card"
            onClick={() => setShown((n) => n + 1)}
          >
            Save the page
          </button>
          <button
            type="button"
            class="planner-motion-story-pill"
            data-testid="toast-action"
            onClick={() => actionToast.success("Saved to Tasks", { description: "Product launch plan" })}
          >
            Action toast
          </button>
        </div>
        <For each={shown() > 0 ? [shown()] : []}>
          {(round) => (
            <div class="planner-motion-story-toast-slot" data-measure="fade-toast" data-round={round}>
              <FadeToast
                title="Saved to Tasks"
                item="Product launch plan"
                icon={<NotebookPen />}
                actions={[
                  { label: "Undo", onClick: () => setShown(0) },
                  { label: "Open", onClick: () => setShown(0) },
                ]}
              />
            </div>
          )}
        </For>
        <Toaster />
      </Stage>
    );
  },
};

// §3a ─ The rule ──────────────────────────────────────────────────────────────

export const TheRule: Story = {
  render: () => {
    const [layout, setLayout] = createSignal<"list" | "cards">("list");
    const [rows, setRows] = createSignal(["Design review", "Pushups ×100", "Create invoice"]);
    return (
      <Stage title="The rule" note="Page switches, layout switches and list inserts change in one frame: no tween.">
        <div class="planner-motion-story-row">
          <button
            type="button"
            class="planner-motion-story-pill"
            data-testid="rule-layout"
            onClick={() => setLayout((value) => (value === "list" ? "cards" : "list"))}
          >
            {layout() === "list" ? "Cards" : "List"}
          </button>
          <button
            type="button"
            class="planner-motion-story-pill"
            data-testid="rule-insert"
            onClick={() => setRows((all) => [`New task ${all.length + 1}`, ...all])}
          >
            Add task
          </button>
        </div>
        <ul class="planner-motion-story-rule" data-layout={layout()} data-measure="rule">
          <For each={rows()}>{(row) => <li>{row}</li>}</For>
        </ul>
      </Stage>
    );
  },
};
