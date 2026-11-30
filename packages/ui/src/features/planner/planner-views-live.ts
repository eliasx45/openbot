/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): live view data. The saved views list and a view's run follow every
 * planner change (debounced), and a run with temporary edits runs the unsaved spec. A run loads its first rows
 * and more as the list scrolls, so a 5,000-task view never ships all rows at once.
 */
import type { PlannerChangedEvent, PlannerView } from "@openbot/contracts/planner";
import { PLANNER_VIEW_RUN_LIMIT, type PlannerViewRun, type PlannerViewSpec } from "@openbot/contracts/planner-views";
import { type Accessor, createEffect, createSignal, onSettled, untrack } from "solid-js";
import type { PlannerViewsHost } from "./planner-views-model";

const LIST_DELAY_MS = 60;
const RUN_DELAY_MS = 120;
const EDIT_DELAY_MS = 30;
const PAGE = 400;

function touchesViews(event: PlannerChangedEvent): boolean {
  return event.refs.length === 0 || event.refs.some((ref) => ref.entity === "view");
}

export function createPlannerViewList(host: PlannerViewsHost): {
  views: Accessor<PlannerView[]>;
  loaded: Accessor<boolean>;
  refresh: () => Promise<void>;
} {
  const [views, setViews] = createSignal<PlannerView[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  let alive = true;
  let generation = 0;
  const refresh = async () => {
    const request = ++generation;
    try {
      const next = await host.listViews();
      if (alive && request === generation) setViews(next);
    } catch {
      // The list keeps what it showed; the next change tries again.
    }
    if (alive) setLoaded(true);
  };
  onSettled(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = host.onChanged((event) => {
      if (event.changeId === null || !touchesViews(event)) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), LIST_DELAY_MS);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      stop();
    };
  });
  return { views, loaded, refresh };
}

export interface PlannerViewRunTarget {
  /** The saved view (for its id: a deleted one shows as missing). */
  id?: string | undefined;
  /** The spec to run: the saved one or one with temporary edits. */
  view?: PlannerViewSpec | undefined;
}

export function createPlannerViewRun(
  host: PlannerViewsHost,
  target: () => PlannerViewRunTarget | null,
  options: { first?: number } = {},
): {
  run: Accessor<PlannerViewRun | null>;
  failed: Accessor<string | null>;
  /** Load rows until at least `count` are in (or all are). */
  ensure: (count: number) => void;
  refresh: () => void;
} {
  const first = options.first ?? PAGE;
  const [run, setRun] = createSignal<PlannerViewRun | null>(null, { equals: false });
  const [failed, setFailed] = createSignal<string | null>(null);
  let generation = 0;
  let alive = true;
  let loadingMore = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const load = async () => {
    const current = untrack(target);
    if (!current) {
      setRun(null);
      return;
    }
    const request = ++generation;
    const shown = untrack(run)?.rows.length ?? 0;
    try {
      const next = await host.runView({
        ...(current.id === undefined ? {} : { id: current.id }),
        ...(current.view === undefined ? {} : { view: current.view }),
        today: host.today(),
        limit: Math.min(Math.max(first, shown), PLANNER_VIEW_RUN_LIMIT),
      });
      if (!alive || request !== generation) return;
      setFailed(null);
      setRun(next);
    } catch (error) {
      if (alive && request === generation) setFailed(error instanceof Error ? error.message : String(error));
    }
  };
  const schedule = (delay: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void load(), delay);
  };

  createEffect(
    () => {
      const current = target();
      return current ? JSON.stringify(current) : "";
    },
    (key, previous) => {
      if (key === "") {
        setRun(null);
        return;
      }
      // The first run goes at once; an edit (a typed search) waits a moment.
      if (previous === undefined || previous === "") void load();
      else schedule(EDIT_DELAY_MS);
    },
  );

  onSettled(() => {
    const stop = host.onChanged((event) => {
      if (event.changeId === null) return;
      schedule(RUN_DELAY_MS);
    });
    return () => {
      alive = false;
      clearTimeout(timer);
      stop();
    };
  });

  const ensure = (count: number) => {
    const current = untrack(run);
    const spec = untrack(target);
    if (!current || !spec || !current.more || current.rows.length >= count || loadingMore) return;
    loadingMore = true;
    const request = generation;
    void host
      .runView({
        ...(spec.id === undefined ? {} : { id: spec.id }),
        ...(spec.view === undefined ? {} : { view: spec.view }),
        today: host.today(),
        offset: current.rows.length,
        limit: PAGE,
      })
      .then((page) => {
        if (!alive || request !== generation) return;
        const latest = untrack(run);
        if (!latest) return;
        setRun({ ...latest, rows: [...latest.rows, ...page.rows], more: page.more });
      })
      .catch(() => undefined)
      .finally(() => {
        loadingMore = false;
      });
  };

  return { run, failed, ensure, refresh: () => schedule(0) };
}
