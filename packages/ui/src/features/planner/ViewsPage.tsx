/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): the Views page (Woday "View pages and the Views section"). Without an
 * open view it lists every saved view as tiles or rows with where it shows (All items, the Tasks page…); "+"
 * makes a blank view or one from a template. An open view is its own page: "Views ›" and its name, the settings
 * menu and the filter pills, and its items in its layout. Edits are temporary until Save; Save as new keeps the
 * view and saves the edits as another; Revert drops them. Page switches and layout switches are instant (§3a).
 */
import type { PlannerTask, PlannerView } from "@openbot/contracts/planner";
import {
  PLANNER_VIEW_GROUP_BYS,
  PLANNER_VIEW_TEMPLATES,
  type PlannerViewEntry,
  type PlannerViewSpec,
  type PlannerViewTemplate,
  plannerViewFields,
  plannerViewGroupBy,
  plannerViewSpec,
  plannerViewSpecEqual,
} from "@openbot/contracts/planner-views";
import {
  Button,
  buttonVariants,
  ChevronDown,
  ContextMenu,
  CopyPlus,
  DropdownMenu,
  Ellipsis,
  Input,
  LayoutGrid,
  List,
  LoaderCircle,
  Pencil,
  Plus,
  Trash2,
} from "@openbot/ui";
import { createMemo, createSignal, For, Show } from "solid-js";
import { FilterBarReveal } from "../../planner-motion/FilterBarReveal";
import { useText } from "../../text";
import { PageHeader, type PageHeaderFrame } from "../window/PageHeader";
import type { PlannerTaskAgent } from "./planner-tasks-model";
import { createPlannerViewRun } from "./planner-views-live";
import { type PlannerViewsHost, plannerViewPlaceLabel, VIEW_TEMPLATE_LABEL } from "./planner-views-model";
import { ViewFilterBar, ViewFunnel } from "./ViewFunnel";
import { ViewResults } from "./ViewResults";
import { ViewIcon, ViewSaveBar } from "./ViewTabs";

export interface ViewsPageActions {
  /** Saves a new view and returns its id. */
  onCreate: (from: "blank" | PlannerViewTemplate) => Promise<string | null>;
  onSave: (view: PlannerView, draft: PlannerViewSpec) => void;
  onSaveAsNew: (draft: PlannerViewSpec) => Promise<string | null>;
  onRename: (view: PlannerView, name: string) => void;
  onDuplicate: (view: PlannerView) => Promise<string | null>;
  onDelete: (view: PlannerView) => void;
  onToggleTask: (task: PlannerTask, done: boolean) => void;
  onOpenItem: (entry: PlannerViewEntry) => void;
}

export interface ViewsPageProps {
  host: PlannerViewsHost;
  views: readonly PlannerView[];
  loaded: boolean;
  agents: readonly PlannerTaskAgent[];
  /** The open view, or null for the list. */
  openId: string | null;
  onOpen: (id: string | null) => void;
  actions: ViewsPageActions;
  frame?: PageHeaderFrame | undefined;
  onBack?: (() => void) | undefined;
}

