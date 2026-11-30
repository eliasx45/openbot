import { formatPrice, summariesFor } from "@openbot/contracts/collection-values";
import {
  COLLECTION_FILTER_OPS,
  COLLECTION_LAYOUTS,
  COLLECTION_TEMPLATES,
  type CollectionCell,
  type CollectionColumn,
  type CollectionDescription,
  type CollectionFilter,
  type CollectionFilterOp,
  type CollectionInfo,
  type CollectionLayout,
  type CollectionPropertyMeta,
  type CollectionRow,
  type CollectionSummary,
  type CollectionTemplate,
  type CollectionViewConfig,
  type CollectionViews,
} from "@openbot/contracts/collections";
import { isOneOf } from "@openbot/contracts/runtime-values";
import type { AppTextKey } from "@openbot/i18n";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { Button, IconButton } from "../../button";
import { Checkbox } from "../../checkbox";
import { Tabs } from "../../complex";
import { Field, Input, NativeSelect } from "../../form";
import { Filter, LayoutDashboard, LayoutGrid, List, Plus, TableIcon, Trash2, X } from "../../icons";
import { AnchoredPopover } from "../../planner-motion/AnchoredPopover";
import { SidePane } from "../../planner-motion/SidePane";
import { useText } from "../../text";
import { CollectionEntryPane } from "./CollectionEntryPane";
import {
  CollectionBoard,
  CollectionCards,
  type CollectionLayoutProps,
  CollectionList,
  CollectionTable,
} from "./CollectionLayouts";
import { CollectionPropertyEditor, nextColor, SUMMARY_LABEL, TYPE_LABEL } from "./CollectionPropertyEditor";
import { type CollectionLinkSource, CollectionValueEditor } from "./CollectionValueEditor";
import {
  applyView,
  createCollectionModel,
  recurringTotals,
  summarize,
  summaryKind,
  summaryText,
} from "./collection-model";

export interface CollectionsActions {
  select: (name: string) => void;
  create: (name: string, template: CollectionTemplate) => Promise<void>;
  removeTable: (name: string) => Promise<void>;
  update: (key: number, column: string, value: CollectionCell) => void;
  insert: (values: Record<string, CollectionCell>) => Promise<number | null>;
  remove: (keys: number[]) => void;
  setViews: (views: CollectionViews) => void;
  setColumnMeta: (column: string, meta: CollectionPropertyMeta | null) => Promise<void>;
  renameColumn: (column: string, to: string) => Promise<void>;
  deleteColumn: (column: string) => Promise<void>;
  addColumn: (name: string, meta: CollectionPropertyMeta) => Promise<void>;
  openEntry: (key: number | null) => void;
  setNote: (body: string) => void;
}

export interface CollectionsViewProps {
  tables: readonly CollectionInfo[];
  ownerName: (owner: string | null) => string;
  agentName: (owner: string | null) => string | null;
  selected: string | null;
  description: CollectionDescription | null;
  rows: readonly CollectionRow[];
  loading: boolean;
  error: string | null;
  today: string;
  entryKey: number | null;
  note: string | null;
  links: CollectionLinkSource;
  actions: CollectionsActions;
  /** Fork (WP-VIEWS): the selected table's saved-view tabs. */
  viewTabs?: JSX.Element | undefined;
}

const LAYOUT_LABEL = {
  table: "app.collections.layout.table",
  list: "app.collections.layout.list",
  cards: "app.collections.layout.cards",
  board: "app.collections.layout.board",
} as const satisfies Record<CollectionLayout, AppTextKey>;

const TEMPLATE_LABEL = {
  blank: "app.collections.template.blank",
  subscriptions: "app.collections.template.subscriptions",
} as const satisfies Record<CollectionTemplate, AppTextKey>;

