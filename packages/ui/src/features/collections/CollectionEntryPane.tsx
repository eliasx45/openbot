import type { CollectionCell, CollectionColumn, CollectionRow } from "@openbot/contracts/collections";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, Show } from "solid-js";
import { Button, IconButton } from "../../button";
import { Input, Textarea } from "../../form";
import { Bell, Plus, Trash2, X } from "../../icons";
import { useText } from "../../text";
import { CollectionCellView } from "./CollectionCell";
import { type CollectionModel, formatCollectionDate, isEmptyCell, nextCalendarDate } from "./collection-model";

export interface CollectionEntryPaneProps {
  model: CollectionModel;
  row: CollectionRow;
  columns: CollectionColumn[];
  today: string;
  note: string | null;
  icon: string | null;
  onClose: () => void;
  onDelete: (key: number) => void;
  onTitle: (value: CollectionCell) => void;
  onEdit: (key: number, column: string, anchor: HTMLElement) => void;
  onToggle: (key: number, column: string) => void;
  onAddProperty: (anchor: HTMLElement) => void;
  onNote: (body: string) => void;
}

export function CollectionEntryPane(props: CollectionEntryPaneProps): JSX.Element {
  const { t } = useText();
  const titleColumn = () => props.model.title;
  const titleText = () => {
    const column = titleColumn();
    const value = column ? props.model.value(props.row, column) : null;
    return value === null ? "" : String(value);
  };
  const [title, setTitle] = createSignal(titleText());
  const [note, setNote] = createSignal(props.note ?? "");
  createEffect(
    () => [props.row.key, titleText()] as const,
    ([, text]) => {
      setTitle(text);
    },
  );
  createEffect(
    () => [props.row.key, props.note] as const,
    ([, body]) => {
      setNote(body ?? "");
    },
  );
  const commitTitle = () => {
    if (title() !== titleText()) props.onTitle(title());
  };
  const properties = () => props.columns.filter((column) => column.name !== titleColumn()?.name);
  const next = () => nextCalendarDate(props.model, props.row, props.today);

  return (
    <div class="collection-entry-pane">
      <header class="collection-entry-head">
        <span class="collection-entry-chip">
          <Show when={props.icon}>{(icon) => <span aria-hidden="true">{icon()}</span>}</Show>
          {props.model.description.name}
        </span>
        <span class="collection-spacer" />
        <IconButton
          label={t("app.collections.entry.delete")}
          variant="ghost"
          size="icon-xs"
          onClick={() => props.onDelete(props.row.key)}
        >
          <Trash2 aria-hidden="true" />
        </IconButton>
        <IconButton
          label={t("app.collections.entry.close")}
          variant="ghost"
          size="icon-xs"
          onClick={() => props.onClose()}
        >
          <X aria-hidden="true" />
        </IconButton>
      </header>
      <Input
        class="collection-entry-title"
        aria-label={titleColumn()?.name ?? t("app.collections.untitled")}
        placeholder={t("app.collections.entry.name")}
        disabled={!titleColumn() || !props.model.description.editable}
        value={title()}
        onValueChange={setTitle}
        onBlur={commitTitle}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitTitle();
          }
        }}
      />
      <div class="collection-pill-row">
        <Show when={next()}>
          {(date) => (
            <span class="collection-pill collection-pill-static" data-filled="">
              <Show when={date().remind}>
                <Bell aria-label={t("app.collections.entry.reminder")} />
              </Show>
              {formatCollectionDate(date().date, date().time, props.today)}
            </span>
          )}
        </Show>
        <For each={properties()}>
          {(column) => {
            const empty = () => isEmptyCell(props.model.value(props.row, column));
            return (
              <Button
                variant="ghost"
                size="xs"
                class="collection-pill"
                data-filled={empty() ? undefined : ""}
                data-type={column.meta.type}
                disabled={!props.model.description.editable && column.meta.type !== "formula"}
                aria-label={t("app.collections.entry.edit", { name: column.name })}
                onClick={(event: MouseEvent) => {
                  if (column.meta.type === "checkbox") props.onToggle(props.row.key, column.name);
                  else if (event.currentTarget instanceof HTMLElement)
                    props.onEdit(props.row.key, column.name, event.currentTarget);
                }}
              >
                <span class="collection-pill-name">{column.name}</span>
                <Show when={!empty() || column.meta.type === "checkbox"}>
                  <CollectionCellView model={props.model} row={props.row} column={column} today={props.today} />
                </Show>
              </Button>
            );
          }}
        </For>
        <IconButton
          label={t("app.collections.property.addTitle")}
          variant="ghost"
          size="icon-xs"
          class="collection-pill-add"
          onClick={(event: MouseEvent) => {
            if (event.currentTarget instanceof HTMLElement) props.onAddProperty(event.currentTarget);
          }}
        >
          <Plus aria-hidden="true" />
        </IconButton>
      </div>
      <div class="collection-entry-note">
        <span class="collection-entry-tab">{t("app.collections.entry.note")}</span>
        <Textarea
          class="collection-entry-textarea"
          aria-label={t("app.collections.entry.note")}
          placeholder={t("app.collections.entry.notePlaceholder")}
          value={note()}
          onValueChange={(body) => {
            setNote(body);
            props.onNote(body);
          }}
        />
      </div>
    </div>
  );
}
