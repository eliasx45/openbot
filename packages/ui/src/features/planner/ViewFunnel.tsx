/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): a saved view's settings (Woday's slider menu: Layout, Arrange, Filter,
 * Display, Reset) and its filter pills. Every change edits the view's draft; the host keeps it temporary until
 * Save. Menus open and close as the app's other menus; the pills bar reveals with `FilterBarReveal` (§3b #8).
 */
import {
  PLANNER_DRAFT_GROUPS,
  PLANNER_SOURCES,
  PLANNER_TASK_STATUSES,
  PLANNER_VIEW_DUE_PRESETS,
  type PlannerDraftGroup,
  type PlannerPriority,
  type PlannerSource,
  type PlannerTaskStatus,
  type PlannerView,
  type PlannerViewDuePreset,
  type PlannerViewLayout,
  type PlannerViewQuery,
} from "@openbot/contracts/planner";
import { PLANNER_USER_OWNER } from "@openbot/contracts/planner-task-groups";
import {
  PLANNER_VIEW_FIELDS,
  PLANNER_VIEW_SORTS,
  PLANNER_VIEW_TYPES,
  type PlannerViewGroupBy,
  type PlannerViewSpec,
  type PlannerViewType,
  plannerBlankView,
  plannerViewFields,
  plannerViewGroupBy,
  plannerViewSort,
  plannerViewTypes,
} from "@openbot/contracts/planner-views";
import {
  Button,
  buttonVariants,
  Check,
  ChevronDown,
  DropdownMenu,
  Input,
  Search,
  SlidersHorizontal,
  X,
} from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import {
  type PlannerTaskAgent,
  PRIORITY_LABEL,
  plannerToggle,
  SORT_LABEL,
  SOURCE_LABEL,
  STATUS_LABEL,
} from "./planner-tasks-model";
import {
  VIEW_DUE_LABEL,
  VIEW_FIELD_LABEL,
  VIEW_GROUP_LABEL,
  VIEW_LAYOUT_LABEL,
  VIEW_TYPE_LABEL,
} from "./planner-views-model";

const PRIORITIES: readonly PlannerPriority[] = [3, 2, 1, 0];
const DRAFT_LABEL = {
  none: "app.planner.tasks.draft.none",
  running: "app.planner.tasks.draft.running",
  ready: "app.planner.tasks.draft.ready",
  accepted: "app.planner.tasks.draft.accepted",
  failed: "app.planner.tasks.draft.failed",
} as const satisfies Record<PlannerDraftGroup, string>;

export interface ViewFunnelProps {
  spec: PlannerViewSpec;
  onChange: (spec: PlannerViewSpec) => void;
  agents: readonly PlannerTaskAgent[];
  tags: readonly string[];
  folders?: readonly PlannerView[] | undefined;
  layouts: readonly PlannerViewLayout[];
  groupBys: readonly PlannerViewGroupBy[];
  /** The Types filter (not on a page whose items are one type). */
  types?: boolean | undefined;
  /** The Display › Fields menu. */
  fields?: boolean | undefined;
}

function Mark(props: { on: boolean }) {
  return (
    <span class="ui-menu-check" data-checked={props.on ? "" : undefined} aria-hidden="true">
      <Show when={props.on}>
        <Check />
      </Show>
    </span>
  );
}

function Sub(props: { label: string; value?: string | null | undefined; children: JSX.Element }) {
  return (
    <DropdownMenu.Sub overlap gutter={4}>
      <DropdownMenu.SubTrigger>
        <span>{props.label}</span>
        <Show when={props.value}>{(value) => <span class="planner-menu-value">{value()}</span>}</Show>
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

/** Drops empty filters, so a cleared filter leaves no trace in the saved view. */
function cleanQuery(query: PlannerViewQuery): PlannerViewQuery {
  const next: PlannerViewQuery = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === false || value === "") continue;
    if (Array.isArray(value) && value.length === 0) continue;
    Object.assign(next, { [key]: value });
  }
  return next;
}