const OP_LABEL = {
  contains: "app.collections.filter.contains",
  not_contains: "app.collections.filter.notContains",
  is: "app.collections.filter.is",
  is_not: "app.collections.filter.isNot",
  empty: "app.collections.filter.empty",
  not_empty: "app.collections.filter.notEmpty",
  gt: "app.collections.filter.gt",
  lt: "app.collections.filter.lt",
  between: "app.collections.filter.between",
  checked: "app.collections.filter.checked",
  unchecked: "app.collections.filter.unchecked",
  any_of: "app.collections.filter.anyOf",
  none_of: "app.collections.filter.noneOf",
  past: "app.collections.filter.past",
  today: "app.collections.filter.today",
  this_week: "app.collections.filter.thisWeek",
  this_month: "app.collections.filter.thisMonth",
  next_7_days: "app.collections.filter.next7",
  next_30_days: "app.collections.filter.next30",
  upcoming: "app.collections.filter.upcoming",
} as const satisfies Record<CollectionFilterOp, AppTextKey>;

const VALUELESS = new Set<CollectionFilterOp>([
  "empty",
  "not_empty",
  "checked",
  "unchecked",
  "past",
  "today",
  "this_week",
  "this_month",
  "next_7_days",
  "next_30_days",
  "upcoming",
]);

function opsFor(column: CollectionColumn | undefined): CollectionFilterOp[] {
  switch (column?.meta.type) {
    case "number":
    case "price":
    case "formula":
      return ["is", "is_not", "gt", "lt", "between", "empty", "not_empty"];
    case "date":
      return [
        "past",
        "today",
        "this_week",
        "this_month",
        "next_7_days",
        "next_30_days",
        "upcoming",
        "not_empty",
        "empty",
      ];
    case "select":
      return ["any_of", "none_of", "empty", "not_empty"];
    case "checkbox":
      return ["checked", "unchecked"];
    case "relation":
    case "tasks":
    case "events":
    case "notes":
      return ["contains", "empty", "not_empty"];
    default:
      return ["contains", "not_contains", "is", "empty", "not_empty"];
  }
}

const EMPTY_CONFIG: CollectionViewConfig = { filters: [], match: "all", groupBy: null, sort: null, hidden: [] };

const LAYOUT_ICON = { table: TableIcon, list: List, cards: LayoutGrid, board: LayoutDashboard } as const;

type Editing = { key: number; column: string; anchor: HTMLElement };
type PropertyEditing = { column: CollectionColumn | null; anchor: HTMLElement };
type SummaryEditing = { column: string; anchor: HTMLElement };

