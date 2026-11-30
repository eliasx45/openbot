import { compileFormula, defaultSummary, summariesFor } from "@openbot/contracts/collection-values";
import {
  COLLECTION_COLORS,
  COLLECTION_PROPERTY_TYPES,
  COLLECTION_REMINDERS,
  type CollectionColor,
  type CollectionColumn,
  type CollectionDescription,
  type CollectionPropertyMeta,
  type CollectionPropertyType,
  type CollectionReminder,
  type CollectionRepeatUnit,
  type CollectionSummary,
} from "@openbot/contracts/collections";
import { isOneOf } from "@openbot/contracts/runtime-values";
import type { AppTextKey } from "@openbot/i18n";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show } from "solid-js";
import { Button, IconButton } from "../../button";
import { Checkbox } from "../../checkbox";
import { Field, Input, NativeSelect } from "../../form";
import { Plus, X } from "../../icons";
import { useText } from "../../text";
import { tagStyle } from "./collection-model";

const FORMULA_EXAMPLE = "{price} * 12";

export const TYPE_LABEL = {
  text: "app.collections.type.text",
  number: "app.collections.type.number",
  price: "app.collections.type.price",
  date: "app.collections.type.date",
  select: "app.collections.type.select",
  checkbox: "app.collections.type.checkbox",
  url: "app.collections.type.url",
  email: "app.collections.type.email",
  phone: "app.collections.type.phone",
  formula: "app.collections.type.formula",
  relation: "app.collections.type.relation",
  tasks: "app.collections.type.tasks",
  events: "app.collections.type.events",
  notes: "app.collections.type.notes",
} as const satisfies Record<CollectionPropertyType, AppTextKey>;

export const SUMMARY_LABEL = {
  none: "app.collections.summary.none",
  count: "app.collections.summary.count",
  count_empty: "app.collections.summary.countEmpty",
  count_filled: "app.collections.summary.countFilled",
  percent_filled: "app.collections.summary.percentFilled",
  count_unique: "app.collections.summary.countUnique",
  checked: "app.collections.summary.checked",
  unchecked: "app.collections.summary.unchecked",
  percent_checked: "app.collections.summary.percentChecked",
  sum: "app.collections.summary.sum",
  average: "app.collections.summary.average",
  median: "app.collections.summary.median",
  min: "app.collections.summary.min",
  max: "app.collections.summary.max",
  range: "app.collections.summary.range",
} as const satisfies Record<CollectionSummary, AppTextKey>;

const REMIND_LABEL = {
  none: "app.collections.remind.none",
  day: "app.collections.remind.day",
  "1d": "app.collections.remind.oneDay",
  "3d": "app.collections.remind.threeDays",
  "1w": "app.collections.remind.oneWeek",
  "1m": "app.collections.remind.oneMonth",
} as const satisfies Record<CollectionReminder, AppTextKey>;

const REPEAT_LABEL = {
  never: "app.collections.repeat.never",
  day: "app.collections.repeat.day",
  week: "app.collections.repeat.week",
  month: "app.collections.repeat.month",
  year: "app.collections.repeat.year",
} as const satisfies Record<CollectionRepeatUnit | "never", AppTextKey>;

const COLOR_LABEL = {
  gray: "app.collections.color.gray",
  red: "app.collections.color.red",
  orange: "app.collections.color.orange",
  amber: "app.collections.color.amber",
  green: "app.collections.color.green",
  teal: "app.collections.color.teal",
  blue: "app.collections.color.blue",
  purple: "app.collections.color.purple",
  pink: "app.collections.color.pink",
} as const satisfies Record<CollectionColor, AppTextKey>;

export function nextColor(color: CollectionColor): CollectionColor {
  const index = COLLECTION_COLORS.indexOf(color);
  return COLLECTION_COLORS[(index + 1) % COLLECTION_COLORS.length] ?? "gray";
}

function withType(meta: CollectionPropertyMeta, type: CollectionPropertyType): CollectionPropertyMeta {
  const next: CollectionPropertyMeta = { type };
  if (meta.summary && summariesFor(type).includes(meta.summary)) next.summary = meta.summary;
  else if (defaultSummary(type) !== "none") next.summary = defaultSummary(type);
  if (type === "price") next.currency = meta.currency ?? "USD";
  if (type === "select") next.options = meta.options ?? [];
  if (type === "date") {
    if (meta.repeat) next.repeat = meta.repeat;
    if (meta.repeatColumn) next.repeatColumn = meta.repeatColumn;
    if (meta.showInCalendar) next.showInCalendar = meta.showInCalendar;
    if (meta.remind) next.remind = meta.remind;
    if (meta.includeTime) next.includeTime = meta.includeTime;
  }
  if (type === "formula") next.formula = meta.formula ?? "";
  if (type === "relation" && meta.relationTable) next.relationTable = meta.relationTable;
  if ((type === "number" || type === "price" || type === "formula") && meta.decimals !== undefined)
    next.decimals = meta.decimals;
  return next;
}