function useViewMenu(props: ViewFunnelProps) {
  const { t } = useText();
  const query = () => props.spec.query;
  const setQuery = (patch: Partial<PlannerViewQuery>) =>
    props.onChange({ ...props.spec, query: cleanQuery({ ...props.spec.query, ...patch }) });
  const check = (on: () => boolean, label: () => string, toggle: () => void) => (
    <DropdownMenu.CheckboxItem checked={on()} closeOnSelect={false} onChange={toggle}>
      <Mark on={on()} />
      <span>{label()}</span>
    </DropdownMenu.CheckboxItem>
  );
  const radio = <T extends string>(
    values: readonly T[],
    current: () => T | null,
    label: (value: T) => string,
    pick: (value: T) => void,
  ) => (
    <DropdownMenu.RadioGroup
      value={current() ?? ""}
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
  const types = () => plannerViewTypes(query());
  const explicitTypes = (): PlannerViewType[] =>
    (query().entities ?? []).filter((entity): entity is PlannerViewType =>
      PLANNER_VIEW_TYPES.some((type) => type === entity),
    );
  const duePreset = (): PlannerViewDuePreset | null => query().due?.preset ?? null;
  return {
    t,
    query,
    setQuery,
    layout: () =>
      radio(
        props.layouts,
        () => props.spec.layout,
        (value) => t(VIEW_LAYOUT_LABEL[value]),
        (layout) => props.onChange({ ...props.spec, layout }),
      ),
    group: () =>
      radio(
        props.groupBys,
        () => plannerViewGroupBy(props.spec),
        (value) => t(VIEW_GROUP_LABEL[value]),
        (group) => props.onChange({ ...props.spec, group }),
      ),
    sort: () => (
      <>
        {radio(
          PLANNER_VIEW_SORTS,
          () => plannerViewSort(props.spec),
          (value) => t(SORT_LABEL[value]),
          (sort) => props.onChange({ ...props.spec, sort }),
        )}
        <DropdownMenu.Separator />
        {check(
          () => props.spec.sortDesc === true,
          () => t("app.planner.views.sortDesc"),
          () => props.onChange({ ...props.spec, sortDesc: props.spec.sortDesc ? undefined : true }),
        )}
      </>
    ),
    types: () => (
      <For each={PLANNER_VIEW_TYPES}>
        {(type) =>
          check(
            () => explicitTypes().includes(type),
            () => t(VIEW_TYPE_LABEL[type]),
            () => setQuery({ entities: plannerToggle(explicitTypes(), type) }),
          )
        }
      </For>
    ),
    status: () => (
      <For each={PLANNER_TASK_STATUSES}>
        {(status: PlannerTaskStatus) =>
          check(
            () => (query().status ?? []).includes(status),
            () => t(STATUS_LABEL[status]),
            () => setQuery({ status: plannerToggle(query().status ?? [], status) }),
          )
        }
      </For>
    ),
    due: () =>
      radio(
        PLANNER_VIEW_DUE_PRESETS,
        duePreset,
        (value) => t(VIEW_DUE_LABEL[value]),
        (preset) => setQuery({ due: duePreset() === preset ? undefined : { preset } }),
      ),
    priority: () => (
      <For each={PRIORITIES}>
        {(priority) =>
          check(
            () => (query().priority ?? []).includes(priority),
            () => t(PRIORITY_LABEL[priority]),
            () => setQuery({ priority: plannerToggle(query().priority ?? [], priority) }),
          )
        }
      </For>
    ),
    owners: () => (
      <>
        {check(
          () => (query().owners ?? []).includes(PLANNER_USER_OWNER),
          () => t("app.planner.tasks.owner.noBot"),
          () => setQuery({ owners: plannerToggle(query().owners ?? [], PLANNER_USER_OWNER) }),
        )}
        <For each={props.agents}>
          {(agent) =>
            check(
              () => (query().owners ?? []).includes(agent.id),
              () => agent.name,
              () => setQuery({ owners: plannerToggle(query().owners ?? [], agent.id) }),
            )
          }
        </For>
      </>
    ),
    assignees: () => (
      <>
        {check(
          () => (query().assignees ?? []).includes("none"),
          () => t("app.planner.views.noAssignee"),
          () => setQuery({ assignees: plannerToggle(query().assignees ?? [], "none") }),
        )}
        <For each={props.agents}>
          {(agent) =>
            check(
              () => (query().assignees ?? []).includes(agent.id),
              () => agent.name,
              () => setQuery({ assignees: plannerToggle(query().assignees ?? [], agent.id) }),
            )
          }
        </For>
      </>
    ),
    drafts: () => (
      <For each={PLANNER_DRAFT_GROUPS}>
        {(group) =>
          check(
            () => (query().drafts ?? []).includes(group),
            () => t(DRAFT_LABEL[group]),
            () => setQuery({ drafts: plannerToggle(query().drafts ?? [], group) }),
          )
        }
      </For>
    ),
    sources: () => (
      <>
        <For each={PLANNER_SOURCES}>
          {(source: PlannerSource) =>
            check(
              () => (query().sources ?? []).includes(source),
              () => t(SOURCE_LABEL[source]),
              () => setQuery({ sources: plannerToggle(query().sources ?? [], source) }),
            )
          }
        </For>
        <DropdownMenu.Separator />
        {check(
          () => query().recurring === true,
          () => t("app.planner.views.recurring"),
          () => setQuery({ recurring: !query().recurring }),
        )}
      </>
    ),
    tags: () => (
      <Show
        when={props.tags.length > 0}
        fallback={<span class="planner-menu-label">{t("app.planner.tasks.filter.noTags")}</span>}
      >
        <For each={props.tags}>
          {(tag) =>
            check(
              () => (query().tags ?? []).includes(tag),
              () => `#${tag}`,
              () => setQuery({ tags: plannerToggle(query().tags ?? [], tag) }),
            )
          }
        </For>
      </Show>
    ),
    folders: () => (
      <For each={props.folders ?? []}>
        {(folder) =>
          check(
            () => (query().folders ?? []).includes(folder.id),
            () => folder.name,
            () => setQuery({ folders: plannerToggle(query().folders ?? [], folder.id) }),
          )
        }
      </For>
    ),
    hideCompleted: () =>
      check(
        () => query().hideCompleted === true,
        () => t("app.planner.tasks.filter.hideCompleted"),
        () => setQuery({ hideCompleted: !query().hideCompleted }),
      ),
    fields: () => (
      <For each={PLANNER_VIEW_FIELDS}>
        {(field) =>
          check(
            () => plannerViewFields(props.spec).includes(field),
            () => t(VIEW_FIELD_LABEL[field]),
            () => props.onChange({ ...props.spec, fields: plannerToggle(plannerViewFields(props.spec), field) }),
          )
        }
      </For>
    ),
    reset: () => {
      const blank = plannerBlankView(props.spec.page);
      props.onChange({ ...props.spec, query: blank.query, group: blank.group, sort: blank.sort, sortDesc: undefined });
    },
    duePreset,
    viewTypes: types,
  };
}

/** The slider button and its menu. */
export function ViewFunnel(props: ViewFunnelProps) {
  const menu = useViewMenu(props);
  const t = menu.t;
  const taskFilters = () => menu.viewTypes().has("task");
  return (
    <DropdownMenu.Root placement="bottom-end" gutter={4}>
      <DropdownMenu.Trigger
        class={[
          buttonVariants({ variant: "ghost", size: "icon-sm" }),
          "planner-funnel-button",
          "planner-view-settings",
        ]}
        aria-label={t("app.planner.views.settings")}
      >
        <SlidersHorizontal aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="planner-menu" aria-label={t("app.planner.views.settings")}>
          <Show when={props.layouts.length > 1}>
            <span class="planner-menu-label">{t("app.planner.tasks.layout.label")}</span>
            {menu.layout()}
            <DropdownMenu.Separator />
          </Show>
          <span class="planner-menu-label">{t("app.planner.tasks.arrange")}</span>
          <Sub label={t("app.planner.tasks.groupBy.label")} value={t(VIEW_GROUP_LABEL[plannerViewGroupBy(props.spec)])}>
            {menu.group()}
          </Sub>
          <Sub label={t("app.planner.tasks.sort.label")} value={t(SORT_LABEL[plannerViewSort(props.spec)])}>
            {menu.sort()}
          </Sub>
          <DropdownMenu.Separator />
          <span class="planner-menu-label">{t("app.planner.tasks.filter.label")}</span>
          <Show when={props.types}>
            <Sub label={t("app.planner.views.filter.types")}>{menu.types()}</Sub>
          </Show>
          <Sub label={t("app.planner.views.filter.status")}>{menu.status()}</Sub>
          <Sub label={t("app.planner.views.filter.due")}>{menu.due()}</Sub>
          <Sub label={t("app.planner.tasks.filter.priority")}>{menu.priority()}</Sub>
          <Show when={taskFilters()}>
            <Sub label={t("app.planner.views.filter.owner")}>{menu.owners()}</Sub>
            <Sub label={t("app.planner.views.filter.assignee")}>{menu.assignees()}</Sub>
            <Sub label={t("app.planner.views.filter.drafts")}>{menu.drafts()}</Sub>
          </Show>
          <Sub label={t("app.planner.views.filter.source")}>{menu.sources()}</Sub>
          <Sub label={t("app.planner.tasks.filter.tags")}>{menu.tags()}</Sub>
          <Show when={(props.folders?.length ?? 0) > 0}>
            <Sub label={t("app.planner.views.filter.folders")}>{menu.folders()}</Sub>
          </Show>
          {menu.hideCompleted()}
          <Show when={props.fields}>
            <DropdownMenu.Separator />
            <span class="planner-menu-label">{t("app.planner.views.display")}</span>
            <Sub label={t("app.planner.views.fields")}>{menu.fields()}</Sub>
          </Show>
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={menu.reset}>{t("app.planner.tasks.filter.reset")}</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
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

/** The pills under the title: one per filter, naming what is set; × clears it. */
export function ViewFilterBar(props: ViewFunnelProps) {
  const menu = useViewMenu(props);
  const t = menu.t;
  const query = menu.query;
  const count = (list: readonly unknown[] | undefined) => (list && list.length > 0 ? String(list.length) : null);
  const taskFilters = () => menu.viewTypes().has("task");
  return (
    <div class="planner-filter-bar">
      <div class="planner-pills" role="toolbar" aria-label={t("app.planner.tasks.filterBar")}>
        <span class="planner-pill-search">
          <Search aria-hidden="true" />
          <Input
            size="sm"
            class="planner-search-input"
            aria-label={t("app.planner.views.search")}
            placeholder={t("app.planner.views.search")}
            value={query().text ?? ""}
            onValueChange={(text: string) => menu.setQuery({ text })}
          />
        </span>
        <Show when={props.types}>
          <Pill
            label={t("app.planner.views.filter.types")}
            value={
              query().entities?.length
                ? (query().entities ?? [])
                    .flatMap((type) => (type === "view" ? [] : [t(VIEW_TYPE_LABEL[type])]))
                    .join(" · ")
                : null
            }
            onClear={() => menu.setQuery({ entities: undefined })}
          >
            {menu.types()}
          </Pill>
        </Show>
        <Pill
          label={t("app.planner.views.filter.status")}
          value={count(query().status)}
          onClear={() => menu.setQuery({ status: undefined })}
        >
          {menu.status()}
        </Pill>
        <Pill
          label={t("app.planner.views.filter.due")}
          value={menu.duePreset() ? t(VIEW_DUE_LABEL[menu.duePreset() ?? "today"]) : null}
          onClear={() => menu.setQuery({ due: undefined })}
        >
          {menu.due()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.filter.priority")}
          value={count(query().priority)}
          onClear={() => menu.setQuery({ priority: undefined })}
        >
          {menu.priority()}
        </Pill>
        <Show when={taskFilters()}>
          <Pill
            label={t("app.planner.views.filter.owner")}
            value={count(query().owners)}
            onClear={() => menu.setQuery({ owners: undefined })}
          >
            {menu.owners()}
          </Pill>
          <Pill
            label={t("app.planner.views.filter.drafts")}
            value={count(query().drafts)}
            onClear={() => menu.setQuery({ drafts: undefined })}
          >
            {menu.drafts()}
          </Pill>
        </Show>
        <Pill
          label={t("app.planner.tasks.filter.tags")}
          value={count(query().tags)}
          onClear={() => menu.setQuery({ tags: undefined })}
        >
          {menu.tags()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.groupBy.label")}
          value={plannerViewGroupBy(props.spec) === "none" ? null : t(VIEW_GROUP_LABEL[plannerViewGroupBy(props.spec)])}
          onClear={() => props.onChange({ ...props.spec, group: "none" })}
        >
          {menu.group()}
        </Pill>
        <Pill
          label={t("app.planner.tasks.sort.label")}
          value={`${t(SORT_LABEL[plannerViewSort(props.spec)])}${props.spec.sortDesc ? " ↓" : ""}`}
        >
          {menu.sort()}
        </Pill>
        <Button
          variant="ghost"
          size="xs"
          class="planner-pill"
          aria-pressed={query().hideCompleted ? "true" : "false"}
          data-active={query().hideCompleted ? "" : undefined}
          onClick={() => menu.setQuery({ hideCompleted: !query().hideCompleted })}
        >
          {t("app.planner.tasks.filter.hideCompleted")}
        </Button>
      </div>
    </div>
  );
}