export function CollectionsView(props: CollectionsViewProps): JSX.Element {
  const { t } = useText();
  const [editing, setEditing] = createSignal<Editing | null>(null);
  const [property, setProperty] = createSignal<PropertyEditing | null>(null);
  const [summaryFor, setSummaryFor] = createSignal<SummaryEditing | null>(null);
  const [funnel, setFunnel] = createSignal<HTMLElement | null>(null);
  const [creating, setCreating] = createSignal<HTMLElement | null>(null);
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());

  const model = createMemo(() => (props.description ? createCollectionModel(props.description) : null));
  const views = () => props.description?.views;
  const layout = (): CollectionLayout => views()?.layout ?? "table";
  const config = (): CollectionViewConfig | null => views()?.layouts[layout()] ?? null;
  const result = createMemo(() => {
    const current = model();
    const view = config();
    if (!current || !view) return null;
    return applyView(current, props.rows, view, layout(), props.today);
  });
  const visible = createMemo(() => {
    const current = model();
    const view = config();
    return current && view ? current.visible(view) : [];
  });
  const totals = createMemo(() => {
    const current = model();
    const shown = result();
    return current && shown ? recurringTotals(current, shown.rows) : [];
  });
  const entryRow = createMemo(() => {
    const key = props.entryKey;
    return key === null ? null : (props.rows.find((row) => row.key === key) ?? null);
  });
  const editingRow = createMemo(() => {
    const current = editing();
    return current ? (props.rows.find((row) => row.key === current.key) ?? null) : null;
  });
  const editingColumn = createMemo(() => {
    const current = editing();
    return current ? (model()?.columns.find((column) => column.name === current.column) ?? null) : null;
  });
  const entry = createMemo(() => {
    const current = model();
    const row = entryRow();
    return current && row ? { model: current, row } : null;
  });
  const paneEntry = (key: string) => {
    const current = model();
    const row = props.rows.find((entry) => String(entry.key) === key);
    return current && row ? { model: current, row } : null;
  };
  const editTarget = createMemo(() => {
    const current = model();
    const row = editingRow();
    const column = editingColumn();
    return current && row && column ? { model: current, row, column } : null;
  });
  const propertyTarget = createMemo(() => {
    const description = props.description;
    const current = property();
    return description && current ? { description, column: current.column } : null;
  });
  const viewTarget = createMemo(() => {
    const current = model();
    const view = config();
    return current && view ? { model: current, config: view } : null;
  });
  const [deleting, setDeleting] = createSignal<HTMLElement | null>(null);
  const headerColumns = createMemo(() => visible().filter((column) => column.name !== model()?.title?.name));

  const setConfig = (change: (draft: CollectionViewConfig) => void) => {
    const current = views();
    if (!current) return;
    const next: CollectionViews = structuredClone(current);
    change(next.layouts[next.layout]);
    props.actions.setViews(next);
  };
  const setLayout = (next: string) => {
    const current = views();
    if (!current || !isOneOf(COLLECTION_LAYOUTS, next) || next === current.layout) return;
    props.actions.setViews({ ...current, layout: next });
  };
  const toggle = (key: number, column: string) => {
    const current = model();
    const row = props.rows.find((entry) => entry.key === key);
    const target = current?.columns.find((entry) => entry.name === column);
    if (!current || !row || !target) return;
    props.actions.update(key, column, current.number(row, target) === 1 ? 0 : 1);
  };
  const addOption = (columnName: string, name: string) => {
    const column = model()?.columns.find((entry) => entry.name === columnName);
    if (column?.meta.type !== "select") return;
    const options = column.meta.options ?? [];
    const last = options.at(-1)?.color ?? "gray";
    void props.actions.setColumnMeta(column.name, {
      ...column.meta,
      options: [...options, { name, color: nextColor(last) }],
    });
  };
  const newEntry = async (values: Record<string, CollectionCell>) => {
    const key = await props.actions.insert(values);
    if (key !== null) props.actions.openEntry(key);
  };

  const layoutProps = (): CollectionLayoutProps | null => {
    const current = model();
    const shown = result();
    const view = config();
    if (!current || !shown || !view) return null;
    return {
      model: current,
      result: shown,
      config: view,
      columns: visible(),
      today: props.today,
      selectedKey: props.entryKey,
      collapsed: collapsed(),
      onToggleGroup: (id) =>
        setCollapsed((previous) => {
          const next = new Set(previous);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        }),
      onOpen: (key) => props.actions.openEntry(key),
      onEdit: (key, column, anchor) => setEditing({ key, column, anchor }),
      onToggle: toggle,
      onSort: (column) =>
        setConfig((draft) => {
          draft.sort =
            draft.sort?.column !== column
              ? { column, descending: false }
              : draft.sort.descending
                ? null
                : { column, descending: true };
        }),
      onSummary: (column, anchor) => setSummaryFor({ column, anchor }),
      onMove: (key, column, value) => props.actions.update(key, column, value),
      onNew: (values) => void newEntry(values),
    };
  };

  return (
    <div class="collections-page">
      <nav class="collections-sidebar" aria-label={t("app.collections.listLabel")}>
        <div class="collections-sidebar-head">
          <span class="collections-sidebar-title">{t("app.collections.listLabel")}</span>
          <IconButton
            label={t("app.collections.new")}
            variant="ghost"
            size="icon-xs"
            onClick={(event: MouseEvent) => {
              if (event.currentTarget instanceof HTMLElement) setCreating(event.currentTarget);
            }}
          >
            <Plus aria-hidden="true" />
          </IconButton>
        </div>
        <div class="collections-sidebar-list">
          <For each={props.tables}>
            {(table) => (
              <Button
                variant="ghost"
                size="sm"
                class="collections-table-item"
                aria-current={props.selected?.toLowerCase() === table.name.toLowerCase() ? "page" : undefined}
                onClick={() => props.actions.select(table.name)}
              >
                <span class="collections-table-icon" aria-hidden="true">
                  {table.icon ?? "▦"}
                </span>
                <span class="collections-table-text">
                  <span class="collections-table-name">{table.name}</span>
                  <span class="collections-table-owner">{props.ownerName(table.ownerAgentId)}</span>
                </span>
                <span class="collections-table-count">{table.rowCount ?? ""}</span>
              </Button>
            )}
          </For>
        </div>
      </nav>

      <main class="collections-main">
        <Switch>
          <Match when={props.error}>
            {(error) => (
              <p class="collection-empty-note" role="alert">
                {error()}
              </p>
            )}
          </Match>
          <Match when={props.tables.length === 0 && !props.loading}>
            <div class="collection-empty">
              <p>{t("app.collections.empty")}</p>
              <Button
                size="sm"
                onClick={(event: MouseEvent) => {
                  if (event.currentTarget instanceof HTMLElement) setCreating(event.currentTarget);
                }}
              >
                <Plus aria-hidden="true" />
                {t("app.collections.new")}
              </Button>
            </div>
          </Match>
          <Match when={viewTarget() && props.description ? { description: props.description } : null}>
            {(current) => (
              <>
                <header class="collection-header">
                  <div class="collection-title-row">
                    <span class="collection-icon" aria-hidden="true">
                      {current().description.icon ?? "▦"}
                    </span>
                    <h2 class="collection-title">{current().description.name}</h2>
                    <span class="collection-owner">{props.ownerName(current().description.ownerAgentId)}</span>
                    <span class="collection-spacer" />
                    <IconButton
                      label={t("app.collections.delete")}
                      variant="ghost"
                      size="icon-xs"
                      onClick={(event: MouseEvent) => {
                        if (event.currentTarget instanceof HTMLElement) setDeleting(event.currentTarget);
                      }}
                    >
                      <Trash2 aria-hidden="true" />
                    </IconButton>
                  </div>
                  <div class="collection-pill-row">
                    <For each={headerColumns()}>
                      {(column) => {
                        const total = () => {
                          const shown = result();
                          const value = model();
                          if (!shown || !value) return null;
                          return summaryText(summarize(value, shown.rows, column), column);
                        };
                        return (
                          <Button
                            variant="ghost"
                            size="xs"
                            class="collection-pill"
                            data-filled=""
                            data-inferred={column.inferred ? "" : undefined}
                            aria-label={t("app.collections.property.edit", { name: column.name })}
                            onClick={(event: MouseEvent) => {
                              if (event.currentTarget instanceof HTMLElement)
                                setProperty({ column, anchor: event.currentTarget });
                            }}
                          >
                            <span class="collection-pill-name">{column.name}</span>
                            <Show when={total()}>{(text) => <span class="collection-pill-value">{text()}</span>}</Show>
                          </Button>
                        );
                      }}
                    </For>
                    <IconButton
                      label={t("app.collections.property.addTitle")}
                      variant="ghost"
                      size="icon-xs"
                      class="collection-pill-add"
                      disabled={!current().description.editable}
                      onClick={(event: MouseEvent) => {
                        if (event.currentTarget instanceof HTMLElement)
                          setProperty({ column: null, anchor: event.currentTarget });
                      }}
                    >
                      <Plus aria-hidden="true" />
                    </IconButton>
                  </div>
                  {props.viewTabs}
                  <div class="collection-tab-row">
                    <Tabs.Root value={layout()} onChange={setLayout} class="collection-tabs">
                      <Tabs.List class="collection-tab-list" aria-label={t("app.collections.layouts")}>
                        <For each={COLLECTION_LAYOUTS}>
                          {(entry) => {
                            const Icon = LAYOUT_ICON[entry];
                            return (
                              <Tabs.Trigger value={entry} class="collection-tab">
                                <Icon aria-hidden="true" />
                                {t(LAYOUT_LABEL[entry])}
                              </Tabs.Trigger>
                            );
                          }}
                        </For>
                      </Tabs.List>
                    </Tabs.Root>
                    <span class="collection-spacer" />
                    <Button
                      variant="ghost"
                      size="xs"
                      class="collection-funnel"
                      data-active={
                        (config()?.filters.length ?? 0) > 0 || config()?.groupBy || config()?.sort ? "" : undefined
                      }
                      aria-label={t("app.collections.view.open")}
                      onClick={(event: MouseEvent) => {
                        if (event.currentTarget instanceof HTMLElement) setFunnel(event.currentTarget);
                      }}
                    >
                      <Filter aria-hidden="true" />
                      <Show when={(config()?.filters.length ?? 0) > 0}>
                        <span class="collection-funnel-count">{config()?.filters.length}</span>
                      </Show>
                    </Button>
                  </div>
                  <Show when={totals().length > 0}>
                    <p class="collection-totals">
                      {totals()
                        .map((cost) =>
                          t("app.collections.totals", {
                            month: formatPrice(
                              cost.perMonth,
                              cost.currency,
                              Number.isInteger(Math.round(cost.perMonth * 100) / 100) ? 0 : 2,
                            ),
                            year: formatPrice(
                              cost.perYear,
                              cost.currency,
                              Number.isInteger(Math.round(cost.perYear * 100) / 100) ? 0 : 2,
                            ),
                          }),
                        )
                        .join("  ·  ")}
                    </p>
                  </Show>
                  <Show when={(config()?.filters.length ?? 0) > 0}>
                    <div class="collection-filter-chips">
                      <For each={config()?.filters ?? []}>
                        {(filter, index) => (
                          <span class="collection-filter-chip">
                            {filter.column} · {t(OP_LABEL[filter.op])}
                            <Show when={!VALUELESS.has(filter.op)}>
                              {" "}
                              {filter.values?.join(", ") ?? String(filter.value ?? "")}
                            </Show>
                            <IconButton
                              label={t("app.collections.filter.remove")}
                              variant="ghost"
                              size="icon-xs"
                              onClick={() => setConfig((draft) => draft.filters.splice(index(), 1))}
                            >
                              <X aria-hidden="true" />
                            </IconButton>
                          </span>
                        )}
                      </For>
                    </div>
                  </Show>
                </header>
                <div class="collection-body">
                  <Show when={layoutProps()}>
                    {(shown) => (
                      <Switch>
                        <Match when={layout() === "table"}>
                          <CollectionTable {...shown()} />
                        </Match>
                        <Match when={layout() === "list"}>
                          <CollectionList {...shown()} />
                        </Match>
                        <Match when={layout() === "cards"}>
                          <CollectionCards {...shown()} />
                        </Match>
                        <Match when={layout() === "board"}>
                          <CollectionBoard {...shown()} />
                        </Match>
                      </Switch>
                    )}
                  </Show>
                </div>
              </>
            )}
          </Match>
        </Switch>
      </main>

      <SidePane
        open={entry() !== null}
        itemKey={String(props.entryKey ?? "")}
        label={t("app.collections.entry.pane")}
        class="collection-entry-side"
      >
        {(key) => (
          <Show when={paneEntry(key)}>
            {(current) => (
              <CollectionEntryPane
                model={current().model}
                row={current().row}
                columns={current().model.visible(config() ?? EMPTY_CONFIG)}
                today={props.today}
                note={props.note}
                icon={props.description?.icon ?? null}
                onClose={() => props.actions.openEntry(null)}
                onDelete={(key) => {
                  props.actions.remove([key]);
                  props.actions.openEntry(null);
                }}
                onTitle={(value) => {
                  const title = current().model.title;
                  if (title) props.actions.update(current().row.key, title.name, value);
                }}
                onEdit={(key, column, anchor) => setEditing({ key, column, anchor })}
                onToggle={toggle}
                onAddProperty={(anchor) => setProperty({ column: null, anchor })}
                onNote={props.actions.setNote}
              />
            )}
          </Show>
        )}
      </SidePane>

      <AnchoredPopover
        open={editTarget() !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        anchor={editing()?.anchor ?? undefined}
        label={editingColumn()?.name ?? ""}
        class="collection-popover collection-value-popover"
      >
        <Show when={editTarget()}>
          {(target) => (
            <CollectionValueEditor
              model={target().model}
              row={target().row}
              column={target().column}
              today={props.today}
              links={props.links}
              onCommit={(value) => props.actions.update(target().row.key, target().column.name, value)}
              onAddOption={(name) => addOption(target().column.name, name)}
              onClose={() => setEditing(null)}
            />
          )}
        </Show>
      </AnchoredPopover>

      <AnchoredPopover
        open={propertyTarget() !== null}
        onOpenChange={(open) => {
          if (!open) setProperty(null);
        }}
        anchor={property()?.anchor ?? undefined}
        label={property()?.column?.name ?? t("app.collections.property.addTitle")}
        class="collection-popover collection-property-popover"
      >
        <Show when={propertyTarget()}>
          {(current) => (
            <CollectionPropertyEditor
              description={current().description}
              column={current().column}
              tables={props.tables.map((table) => table.name)}
              ownerAgent={props.agentName(current().description.ownerAgentId)}
              onSave={async (name, meta) => {
                if (current().column) await props.actions.setColumnMeta(name, meta);
                else await props.actions.addColumn(name, meta);
              }}
              onRename={
                current().description.editable && current().column
                  ? async (to) => {
                      const existing = current().column;
                      if (existing) await props.actions.renameColumn(existing.name, to);
                    }
                  : undefined
              }
              onDelete={
                current().description.editable && current().column && !current().column?.primaryKey
                  ? async () => {
                      const existing = current().column;
                      if (existing) await props.actions.deleteColumn(existing.name);
                    }
                  : undefined
              }
              onReset={
                current().column
                  ? async () => {
                      const existing = current().column;
                      if (existing) await props.actions.setColumnMeta(existing.name, null);
                    }
                  : undefined
              }
              onClose={() => setProperty(null)}
            />
          )}
        </Show>
      </AnchoredPopover>

      <AnchoredPopover
        class="collection-popover"
        open={summaryFor() !== null}
        onOpenChange={(open) => {
          if (!open) setSummaryFor(null);
        }}
        anchor={summaryFor()?.anchor ?? undefined}
        label={t("app.collections.summary.title")}
        placement="top"
      >
        <Show when={model()?.columns.find((column) => column.name === summaryFor()?.column)}>
          {(column) => (
            <div class="collection-option-list">
              <For each={summariesFor(column().meta.type)}>
                {(kind: CollectionSummary) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    class="collection-option"
                    aria-pressed={summaryKind(column()) === kind ? "true" : "false"}
                    onClick={() => {
                      void props.actions.setColumnMeta(column().name, { ...column().meta, summary: kind });
                      setSummaryFor(null);
                    }}
                  >
                    {t(SUMMARY_LABEL[kind])}
                  </Button>
                )}
              </For>
            </div>
          )}
        </Show>
      </AnchoredPopover>

      <AnchoredPopover
        open={funnel() !== null && viewTarget() !== null}
        onOpenChange={(open) => {
          if (!open) setFunnel(null);
        }}
        anchor={funnel() ?? undefined}
        label={t("app.collections.view.title", { layout: t(LAYOUT_LABEL[layout()]) })}
        placement="bottom-end"
        class="collection-popover collection-view-popover"
      >
        <Show when={viewTarget()}>
          {(current) => (
            <ViewControls
              config={current().config}
              columns={current().model.columns}
              layout={layout()}
              onChange={setConfig}
            />
          )}
        </Show>
      </AnchoredPopover>

      <AnchoredPopover
        class="collection-popover"
        open={deleting() !== null && props.description !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        anchor={deleting() ?? undefined}
        label={t("app.collections.delete")}
        placement="bottom-end"
      >
        <div class="collection-property-editor">
          <p class="collection-popover-hint">
            {t("app.collections.deleteConfirm", { name: props.description?.name ?? "" })}
          </p>
          <div class="collection-popover-actions">
            <Button variant="ghost" size="sm" onClick={() => setDeleting(null)}>
              {t("app.collections.cancel")}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                const name = props.description?.name;
                setDeleting(null);
                if (name) void props.actions.removeTable(name);
              }}
            >
              {t("app.collections.delete")}
            </Button>
          </div>
        </div>
      </AnchoredPopover>

      <AnchoredPopover
        class="collection-popover"
        open={creating() !== null}
        onOpenChange={(open) => {
          if (!open) setCreating(null);
        }}
        anchor={creating() ?? undefined}
        label={t("app.collections.new")}
      >
        <NewCollection
          onCreate={async (name, template) => {
            await props.actions.create(name, template);
            setCreating(null);
          }}
        />
      </AnchoredPopover>
    </div>
  );
}

