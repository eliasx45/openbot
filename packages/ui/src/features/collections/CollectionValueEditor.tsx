import { parseCollectionDate, parseLocaleNumber, storedDate, storedPrice } from "@openbot/contracts/collection-values";
import type {
  CollectionCell,
  CollectionColumn,
  CollectionLinkType,
  CollectionRow,
} from "@openbot/contracts/collections";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { Button } from "../../button";
import { Input } from "../../form";
import { Check, Plus, X } from "../../icons";
import { useText } from "../../text";
import { CollectionDatePicker } from "./CollectionDatePicker";
import { type CollectionLink, type CollectionModel, parseLinks, storedLinks, tagStyle } from "./collection-model";

export interface CollectionLinkSource {
  search: (type: CollectionLinkType, column: CollectionColumn, text: string) => Promise<CollectionLink[]>;
}

export interface CollectionValueEditorProps {
  model: CollectionModel;
  row: CollectionRow;
  column: CollectionColumn;
  today: string;
  links: CollectionLinkSource;
  onCommit: (value: CollectionCell) => void;
  onAddOption: (name: string) => void;
  onClose: () => void;
}

function editableText(column: CollectionColumn, cell: CollectionCell): string {
  if (cell === null) return "";
  if (column.meta.type === "price" && typeof cell === "number") return String(cell);
  return String(cell);
}

export function CollectionValueEditor(props: CollectionValueEditorProps): JSX.Element {
  return (
    <Switch fallback={<TextEditor {...props} />}>
      <Match when={props.column.meta.type === "select"}>
        <SelectEditor {...props} />
      </Match>
      <Match when={props.column.meta.type === "date"}>
        <CollectionDatePicker
          value={parseCollectionDate(props.model.value(props.row, props.column))}
          today={props.today}
          includeTime={props.column.meta.includeTime ?? false}
          onDone={(value) => {
            props.onCommit(value ? storedDate(value) : null);
            props.onClose();
          }}
        />
      </Match>
      <Match
        when={
          props.column.meta.type === "tasks" ||
          props.column.meta.type === "events" ||
          props.column.meta.type === "notes" ||
          props.column.meta.type === "relation"
        }
      >
        <LinkEditor {...props} />
      </Match>
      <Match when={props.column.meta.type === "formula"}>
        <FormulaView {...props} />
      </Match>
    </Switch>
  );
}

function TextEditor(props: CollectionValueEditorProps): JSX.Element {
  const { t } = useText();
  const [text, setText] = createSignal(editableText(props.column, props.model.value(props.row, props.column)));
  const commit = () => {
    const value = text();
    const type = props.column.meta.type;
    if (value.trim().length === 0) props.onCommit(null);
    else if (type === "price") props.onCommit(storedPrice(value, props.column.meta.currency ?? "USD"));
    else if (type === "number") props.onCommit(parseLocaleNumber(value) ?? value);
    else props.onCommit(value);
    props.onClose();
  };
  const placeholder = () => {
    switch (props.column.meta.type) {
      case "price":
        return t("app.collections.placeholder.price");
      case "url":
        return t("app.collections.placeholder.url");
      case "email":
        return t("app.collections.placeholder.email");
      case "phone":
        return t("app.collections.placeholder.phone");
      default:
        return props.column.name;
    }
  };
  return (
    <div class="collection-text-editor">
      <Input
        size="sm"
        autofocus
        aria-label={props.column.name}
        placeholder={placeholder()}
        inputmode={props.column.meta.type === "price" || props.column.meta.type === "number" ? "decimal" : undefined}
        value={text()}
        onValueChange={setText}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          }
        }}
      />
      <Button size="sm" onClick={commit}>
        {t("app.collections.done")}
      </Button>
    </div>
  );
}

