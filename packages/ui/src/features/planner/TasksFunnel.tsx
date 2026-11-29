import type { PlannerPriority, PlannerSource } from "@openbot/contracts/planner";
import { PLANNER_SOURCES } from "@openbot/contracts/planner";
import {
  DEFAULT_PLANNER_TASK_FILTER,
  PLANNER_TASK_GROUP_BYS,
  PLANNER_TASK_LAYOUTS,
  PLANNER_TASK_SHOWS,
  PLANNER_TASK_SORTS,
  PLANNER_USER_OWNER,
  type PlannerTaskFilter,
  plannerTaskFilterCount,
} from "@openbot/contracts/planner-task-groups";
import {
  Button,
  buttonVariants,
  Check,
  ChevronDown,
  DropdownMenu,
  Filter,
  Input,
  LayoutDashboard,
  List,
  Search,
  Table2,
  X,
} from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import {
  DEFAULT_PLANNER_TASKS_VIEW,
  GROUP_BY_LABEL,
  LAYOUT_LABEL,
  type PlannerTaskAgent,
  type PlannerTasksViewState,
  PRIORITY_LABEL,
  plannerToggle,
  SHOW_LABEL,
  SORT_LABEL,
  SOURCE_LABEL,
} from "./planner-tasks-model";

const PRIORITIES: readonly PlannerPriority[] = [3, 2, 1, 0];

function Mark(props: { on: boolean }) {
  return (
    <span class="ui-menu-check" data-checked={props.on ? "" : undefined} aria-hidden="true">
      <Show when={props.on}>
        <Check />
      </Show>
    </span>
  );
}

interface TasksFunnelProps {
  view: PlannerTasksViewState;
  agents: readonly PlannerTaskAgent[];
  tags: readonly string[];
  onView: (next: PlannerTasksViewState) => void;
}

function useFunnelItems(props: TasksFunnelProps) {
  const { t } = useText();
  const filter = () => props.view.filter;
  const setFilter = (patch: Partial<PlannerTaskFilter>) =>
    props.onView({ ...props.view, filter: { ...props.view.filter, ...patch } });
  const check = (on: () => boolean, label: string, toggle: () => void) => (
    <DropdownMenu.CheckboxItem checked={on()} closeOnSelect={false} onChange={toggle}>
      <Mark on={on()} />
      <span>{label}</span>
    </DropdownMenu.CheckboxItem>
  );
  const radio = <T extends string>(
    values: readonly T[],
    current: () => T,
    label: (value: T) => string,
    pick: (value: T) => void,
  ) => (
    <DropdownMenu.RadioGroup
      value={current()}
      onChange={(value: string) => {
        const found = values.find((entry) => entry === value);
        if (found !== undefined) pick(found);
      }}
    >
      <For each={values}>
        {(value) => (
          <DropdownMenu.RadioItem value={value} closeOnSelect={false}>
            <Mark on={current() === value} />
            <span>{label(value)}</span>
          </DropdownMenu.RadioItem>
        )}
      </For>
    </DropdownMenu.RadioGroup>
  );
  return {
    layout: () =>
      radio(
        PLANNER_TASK_LAYOUTS,
        () => props.view.layout,
        (value) => t(LAYOUT_LABEL[value]),
        (layout) => props.onView({ ...props.view, layout }),
      ),
    group: () =>
      radio(
        PLANNER_TASK_GROUP_BYS,
        () => props.view.groupBy,
        (value) => t(GROUP_BY_LABEL[value]),
        (groupBy) => props.onView({ ...props.view, groupBy }),
      ),
    sort: () =>
      radio(
        PLANNER_TASK_SORTS,
        () => props.view.sort,
        (value) => t(SORT_LABEL[value]),
        (sort) => props.onView({ ...props.view, sort }),
      ),
    show: () =>
      radio(
        PLANNER_TASK_SHOWS,
        () => filter().show,
        (value) => t(SHOW_LABEL[value]),
        (show) => setFilter({ show }),
      ),
    priority: () => (
      <For each={PRIORITIES}>
        {(priority) =>
          check(
            () => filter().priorities.includes(priority),
            t(PRIORITY_LABEL[priority]),
            () => setFilter({ priorities: plannerToggle(filter().priorities, priority) }),
          )
        }
      </For>
    ),
    tags: () => (
      <Show
        when={props.tags.length > 0}
        fallback={<span class="planner-menu-label">{t("app.planner.tasks.filter.noTags")}</span>}
      >
        <For each={props.tags}>
          {(tag) =>
            check(
              () => filter().tags.includes(tag),
              `#${tag}`,
              () => setFilter({ tags: plannerToggle(filter().tags, tag) }),
            )
          }
        </For>
      </Show>
    ),
    bots: () => (
      <>
        {check(
          () => filter().owners.includes(PLANNER_USER_OWNER),
          t("app.planner.tasks.owner.noBot"),
          () => setFilter({ owners: plannerToggle(filter().owners, PLANNER_USER_OWNER) }),
        )}
        <For each={props.agents}>
          {(agent) =>
            check(
              () => filter().owners.includes(agent.id),
              agent.name,
              () => setFilter({ owners: plannerToggle(filter().owners, agent.id) }),
            )
          }
        </For>
      </>
    ),
    sources: () => (
      <>
        {check(
          () => filter().includeDone,
          t("app.planner.tasks.filter.showCompleted"),
          () => setFilter({ includeDone: !filter().includeDone }),
        )}
        <DropdownMenu.Separator />
        <For each={PLANNER_SOURCES}>
          {(source: PlannerSource) =>
            check(
              () => filter().sources.includes(source),
              t(SOURCE_LABEL[source]),
              () => setFilter({ sources: plannerToggle(filter().sources, source) }),
            )
          }
        </For>
      </>
    ),
    reset: () =>
      props.onView({
        ...props.view,
        groupBy: DEFAULT_PLANNER_TASKS_VIEW.groupBy,
        sort: DEFAULT_PLANNER_TASKS_VIEW.sort,
        filter: DEFAULT_PLANNER_TASK_FILTER,
      }),
    setFilter,
  };
}

