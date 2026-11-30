import { checkboxCell } from "@openbot/contracts/collection-values";
import type { CollectionColumn, CollectionRow } from "@openbot/contracts/collections";
import type { JSX } from "@solidjs/web";
import { Match, Show, Switch } from "solid-js";
import { Check, Repeat } from "../../icons";
import { type CollectionModel, displayText, isEmptyCell, optionColor, shownDate, tagStyle } from "./collection-model";

export interface CollectionCellViewProps {
  model: CollectionModel;
  row: CollectionRow;
  column: CollectionColumn;
  today: string;
}

export function CollectionCellView(props: CollectionCellViewProps): JSX.Element {
  const cell = () => props.model.value(props.row, props.column);
  const text = () => displayText(props.model, props.row, props.column, props.today);
  return (
    <Switch fallback={<span class="collection-cell-text">{text()}</span>}>
      <Match when={props.column.meta.type === "checkbox"}>
        <span class="collection-checkbox" data-checked={checkboxCell(cell()) ? "" : undefined} aria-hidden="true">
          <Show when={checkboxCell(cell())}>
            <Check />
          </Show>
        </span>
      </Match>
      <Match when={props.column.meta.type === "select" && !isEmptyCell(cell())}>
        <span class="collection-chip" style={tagStyle(optionColor(props.column, cell()))}>
          {text()}
        </span>
      </Match>
      <Match when={props.column.meta.type === "date" && !isEmptyCell(cell())}>
        <span class="collection-cell-text">
          {text()}
          <Show when={shownDate(props.model, props.row, props.column, props.today)?.repeats}>
            <Repeat class="collection-cell-repeat" aria-hidden="true" />
          </Show>
        </span>
      </Match>
      <Match
        when={
          (props.column.meta.type === "price" ||
            props.column.meta.type === "number" ||
            props.column.meta.type === "formula") &&
          !isEmptyCell(cell())
        }
      >
        <span class="collection-cell-text collection-cell-number">{text()}</span>
      </Match>
    </Switch>
  );
}
