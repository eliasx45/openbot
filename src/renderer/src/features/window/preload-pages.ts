import { onCleanup } from "solid-js";
import {
  AgentUsagePanel,
  GlobalSearch,
  LibraryPanel,
  MarketplaceModal,
  PlannerNotesPage,
  PlannerTasksPage,
  SavedAppsPage,
  WorkflowsPage,
} from "../../lazy-views";

/** How long after the workspace shows before the pages' code loads: the first chat draws and settles first. */
const PRELOAD_AFTER_MS = 2500;
/** An idle period loads one page's code; a busy app still loads it after this long. */
const IDLE_TIMEOUT_MS = 2000;

/**
 * Fork (perf-pages): the code of the rail's pages and the search loads while the app is idle after startup. Their
 * first open in a session waited for it: the page showed blank for a frame or more (Usage, Library, Workflows,
 * Marketplace) and the search opened 300-400 ms late. One page per idle period, so no frame waits for more than one.
 */
export function preloadPagesWhenIdle(): void {
  const pages = [
    AgentUsagePanel,
    LibraryPanel,
    GlobalSearch,
    MarketplaceModal,
    WorkflowsPage,
    SavedAppsPage,
    PlannerTasksPage,
    PlannerNotesPage,
  ];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;
  let stopped = false;
  const next = () => {
    idle = undefined;
    const page = pages.shift();
    if (stopped || !page) return;
    void page.preload().finally(schedule);
  };
  const schedule = () => {
    if (stopped || pages.length === 0) return;
    if (typeof requestIdleCallback === "function") idle = requestIdleCallback(next, { timeout: IDLE_TIMEOUT_MS });
    else timer = setTimeout(next, 0);
  };
  timer = setTimeout(schedule, PRELOAD_AFTER_MS);
  onCleanup(() => {
    stopped = true;
    clearTimeout(timer);
    if (idle !== undefined && typeof cancelIdleCallback === "function") cancelIdleCallback(idle);
  });
}
