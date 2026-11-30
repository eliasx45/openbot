// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Settings › Sync. Apple Calendar, Apple Reminders and each
// Google account: on/off, direction, where OpenBot's items go, and the calendar list with colour dots. Shows what
// it is given; `SettingsSyncTab` loads the status and runs the changes.

import type {
  PlannerSyncCalendar,
  PlannerSyncConfigInput,
  PlannerSyncDirection,
  PlannerSyncPermission,
  PlannerSyncSourceStatus,
  PlannerSyncStatus,
} from "@openbot/contracts/planner-sync";
import type { AppTextKey } from "@openbot/i18n";
import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsSection,
  Switch,
  SwitchField,
} from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import { useI18n } from "../../../i18n-context";

/** The swatches of the colour dot (Apple Calendar's own set, then a few more). */
const SYNC_SWATCHES = [
  "#ff3b30",
  "#ff9500",
  "#ffcc00",
  "#34c759",
  "#1badf8",
  "#5856d6",
  "#cc73e1",
  "#ff2968",
  "#a2845e",
  "#8e8e93",
] as const;

export interface PlannerSyncSettingsProps {
  status: PlannerSyncStatus | null;
  /** The Google sign-in was opened in the browser. */
  googleConnecting?: boolean;
  now?: () => number;
  selectMount?: HTMLElement | undefined;
  onConfigure: (input: PlannerSyncConfigInput) => void;
  onSyncNow: (source?: string) => void;
  onRequestAccess: (kind: "apple-calendar" | "apple-reminders") => void;
  onConnectGoogle: () => void;
  onRemoveSource: (source: string) => void;
}

export function PlannerSyncSettings(props: PlannerSyncSettingsProps): JSX.Element {
  const i18n = useI18n();
  const source = (id: string) => props.status?.sources.find((entry) => entry.source === id);
  const google = createMemo(() => props.status?.sources.filter((entry) => entry.kind === "google") ?? []);
  const anyOn = () => props.status?.sources.some((entry) => entry.enabled) ?? false;
  // Nothing until the first status: the Apple sections would otherwise push the Google one down as they arrive.
  return (
    <Show when={props.status}>
      <div class="planner-sync-settings">
        <div class="planner-sync-toolbar">
          <Button
            size="sm"
            variant="outline"
            disabled={!anyOn()}
            data-settings-row="settings.sync.syncNow"
            onClick={() => props.onSyncNow()}
          >
            {i18n.t("settings.sync.syncNow")}
          </Button>
        </div>

        <Show when={source("apple-calendar")}>
          {(apple) => <AppleSource status={apple()} kind="apple-calendar" keys={APPLE_CALENDAR_KEYS} actions={props} />}
        </Show>
        <Show when={source("apple-reminders")}>
          {(reminders) => (
            <AppleSource status={reminders()} kind="apple-reminders" keys={APPLE_REMINDERS_KEYS} actions={props} />
          )}
        </Show>

        <SettingsSection
          title={i18n.t("settings.sync.google.section")}
          description={i18n.t("settings.sync.google.description")}
          data-settings-row="settings.sync.google.section"
        >
          <For each={google()} keyed={false}>
            {(account) => <GoogleSource status={account()} actions={props} />}
          </For>
          <ItemGroup class="settings-modal-card">
            <Show when={google().length === 0}>
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemDescription>{i18n.t("settings.sync.google.none")}</ItemDescription>
                </ItemContent>
              </Item>
            </Show>
            <Item class="settings-modal-row">
              <ItemContent>
                <Show
                  when={props.status?.google.available !== false}
                  fallback={
                    <ItemDescription>
                      {i18n.t("settings.sync.google.unavailable", { reason: props.status?.google.reason ?? "" })}
                    </ItemDescription>
                  }
                >
                  <Show when={props.googleConnecting}>
                    <ItemDescription role="status">{i18n.t("settings.sync.google.connecting")}</ItemDescription>
                  </Show>
                </Show>
              </ItemContent>
              <ItemActions>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={props.status?.google.available === false}
                  onClick={() => props.onConnectGoogle()}
                >
                  {i18n.t("settings.sync.google.connect")}
                </Button>
              </ItemActions>
            </Item>
          </ItemGroup>
        </SettingsSection>
      </div>
    </Show>
  );
}