function SelectEditor(props: CollectionValueEditorProps): JSX.Element {
  const { t } = useText();
  const [query, setQuery] = createSignal("");
  const current = () => {
    const value = props.model.value(props.row, props.column);
    return typeof value === "string" ? value.toLowerCase() : null;
  };
  const options = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return (props.column.meta.options ?? []).filter((option) => option.name.toLowerCase().includes(needle));
  });
  const exact = () =>
    (props.column.meta.options ?? []).some((option) => option.name.toLowerCase() === query().trim().toLowerCase());
  const choose = (name: string | null) => {
    props.onCommit(name);
    props.onClose();
  };
  return (
    <div class="collection-select-editor">
      <Input
        size="sm"
        autofocus
        aria-label={t("app.collections.select.search")}
        placeholder={t("app.collections.select.search")}
        value={query()}
        onValueChange={setQuery}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const first = options()[0];
          const typed = query().trim();
          if (first) choose(first.name);
          else if (typed) {
            props.onAddOption(typed);
            choose(typed);
          }
        }}
      />
      <div class="collection-option-list">
        <For each={options()}>
          {(option) => (
            <Button
              variant="ghost"
              size="sm"
              class="collection-option"
              aria-pressed={current() === option.name.toLowerCase() ? "true" : "false"}
              onClick={() => choose(option.name)}
            >
              <span class="collection-chip" style={tagStyle(option.color)}>
                {option.name}
              </span>
              <Show when={current() === option.name.toLowerCase()}>
                <Check class="collection-option-check" aria-hidden="true" />
              </Show>
            </Button>
          )}
        </For>
        <Show when={query().trim().length > 0 && !exact()}>
          <Button
            variant="ghost"
            size="sm"
            class="collection-option"
            onClick={() => {
              const typed = query().trim();
              props.onAddOption(typed);
              choose(typed);
            }}
          >
            <Plus aria-hidden="true" />
            {t("app.collections.select.create", { name: query().trim() })}
          </Button>
        </Show>
      </div>
      <Show when={current() !== null}>
        <div class="collection-popover-actions">
          <Button variant="ghost" size="sm" onClick={() => choose(null)}>
            {t("app.collections.clear")}
          </Button>
        </div>
      </Show>
    </div>
  );
}

function LinkEditor(props: CollectionValueEditorProps): JSX.Element {
  const { t } = useText();
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<CollectionLink[]>([]);
  const [links, setLinks] = createSignal(parseLinks(props.model.value(props.row, props.column)));
  let request = 0;
  createEffect(
    () => query(),
    (text) => {
      const ticket = ++request;
      const type = props.column.meta.type;
      if (type !== "tasks" && type !== "events" && type !== "notes" && type !== "relation") return;
      void props.links
        .search(type, props.column, text)
        .then((found) => {
          if (ticket === request) setResults(found);
        })
        .catch(() => {
          if (ticket === request) setResults([]);
        });
    },
  );
  const linked = createMemo(() => new Set(links().map((link) => link.id)));
  const toggle = (link: CollectionLink) => {
    const next = linked().has(link.id) ? links().filter((entry) => entry.id !== link.id) : [...links(), link];
    setLinks(next);
    props.onCommit(storedLinks(next));
  };
  return (
    <div class="collection-select-editor">
      <Input
        size="sm"
        autofocus
        aria-label={t("app.collections.link.search")}
        placeholder={t("app.collections.link.search")}
        value={query()}
        onValueChange={setQuery}
      />
      <div class="collection-option-list">
        <For each={links()}>
          {(link) => (
            <Button
              variant="ghost"
              size="sm"
              class="collection-option"
              aria-pressed="true"
              onClick={() => toggle(link)}
            >
              <span class="collection-option-text">{link.title ?? link.id}</span>
              <X class="collection-option-check" aria-hidden="true" />
            </Button>
          )}
        </For>
        <For each={results().filter((link) => !linked().has(link.id))}>
          {(link) => (
            <Button variant="ghost" size="sm" class="collection-option" onClick={() => toggle(link)}>
              <span class="collection-option-text">{link.title ?? link.id}</span>
            </Button>
          )}
        </For>
        <Show when={results().length === 0 && links().length === 0}>
          <p class="collection-popover-hint">{t("app.collections.link.none")}</p>
        </Show>
      </div>
      <div class="collection-popover-actions">
        <Button size="sm" onClick={() => props.onClose()}>
          {t("app.collections.done")}
        </Button>
      </div>
    </div>
  );
}

function FormulaView(props: CollectionValueEditorProps): JSX.Element {
  const { t } = useText();
  return (
    <div class="collection-select-editor">
      <code class="collection-formula">{props.column.meta.formula ?? ""}</code>
      <p class="collection-popover-hint">{t("app.collections.formula.readOnly")}</p>
    </div>
  );
}