function NewCollection(props: { onCreate: (name: string, template: CollectionTemplate) => Promise<void> }) {
  const { t, errorMessage } = useText();
  const [name, setName] = createSignal("");
  const [template, setTemplate] = createSignal<CollectionTemplate>("blank");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const submit = async () => {
    if (name().trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await props.onCreate(name().trim(), template());
    } catch (caught) {
      setError(errorMessage(caught, t("app.collections.saveFailed")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      class="collection-property-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Field label={t("app.collections.newName")}>
        <Input size="sm" autofocus value={name()} onValueChange={setName} />
      </Field>
      <Field label={t("app.collections.templateLabel")}>
        <NativeSelect
          size="sm"
          value={template()}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (isOneOf(COLLECTION_TEMPLATES, value)) setTemplate(value);
          }}
        >
          <For each={COLLECTION_TEMPLATES}>{(entry) => <option value={entry}>{t(TEMPLATE_LABEL[entry])}</option>}</For>
        </NativeSelect>
      </Field>
      <Show when={error()}>
        <p class="collection-popover-error" role="alert">
          {error()}
        </p>
      </Show>
      <div class="collection-popover-actions">
        <Button size="sm" type="submit" loading={busy()} disabled={name().trim().length === 0}>
          {t("app.collections.create")}
        </Button>
      </div>
    </form>
  );
}

function ViewControls(props: {
  config: CollectionViewConfig;
  columns: CollectionColumn[];
  layout: CollectionLayout;
  onChange: (change: (draft: CollectionViewConfig) => void) => void;
}) {
  const { t } = useText();
  const groupable = () =>
    props.columns.filter((column) =>
      props.layout === "board"
        ? column.meta.type === "select" || column.meta.type === "checkbox"
        : !["formula", "tasks", "events", "notes"].includes(column.meta.type),
    );
  const addFilter = () => {
    const first = props.columns.find((column) => !column.primaryKey) ?? props.columns[0];
    if (!first) return;
    const op = opsFor(first)[0] ?? "contains";
    props.onChange((draft) => draft.filters.push({ column: first.name, op, value: null }));
  };
  const setFilter = (index: number, change: (filter: CollectionFilter) => void) =>
    props.onChange((draft) => {
      const filter = draft.filters[index];
      if (filter) change(filter);
    });
  return (
    <div class="collection-view-controls">
      <section class="collection-view-section">
        <span class="collection-field-label">{t("app.collections.view.filters")}</span>
        <For each={props.config.filters}>
          {(filter, index) => {
            const column = () => props.columns.find((entry) => entry.name === filter.column);
            return (
              <div class="collection-filter-row">
                <NativeSelect
                  size="sm"
                  aria-label={t("app.collections.view.property")}
                  value={filter.column}
                  onChange={(event) => {
                    const name = event.currentTarget.value;
                    const next = props.columns.find((entry) => entry.name === name);
                    setFilter(index(), (draft) => {
                      draft.column = name;
                      draft.op = opsFor(next)[0] ?? "contains";
                      draft.value = null;
                      delete draft.values;
                    });
                  }}
                >
                  <For each={props.columns}>{(entry) => <option value={entry.name}>{entry.name}</option>}</For>
                </NativeSelect>
                <NativeSelect
                  size="sm"
                  aria-label={t("app.collections.view.condition")}
                  value={filter.op}
                  onChange={(event) => {
                    const op = event.currentTarget.value;
                    if (isOneOf(COLLECTION_FILTER_OPS, op)) setFilter(index(), (draft) => (draft.op = op));
                  }}
                >
                  <For each={opsFor(column())}>{(op) => <option value={op}>{t(OP_LABEL[op])}</option>}</For>
                </NativeSelect>
                <Show when={!VALUELESS.has(filter.op)}>
                  <Input
                    size="sm"
                    aria-label={t("app.collections.view.value")}
                    value={filter.values?.join(", ") ?? String(filter.value ?? "")}
                    onValueChange={(text) =>
                      setFilter(index(), (draft) => {
                        if (draft.op === "any_of" || draft.op === "none_of")
                          draft.values = text
                            .split(",")
                            .map((part) => part.trim())
                            .filter((part) => part.length > 0);
                        else draft.value = text;
                      })
                    }
                  />
                </Show>
                <Show when={filter.op === "between"}>
                  <Input
                    size="sm"
                    aria-label={t("app.collections.view.valueTo")}
                    inputmode="decimal"
                    value={filter.value2 === null || filter.value2 === undefined ? "" : String(filter.value2)}
                    onValueChange={(text) =>
                      setFilter(index(), (draft) => {
                        const value = Number(text);
                        draft.value2 = text.trim() === "" || !Number.isFinite(value) ? null : value;
                      })
                    }
                  />
                </Show>
                <IconButton
                  label={t("app.collections.filter.remove")}
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => props.onChange((draft) => draft.filters.splice(index(), 1))}
                >
                  <X aria-hidden="true" />
                </IconButton>
              </div>
            );
          }}
        </For>
        <div class="collection-filter-row">
          <Button variant="ghost" size="sm" onClick={addFilter}>
            <Plus aria-hidden="true" />
            {t("app.collections.view.addFilter")}
          </Button>
          <Show when={props.config.filters.length > 1}>
            <NativeSelect
              size="sm"
              aria-label={t("app.collections.view.match")}
              value={props.config.match}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (value === "all" || value === "any") props.onChange((draft) => (draft.match = value));
              }}
            >
              <option value="all">{t("app.collections.view.matchAll")}</option>
              <option value="any">{t("app.collections.view.matchAny")}</option>
            </NativeSelect>
          </Show>
        </div>
      </section>
      <section class="collection-view-section">
        <Field label={props.layout === "board" ? t("app.collections.view.lanes") : t("app.collections.view.group")}>
          <NativeSelect
            size="sm"
            value={props.config.groupBy ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              props.onChange((draft) => (draft.groupBy = value === "" ? null : value));
            }}
          >
            <option value="">
              {props.layout === "board" ? t("app.collections.view.lanesAuto") : t("app.collections.view.none")}
            </option>
            <For each={groupable()}>{(column) => <option value={column.name}>{column.name}</option>}</For>
          </NativeSelect>
        </Field>
        <div class="collection-field-pair">
          <Field label={t("app.collections.view.sort")}>
            <NativeSelect
              size="sm"
              value={props.config.sort?.column ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                props.onChange((draft) => {
                  draft.sort = value === "" ? null : { column: value, descending: draft.sort?.descending ?? false };
                });
              }}
            >
              <option value="">{t("app.collections.view.manual")}</option>
              <For each={props.columns}>{(column) => <option value={column.name}>{column.name}</option>}</For>
            </NativeSelect>
          </Field>
          <div class="collection-check-row">
            <Checkbox
              aria-label={t("app.collections.view.descending")}
              disabled={!props.config.sort}
              checked={props.config.sort?.descending ?? false}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                props.onChange((draft) => {
                  if (draft.sort) draft.sort.descending = checked;
                });
              }}
            />
            <span>{t("app.collections.view.descending")}</span>
          </div>
        </div>
      </section>
      <section class="collection-view-section">
        <span class="collection-field-label">{t("app.collections.view.fields")}</span>
        <div class="collection-fields">
          <For each={props.columns}>
            {(column) => (
              <div class="collection-check-row">
                <Checkbox
                  aria-label={column.name}
                  checked={!props.config.hidden.includes(column.name)}
                  onChange={(event) => {
                    const shown = event.currentTarget.checked;
                    props.onChange((draft) => {
                      draft.hidden = shown
                        ? draft.hidden.filter((name) => name !== column.name)
                        : [...draft.hidden, column.name];
                    });
                  }}
                />
                <span>{column.name}</span>
                <span class="collection-field-type">{t(TYPE_LABEL[column.meta.type])}</span>
              </div>
            )}
          </For>
        </div>
      </section>
    </div>
  );
}
