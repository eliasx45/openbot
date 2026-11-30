/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): a view's items in its layout: List, Table and Cards are virtualized (only
 * the rows on screen are in the DOM, more load as the list nears its end), Board has one column per group.
 * Tasks have a checkbox that really completes them; a click opens the item. A layout switch and new rows change
 * in one frame (§3a); a group collapses with the Tasks page's motion (§3b #7).
 */
import type { PlannerEvent, PlannerTask, PlannerViewLayout } from "@openbot/contracts/planner";
import { plannerDraftGroup, plannerTaskDone } from "@openbot/contracts/planner-task-groups";
import type { PlannerViewEntry, PlannerViewField, PlannerViewRun } from "@openbot/contracts/planner-views";
import { Button, CalendarDays, ChevronDown, ChevronRight, Flame, StickyNote } from "@openbot/ui";
import { createEffect, createMemo, createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import { useText } from "../../text";
import { PlannerVirtualRows } from "./PlannerVirtualRows";
import {
  type PlannerTaskAgent,
  PRIORITY_LABEL,
  plannerAgentName,
  plannerDueLabel,
  SOURCE_LABEL,
  STATUS_LABEL,
} from "./planner-tasks-model";
import { captureRows, playCollapse } from "./planner-tasks-motion";
import {
  type PlannerViewListRow,
  plannerViewGroupTitle,
  plannerViewListRows,
  VIEW_FIELD_LABEL,
  viewEvent,
  viewGroupRow,
  viewItemRow,
  viewNote,
  viewTask,
} from "./planner-views-model";
import { TaskBotAvatar, TaskCheck } from "./TaskParts";

const GROUP_SIZE = 40;
const ROW_SIZE = 50;
const TABLE_SIZE = 36;
const CARD_SIZE = 104;
const CARD_MIN_WIDTH = 236;
const BOARD_CAP = 150;
const MORE_MARGIN_PX = 800;
const MORE_STEP = 400;

const DRAFT_LABEL = {
  none: "app.planner.tasks.draft.none",
  running: "app.planner.tasks.draft.running",
  ready: "app.planner.tasks.draft.ready",
  accepted: "app.planner.tasks.draft.accepted",
  failed: "app.planner.tasks.draft.failed",
} as const;

export interface ViewResultsActions {
  onToggleGroup: (key: string) => void;
  onToggleTask: (task: PlannerTask, done: boolean) => void;
  onOpen: (entry: PlannerViewEntry) => void;
  onNeedMore: (count: number) => void;
}

export interface ViewResultsProps {
  run: PlannerViewRun;
  layout: PlannerViewLayout;
  grouped: boolean;
  fields: readonly PlannerViewField[];
  today: string;
  agents: readonly PlannerTaskAgent[];
  collapsed: ReadonlySet<string>;
  actions: ViewResultsActions;
}

/** A task as the row should show it: a ticked box shows done at once, before the store answers. */
function withTick(task: PlannerTask, ticked: ReadonlyMap<string, boolean>): PlannerTask {
  const done = ticked.get(task.id);
  if (done === undefined || done === plannerTaskDone(task)) return task;
  return { ...task, status: done ? "done" : "todo" };
}

function eventWhen(
  event: PlannerEvent,
  today: string,
  format: (date: Date, options: Intl.DateTimeFormatOptions) => string,
): string {
  const day = event.start.slice(0, 10);
  const date = new Date(`${day}T12:00:00`);
  const label = day === today ? "" : format(date, { month: "short", day: "numeric" });
  if (event.allDay) return label;
  return `${label}${label ? ", " : ""}${event.start.slice(11, 16)}–${event.end.slice(11, 16)}`;
}

/** The chips a row or card shows, by the view's fields. */
export function ViewEntryMeta(props: {
  entry: PlannerViewEntry;
  fields: readonly PlannerViewField[];
  today: string;
  agents: readonly PlannerTaskAgent[];
}) {
  const { t, format } = useText();
  const has = (field: PlannerViewField) => props.fields.includes(field);
  return (
    <span class="planner-task-meta">
      <Switch>
        <Match when={viewTask(props.entry)}>
          {(task) => {
            const due = () => (has("date") ? plannerDueLabel(task(), props.today, t, format.date) : null);
            const overdue = () =>
              !plannerTaskDone(task()) && !task().due?.period && (task().due?.date ?? "9999") < props.today;
            return (
              <>
                <Show when={due()}>
                  {(label) => (
                    <span class="planner-meta-chip" data-overdue={overdue() ? "" : undefined}>
                      <CalendarDays aria-hidden="true" />
                      {label()}
                    </span>
                  )}
                </Show>
                <Show when={has("status")}>
                  <span class="planner-meta-chip">{t(STATUS_LABEL[task().status])}</span>
                </Show>
                <Show when={has("priority") && task().priority > 0}>
                  <span class="planner-meta-chip" data-priority={task().priority}>
                    <Flame aria-hidden="true" />
                    {t(PRIORITY_LABEL[task().priority])}
                  </span>
                </Show>
                <Show when={has("drafts") && plannerDraftGroup(task()) !== "none"}>
                  <span class="planner-meta-chip">{t(DRAFT_LABEL[plannerDraftGroup(task())])}</span>
                </Show>
                <Show when={has("source")}>
                  <span class="planner-meta-chip">{t(SOURCE_LABEL[task().source])}</span>
                </Show>
                <Show when={has("tags")}>
                  <For each={task().tags}>
                    {(tag) => <span class="planner-meta-chip planner-meta-tag">{`#${tag}`}</span>}
                  </For>
                </Show>
              </>
            );
          }}
        </Match>
        <Match when={viewEvent(props.entry)}>
          {(event) => {
            return (
              <>
                <Show when={has("date")}>
                  <span class="planner-meta-chip">
                    <CalendarDays aria-hidden="true" />
                    {eventWhen(event(), props.today, format.date) || t("app.planner.tasks.day.today")}
                  </span>
                </Show>
                <Show when={has("location") && event().location}>
                  {(location) => <span class="planner-meta-chip">{location()}</span>}
                </Show>
              </>
            );
          }}
        </Match>
        <Match when={viewNote(props.entry)}>
          {(note) => {
            return (
              <>
                <Show when={has("date") && note().date}>
                  {(date) => (
                    <span class="planner-meta-chip">
                      <CalendarDays aria-hidden="true" />
                      {format.date(new Date(`${date()}T12:00:00`), { month: "short", day: "numeric" })}
                    </span>
                  )}
                </Show>
                <Show when={has("tags")}>
                  <For each={note().tags}>
                    {(tag) => <span class="planner-meta-chip planner-meta-tag">{`#${tag}`}</span>}
                  </For>
                </Show>
              </>
            );
          }}
        </Match>
      </Switch>
    </span>
  );
}

/** The leading mark: a task's checkbox, an event's dot, a note's icon. */
export function ViewEntryMark(props: { entry: PlannerViewEntry; onToggle: (done: boolean) => void }) {
  return (
    <Switch>
      <Match when={viewTask(props.entry)}>{(task) => <TaskCheck task={task()} onToggle={props.onToggle} />}</Match>
      <Match when={props.entry.entity === "event"}>
        <span class="planner-view-mark planner-view-event-dot" aria-hidden="true" />
      </Match>
      <Match when={props.entry.entity === "note"}>
        <StickyNote class="planner-view-mark" aria-hidden="true" />
      </Match>
    </Switch>
  );
}

function done(entry: PlannerViewEntry): boolean {
  const task = viewTask(entry);
  return task !== undefined && plannerTaskDone(task);
}

function entryTitleKey(entry: PlannerViewEntry): string {
  return `${entry.entity}:${entry.item.id}`;
}

function GroupRow(props: {
  group: string;
  count: number;
  collapsed: boolean;
  today: string;
  agents: readonly PlannerTaskAgent[];
  onToggle: () => void;
}) {
  const { t, format } = useText();
  return (
    <Button
      variant="ghost"
      size="sm"
      class="planner-group-header"
      aria-expanded={!props.collapsed ? "true" : "false"}
      data-overdue={props.group === "overdue" ? "" : undefined}
      onClick={() => props.onToggle()}
    >
      <Show when={props.collapsed} fallback={<ChevronDown class="planner-group-chevron" aria-hidden="true" />}>
        <ChevronRight class="planner-group-chevron" aria-hidden="true" />
      </Show>
      <span class="planner-group-title">
        {plannerViewGroupTitle(props.group, props.today, props.agents, t, format.date)}
      </span>
      <span class="planner-group-count">{props.count}</span>
    </Button>
  );
}

export function ViewResults(props: ViewResultsProps) {
  const { t } = useText();
  const [ticked, setTicked] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  const [width, setWidth] = createSignal(960);
  let container: HTMLElement | undefined;
  // A fresh run carries the store's answer: the optimistic ticks are done.
  createEffect(
    () => props.run,
    () => {
      setTicked(new Map());
    },
  );
  const entry = (value: PlannerViewEntry): PlannerViewEntry =>
    value.entity === "task" ? { entity: "task", item: withTick(value.item, ticked()) } : value;
  const toggle = (task: PlannerTask, done: boolean) => {
    setTicked((current) => new Map(current).set(task.id, done));
    props.actions.onToggleTask(task, done);
  };
  const rows = createMemo(() => plannerViewListRows(props.run, { headers: props.grouped, collapsed: props.collapsed }));
  const columns = () => Math.max(1, Math.floor(width() / CARD_MIN_WIDTH));
  type CardsRow = { kind: "cards"; key: string; group: string; items: PlannerViewEntry[] };
  type CardRow = Extract<PlannerViewListRow, { kind: "group" }> | CardsRow;
  const cardsRow = (row: CardRow): CardsRow | undefined => (row.kind === "cards" ? row : undefined);
  const cardRows = createMemo((): CardRow[] => {
    const result: CardRow[] = [];
    let pending: PlannerViewEntry[] = [];
    let group = "";
    const flush = () => {
      if (pending.length === 0) return;
      result.push({ kind: "cards", key: `cards|${group}|${result.length}`, group, items: pending });
      pending = [];
    };
    for (const row of rows()) {
      if (row.kind === "group") {
        flush();
        result.push(row);
        group = row.group;
        continue;
      }
      group = row.group;
      pending.push(row.row.entry);
      if (pending.length >= columns()) flush();
    }
    flush();
    return result;
  });
  const boardColumns = createMemo(() => {
    const byGroup = new Map<string, PlannerViewEntry[]>();
    for (const row of props.run.rows) {
      const list = byGroup.get(row.group);
      if (list) list.push(row.entry);
      else byGroup.set(row.group, [row.entry]);
    }
    return props.run.groups.map((group) => ({ ...group, items: byGroup.get(group.key) ?? [] }));
  });

  onSettled(() => {
    const element = scroller();
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  });

  const onScroll = (event: Event) => {
    const element = event.currentTarget;
    if (!(element instanceof HTMLElement)) return;
    if (element.scrollTop + element.clientHeight > element.scrollHeight - MORE_MARGIN_PX)
      props.actions.onNeedMore(props.run.rows.length + MORE_STEP);
  };
  const toggleGroup = (key: string) => {
    const before = captureRows(container);
    props.actions.onToggleGroup(key);
    requestAnimationFrame(() => playCollapse(container, before, key));
  };

  const Row = (rowProps: { value: PlannerViewEntry; table: boolean }) => {
    const value = () => entry(rowProps.value);
    return (
      <div
        class={rowProps.table ? "planner-table-row planner-view-table-row" : "planner-list-row planner-view-row"}
        data-done={done(value()) ? "" : undefined}
        data-entry={entryTitleKey(value())}
      >
        <Button
          variant="ghost"
          class="planner-row-open"
          aria-label={t("app.planner.tasks.open", { title: value().item.title })}
          onClick={() => props.actions.onOpen(rowProps.value)}
        />
        <ViewEntryMark
          entry={value()}
          onToggle={(checked) => {
            const task = viewTask(rowProps.value);
            if (task) toggle(task, checked);
          }}
        />
        <Show
          when={rowProps.table}
          fallback={
            <span class="planner-list-body">
              <span class="planner-task-title">{value().item.title}</span>
              <ViewEntryMeta entry={value()} fields={props.fields} today={props.today} agents={props.agents} />
            </span>
          }
        >
          <span class="planner-view-cell planner-view-cell-title">{value().item.title}</span>
          <For each={props.fields}>
            {(field) => (
              <span class="planner-view-cell" data-field={field}>
                <TableCell entry={value()} field={field} today={props.today} agents={props.agents} />
              </span>
            )}
          </For>
        </Show>
        <Show when={!rowProps.table && props.fields.includes("bot") ? viewTask(value()) : undefined}>
          {(task) => <TaskBotAvatar task={task()} agents={props.agents} />}
        </Show>
      </div>
    );
  };

  return (
    <div
      class="planner-scroll planner-view-results"
      data-layout={props.layout}
      ref={setScroller}
      onScroll={onScroll}
      style={{ "--planner-view-columns": String(columns()) }}
    >
      <Switch>
        <Match when={props.layout === "board"}>
          <div class="planner-view-board">
            <For each={boardColumns()}>
              {(column) => (
                <section class="planner-view-column" aria-label={column.key}>
                  <header class="planner-view-column-head">
                    <span class="planner-group-title">
                      <GroupTitle group={column.key} today={props.today} agents={props.agents} />
                    </span>
                    <span class="planner-group-count">{column.count}</span>
                  </header>
                  <div class="planner-view-column-body">
                    <For each={column.items.slice(0, BOARD_CAP)}>
                      {(item) => <ViewCard entry={entry(item)} props={props} onToggle={toggle} />}
                    </For>
                    <Show when={column.count > Math.min(column.items.length, BOARD_CAP)}>
                      <span class="planner-view-more-note">
                        {t("app.planner.views.moreItems", {
                          count: column.count - Math.min(column.items.length, BOARD_CAP),
                        })}
                      </span>
                    </Show>
                  </div>
                </section>
              )}
            </For>
          </div>
        </Match>
        <Match when={props.layout === "cards"}>
          <PlannerVirtualRows
            class="planner-rows"
            rows={cardRows()}
            size={(row) => (row.kind === "group" ? GROUP_SIZE : CARD_SIZE)}
            scrollElement={scroller}
            renderRow={(row, virtual) => (
              <div
                class="planner-virtual-row"
                data-index={virtual["data-index"]}
                style={virtual.style}
                ref={virtual.ref}
              >
                <Show
                  when={cardsRow(row())}
                  fallback={
                    <GroupRow
                      group={row().group}
                      count={viewGroupRow(row())?.count ?? 0}
                      collapsed={viewGroupRow(row())?.collapsed ?? false}
                      today={props.today}
                      agents={props.agents}
                      onToggle={() => props.actions.onToggleGroup(row().group)}
                    />
                  }
                >
                  {(cards) => (
                    <div class="planner-view-card-row">
                      <For each={cards().items}>
                        {(item) => <ViewCard entry={entry(item)} props={props} onToggle={toggle} />}
                      </For>
                    </div>
                  )}
                </Show>
              </div>
            )}
          />
        </Match>
        <Match when={true}>
          <Show when={props.layout === "table"}>
            <div class="planner-table-row planner-table-header planner-view-table-row">
              <span class="planner-view-mark-space" aria-hidden="true" />
              <span class="planner-view-cell planner-view-cell-title">{t("app.planner.tasks.column.title")}</span>
              <For each={props.fields}>
                {(field) => (
                  <span class="planner-view-cell" data-field={field}>
                    {t(VIEW_FIELD_LABEL[field])}
                  </span>
                )}
              </For>
            </div>
          </Show>
          <PlannerVirtualRows
            class="planner-rows"
            as="ul"
            ref={(element) => {
              container = element;
            }}
            rows={rows()}
            size={(row) => (row.kind === "group" ? GROUP_SIZE : props.layout === "table" ? TABLE_SIZE : ROW_SIZE)}
            scrollElement={scroller}
            renderRow={(row, virtual) => (
              <li
                class="planner-virtual-row"
                data-index={virtual["data-index"]}
                style={virtual.style}
                ref={virtual.ref}
                data-row-key={row().key}
                data-row-group={row().kind === "group" ? "" : row().group}
              >
                <Show
                  when={viewItemRow(row())}
                  fallback={
                    <div class="planner-group-row">
                      <GroupRow
                        group={row().group}
                        count={viewGroupRow(row())?.count ?? 0}
                        collapsed={viewGroupRow(row())?.collapsed ?? false}
                        today={props.today}
                        agents={props.agents}
                        onToggle={() => toggleGroup(row().group)}
                      />
                    </div>
                  }
                >
                  {(item) => <Row value={item().row.entry} table={props.layout === "table"} />}
                </Show>
              </li>
            )}
          />
        </Match>
      </Switch>
    </div>
  );
}

function GroupTitle(props: { group: string; today: string; agents: readonly PlannerTaskAgent[] }) {
  const { t, format } = useText();
  return <>{plannerViewGroupTitle(props.group, props.today, props.agents, t, format.date)}</>;
}

function ViewCard(cardProps: {
  entry: PlannerViewEntry;
  props: ViewResultsProps;
  onToggle: (task: PlannerTask, done: boolean) => void;
}) {
  const { t } = useText();
  const props = cardProps.props;
  return (
    <div
      class="planner-card planner-view-card"
      data-done={cardProps.entry.entity === "task" && plannerTaskDone(cardProps.entry.item) ? "" : undefined}
      data-entry={entryTitleKey(cardProps.entry)}
    >
      <Button
        variant="ghost"
        class="planner-row-open"
        aria-label={t("app.planner.tasks.open", { title: cardProps.entry.item.title })}
        onClick={() => props.actions.onOpen(cardProps.entry)}
      />
      <span class="planner-card-head">
        <ViewEntryMark
          entry={cardProps.entry}
          onToggle={(done) => cardProps.entry.entity === "task" && cardProps.onToggle(cardProps.entry.item, done)}
        />
        <span class="planner-task-title">{cardProps.entry.item.title}</span>
      </span>
      <ViewEntryMeta entry={cardProps.entry} fields={props.fields} today={props.today} agents={props.agents} />
    </div>
  );
}

function TableCell(props: {
  entry: PlannerViewEntry;
  field: PlannerViewField;
  today: string;
  agents: readonly PlannerTaskAgent[];
}) {
  const { t, format } = useText();
  const text = (): string => {
    const entry = props.entry;
    if (entry.entity === "task") {
      const task = entry.item;
      switch (props.field) {
        case "date":
          return plannerDueLabel(task, props.today, t, format.date) ?? "";
        case "priority":
          return task.priority > 0 ? t(PRIORITY_LABEL[task.priority]) : "";
        case "status":
          return t(STATUS_LABEL[task.status]);
        case "tags":
          return task.tags.map((tag) => `#${tag}`).join(" ");
        case "bot":
          return (
            plannerAgentName(
              props.agents,
              task.assignees[0] ?? (task.owner.kind === "agent" ? task.owner.agentId : null),
            ) ?? ""
          );
        case "source":
          return t(SOURCE_LABEL[task.source]);
        case "drafts": {
          const group = plannerDraftGroup(task);
          return group === "none" ? "" : t(DRAFT_LABEL[group]);
        }
        case "location":
          return "";
      }
    }
    if (entry.entity === "event") {
      if (props.field === "date")
        return eventWhen(entry.item, props.today, format.date) || t("app.planner.tasks.day.today");
      if (props.field === "location") return entry.item.location ?? "";
      return "";
    }
    if (props.field === "date" && entry.item.date)
      return format.date(new Date(`${entry.item.date}T12:00:00`), { month: "short", day: "numeric" });
    if (props.field === "tags") return entry.item.tags.map((tag) => `#${tag}`).join(" ");
    return "";
  };
  return <>{text()}</>;
}