function NewViewMenu(props: { onCreate: ViewsPageActions["onCreate"]; onOpen: (id: string) => void }) {
  const { t } = useText();
  const create = (from: "blank" | PlannerViewTemplate) =>
    void props.onCreate(from).then((id) => {
      if (id) props.onOpen(id);
    });
  return (
    <DropdownMenu.Root placement="bottom-end" gutter={4}>
      <DropdownMenu.Trigger
        class={[buttonVariants({ variant: "ghost", size: "icon-sm" }), "planner-views-new"]}
        aria-label={t("app.planner.views.newView")}
      >
        <Plus aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="planner-menu" aria-label={t("app.planner.views.newView")}>
          <DropdownMenu.Item onSelect={() => create("blank")}>{t("app.planner.views.newView")}</DropdownMenu.Item>
          <DropdownMenu.Separator />
          <span class="planner-menu-label">{t("app.planner.views.templates")}</span>
          <For each={PLANNER_VIEW_TEMPLATES}>
            {(template) => (
              <DropdownMenu.Item onSelect={() => create(template)}>
                {t(VIEW_TEMPLATE_LABEL[template])}
              </DropdownMenu.Item>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function ViewsIndex(props: ViewsPageProps) {
  const { t } = useText();
  const [tiles, setTiles] = createSignal(true);
  return (
    <div class="planner-views-page">
      <PageHeader title={t("app.planner.views.title")} frame={props.frame} onBack={props.onBack}>
        <span class="planner-total">{t("app.planner.views.count", { count: props.views.length })}</span>
        <NewViewMenu onCreate={props.actions.onCreate} onOpen={(id) => props.onOpen(id)} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t(tiles() ? "app.planner.views.asList" : "app.planner.views.asTiles")}
          onClick={() => setTiles(!tiles())}
        >
          <Show when={tiles()} fallback={<LayoutGrid aria-hidden="true" />}>
            <List aria-hidden="true" />
          </Show>
        </Button>
      </PageHeader>
      <div class="planner-views-body">
        <Show
          when={props.views.length > 0}
          fallback={
            <div class="planner-empty" role="status">
              <Show when={props.loaded} fallback={<LoaderCircle class="composer-spinner" aria-hidden="true" />}>
                <h3 class="planner-empty-title">{t("app.planner.views.emptyTitle")}</h3>
                <p class="planner-empty-body">{t("app.planner.views.emptyBody")}</p>
              </Show>
            </div>
          }
        >
          <ul class="planner-views-list" data-tiles={tiles() ? "" : undefined}>
            <For each={props.views}>
              {(view) => (
                <li>
                  <ContextMenu.Root>
                    <ContextMenu.Trigger
                      as="button"
                      type="button"
                      class="planner-views-tile"
                      data-view-id={view.id}
                      onClick={() => props.onOpen(view.id)}
                    >
                      <ViewIcon icon={view.icon} class="planner-views-tile-icon" />
                      <span class="planner-views-tile-name">{view.name}</span>
                      <span class="planner-views-tile-place">{plannerViewPlaceLabel(view, t)}</span>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content class="agent-context-menu" aria-label={view.name}>
                        <ContextMenu.Item onSelect={() => props.onOpen(view.id)}>
                          {t("app.planner.views.open")}
                        </ContextMenu.Item>
                        <ContextMenu.Item
                          onSelect={() => void props.actions.onDuplicate(view).then((id) => id && props.onOpen(id))}
                        >
                          <CopyPlus aria-hidden="true" />
                          {t("app.planner.views.duplicate")}
                        </ContextMenu.Item>
                        <ContextMenu.Separator />
                        <ContextMenu.Item class="destructive" onSelect={() => props.actions.onDelete(view)}>
                          <Trash2 aria-hidden="true" />
                          {t("app.planner.views.delete")}
                        </ContextMenu.Item>
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  </ContextMenu.Root>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </div>
  );
}

const PAGE_LAYOUTS = ["list", "table", "cards", "board"] as const;

function OpenView(props: ViewsPageProps & { view: PlannerView }) {
  const { t } = useText();
  const [draft, setDraft] = createSignal<PlannerViewSpec | null>(null);
  const [pills, setPills] = createSignal(true);
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = createSignal(false);
  const spec = (): PlannerViewSpec => draft() ?? props.view;
  const dirty = () => {
    const current = draft();
    return current !== null && !plannerViewSpecEqual(current, props.view);
  };
  const live = createPlannerViewRun(props.host, () =>
    dirty() ? { id: props.view.id, view: spec() } : { id: props.view.id },
  );
  const folders = createMemo(() => props.views.filter((view) => view.scope === "folder"));
  const groupBys = () => PLANNER_VIEW_GROUP_BYS;
  const edit = (next: PlannerViewSpec) => setDraft(plannerViewSpec(next));
  const funnelProps = () => ({
    spec: spec(),
    onChange: edit,
    agents: props.agents,
    tags: [...new Set([...(live.run()?.tags ?? []), ...(spec().query.tags ?? [])])],
    folders: folders(),
    layouts: PAGE_LAYOUTS,
    groupBys: groupBys(),
    types: true,
    fields: true,
  });
  const finishRename = (value: string) => {
    setRenaming(false);
    const name = value.trim();
    if (name !== "" && name !== props.view.name) props.actions.onRename(props.view, name);
  };
  return (
    <div class="planner-views-page planner-view-page" data-view-id={props.view.id}>
      <PageHeader
        title={props.view.name}
        frame={props.frame}
        path={[{ title: t("app.planner.views.title"), onSelect: () => props.onOpen(null) }]}
        class="planner-view-header"
      >
        <Show when={live.run()}>
          {(run) => <span class="planner-total">{t("app.planner.views.items", { count: run().total })}</span>}
        </Show>
        <Show when={dirty()}>
          <ViewSaveBar
            onSave={() => {
              const current = draft();
              if (current) props.actions.onSave(props.view, current);
              setDraft(null);
            }}
            onSaveAsNew={() => {
              const current = draft();
              if (!current) return;
              void props.actions.onSaveAsNew(current).then((id) => {
                if (!id) return;
                setDraft(null);
                props.onOpen(id);
              });
            }}
            onRevert={() => setDraft(null)}
          />
        </Show>
        <ViewFunnel {...funnelProps()} />
        <Button
          variant="ghost"
          size="icon-sm"
          class="planner-pills-toggle"
          aria-label={t("app.planner.tasks.filterBar")}
          aria-expanded={pills() ? "true" : "false"}
          onClick={() => setPills(!pills())}
        >
          <ChevronDown aria-hidden="true" />
        </Button>
        <DropdownMenu.Root placement="bottom-end" gutter={4}>
          <DropdownMenu.Trigger
            class={buttonVariants({ variant: "ghost", size: "icon-sm" })}
            aria-label={t("app.planner.views.more")}
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="planner-menu" aria-label={t("app.planner.views.more")}>
              <DropdownMenu.Item onSelect={() => setRenaming(true)}>
                <Pencil aria-hidden="true" />
                {t("app.planner.views.rename")}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => void props.actions.onDuplicate(props.view).then((id) => id && props.onOpen(id))}
              >
                <CopyPlus aria-hidden="true" />
                {t("app.planner.views.duplicate")}
              </DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Item class="destructive" onSelect={() => props.actions.onDelete(props.view)}>
                <Trash2 aria-hidden="true" />
                {t("app.planner.views.delete")}
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </PageHeader>
      <Show when={renaming()}>
        <div class="planner-view-rename">
          <Input
            size="sm"
            aria-label={t("app.planner.views.rename")}
            value={props.view.name}
            ref={(element: HTMLInputElement) => queueMicrotask(() => element.select())}
            onKeyDown={(event: KeyboardEvent) => {
              const input = event.currentTarget;
              if (!(input instanceof HTMLInputElement)) return;
              if (event.key === "Enter") finishRename(input.value);
              if (event.key === "Escape") setRenaming(false);
            }}
            onBlur={(event: FocusEvent) => {
              const input = event.currentTarget;
              if (input instanceof HTMLInputElement) finishRename(input.value);
            }}
          />
        </div>
      </Show>
      <FilterBarReveal class="planner-view-main" open={pills()} bar={<ViewFilterBar {...funnelProps()} />}>
        <Show
          when={live.run()}
          fallback={
            <div class="planner-loading" role="status">
              <LoaderCircle class="composer-spinner" aria-hidden="true" />
              {t("app.planner.views.loading")}
            </div>
          }
        >
          {(run) => (
            <Show
              when={run().total > 0}
              fallback={
                <div class="planner-empty" role="status">
                  <p class="planner-empty-body">{t("app.planner.views.block.empty")}</p>
                </div>
              }
            >
              <ViewResults
                run={run()}
                layout={spec().layout === "calendar" ? "list" : spec().layout}
                grouped={plannerViewGroupBy(spec()) !== "none"}
                fields={plannerViewFields(spec())}
                today={props.host.today()}
                agents={props.agents}
                collapsed={collapsed()}
                actions={{
                  onToggleGroup: (key) =>
                    setCollapsed((current) => {
                      const next = new Set(current);
                      if (!next.delete(key)) next.add(key);
                      return next;
                    }),
                  onToggleTask: props.actions.onToggleTask,
                  onOpen: props.actions.onOpenItem,
                  onNeedMore: live.ensure,
                }}
              />
            </Show>
          )}
        </Show>
      </FilterBarReveal>
    </div>
  );
}

export function ViewsPage(props: ViewsPageProps) {
  const open = createMemo(() => (props.openId ? (props.views.find((view) => view.id === props.openId) ?? null) : null));
  return (
    // Keyed by id: a live refresh of the same view keeps its temporary edits; another view starts fresh.
    <Show when={open() ? props.openId : null} keyed fallback={<ViewsIndex {...props} />}>
      {(id) => <OpenViewById {...props} id={id} />}
    </Show>
  );
}

function OpenViewById(props: ViewsPageProps & { id: string }) {
  const view = createMemo(() => props.views.find((entry) => entry.id === props.id) ?? null);
  return <Show when={view()}>{(current) => <OpenView {...props} view={current()} />}</Show>;
}
