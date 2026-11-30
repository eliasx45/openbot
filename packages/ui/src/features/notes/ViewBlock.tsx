/**
 * Fork (WP-NOTES): the live View block (Woday "Embedding a view in a note"): the view's tasks as rows, 5 at
 * first, "View more (N)" adds 15, "Show less" goes back to 5; ticking a row really completes the task; it
 * follows every planner change. Inserting rows does not animate (§3a).
 */

import type { PlannerTask, PlannerView } from "@openbot/contracts/planner";
import { createEffect, createSignal, For, onSettled, Show } from "solid-js";
import { Button } from "../../button";
import { ChevronDown, ChevronRight, Ellipsis, LayoutGrid, Trash2 } from "../../icons";
import { CheckboxComplete } from "../../planner-motion/CheckboxComplete";
import { currentText } from "../../text";
import { ViewBlock as PlannerViewBlock } from "../planner/ViewBlock";
import type { NoteItems } from "./note-items";
import type { NotesHost } from "./notes-host";
import { BUILTIN_VIEWS, builtinView, runNoteView, type ViewRun } from "./view-runner";

const FIRST = 5;
const STEP = 15;

interface NoteViewBlockProps {
  host: NotesHost;
  items: NoteItems;
  viewId: string;
  title: string;
  onPick: (id: string, title: string) => void;
  onRemove: () => void;
  onOpenTask: (id: string) => void;
}

/**
 * Fork (WP-VIEWS): a saved view renders WP-VIEWS' block (`features/planner/ViewBlock`: the view's own layout,
 * groups and fields, temporary edits with Save, live, ticking completes) when the host has the views package;
 * the built-in views and the choosing step stay this block's.
 */
export function ViewBlock(props: NoteViewBlockProps) {
  const views = () => props.host.views;
  return (
    <Show
      when={props.viewId && !builtinView(props.viewId) ? views() : undefined}
      fallback={<NoteViewBlock {...props} />}
    >
      {(current) => (
        <PlannerViewBlock
          host={current().host}
          viewId={props.viewId}
          title={props.title}
          agents={current().agents()}
          onOpenItem={(entry) =>
            entry.entity === "task" ? props.onOpenTask(entry.item.id) : current().openItem(entry)
          }
          onOpenView={current().openView}
          onPick={(id) => {
            void props.host.savedViews().then((list) => {
              const view = list.find((entry) => entry.id === id);
              props.onPick(id, view?.name ?? props.title);
            });
          }}
          onRemove={props.onRemove}
          onCompleteSound={props.host.completionSound}
        />
      )}
    </Show>
  );
}