export interface CollectionPropertyEditorProps {
  description: CollectionDescription;
  column: CollectionColumn | null;
  tables: readonly string[];
  ownerAgent: string | null;
  onSave: (name: string, meta: CollectionPropertyMeta) => Promise<void>;
  onRename?: ((to: string) => Promise<void>) | undefined;
  onDelete?: (() => Promise<void>) | undefined;
  onReset?: (() => Promise<void>) | undefined;
  onClose: () => void;
}

export function CollectionPropertyEditor(props: CollectionPropertyEditorProps): JSX.Element {
  const { t, errorMessage } = useText();
  const [name, setName] = createSignal(props.column?.name ?? "");
  const [meta, setMeta] = createSignal<CollectionPropertyMeta>(structuredClone(props.column?.meta ?? { type: "text" }));
  const [newOption, setNewOption] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [confirm, setConfirm] = createSignal<"rename" | "delete" | null>(null);
  const original = JSON.stringify(props.column?.meta ?? null);
  const renaming = () => props.column !== null && name().trim() !== props.column.name;
  const stored = () => props.column !== null && !props.column.virtual;
  const types = () =>
    COLLECTION_PROPERTY_TYPES.filter((type) =>
      stored() ? type !== "formula" : props.column ? type === "formula" : true,
    );
  const selectColumns = () => props.description.columns.filter((column) => column.meta.type === "select");
  const formulaError = createMemo(() => {
    const current = meta();
    if (current.type !== "formula") return null;
    const compiled = compileFormula(
      current.formula ?? "",
      props.description.columns.filter((column) => column.name !== name()).map((column) => column.name),
    );
    if (compiled.ok) return null;
    if (compiled.error.kind === "unknown_property")
      return t("app.collections.formula.unknown", { name: compiled.error.name });
    if (compiled.error.kind === "missing_bracket") return t("app.collections.formula.bracket");
    return t("app.collections.formula.invalid");
  });
  const update = (change: (draft: CollectionPropertyMeta) => void) => {
    const next = structuredClone(meta());
    change(next);
    setMeta(next);
  };
  const addOption = () => {
    const option = newOption().trim();
    if (!option || (meta().options ?? []).some((entry) => entry.name.toLowerCase() === option.toLowerCase())) return;
    const used = (meta().options ?? []).length;
    update((draft) => {
      draft.options = [
        ...(draft.options ?? []),
        { name: option, color: COLLECTION_COLORS[(used + 1) % COLLECTION_COLORS.length] ?? "gray" },
      ];
    });
    setNewOption("");
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      props.onClose();
    } catch (caught) {
      setConfirm(null);
      setError(errorMessage(caught, t("app.collections.saveFailed")));
    } finally {
      setBusy(false);
    }
  };
  const save = async (approved = false) => {
    if (name().trim().length === 0 || formulaError()) return;
    if (renaming() && props.ownerAgent !== null && !approved) {
      setConfirm("rename");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const target = name().trim();
      if (renaming()) await props.onRename?.(target);
      if (!props.column || JSON.stringify(meta()) !== original) await props.onSave(target, meta());
      props.onClose();
    } catch (caught) {
      setError(errorMessage(caught, t("app.collections.saveFailed")));
    } finally {
      setBusy(false);
    }
  };
  const repeatUnit = () => meta().repeat?.every ?? "never";

  return (
    <form
      class="collection-property-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label={t("app.collections.property.name")}>
        <Input
          size="sm"
          value={name()}
          disabled={props.column !== null && (props.onRename === undefined || props.column.primaryKey)}
          onValueChange={setName}
          autofocus={props.column === null}
        />
      </Field>
      <Field label={t("app.collections.property.type")}>
        <NativeSelect
          size="sm"
          value={meta().type}
          onChange={(event) => {
            const type = event.currentTarget.value;
            if (isOneOf(COLLECTION_PROPERTY_TYPES, type)) setMeta(withType(meta(), type));
          }}
        >
          <For each={types()}>{(type) => <option value={type}>{t(TYPE_LABEL[type])}</option>}</For>
        </NativeSelect>
      </Field>
      <Show when={meta().type === "price"}>
        <Field label={t("app.collections.property.currency")}>
          <Input
            size="sm"
            maxlength={3}
            value={meta().currency ?? "USD"}
            onValueChange={(value) => {
              const code = value.toUpperCase();
              if (/^[A-Z]{3}$/u.test(code)) update((draft) => (draft.currency = code));
            }}
          />
        </Field>
      </Show>
      <Show when={meta().type === "number" || meta().type === "price" || meta().type === "formula"}>
        <Field label={t("app.collections.property.decimals")}>
          <NativeSelect
            size="sm"
            value={meta().decimals === undefined || meta().decimals === null ? "auto" : String(meta().decimals)}
            onChange={(event) => {
              const value = event.currentTarget.value;
              update((draft) => (draft.decimals = value === "auto" ? null : Number(value)));
            }}
          >
            <option value="auto">{t("app.collections.property.auto")}</option>
            <option value="0">0</option>
            <option value="1">1</option>
            <option value="2">2</option>
          </NativeSelect>
        </Field>
      </Show>
      <Show when={meta().type === "select"}>
        <div class="collection-options-editor">
          <span class="collection-field-label">{t("app.collections.property.options")}</span>
          <For each={meta().options ?? []}>
            {(option, index) => (
              <div class="collection-option-row">
                <IconButton
                  label={t("app.collections.property.color", { color: t(COLOR_LABEL[option.color]) })}
                  size="icon-xs"
                  variant="ghost"
                  onClick={() =>
                    update((draft) => {
                      const entry = draft.options?.[index()];
                      if (entry) entry.color = nextColor(entry.color);
                    })
                  }
                >
                  <span class="collection-color-dot" style={tagStyle(option.color)} />
                </IconButton>
                <span class="collection-chip" style={tagStyle(option.color)}>
                  {option.name}
                </span>
                <IconButton
                  label={t("app.collections.property.removeOption", { name: option.name })}
                  size="icon-xs"
                  variant="ghost"
                  onClick={() => update((draft) => draft.options?.splice(index(), 1))}
                >
                  <X aria-hidden="true" />
                </IconButton>
              </div>
            )}
          </For>
          <div class="collection-option-row">
            <Input
              size="sm"
              aria-label={t("app.collections.property.newOption")}
              placeholder={t("app.collections.property.newOption")}
              value={newOption()}
              onValueChange={setNewOption}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addOption();
                }
              }}
            />
            <Button size="sm" variant="secondary" onClick={addOption}>
              <Plus aria-hidden="true" />
              {t("app.collections.property.add")}
            </Button>
          </div>
        </div>
      </Show>
      <Show when={meta().type === "date"}>
        <div class="collection-field-pair">
          <Field label={t("app.collections.property.repeat")}>
            <NativeSelect
              size="sm"
              value={repeatUnit()}
              onChange={(event) => {
                const value = event.currentTarget.value;
                update((draft) => {
                  draft.repeat =
                    value === "day" || value === "week" || value === "month" || value === "year"
                      ? { every: value, interval: draft.repeat?.interval ?? 1 }
                      : null;
                });
              }}
            >
              <For each={["never", "day", "week", "month", "year"] as const}>
                {(unit) => <option value={unit}>{t(REPEAT_LABEL[unit])}</option>}
              </For>
            </NativeSelect>
          </Field>
          <Show when={meta().repeat}>
            <Field label={t("app.collections.property.every")}>
              <Input
                size="sm"
                inputmode="numeric"
                value={String(meta().repeat?.interval ?? 1)}
                onValueChange={(value) => {
                  const interval = Number(value);
                  if (Number.isInteger(interval) && interval >= 1 && interval <= 60)
                    update((draft) => {
                      if (draft.repeat) draft.repeat.interval = interval;
                    });
                }}
              />
            </Field>
          </Show>
        </div>
        <Show when={selectColumns().length > 0}>
          <Field label={t("app.collections.property.repeatFrom")}>
            <NativeSelect
              size="sm"
              value={meta().repeatColumn ?? ""}
              onChange={(event) => {
                const value = event.currentTarget.value;
                update((draft) => (draft.repeatColumn = value === "" ? null : value));
              }}
            >
              <option value="">{t("app.collections.property.repeatFromNone")}</option>
              <For each={selectColumns()}>{(column) => <option value={column.name}>{column.name}</option>}</For>
            </NativeSelect>
          </Field>
        </Show>
        <div class="collection-check-row">
          <Checkbox
            aria-label={t("app.collections.property.includeTime")}
            checked={meta().includeTime ?? false}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              update((draft) => (draft.includeTime = checked));
            }}
          />
          <span>{t("app.collections.property.includeTime")}</span>
        </div>
        <div class="collection-check-row">
          <Checkbox
            aria-label={t("app.collections.property.showInCalendar")}
            checked={meta().showInCalendar ?? false}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              update((draft) => (draft.showInCalendar = checked));
            }}
          />
          <span>{t("app.collections.property.showInCalendar")}</span>
        </div>
        <Show when={meta().showInCalendar}>
          <Field label={t("app.collections.property.remind")}>
            <NativeSelect
              size="sm"
              value={meta().remind ?? "none"}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (isOneOf(COLLECTION_REMINDERS, value)) update((draft) => (draft.remind = value));
              }}
            >
              <For each={COLLECTION_REMINDERS}>
                {(remind) => <option value={remind}>{t(REMIND_LABEL[remind])}</option>}
              </For>
            </NativeSelect>
          </Field>
        </Show>
      </Show>
      <Show when={meta().type === "formula"}>
        <Field label={t("app.collections.property.formula")} error={formulaError() ?? undefined}>
          <Input
            size="sm"
            placeholder={t("app.collections.property.formulaPlaceholder", { example: FORMULA_EXAMPLE })}
            invalid={formulaError() !== null}
            value={meta().formula ?? ""}
            onValueChange={(value) => update((draft) => (draft.formula = value))}
          />
        </Field>
      </Show>
      <Show when={meta().type === "relation"}>
        <Field label={t("app.collections.property.relation")}>
          <NativeSelect
            size="sm"
            value={meta().relationTable ?? ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              update((draft) => {
                if (value) draft.relationTable = value;
                else delete draft.relationTable;
              });
            }}
          >
            <option value="">{t("app.collections.property.relationPick")}</option>
            <For each={props.tables.filter((table) => table !== props.description.name)}>
              {(table) => <option value={table}>{table}</option>}
            </For>
          </NativeSelect>
        </Field>
      </Show>
      <Field label={t("app.collections.property.summary")}>
        <NativeSelect
          size="sm"
          value={meta().summary ?? defaultSummary(meta().type)}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (isOneOf(summariesFor(meta().type), value)) update((draft) => (draft.summary = value));
          }}
        >
          <For each={summariesFor(meta().type)}>
            {(summary) => <option value={summary}>{t(SUMMARY_LABEL[summary])}</option>}
          </For>
        </NativeSelect>
      </Field>
      <Show when={error()}>
        <p class="collection-popover-error" role="alert">
          {error()}
        </p>
      </Show>
      <Show
        when={confirm()}
        fallback={
          <div class="collection-popover-actions">
            <Show when={props.onDelete}>
              <Button variant="destructive-ghost" size="sm" disabled={busy()} onClick={() => setConfirm("delete")}>
                {t("app.collections.property.delete")}
              </Button>
            </Show>
            <Show when={props.onReset && props.column && !props.column.virtual && !props.column.inferred}>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy()}
                onClick={() => {
                  const reset = props.onReset;
                  if (reset) void run(reset);
                }}
              >
                {t("app.collections.property.reset")}
              </Button>
            </Show>
            <span class="collection-spacer" />
            <Button variant="ghost" size="sm" onClick={() => props.onClose()}>
              {t("app.collections.cancel")}
            </Button>
            <Button
              size="sm"
              type="submit"
              loading={busy()}
              disabled={name().trim().length === 0 || formulaError() !== null}
            >
              {props.column ? t("app.collections.save") : t("app.collections.property.add")}
            </Button>
          </div>
        }
      >
        {(kind) => (
          <div class="collection-confirm" role="alert">
            <p class="collection-confirm-text">
              {kind() === "delete"
                ? t("app.collections.property.deleteConfirm", { name: props.column?.name ?? "" })
                : t("app.collections.property.renameConfirm", { name: props.column?.name ?? "", to: name().trim() })}
            </p>
            <Show when={props.ownerAgent}>
              {(agent) => (
                <p class="collection-confirm-text">
                  {t("app.collections.property.agentOwned", { agent: agent(), name: props.column?.name ?? "" })}
                </p>
              )}
            </Show>
            <div class="collection-popover-actions">
              <Button variant="ghost" size="sm" disabled={busy()} onClick={() => setConfirm(null)}>
                {t("app.collections.cancel")}
              </Button>
              <Button
                variant={kind() === "delete" ? "destructive" : "default"}
                size="sm"
                loading={busy()}
                onClick={() => {
                  if (kind() === "rename") void save(true);
                  else {
                    const remove = props.onDelete;
                    if (remove) void run(remove);
                  }
                }}
              >
                {props.ownerAgent === null
                  ? kind() === "delete"
                    ? t("app.collections.property.delete")
                    : t("app.collections.property.rename")
                  : kind() === "delete"
                    ? t("app.collections.property.approveDelete")
                    : t("app.collections.property.approveRename")}
              </Button>
            </div>
          </div>
        )}
      </Show>
    </form>
  );
}