const ACCESS_TEXT: Record<"apple-calendar" | "apple-reminders", Partial<Record<PlannerSyncPermission, AppTextKey>>> = {
  "apple-calendar": {
    notDetermined: "settings.sync.access.ask.calendars",
    denied: "settings.sync.access.denied.calendars",
    restricted: "settings.sync.access.restricted",
    writeOnly: "settings.sync.access.writeOnly",
  },
  "apple-reminders": {
    notDetermined: "settings.sync.access.ask.reminders",
    denied: "settings.sync.access.denied.reminders",
    restricted: "settings.sync.access.restricted",
  },
};

interface AppleSourceKeys {
  section: AppTextKey;
  title: AppTextKey;
  description: AppTextKey;
  twoWayTitle: AppTextKey;
  twoWayDescription: AppTextKey;
  targetTitle: AppTextKey;
  listTitle: AppTextKey;
  listDescription: AppTextKey;
}

const APPLE_CALENDAR_KEYS: AppleSourceKeys = {
  section: "settings.sync.apple.section",
  title: "settings.sync.apple.title",
  description: "settings.sync.apple.description",
  twoWayTitle: "settings.sync.apple.twoWay.title",
  twoWayDescription: "settings.sync.apple.twoWay.description",
  targetTitle: "settings.sync.target.events",
  listTitle: "settings.sync.calendars.title",
  listDescription: "settings.sync.calendars.description",
};

const APPLE_REMINDERS_KEYS: AppleSourceKeys = {
  section: "settings.sync.reminders.section",
  title: "settings.sync.reminders.title",
  description: "settings.sync.reminders.description",
  twoWayTitle: "settings.sync.reminders.twoWay.title",
  twoWayDescription: "settings.sync.reminders.twoWay.description",
  targetTitle: "settings.sync.target.tasks",
  listTitle: "settings.sync.lists.title",
  listDescription: "settings.sync.lists.description",
};

function AppleSource(props: {
  actions: PlannerSyncSettingsProps;
  status: PlannerSyncSourceStatus;
  kind: "apple-calendar" | "apple-reminders";
  keys: AppleSourceKeys;
}): JSX.Element {
  const i18n = useI18n();
  const access = () => ACCESS_TEXT[props.kind][props.status.permission];
  const on = () => props.status.enabled;
  const configure = (input: Omit<PlannerSyncConfigInput, "source">) =>
    props.actions.onConfigure({ source: props.status.source, ...input });
  return (
    <SettingsSection
      title={i18n.t(props.keys.section)}
      data-settings-row={props.keys.section}
      data-sync-source={props.status.source}
    >
      <ItemGroup class="settings-modal-card">
        <SwitchField
          data-settings-row={props.keys.title}
          checked={on()}
          onChange={(enabled) => configure({ enabled })}
          label={i18n.t(props.keys.title)}
          description={i18n.t(props.keys.description)}
        />
        <Show when={access()}>
          {(key) => (
            <Item class="settings-modal-row planner-sync-access" data-permission={props.status.permission}>
              <ItemContent>
                <ItemDescription role={props.status.permission === "notDetermined" ? undefined : "alert"}>
                  {i18n.t(key())}
                </ItemDescription>
              </ItemContent>
              <Show when={props.status.permission === "notDetermined"}>
                <ItemActions>
                  <Button size="sm" variant="outline" onClick={() => props.actions.onRequestAccess(props.kind)}>
                    {i18n.t("settings.sync.access.allow")}
                  </Button>
                </ItemActions>
              </Show>
            </Item>
          )}
        </Show>
        <SwitchField
          data-settings-row={props.keys.twoWayTitle}
          checked={props.status.direction === "two-way"}
          disabled={!on()}
          onChange={(twoWay) => configure({ direction: twoWay ? "two-way" : "one-way" })}
          label={i18n.t(props.keys.twoWayTitle)}
          description={i18n.t(props.keys.twoWayDescription)}
        />
        <Show when={props.kind === "apple-reminders"}>
          <SwitchField
            data-settings-row="settings.sync.reminders.folders.title"
            checked={props.status.folders === true}
            disabled={!on()}
            onChange={(folders) => configure({ folders })}
            label={i18n.t("settings.sync.reminders.folders.title")}
            description={i18n.t("settings.sync.reminders.folders.description")}
          />
        </Show>
        <Show
          when={on() && props.status.direction === "two-way" && props.status.calendars.some((entry) => entry.writable)}
        >
          <TargetRow
            title={i18n.t(props.keys.targetTitle)}
            status={props.status}
            mount={props.actions.selectMount}
            onChange={configure}
          />
        </Show>
        <SourceFooter status={props.status} now={props.actions.now} onSyncNow={props.actions.onSyncNow} />
      </ItemGroup>
      <Show when={props.status.calendars.length > 0}>
        <CalendarList
          status={props.status}
          title={i18n.t(props.keys.listTitle)}
          description={i18n.t(props.keys.listDescription)}
          onConfigure={configure}
        />
      </Show>
    </SettingsSection>
  );
}

