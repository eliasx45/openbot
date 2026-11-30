import type {
  CollectionCell,
  CollectionColumn,
  CollectionRow,
  CollectionViewConfig,
} from "@openbot/contracts/collections";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { Button } from "../../button";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus } from "../../icons";
import { useText } from "../../text";
import { CollectionCellView } from "./CollectionCell";
import { SUMMARY_LABEL } from "./CollectionPropertyEditor";
import {
  type CollectionGroup,
  type CollectionModel,
  type CollectionResult,
  displayText,
  isEmptyCell,
  isNoValueGroup,
  summarize,
  summaryKind,
  summaryText,
  tagStyle,
} from "./collection-model";
import { createRowWindow } from "./collection-window";

export interface CollectionLayoutProps {
  model: CollectionModel;
  result: CollectionResult;
  config: CollectionViewConfig;
  columns: CollectionColumn[];
  today: string;
  selectedKey: number | null;
  collapsed: ReadonlySet<string>;
  onToggleGroup: (id: string) => void;
  onOpen: (key: number) => void;
  onEdit: (key: number, column: string, anchor: HTMLElement) => void;
  onToggle: (key: number, column: string) => void;
  onSort: (column: string) => void;
  onSummary: (column: string, anchor: HTMLElement) => void;
  onMove: (key: number, column: string, value: CollectionCell) => void;
  onNew: (values: Record<string, CollectionCell>) => void;
}

type Item = { kind: "group"; group: CollectionGroup } | { kind: "row"; row: CollectionRow };

export const TABLE_ROW_HEIGHT = 36;
const ENTRY_DRAG_TYPE = "application/x-openbot-entry";
const LIST_ROW_HEIGHT = 40;
const CARD_HEIGHT = 148;
const CARD_MIN_WIDTH = 220;
const BOARD_CARD_HEIGHT = 92;

function flatten(result: CollectionResult, collapsed: ReadonlySet<string>): Item[] {
  if (!result.groups) return result.rows.map((row) => ({ kind: "row", row }));
  const items: Item[] = [];
  for (const group of result.groups) {
    if (group.rows.length === 0 && result.groupColumn?.meta.type !== "select") continue;
    items.push({ kind: "group", group });
    if (!collapsed.has(group.id)) for (const row of group.rows) items.push({ kind: "row", row });
  }
  return items;
}

function columnWidth(column: CollectionColumn) {
  switch (column.meta.type) {
    case "checkbox":
      return "72px";
    case "price":
    case "number":
    case "formula":
      return "120px";
    case "date":
      return "176px";
    case "select":
      return "140px";
    default:
      return "180px";
  }
}

function activateCell(props: CollectionLayoutProps, key: number, column: CollectionColumn, anchor: HTMLElement): void {
  if (column.meta.type === "checkbox") props.onToggle(key, column.name);
  else if (column.meta.type !== "formula") props.onEdit(key, column.name, anchor);
}

function CellButton(props: {
  layout: CollectionLayoutProps;
  row: CollectionRow;
  column: CollectionColumn;
  class: string;
}): JSX.Element {
  const { t } = useText();
  return (
    <Button
      variant="ghost"
      size="xs"
      class={props.class}
      data-type={props.column.meta.type}
      disabled={!props.layout.model.description.editable && props.column.meta.type !== "formula"}
      aria-label={t("app.collections.cell", {
        name: props.column.name,
        value: displayText(props.layout.model, props.row, props.column, props.layout.today),
      })}
      onClick={(event: MouseEvent) => {
        if (event.currentTarget instanceof HTMLElement)
          activateCell(props.layout, props.row.key, props.column, event.currentTarget);
      }}
    >
      <CollectionCellView model={props.layout.model} row={props.row} column={props.column} today={props.layout.today} />
    </Button>
  );
}

export function GroupLabel(props: { group: CollectionGroup; column: CollectionColumn | null }): JSX.Element {
  const { t } = useText();
  const label = () => {
    if (isNoValueGroup(props.group)) return t("app.collections.group.none", { name: props.column?.name ?? "" });
    if (props.column?.meta.type === "checkbox")
      return props.group.id === "1" ? t("app.collections.group.checked") : t("app.collections.group.unchecked");
    return props.group.label;
  };
  return (
    <Show when={props.group.color} fallback={<span class="collection-group-text">{label()}</span>}>
      {(color) => (
        <span class="collection-chip" style={tagStyle(color())}>
          {label()}
        </span>
      )}
    </Show>
  );
}