function Sub(props: { label: string; children: JSX.Element }) {
  return (
    <DropdownMenu.Sub overlap gutter={4}>
      <DropdownMenu.SubTrigger>
        <span>{props.label}</span>
        <ChevronDown class="planner-sub-chevron" aria-hidden="true" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent class="ui-action-menu planner-menu" aria-label={props.label}>
          {props.children}
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

export function TasksFunnel(props: TasksFunnelProps) {
  const { t } = useText();
  const items = useFunnelItems(props);
  const active = () => plannerTaskFilterCount(props.view.filter);
  return (
    <div class="planner-funnel">
      <div class="planner-layout-switch">
        <For each={PLANNER_TASK_LAYOUTS}>
          {(layout) => (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t(LAYOUT_LABEL[layout])}
              aria-pressed={props.view.layout === layout ? "true" : "false"}
              onClick={() => props.onView({ ...props.view, layout })}
            >
              <Show when={layout === "list"}>
                <List aria-hidden="true" />
              </Show>
              <Show when={layout === "board"}>
                <LayoutDashboard aria-hidden="true" />
              </Show>
              <Show when={layout === "table"}>
                <Table2 aria-hidden="true" />
              </Show>
            </Button>
          )}
        </For>
      </div>
      <DropdownMenu.Root placement="bottom-end" gutter={4}>
        <DropdownMenu.Trigger
          class={[buttonVariants({ variant: "ghost", size: "icon-sm" }), "planner-funnel-button"]}
          aria-label={t("app.planner.tasks.viewOptions")}
        >
          <Filter aria-hidden="true" />
          <Show when={active() > 0}>
            <span class="planner-funnel-dot" aria-hidden="true" />
          </Show>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="planner-menu" aria-label={t("app.planner.tasks.viewOptions")}>
            <span class="planner-menu-label">{t("app.planner.tasks.layout.label")}</span>
            {items.layout()}
            <DropdownMenu.Separator />
            <span class="planner-menu-label">{t("app.planner.tasks.arrange")}</span>
            <Sub label={t("app.planner.tasks.groupBy.label")}>{items.group()}</Sub>
            <Sub label={t("app.planner.tasks.sort.label")}>{items.sort()}</Sub>
            <DropdownMenu.Separator />
            <span class="planner-menu-label">{t("app.planner.tasks.filter.label")}</span>
            <Sub label={t("app.planner.tasks.filter.show")}>{items.show()}</Sub>
            <Sub label={t("app.planner.tasks.filter.priority")}>{items.priority()}</Sub>
            <Sub label={t("app.planner.tasks.filter.tags")}>{items.tags()}</Sub>
            <Sub label={t("app.planner.tasks.filter.bots")}>{items.bots()}</Sub>
            <DropdownMenu.Separator />
            <Sub label={t("app.planner.tasks.filter.sources")}>{items.sources()}</Sub>
            <DropdownMenu.Separator />
            <DropdownMenu.Item onSelect={items.reset}>{t("app.planner.tasks.filter.reset")}</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Button
        variant="ghost"
        size="icon-sm"
        class="planner-pills-toggle"
        aria-label={t("app.planner.tasks.filterBar")}
        aria-expanded={props.view.pills ? "true" : "false"}
        onClick={() => props.onView({ ...props.view, pills: !props.view.pills })}
      >
        <ChevronDown aria-hidden="true" />
      </Button>
    </div>
  );
}

function Pill(props: { label: string; value: string | null; onClear?: () => void; children: JSX.Element }) {
  const { t } = useText();
  return (
    <span class="planner-pill" data-active={props.value !== null ? "" : undefined}>
      <DropdownMenu.Root placement="bottom-start" gutter={4}>
        <DropdownMenu.Trigger class={[buttonVariants({ variant: "ghost", size: "xs" }), "planner-pill-trigger"]}>
          <span>{props.label}</span>
          <Show when={props.value}>{(value) => <span class="planner-pill-value">{value()}</span>}</Show>
          <ChevronDown class="planner-pill-chevron" aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="planner-menu" aria-label={props.label}>
            {props.children}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <Show when={props.value !== null && props.onClear}>
        {(clear) => (
          <Button
            variant="ghost"
            size="icon-xs"
            class="planner-pill-clear"
            aria-label={t("app.planner.tasks.filter.clear", { name: props.label })}
            onClick={() => clear()()}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </Show>
    </span>
  );
}

export function TasksFilterBar(props: TasksFunnelProps) {
  const { t } = useText();
  const items = useFunnelItems(props);
  const filter = () => props.view.filter;
  const count = (list: readonly unknown[]) => (list.length === 0 ? null : String(list.length));
  return (
    <div class="planner-filter-bar">
      <div class="planner-pills" role="toolbar" aria-label={t("app.planner.tasks.filterBar")}>
        <span class="planner-pill-search">
          <Search aria-hidden="true" />
          <Input
            size="sm"
            class="planner-search-input"
            aria-label={t("app.planner.tasks.filter.search")}
            placeholder={t("app.planner.tasks.filter.search")}
            value={filter().text}
            onValueChange={(text: string) => items.setFilter({ text })}
          />
        </span>
        <Pill
          label={t("app.planner.tasks.filter.show")}
          value={filter().show === "all" ? null : t(SHOW_LABEL[filter().show])}
          onClear={() => items.setFilter({ show: "all" })}
        >
          {items.show()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.filter.priority")}
          value={count(filter().priorities)}
          onClear={() => items.setFilter({ priorities: [] })}
        >
          {items.priority()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.filter.tags")}
          value={count(filter().tags)}
          onClear={() => items.setFilter({ tags: [] })}
        >
          {items.tags()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.filter.bots")}
          value={count(filter().owners)}
          onClear={() => items.setFilter({ owners: [] })}
        >
          {items.bots()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.filter.sources")}
          value={count(filter().sources)}
          onClear={() => items.setFilter({ sources: [] })}
        >
          {items.sources()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.groupBy.label")}
          value={props.view.groupBy === "date" ? null : t(GROUP_BY_LABEL[props.view.groupBy])}
          onClear={() => props.onView({ ...props.view, groupBy: "date" })}
        >
          {items.group()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.sort.label")}
          value={props.view.sort === "manual" ? null : t(SORT_LABEL[props.view.sort])}
          onClear={() => props.onView({ ...props.view, sort: "manual" })}
        >
          {items.sort()}
        </Pill>
        <Button
          variant="ghost"
          size="xs"
          class="planner-pill"
          aria-pressed={!filter().includeDone ? "true" : "false"}
          data-active={filter().includeDone ? undefined : ""}
          onClick={() => items.setFilter({ includeDone: !filter().includeDone })}
        >
          {t("app.planner.tasks.filter.hideCompleted")}
        </Button>
      </div>
    </div>
  );
}
