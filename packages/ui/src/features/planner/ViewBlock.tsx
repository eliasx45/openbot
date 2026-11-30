/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): a live saved view inside a note (Woday "Embedding a view in a note"),
 * for WP-NOTES' `/view` block. It shows 5 rows; "View more (N)" adds 15, "Show less" goes back to 5; past a fixed
 * height the block scrolls inside. Ticking a row really completes the task (with the completion sound). The
 * settings change layout, grouping, sort and the Status, Due, Priority, Source and Hide completed filters right
 * here; those edits are temporary until Save (✕ discards them). A renamed view shows its new name; a deleted
 * one says so and offers another. New rows appear in one frame (§3a).
 */
import type { PlannerTask, PlannerView } from "@openbot/contracts/planner";

/** Woday: global, folder and tag views can be embedded; page tabs only make sense on their page. */
export function plannerViewEmbeddable(view: Pick<PlannerView, "scope">): boolean {
  return view.scope !== "page";
}

import { plannerTaskDone } from "@openbot/contracts/planner-task-groups";
import {
  type PlannerViewEntry,
  type PlannerViewSpec,
  plannerViewFields,
  plannerViewGroupBy,
  plannerViewPatch,
  plannerViewSpec,
  plannerViewSpecEqual,
} from "@openbot/contracts/planner-views";
import {
  Button,
  buttonVariants,
  ChevronDown,
  ChevronRight,
  DropdownMenu,
  Ellipsis,
  Maximize2,
  Trash2,
  X,
} from "@openbot/ui";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import type { PlannerTaskAgent } from "./planner-tasks-model";
import { createPlannerViewList, createPlannerViewRun } from "./planner-views-live";
import { type PlannerViewsHost, plannerViewGroupTitle, viewTask } from "./planner-views-model";
import { ViewFilterBar, ViewFunnel } from "./ViewFunnel";
import { ViewEntryMark, ViewEntryMeta } from "./ViewResults";
import { ViewIcon } from "./ViewTabs";

const FIRST = 5;
const STEP = 15;

export interface ViewBlockProps {
  host: PlannerViewsHost;
  viewId: string;
  /** The name the note last saw, shown when the view was deleted. */
  title?: string | undefined;
  agents: readonly PlannerTaskAgent[];
  onOpenItem: (entry: PlannerViewEntry) => void;
  /** ↗: the view's own page. */
  onOpenView: (id: string) => void;
  onPick?: ((id: string) => void) | undefined;
  onRemove?: (() => void) | undefined;
  onCompleteSound?: (() => void) | undefined;
}