function NoteViewBlock(props: NoteViewBlockProps) {
  const t = currentText().t;
  const [run, setRun] = createSignal<ViewRun | null>(null);
  const [shown, setShown] = createSignal(FIRST);
  const [collapsed, setCollapsed] = createSignal(false);
  const [picking, setPicking] = createSignal(false);
  const [saved, setSaved] = createSignal<PlannerView[]>([]);
  const [ticked, setTicked] = createSignal<Record<string, boolean>>({});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let alive = true;
  const load = async () => {
    if (!props.viewId) return;
    const result = await runNoteView(props.host, props.viewId);
    if (alive) {
      setRun(result);
      setTicked({});
    }
  };
  // Load when the block gets its view (also after "Choose a view" or "Switch view").
  createEffect(
    () => props.viewId,
    (viewId) => {
      if (viewId) void load();
    },
  );
  onSettled(() => {
    void props.host.savedViews().then((views) => alive && setSaved(views));
    const stop = props.host.onChanged((event) => {
      if (!event.refs.some((ref) => ref.entity === "task" || ref.id === props.viewId) && event.refs.length > 0) return;
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 120);
    });
    return () => {
      alive = false;
      stop();
      clearTimeout(timer);
    };
  });
  const title = () => {
    const builtin = builtinView(props.viewId);
    if (builtin) return t(builtin.label);
    return saved().find((view) => view.id === props.viewId)?.name ?? props.title;
  };
  const tasks = (): PlannerTask[] => {
    const value = run();
    return value?.status === "ready" ? value.tasks : [];
  };
  const done = (task: PlannerTask) => ticked()[task.id] ?? task.status === "done";
  const tick = (task: PlannerTask) => {
    const next = !done(task);
    setTicked({ ...ticked(), [task.id]: next });
    void props.host.apply({ kind: "complete", id: task.id, done: next }).catch(() => void load());
  };
  const choose = (id: string, name: string) => {
    setPicking(false);
    props.onPick(id, name);
  };
  const Picker = () => (
    <div class="nb-view-picker">
      <For each={BUILTIN_VIEWS}>
        {(view) => (
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-view-option"
            onClick={() => choose(view.id, t(view.label))}
          >
            <LayoutGrid aria-hidden="true" />
            {t(view.label)}
          </Button>
        )}
      </For>
      <Show when={saved().length > 0} fallback={<span class="nb-view-note">{t("app.notes.noSavedViews")}</span>}>
        <For each={saved()}>
          {(view) => (
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="nb-view-option"
              onClick={() => choose(view.id, view.name)}
            >
              <LayoutGrid aria-hidden="true" />
              {view.name}
            </Button>
          )}
        </For>
      </Show>
    </div>
  );
  return (
    <div class="nb-view-block" data-collapsed={collapsed() ? "true" : "false"}>
      <Show
        when={props.viewId && !picking()}
        fallback={
          <>
            <div class="nb-view-head">
              <LayoutGrid aria-hidden="true" />
              <span class="nb-view-title">{t("app.notes.chooseView")}</span>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                class="nb-icon-button"
                aria-label={t("app.notes.removeBlock")}
                onClick={props.onRemove}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
            <Picker />
          </>
        }
      >
        <div class="nb-view-head">
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-icon-button"
            aria-expanded={!collapsed() ? "true" : "false"}
            aria-label={t(collapsed() ? "app.notes.expand" : "app.notes.collapse")}
            onClick={() => void setCollapsed(!collapsed())}
          >
            {collapsed() ? <ChevronRight aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
          <LayoutGrid aria-hidden="true" />
          <span class="nb-view-title">{title()}</span>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-icon-button"
            aria-label={t("app.notes.switchView")}
            onClick={() => setPicking(true)}
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </div>
        <Show when={!collapsed()}>
          <Show
            when={run()?.status !== "missing"}
            fallback={<MissingView title={props.title} onPick={() => setPicking(true)} />}
          >
            <Show
              when={tasks().length > 0 || run() === null}
              fallback={<span class="nb-view-note">{t("app.notes.viewEmpty")}</span>}
            >
              <ul class="nb-view-rows" data-scroll={shown() > 20 ? "true" : "false"}>
                <For each={tasks().slice(0, shown())}>
                  {(task) => (
                    <li class="nb-view-row" data-done={done(task) ? "true" : "false"}>
                      <CheckboxComplete
                        checked={done(task)}
                        onChange={() => tick(task)}
                        onComplete={() => props.host.completionSound?.()}
                        label={task.title}
                        class="nb-view-row-check"
                      />
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        class="nb-row-open"
                        aria-label={t("app.notes.openTask")}
                        onClick={() => props.onOpenTask(task.id)}
                      >
                        <ChevronRight aria-hidden="true" />
                      </Button>
                      <Show when={task.due?.date}>
                        {(date) => <span class="nb-chip">{dayLabel(date(), props.host.today())}</span>}
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
              <div class="nb-view-foot">
                <Show when={tasks().length > shown()}>
                  <Button
                    variant="ghost"
                    size="xs"
                    type="button"
                    class="nb-view-more"
                    onClick={() => setShown(shown() + STEP)}
                  >
                    {t("app.notes.viewMore", { count: tasks().length - shown() })}
                  </Button>
                </Show>
                <Show when={shown() > FIRST}>
                  <Button variant="ghost" size="xs" type="button" class="nb-view-more" onClick={() => setShown(FIRST)}>
                    {t("app.notes.showLess")}
                  </Button>
                </Show>
              </div>
            </Show>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

function MissingView(props: { title: string; onPick: () => void }) {
  const t = currentText().t;
  return (
    <Button variant="ghost" size="xs" type="button" class="nb-view-note" onClick={props.onPick}>
      {t("app.notes.viewDeleted", { name: props.title })}
    </Button>
  );
}

function dayLabel(date: string, today: string): string {
  const t = currentText().t;
  if (date === today) return t("app.notes.today");
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00`));
}