function GroupHeader(props: {
  group: CollectionGroup;
  column: CollectionColumn | null;
  collapsed: boolean;
  onToggle: () => void;
}): JSX.Element {
  return (
    <Button
      variant="ghost"
      size="sm"
      class="collection-group-header"
      aria-expanded={!props.collapsed ? "true" : "false"}
      onClick={() => props.onToggle()}
    >
      <Show when={props.collapsed} fallback={<ChevronDown aria-hidden="true" />}>
        <ChevronRight aria-hidden="true" />
      </Show>
      <GroupLabel group={props.group} column={props.column} />
      <span class="collection-group-count">{props.group.rows.length}</span>
    </Button>
  );
}

function TitleButton(props: {
  model: CollectionModel;
  row: CollectionRow;
  today: string;
  onOpen: (key: number) => void;
}) {
  const { t } = useText();
  const title = () => {
    const column = props.model.title;
    const text = column ? displayText(props.model, props.row, column, props.today) : "";
    return text.length > 0 ? text : t("app.collections.untitled");
  };
  return (
    <Button
      variant="ghost"
      size="sm"
      class="collection-title-button"
      data-empty={title() === t("app.collections.untitled") ? "" : undefined}
      onClick={() => props.onOpen(props.row.key)}
    >
      {title()}
    </Button>
  );
}