export function ViewBlock(props: ViewBlockProps) {
  const { t, format } = useText();
  // The saved views, live: the block shows a renamed view's new name and knows a deleted one.
  const list = createPlannerViewList(props.host);
  const saved = createMemo(() => list.views().find((view) => view.id === props.viewId) ?? null);
  const embeddable = createMemo(() => list.views().filter(plannerViewEmbeddable));
  const [draft, setDraft] = createSignal<PlannerViewSpec | null>(null);
  const [shown, setShown] = createSignal(FIRST);
  const [collapsed, setCollapsed] = createSignal(false);
  const [pills, setPills] = createSignal(false);
  const [ticked, setTicked] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const spec = (): PlannerViewSpec | null => draft() ?? saved();
  const dirty = () => {
    const current = draft();
    const base = saved();
    return current !== null && base !== null && !plannerViewSpecEqual(current, base);
  };
  const live = createPlannerViewRun(
    props.host,
    () => {
      const current = draft();
      return dirty() && current ? { id: props.viewId, view: current } : { id: props.viewId };
    },
    { first: FIRST + STEP * 2 },
  );
  const run = () => live.run();
  // A fresh run carries the store's answer: the optimistic ticks are done.
  createEffect(
    () => live.run(),
    () => {
      setTicked(new Map());
    },
  );
  const missing = () => run()?.missing === true;
  const rows = () => run()?.rows ?? [];
  const visible = () => rows().slice(0, shown());
  const left = () => Math.max(0, (run()?.total ?? 0) - shown());
  const grouped = () => {
    const current = spec();
    return current !== null && plannerViewGroupBy(current) !== "none";
  };
  const fields = () => {
    const current = spec();
    return current ? plannerViewFields(current) : [];
  };
  const filtersSet = () => Object.keys(spec()?.query ?? {}).length > 0;

  const more = () => {
    const next = shown() + STEP;
    setShown(next);
    live.ensure(next + STEP);
  };
  const toggle = (task: PlannerTask, done: boolean) => {
    if (done) props.onCompleteSound?.();
    setTicked((current) => new Map(current).set(task.id, done));
    void props.host.apply({ kind: "complete", id: task.id, done }).catch(() => {
      setTicked((current) => {
        const next = new Map(current);
        next.delete(task.id);
        return next;
      });
    });
  };
  const entry = (value: PlannerViewEntry): PlannerViewEntry => {
    if (value.entity !== "task") return value;
    const done = ticked().get(value.item.id);
    if (done === undefined || done === plannerTaskDone(value.item)) return value;
    return { entity: "task", item: { ...value.item, status: done ? "done" : "todo" } };
  };
  const save = () => {
    const current = draft();
    const base = saved();
    if (!current || !base) return;
    const patch = plannerViewPatch(base, current);
    setDraft(null);
    if (Object.keys(patch).length > 0)
      void props.host.apply({ kind: "update", entity: "view", id: base.id, patch }).catch(() => setDraft(current));
  };
  const edit = (next: PlannerViewSpec) => {
    const base = saved();
    // The block keeps the view's type, tag and folder filters as they are.
    if (base)
      next = {
        ...next,
        query: {
          ...next.query,
          entities: base.query.entities,
          tags: base.query.tags,
          folders: base.query.folders,
        },
      };
    setDraft(plannerViewSpec(next));
  };

  return (
    <div
      class="planner-view-block"
      data-view-id={props.viewId}
      data-collapsed={collapsed() ? "" : undefined}
      data-expanded={shown() > FIRST ? "" : undefined}
    >
      <div class="planner-view-block-head">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-expanded={collapsed() ? "false" : "true"}
          aria-label={t(collapsed() ? "app.planner.views.block.expand" : "app.planner.views.block.collapse")}
          onClick={() => setCollapsed(!collapsed())}
        >
          <Show when={collapsed()} fallback={<ChevronDown aria-hidden="true" />}>
            <ChevronRight aria-hidden="true" />
          </Show>
        </Button>
        <ViewIcon icon={saved()?.icon} class="planner-view-block-icon" />
        <span class="planner-view-block-title">{saved()?.name ?? props.title ?? ""}</span>
        <Show when={saved()}>
          <Button
            variant="ghost"
            size="icon-xs"
            class="planner-view-block-open"
            aria-label={t("app.planner.views.block.openPage")}
            onClick={() => props.onOpenView(props.viewId)}
          >
            <Maximize2 aria-hidden="true" />
          </Button>
        </Show>
        <span class="planner-view-block-spacer" />
        <Show when={dirty()}>
          <Button variant="default" size="xs" class="planner-view-save-button" onClick={save}>
            {t("app.planner.views.save")}
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("app.planner.views.block.discard")}
            onClick={() => setDraft(null)}
          >
            <X aria-hidden="true" />
          </Button>
        </Show>
        <Show when={spec()}>
          {(current) => (
            <>
              <ViewFunnel
                spec={current()}
                onChange={edit}
                agents={props.agents}
                tags={[]}
                layouts={["list", "table", "cards"]}
                groupBys={["none", "date", "status", "priority", "owner", "draft", "type"]}
              />
              <Show when={filtersSet()}>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="planner-pills-toggle"
                  aria-label={t("app.planner.tasks.filterBar")}
                  aria-expanded={pills() ? "true" : "false"}
                  onClick={() => setPills(!pills())}
                >
                  <ChevronDown aria-hidden="true" />
                </Button>
              </Show>
            </>
          )}
        </Show>
        <DropdownMenu.Root placement="bottom-end" gutter={4}>
          <DropdownMenu.Trigger
            class={buttonVariants({ variant: "ghost", size: "icon-xs" })}
            aria-label={t("app.planner.views.block.more")}
          >
            <Ellipsis aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content class="planner-menu" aria-label={t("app.planner.views.block.more")}>
              <Show when={props.onPick}>
                {(pick) => (
                  <DropdownMenu.Sub overlap gutter={4}>
                    <DropdownMenu.SubTrigger>{t("app.planner.views.block.switch")}</DropdownMenu.SubTrigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.SubContent class="ui-action-menu planner-menu">
                        <For each={embeddable()}>
                          {(view) => (
                            <DropdownMenu.Item onSelect={() => pick()(view.id)}>
                              <ViewIcon icon={view.icon} class="planner-menu-icon" />
                              {view.name}
                            </DropdownMenu.Item>
                          )}
                        </For>
                      </DropdownMenu.SubContent>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Sub>
                )}
              </Show>
              <Show when={props.onRemove}>
                {(remove) => (
                  <DropdownMenu.Item class="destructive" onSelect={() => remove()()}>
                    <Trash2 aria-hidden="true" />
                    {t("app.planner.views.block.remove")}
                  </DropdownMenu.Item>
                )}
              </Show>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <Show when={!collapsed()}>
        <Show when={pills() && spec()}>
          {(current) => (
            <ViewFilterBar
              spec={current()}
              onChange={edit}
              agents={props.agents}
              tags={[]}
              layouts={["list", "table", "cards"]}
              groupBys={["none", "date", "status", "priority", "owner", "draft", "type"]}
            />
          )}
        </Show>
        <Show
          when={!missing()}
          fallback={
            <p class="planner-view-block-note">{t("app.planner.views.block.deleted", { name: props.title ?? "" })}</p>
          }
        >
          <Show
            when={run() === null || rows().length > 0}
            fallback={<p class="planner-view-block-note">{t("app.planner.views.block.empty")}</p>}
          >
            <ul class="planner-view-block-rows" data-layout={spec()?.layout ?? "list"}>
              <For each={visible()}>
                {(row, index) => (
                  <>
                    <Show when={grouped() && (index() === 0 || visible()[index() - 1]?.group !== row.group)}>
                      <li class="planner-view-block-group">
                        {plannerViewGroupTitle(row.group, props.host.today(), props.agents, t, format.date)}
                      </li>
                    </Show>
                    <li
                      class="planner-list-row planner-view-row"
                      data-entry={`${row.entry.entity}:${row.entry.item.id}`}
                      data-done={plannerTaskDone(viewTask(entry(row.entry)) ?? { status: "todo" }) ? "" : undefined}
                    >
                      <Button
                        variant="ghost"
                        class="planner-row-open"
                        aria-label={t("app.planner.tasks.open", { title: row.entry.item.title })}
                        onClick={() => props.onOpenItem(row.entry)}
                      />
                      <ViewEntryMark
                        entry={entry(row.entry)}
                        onToggle={(done) => {
                          const task = viewTask(row.entry);
                          if (task) toggle(task, done);
                        }}
                      />
                      <span class="planner-list-body">
                        <span class="planner-task-title">{row.entry.item.title}</span>
                        <ViewEntryMeta
                          entry={entry(row.entry)}
                          fields={fields()}
                          today={props.host.today()}
                          agents={props.agents}
                        />
                      </span>
                    </li>
                  </>
                )}
              </For>
            </ul>
            <div class="planner-view-block-foot">
              <Show when={left() > 0}>
                <Button variant="ghost" size="xs" class="planner-view-block-more" onClick={more}>
                  {t("app.planner.views.block.viewMore", { count: left() })}
                </Button>
              </Show>
              <Show when={shown() > FIRST}>
                <Button variant="ghost" size="xs" class="planner-view-block-more" onClick={() => setShown(FIRST)}>
                  {t("app.planner.views.block.showLess")}
                </Button>
              </Show>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}