function GoogleSource(props: { actions: PlannerSyncSettingsProps; status: PlannerSyncSourceStatus }): JSX.Element {
  const i18n = useI18n();
  const on = () => props.status.enabled;
  const configure = (input: Omit<PlannerSyncConfigInput, "source">) =>
    props.actions.onConfigure({ source: props.status.source, ...input });
  const label = (direction: PlannerSyncDirection) =>
    i18n.t(direction === "one-way" ? "settings.sync.google.direction.oneWay" : "settings.sync.google.direction.twoWay");
  return (
    <div class="planner-sync-account" data-sync-source={props.status.source}>
      <div class="planner-sync-account-header">
        <span class="planner-sync-account-name">{props.status.label}</span>
        <Button
          size="xs"
          variant="destructive-ghost"
          aria-label={i18n.t("settings.sync.google.removeLabel", { account: props.status.label })}
          onClick={() => props.actions.onRemoveSource(props.status.source)}
        >
          {i18n.t("settings.sync.google.remove")}
        </Button>
      </div>
      <ItemGroup class="settings-modal-card">
        <SwitchField
          checked={on()}
          onChange={(enabled) => configure({ enabled })}
          label={i18n.t("settings.sync.google.show")}
        />
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.sync.google.direction.title")}</ItemTitle>
            <ItemDescription>{i18n.t("settings.sync.google.direction.description")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Select<PlannerSyncDirection>
              class="settings-modal-select"
              options={DIRECTIONS}
              value={props.status.direction}
              disabled={!on()}
              onChange={(direction) => {
                if (direction && direction !== props.status.direction) configure({ direction });
              }}
              placement="bottom-end"
              sameWidth={false}
              itemComponent={(item) => <SelectItem item={item.item}>{label(item.item.rawValue)}</SelectItem>}
            >
              <SelectTrigger size="sm" aria-label={i18n.t("settings.sync.google.direction.title")}>
                <SelectValue<PlannerSyncDirection>>{(state) => label(state.selectedOption() ?? "one-way")}</SelectValue>
              </SelectTrigger>
              <SelectContent mount={props.actions.selectMount} />
            </Select>
          </ItemActions>
        </Item>
        <SwitchField
          checked={props.status.dueTasks !== false}
          disabled={!on() || props.status.direction !== "two-way"}
          onChange={(dueTasks) => configure({ dueTasks })}
          label={i18n.t("settings.sync.google.dueTasks.title")}
          description={i18n.t("settings.sync.google.dueTasks.description")}
        />
        <Show
          when={on() && props.status.direction === "two-way" && props.status.calendars.some((entry) => entry.writable)}
        >
          <TargetRow
            title={i18n.t("settings.sync.google.target")}
            status={props.status}
            mount={props.actions.selectMount}
            onChange={configure}
          />
        </Show>
        <SourceFooter status={props.status} now={props.actions.now} onSyncNow={props.actions.onSyncNow} />
      </ItemGroup>
      <Show when={props.status.calendars.length > 0}>
        <CalendarList
          status={props.status}
          title={i18n.t("settings.sync.calendars.title")}
          description={i18n.t("settings.sync.calendars.description")}
          onConfigure={configure}
        />
      </Show>
    </div>
  );
}

const DEFAULT_TARGET = "__default__";
const DIRECTIONS: PlannerSyncDirection[] = ["one-way", "two-way"];

function sameIds(before: readonly string[], after: readonly string[]): boolean {
  return before.length === after.length && before.every((id, index) => id === after[index]);
}

function TargetRow(props: {
  title: string;
  status: PlannerSyncSourceStatus;
  mount: HTMLElement | undefined;
  onChange: (input: Omit<PlannerSyncConfigInput, "source">) => void;
}): JSX.Element {
  const i18n = useI18n();
  // Stable options: a Select given a new list re-picks and calls onChange, which would loop with the status.
  const options = createMemo(
    () => [DEFAULT_TARGET, ...props.status.calendars.filter((entry) => entry.writable).map((entry) => entry.id)],
    { equals: sameIds },
  );
  const current = () => props.status.targetCalendarId ?? DEFAULT_TARGET;
  const label = (id: string) =>
    id === DEFAULT_TARGET
      ? i18n.t("settings.sync.target.default")
      : (props.status.calendars.find((entry) => entry.id === id)?.title ?? id);
  return (
    <Item class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{props.title}</ItemTitle>
      </ItemContent>
      <ItemActions>
        <Select<string>
          class="settings-modal-select"
          options={options()}
          value={current()}
          onChange={(id) => {
            if (id && id !== current()) props.onChange({ targetCalendarId: id === DEFAULT_TARGET ? null : id });
          }}
          placement="bottom-end"
          sameWidth={false}
          itemComponent={(item) => <SelectItem item={item.item}>{label(item.item.rawValue)}</SelectItem>}
        >
          <SelectTrigger size="sm" aria-label={props.title}>
            <SelectValue<string>>{(state) => label(state.selectedOption() ?? DEFAULT_TARGET)}</SelectValue>
          </SelectTrigger>
          <SelectContent mount={props.mount} />
        </Select>
      </ItemActions>
    </Item>
  );
}

function SourceFooter(props: {
  status: PlannerSyncSourceStatus;
  now?: (() => number) | undefined;
  onSyncNow: (source?: string) => void;
}): JSX.Element {
  const i18n = useI18n();
  const when = () => {
    const at = props.status.lastSyncAt ? Date.parse(props.status.lastSyncAt) : Number.NaN;
    if (Number.isNaN(at)) return i18n.t("settings.sync.never");
    const minutes = Math.floor(((props.now?.() ?? Date.now()) - at) / 60_000);
    const time =
      minutes < 1 ? i18n.t("settings.sync.justNow") : i18n.t("settings.sync.minutesAgo", { count: String(minutes) });
    return i18n.t("settings.sync.lastSync", { time });
  };
  return (
    <Show when={props.status.enabled}>
      <Item class="settings-modal-row planner-sync-footer" data-syncing={props.status.syncing ? "" : undefined}>
        <ItemContent>
          <ItemDescription role="status" class="planner-sync-state">
            <span>{props.status.syncing ? i18n.t("settings.sync.syncing") : when()}</span>
            <span class="planner-sync-counts">
              {i18n.t("settings.sync.counts", {
                imported: String(props.status.imported),
                exported: String(props.status.exported),
              })}
            </span>
          </ItemDescription>
          <Show when={props.status.lastError}>
            {(error) => (
              <ItemDescription class="planner-sync-error" role="alert">
                {i18n.t("settings.sync.failed", { error: error() })}
              </ItemDescription>
            )}
          </Show>
        </ItemContent>
        <ItemActions>
          <Button
            size="xs"
            variant="ghost"
            disabled={props.status.syncing}
            onClick={() => props.onSyncNow(props.status.source)}
          >
            {i18n.t("settings.sync.syncNow")}
          </Button>
        </ItemActions>
      </Item>
    </Show>
  );
}

function CalendarList(props: {
  status: PlannerSyncSourceStatus;
  title: string;
  description: string;
  onConfigure: (input: Omit<PlannerSyncConfigInput, "source">) => void;
}): JSX.Element {
  const groups = createMemo(() => {
    const byAccount = new Map<string, PlannerSyncCalendar[]>();
    for (const calendar of props.status.calendars)
      byAccount.set(calendar.account, [...(byAccount.get(calendar.account) ?? []), calendar]);
    return [...byAccount].map(([account, calendars]) => ({ account, calendars }));
  });
  return (
    <div class="planner-sync-calendars" data-disabled={props.status.enabled ? undefined : ""}>
      <div class="planner-sync-calendars-heading">
        <span class="planner-sync-calendars-title">{props.title}</span>
        <span class="planner-sync-calendars-description">{props.description}</span>
      </div>
      <For each={groups()} keyed={false}>
        {(group) => (
          <ItemGroup class="settings-modal-card planner-sync-calendar-group" aria-label={group().account}>
            <div class="planner-sync-account-label">{group().account}</div>
            <For each={group().calendars} keyed={false}>
              {(calendar) => (
                <CalendarRow calendar={calendar()} disabled={!props.status.enabled} onConfigure={props.onConfigure} />
              )}
            </For>
          </ItemGroup>
        )}
      </For>
    </div>
  );
}

function CalendarRow(props: {
  calendar: PlannerSyncCalendar;
  disabled: boolean;
  onConfigure: (input: Omit<PlannerSyncConfigInput, "source">) => void;
}): JSX.Element {
  const i18n = useI18n();
  const titleId = createUniqueId();
  return (
    <Item class="settings-modal-row planner-sync-calendar" data-calendar-id={props.calendar.id}>
      <ColorDot
        calendar={props.calendar}
        onPick={(color) => props.onConfigure({ colors: { [props.calendar.id]: color } })}
      />
      <ItemContent>
        <ItemTitle id={titleId} class="planner-sync-calendar-title">
          <span>{props.calendar.title}</span>
          <Show when={!props.calendar.writable}>
            <span class="planner-sync-tag">{i18n.t("settings.sync.readOnly")}</span>
          </Show>
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <Switch
          size="sm"
          checked={props.calendar.enabled}
          disabled={props.disabled}
          aria-label={i18n.t("settings.sync.showCalendar", { calendar: props.calendar.title })}
          onChange={(shown) => props.onConfigure({ calendars: { [props.calendar.id]: shown } })}
        />
      </ItemActions>
    </Item>
  );
}

/**
 * The colour dot and its swatches. The panel grows from the dot (scale 0.5 → 1 and opacity, 100 ms ease-out, no
 * overshoot; REPORT.md §3b #4) and closes at once. Reduced motion: no grow.
 */
function ColorDot(props: { calendar: PlannerSyncCalendar; onPick: (color: string | null) => void }): JSX.Element {
  const i18n = useI18n();
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  const close = () => setOpen(false);
  const outside = (event: PointerEvent) => {
    if (root && event.target instanceof Node && !root.contains(event.target)) close();
  };
  const key = (event: KeyboardEvent) => {
    if (event.key === "Escape" && open()) {
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener("pointerdown", outside, true);
  document.addEventListener("keydown", key, true);
  onCleanup(() => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", key, true);
  });
  const pick = (color: string | null) => {
    props.onPick(color);
    close();
  };
  return (
    <div class="planner-sync-dot-wrap" ref={root}>
      <Button
        variant="ghost"
        size="icon-xs"
        class="planner-sync-dot"
        style={{ "--planner-sync-dot": props.calendar.color }}
        aria-label={i18n.t("settings.sync.color.label", { calendar: props.calendar.title })}
        aria-expanded={open() ? "true" : "false"}
        aria-haspopup="true"
        onClick={() => setOpen((value) => !value)}
      />
      <Show when={open()}>
        <fieldset
          class="planner-sync-swatches"
          aria-label={i18n.t("settings.sync.color.label", { calendar: props.calendar.title })}
        >
          <For each={SYNC_SWATCHES}>
            {(color) => (
              <Button
                variant="ghost"
                size="icon-xs"
                class="planner-sync-swatch"
                style={{ "--planner-sync-dot": color }}
                aria-label={color}
                aria-pressed={props.calendar.color === color ? "true" : "false"}
                onClick={() => pick(color)}
              />
            )}
          </For>
          <Button variant="ghost" size="xs" class="planner-sync-swatch-reset" onClick={() => pick(null)}>
            <span
              class="planner-sync-swatch"
              style={{ "--planner-sync-dot": props.calendar.sourceColor }}
              aria-hidden="true"
            />
            {i18n.t("settings.sync.color.reset")}
          </Button>
        </fieldset>
      </Show>
    </div>
  );
}