export function CollectionTable(props: CollectionLayoutProps): JSX.Element {
  const { t } = useText();
  const items = createMemo(() => flatten(props.result, props.collapsed));
  const window = createRowWindow({
    count: () => items().length,
    rowHeight: TABLE_ROW_HEIGHT,
    offset: () => TABLE_ROW_HEIGHT,
  });
  const others = createMemo(() => props.columns.filter((column) => column.name !== props.model.title?.name));
  const template = () => `240px ${others().map(columnWidth).join(" ")}`;
  const summaries = createMemo(() =>
    others().map((column) => summaryText(summarize(props.model, props.result.rows, column), column)),
  );
  const sortMark = (column: string) =>
    props.config.sort?.column === column ? (props.config.sort.descending ? "desc" : "asc") : null;

  return (
    <div class="collection-table" style={{ "--collection-columns": template() }}>
      <div class="collection-scroll" ref={window.setScroller}>
        <div class="collection-table-head">
          <For each={props.model.title ? [props.model.title, ...others()] : others()}>
            {(column) => (
              <Button
                variant="ghost"
                size="xs"
                class="collection-column-header"
                data-numeric={
                  column.meta.type === "price" || column.meta.type === "number" || column.meta.type === "formula"
                    ? ""
                    : undefined
                }
                aria-sort={
                  sortMark(column.name) === "asc"
                    ? "ascending"
                    : sortMark(column.name) === "desc"
                      ? "descending"
                      : undefined
                }
                onClick={() => props.onSort(column.name)}
              >
                {column.name}
                <Show when={sortMark(column.name)}>
                  {(mark) => (mark() === "asc" ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />)}
                </Show>
              </Button>
            )}
          </For>
        </div>
        <div class="collection-table-body" style={{ height: `${window.totalHeight()}px` }}>
          <For each={window.slots()} keyed={false}>
            {(index) => {
              const item = () => items()[index()];
              const group = () => {
                const current = item();
                return current?.kind === "group" ? current.group : undefined;
              };
              const row = () => {
                const current = item();
                return current?.kind === "row" ? current.row : undefined;
              };
              return (
                <div class="collection-table-slot" style={{ transform: `translateY(${index() * TABLE_ROW_HEIGHT}px)` }}>
                  <Show when={group()}>
                    {(current) => (
                      <div class="collection-group-row">
                        <GroupHeader
                          group={current()}
                          column={props.result.groupColumn}
                          collapsed={props.collapsed.has(current().id)}
                          onToggle={() => props.onToggleGroup(current().id)}
                        />
                      </div>
                    )}
                  </Show>
                  <Show when={row()}>{(current) => <TableRow {...props} row={current()} others={others()} />}</Show>
                </div>
              );
            }}
          </For>
        </div>
        <Button variant="ghost" size="sm" class="collection-new-entry" onClick={() => props.onNew({})}>
          <Plus aria-hidden="true" />
          {t("app.collections.newEntry")}
        </Button>
        <div class="collection-table-foot">
          <span class="collection-foot-count">{t("app.collections.entries", { count: props.result.rows.length })}</span>
          <For each={others()}>
            {(column, index) => (
              <Button
                variant="ghost"
                size="xs"
                class="collection-foot-cell"
                data-numeric={
                  column.meta.type === "price" || column.meta.type === "number" || column.meta.type === "formula"
                    ? ""
                    : undefined
                }
                aria-label={t("app.collections.summary.for", { name: column.name })}
                onClick={(event: MouseEvent) => {
                  if (event.currentTarget instanceof HTMLElement) props.onSummary(column.name, event.currentTarget);
                }}
              >
                <Show
                  when={summaries()[index()]}
                  fallback={<span class="collection-foot-calc">{t("app.collections.summary.calculate")}</span>}
                >
                  {(text) => (
                    <>
                      <span class="collection-foot-kind">{t(SUMMARY_LABEL[summaryKind(column)])}</span>
                      <span class="collection-foot-value">{text()}</span>
                    </>
                  )}
                </Show>
              </Button>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

function TableRow(props: CollectionLayoutProps & { row: CollectionRow; others: CollectionColumn[] }): JSX.Element {
  return (
    <div class="collection-table-row" data-selected={props.selectedKey === props.row.key ? "" : undefined}>
      <div class="collection-table-cell collection-title-cell">
        <TitleButton model={props.model} row={props.row} today={props.today} onOpen={props.onOpen} />
      </div>
      <For each={props.others}>
        {(column) => (
          <div class="collection-table-cell" data-type={column.meta.type}>
            <CellButton layout={props} row={props.row} column={column} class="collection-cell-button" />
          </div>
        )}
      </For>
    </div>
  );
}

export function CollectionList(props: CollectionLayoutProps): JSX.Element {
  const { t } = useText();
  const items = createMemo(() => flatten(props.result, props.collapsed));
  const window = createRowWindow({ count: () => items().length, rowHeight: LIST_ROW_HEIGHT });
  const others = createMemo(() => props.columns.filter((column) => column.name !== props.model.title?.name));
  return (
    <div class="collection-list">
      <div class="collection-scroll" ref={window.setScroller}>
        <div class="collection-list-body" style={{ height: `${window.totalHeight()}px` }}>
          <For each={window.slots()} keyed={false}>
            {(index) => {
              const item = () => items()[index()];
              const group = () => {
                const current = item();
                return current?.kind === "group" ? current.group : undefined;
              };
              const row = () => {
                const current = item();
                return current?.kind === "row" ? current.row : undefined;
              };
              return (
                <div class="collection-list-slot" style={{ transform: `translateY(${index() * LIST_ROW_HEIGHT}px)` }}>
                  <Show when={group()}>
                    {(current) => (
                      <div class="collection-group-row">
                        <GroupHeader
                          group={current()}
                          column={props.result.groupColumn}
                          collapsed={props.collapsed.has(current().id)}
                          onToggle={() => props.onToggleGroup(current().id)}
                        />
                      </div>
                    )}
                  </Show>
                  <Show when={row()}>
                    {(current) => (
                      <div
                        class="collection-list-row"
                        data-selected={props.selectedKey === current().key ? "" : undefined}
                      >
                        <div class="collection-list-title">
                          <TitleButton model={props.model} row={current()} today={props.today} onOpen={props.onOpen} />
                        </div>
                        <div class="collection-list-badges">
                          <For each={others().filter((column) => !isEmptyCell(props.model.value(current(), column)))}>
                            {(column) => (
                              <CellButton layout={props} row={current()} column={column} class="collection-badge" />
                            )}
                          </For>
                        </div>
                      </div>
                    )}
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
        <Button variant="ghost" size="sm" class="collection-new-entry" onClick={() => props.onNew({})}>
          <Plus aria-hidden="true" />
          {t("app.collections.newEntry")}
        </Button>
      </div>
    </div>
  );
}

function EntryCard(props: {
  model: CollectionModel;
  row: CollectionRow;
  columns: CollectionColumn[];
  today: string;
  selected: boolean;
  draggable?: boolean;
  compact?: boolean;
  onOpen: (key: number) => void;
}): JSX.Element {
  const others = () =>
    props.columns
      .filter((column) => column.name !== props.model.title?.name && !isEmptyCell(props.model.value(props.row, column)))
      .slice(0, props.compact ? 2 : 4);
  return (
    <div
      class="collection-card"
      data-selected={props.selected ? "" : undefined}
      data-compact={props.compact ? "" : undefined}
      draggable={props.draggable ? "true" : undefined}
      data-drag-key={props.draggable ? props.row.key : undefined}
    >
      <TitleButton model={props.model} row={props.row} today={props.today} onOpen={props.onOpen} />
      <div class="collection-card-badges">
        <For each={others()}>
          {(column) => (
            <span class="collection-badge" title={column.name}>
              <CollectionCellView model={props.model} row={props.row} column={column} today={props.today} />
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

export function CollectionCards(props: CollectionLayoutProps): JSX.Element {
  const { t } = useText();
  const [width, setWidth] = createSignal(900);
  let host: HTMLDivElement | undefined;
  onSettled(() => {
    if (!host) return;
    const element = host;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth || 900));
    observer.observe(element);
    setWidth(element.clientWidth || 900);
    return () => observer.disconnect();
  });
  const perLine = createMemo(() => Math.max(1, Math.floor((width() - 16) / CARD_MIN_WIDTH)));
  const lines = createMemo(() => {
    const rows = props.result.rows;
    const size = perLine();
    const out: CollectionRow[][] = [];
    for (let index = 0; index < rows.length; index += size) out.push(rows.slice(index, index + size));
    return out;
  });
  const window = createRowWindow({ count: () => lines().length, rowHeight: CARD_HEIGHT });
  return (
    <div class="collection-cards" ref={host}>
      <div class="collection-scroll" ref={window.setScroller}>
        <div class="collection-cards-body" style={{ height: `${window.totalHeight()}px` }}>
          <For each={window.slots()} keyed={false}>
            {(index) => (
              <div
                class="collection-cards-line"
                style={{
                  transform: `translateY(${index() * CARD_HEIGHT}px)`,
                  "--collection-cards-per-line": String(perLine()),
                }}
              >
                <For each={lines()[index()] ?? []}>
                  {(row) => (
                    <EntryCard
                      model={props.model}
                      row={row}
                      columns={props.columns}
                      today={props.today}
                      selected={props.selectedKey === row.key}
                      onOpen={props.onOpen}
                    />
                  )}
                </For>
              </div>
            )}
          </For>
        </div>
        <Button variant="ghost" size="sm" class="collection-new-entry" onClick={() => props.onNew({})}>
          <Plus aria-hidden="true" />
          {t("app.collections.newEntry")}
        </Button>
      </div>
    </div>
  );
}

function startDrag(event: DragEvent): void {
  const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>("[data-drag-key]") : null;
  if (!target || !event.dataTransfer) return;
  event.dataTransfer.setData(ENTRY_DRAG_TYPE, target.dataset.dragKey ?? "");
  event.dataTransfer.effectAllowed = "move";
}

function BoardLane(props: CollectionLayoutProps & { group: CollectionGroup }): JSX.Element {
  const { t } = useText();
  const [over, setOver] = createSignal(false);
  const window = createRowWindow({ count: () => props.group.rows.length, rowHeight: BOARD_CARD_HEIGHT });
  const column = () => props.result.groupColumn;
  return (
    <section
      class="collection-lane"
      aria-label={
        isNoValueGroup(props.group)
          ? t("app.collections.group.none", { name: column()?.name ?? "" })
          : props.group.label
      }
      data-over={over() ? "" : undefined}
      onDragOver={(event: DragEvent) => {
        if (!event.dataTransfer?.types.includes(ENTRY_DRAG_TYPE)) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event: DragEvent) => {
        setOver(false);
        const key = Number(event.dataTransfer?.getData(ENTRY_DRAG_TYPE));
        const target = column();
        if (!Number.isFinite(key) || !target) return;
        event.preventDefault();
        props.onMove(key, target.name, props.group.value);
      }}
    >
      <header class="collection-lane-head">
        <GroupLabel group={props.group} column={column()} />
        <span class="collection-group-count">{props.group.rows.length}</span>
      </header>
      <div class="collection-scroll collection-lane-scroll" ref={window.setScroller}>
        <div
          class="collection-lane-body"
          style={{ height: `${window.totalHeight()}px` }}
          ref={(element) => element.addEventListener("dragstart", startDrag)}
        >
          <For each={window.slots()} keyed={false}>
            {(index) => (
              <div class="collection-lane-slot" style={{ transform: `translateY(${index() * BOARD_CARD_HEIGHT}px)` }}>
                <Show when={props.group.rows[index()]}>
                  {(row) => (
                    <EntryCard
                      model={props.model}
                      row={row()}
                      columns={props.columns.filter((entry) => entry.name !== column()?.name)}
                      today={props.today}
                      selected={props.selectedKey === row().key}
                      draggable
                      compact
                      onOpen={props.onOpen}
                    />
                  )}
                </Show>
              </div>
            )}
          </For>
        </div>
        <Button
          variant="ghost"
          size="sm"
          class="collection-new-entry"
          onClick={() => {
            const target = column();
            props.onNew(target && !isNoValueGroup(props.group) ? { [target.name]: props.group.value } : {});
          }}
        >
          <Plus aria-hidden="true" />
          {t("app.collections.newEntry")}
        </Button>
      </div>
    </section>
  );
}

export function CollectionBoard(props: CollectionLayoutProps): JSX.Element {
  const { t } = useText();
  return (
    <Show
      when={props.result.groupColumn}
      fallback={<p class="collection-empty-note">{t("app.collections.board.needsSelect")}</p>}
    >
      <div class="collection-board">
        <For each={props.result.groups ?? []} keyed={(group) => group.id}>
          {(group) => <BoardLane {...props} group={group()} />}
        </For>
      </div>
    </Show>
  );
}
