/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): pill tabs of saved views on a page (Woday "Views as tabs"). The first tab
 * is the page's own view and cannot be deleted; "+" saves a new tab (blank, from what the page shows, or a
 * template); right-click a tab to rename, duplicate or delete it. While the selected tab has temporary edits,
 * Save, Save as new and Revert show at the end of the row. Switching tabs swaps the content in one frame (§3a).
 */
import type { PlannerView } from "@openbot/contracts/planner";
import { PLANNER_VIEW_TEMPLATES, type PlannerViewTemplate } from "@openbot/contracts/planner-views";
import {
  AlarmClock,
  Bot,
  Button,
  buttonVariants,
  CalendarDays,
  ContextMenu,
  CopyPlus,
  DropdownMenu,
  Eye,
  Inbox,
  Input,
  Pencil,
  Plus,
  Sun,
  Trash2,
  Undo2,
} from "@openbot/ui";
import { Dynamic } from "@solidjs/web";
import { createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import { VIEW_TEMPLATE_LABEL } from "./planner-views-model";

const NAMED_ICONS = { sun: Sun, calendar: CalendarDays, bot: Bot, inbox: Inbox, alarm: AlarmClock } as const;

/** A view's icon: a named one, an emoji, or the Views eye. */
export function ViewIcon(props: { icon?: string | undefined; class?: string }) {
  const named = () => {
    const icon = props.icon;
    return icon === "sun" || icon === "calendar" || icon === "bot" || icon === "inbox" || icon === "alarm"
      ? NAMED_ICONS[icon]
      : null;
  };
  return (
    <Show
      when={named()}
      fallback={
        <Show when={props.icon} fallback={<Eye class={props.class ?? ""} aria-hidden="true" />}>
          {(emoji) => (
            <span class={["planner-view-emoji", props.class]} aria-hidden="true">
              {emoji()}
            </span>
          )}
        </Show>
      }
    >
      {(icon) => <Dynamic component={icon()} class={props.class ?? ""} aria-hidden="true" />}
    </Show>
  );
}

export interface ViewTabsProps {
  /** The page's own first tab. */
  defaultLabel: string;
  tabs: readonly Pick<PlannerView, "id" | "name" | "icon">[];
  /** The selected saved view, or null for the page's own tab. */
  active: string | null;
  /** The selected tab has temporary edits. */
  dirty: boolean;
  onSelect: (id: string | null) => void;
  /** "current": "+" only saves what the page shows (no blank view, no templates). */
  addMenu?: "full" | "current" | undefined;
  onAdd: (from: "blank" | "current" | PlannerViewTemplate) => void;
  onRename: (id: string, name: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onSave: () => void;
  onSaveAsNew: () => void;
  onRevert: () => void;
}

export function ViewTabs(props: ViewTabsProps) {
  const { t } = useText();
  const [renaming, setRenaming] = createSignal<string | null>(null);
  const finishRename = (id: string, value: string) => {
    setRenaming(null);
    const name = value.trim();
    if (name !== "" && name !== props.tabs.find((tab) => tab.id === id)?.name) props.onRename(id, name);
  };
  return (
    <div class="planner-view-tabs">
      <Button
        variant="ghost"
        size="xs"
        class="planner-view-tab"
        aria-pressed={props.active === null ? "true" : "false"}
        onClick={() => props.onSelect(null)}
      >
        {props.defaultLabel}
      </Button>
      <For each={props.tabs}>
        {(tab) => (
          <Show
            when={renaming() !== tab.id}
            fallback={
              <Input
                size="sm"
                class="planner-view-tab-rename"
                aria-label={t("app.planner.views.rename")}
                value={tab.name}
                ref={(element: HTMLInputElement) => queueMicrotask(() => element.select())}
                onKeyDown={(event: KeyboardEvent) => {
                  const input = event.currentTarget;
                  if (!(input instanceof HTMLInputElement)) return;
                  if (event.key === "Enter") finishRename(tab.id, input.value);
                  if (event.key === "Escape") setRenaming(null);
                }}
                onBlur={(event: FocusEvent) => {
                  const input = event.currentTarget;
                  if (input instanceof HTMLInputElement) finishRename(tab.id, input.value);
                }}
              />
            }
          >
            <ContextMenu.Root>
              <ContextMenu.Trigger
                as="button"
                type="button"
                class={[buttonVariants({ variant: "ghost", size: "xs" }), "planner-view-tab"]}
                aria-pressed={props.active === tab.id ? "true" : "false"}
                data-view-id={tab.id}
                data-dirty={props.active === tab.id && props.dirty ? "" : undefined}
                onClick={() => props.onSelect(tab.id)}
                onDblClick={() => setRenaming(tab.id)}
              >
                <ViewIcon icon={tab.icon} class="planner-view-tab-icon" />
                <span>{tab.name}</span>
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content class="agent-context-menu" aria-label={tab.name}>
                  <ContextMenu.Item onSelect={() => setRenaming(tab.id)}>
                    <Pencil aria-hidden="true" />
                    {t("app.planner.views.rename")}
                  </ContextMenu.Item>
                  <ContextMenu.Item onSelect={() => props.onDuplicate(tab.id)}>
                    <CopyPlus aria-hidden="true" />
                    {t("app.planner.views.duplicate")}
                  </ContextMenu.Item>
                  <ContextMenu.Separator />
                  <ContextMenu.Item class="destructive" onSelect={() => props.onDelete(tab.id)}>
                    <Trash2 aria-hidden="true" />
                    {t("app.planner.views.delete")}
                  </ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          </Show>
        )}
      </For>
      <Show
        when={props.addMenu !== "current"}
        fallback={
          <Button
            variant="ghost"
            size="icon-xs"
            class="planner-view-tab-add"
            aria-label={t("app.planner.views.addTab")}
            onClick={() => props.onAdd("current")}
          >
            <Plus aria-hidden="true" />
          </Button>
        }
      >
        <DropdownMenu.Root placement="bottom-start" gutter={4}>
          <DropdownMenu.Trigger
            class={[buttonVariants({ variant: "ghost", size: "icon-xs" }), "planner-view-tab-add"]}
            aria-label={t("app.planner.views.addTab")}
          >
            <Plus aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="planner-menu" aria-label={t("app.planner.views.addTab")}>
              <DropdownMenu.Item onSelect={() => props.onAdd("current")}>
                {t("app.planner.views.saveCurrent")}
              </DropdownMenu.Item>
              <DropdownMenu.Item onSelect={() => props.onAdd("blank")}>
                {t("app.planner.views.newView")}
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <span class="planner-menu-label">{t("app.planner.views.templates")}</span>
              <For each={PLANNER_VIEW_TEMPLATES}>
                {(template) => (
                  <DropdownMenu.Item onSelect={() => props.onAdd(template)}>
                    {t(VIEW_TEMPLATE_LABEL[template])}
                  </DropdownMenu.Item>
                )}
              </For>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </Show>
      <Show when={props.active !== null && props.dirty}>
        <ViewSaveBar onSave={props.onSave} onSaveAsNew={props.onSaveAsNew} onRevert={props.onRevert} />
      </Show>
    </div>
  );
}

/** Save (red pill), Save as new and Revert (✕): shown while a view has temporary edits. */
export function ViewSaveBar(props: { onSave: () => void; onSaveAsNew: () => void; onRevert: () => void }) {
  const { t } = useText();
  return (
    <span class="planner-view-save" title={t("app.planner.views.unsaved")}>
      <Button variant="default" size="xs" class="planner-view-save-button" onClick={() => props.onSave()}>
        {t("app.planner.views.save")}
      </Button>
      <Button variant="ghost" size="xs" onClick={() => props.onSaveAsNew()}>
        {t("app.planner.views.saveAsNew")}
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t("app.planner.views.revert")}
        title={t("app.planner.views.revert")}
        onClick={() => props.onRevert()}
      >
        <Undo2 aria-hidden="true" />
      </Button>
    </span>
  );
}
