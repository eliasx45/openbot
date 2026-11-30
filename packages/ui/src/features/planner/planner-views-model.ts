/**
 * Fork (docs/fork/FEATURES.md, WP-VIEWS): what the view surfaces share: the host they talk to, labels, group
 * titles for mixed views, and the rows a run turns into.
 */
import type {
  PlannerApplyResult,
  PlannerChangedEvent,
  PlannerEvent,
  PlannerNote,
  PlannerOp,
  PlannerTask,
  PlannerView,
  PlannerViewDuePreset,
  PlannerViewLayout,
} from "@openbot/contracts/planner";
import { parsePlannerGroupKey } from "@openbot/contracts/planner-task-groups";
import type {
  PlannerViewEntry,
  PlannerViewField,
  PlannerViewGroupBy,
  PlannerViewRun,
  PlannerViewRunInput,
  PlannerViewRunRow,
  PlannerViewTemplate,
  PlannerViewType,
} from "@openbot/contracts/planner-views";
import type { AppTextKey } from "@openbot/i18n";
import type { TextValue } from "../../text";
import { type PlannerTaskAgent, plannerGroupTitle } from "./planner-tasks-model";

/** What a view surface needs from the app; the desktop wires it to `window.openbot.planner`. */
export interface PlannerViewsHost {
  listViews(): Promise<PlannerView[]>;
  runView(input: PlannerViewRunInput): Promise<PlannerViewRun>;
  apply(op: PlannerOp, groupId?: string): Promise<PlannerApplyResult>;
  onChanged(listener: (event: PlannerChangedEvent) => void): () => void;
  today(): string;
}

export const VIEW_LAYOUT_LABEL = {
  list: "app.planner.views.layout.list",
  board: "app.planner.views.layout.board",
  table: "app.planner.views.layout.table",
  cards: "app.planner.views.layout.cards",
  calendar: "app.planner.views.layout.calendar",
} as const satisfies Record<PlannerViewLayout, AppTextKey>;

export const VIEW_GROUP_LABEL = {
  none: "app.planner.tasks.groupBy.none",
  type: "app.planner.views.groupBy.type",
  date: "app.planner.tasks.groupBy.date",
  status: "app.planner.tasks.groupBy.status",
  priority: "app.planner.tasks.groupBy.priority",
  tag: "app.planner.tasks.groupBy.tag",
  owner: "app.planner.tasks.groupBy.owner",
  draft: "app.planner.tasks.groupBy.draft",
} as const satisfies Record<PlannerViewGroupBy, AppTextKey>;

export const VIEW_TYPE_LABEL = {
  task: "app.planner.views.type.task",
  event: "app.planner.views.type.event",
  note: "app.planner.views.type.note",
} as const satisfies Record<PlannerViewType, AppTextKey>;

export const VIEW_DUE_LABEL = {
  overdue: "app.planner.views.due.overdue",
  today: "app.planner.views.due.today",
  tomorrow: "app.planner.views.due.tomorrow",
  this_week: "app.planner.views.due.thisWeek",
  next_7_days: "app.planner.views.due.next7",
  next_30_days: "app.planner.views.due.next30",
  this_month: "app.planner.views.due.thisMonth",
  upcoming: "app.planner.views.due.upcoming",
  has_date: "app.planner.views.due.hasDate",
  no_date: "app.planner.views.due.noDate",
} as const satisfies Record<PlannerViewDuePreset, AppTextKey>;

export const VIEW_FIELD_LABEL = {
  date: "app.planner.views.field.date",
  priority: "app.planner.views.field.priority",
  status: "app.planner.views.field.status",
  tags: "app.planner.views.field.tags",
  bot: "app.planner.views.field.bot",
  source: "app.planner.views.field.source",
  location: "app.planner.views.field.location",
  drafts: "app.planner.views.field.drafts",
} as const satisfies Record<PlannerViewField, AppTextKey>;

export const VIEW_TEMPLATE_LABEL = {
  today: "app.planner.views.template.today",
  this_week: "app.planner.views.template.thisWeek",
  waiting_on_bots: "app.planner.views.template.waitingOnBots",
  drafts_to_review: "app.planner.views.template.draftsToReview",
  overdue: "app.planner.views.template.overdue",
} as const satisfies Record<PlannerViewTemplate, AppTextKey>;

type Translate = TextValue["t"];
type DateFormat = TextValue["format"]["date"];

/** A group's title, for the Tasks page's groups and the mixed ones (type, earlier, no date). */
export function plannerViewGroupTitle(
  key: string,
  today: string,
  agents: readonly PlannerTaskAgent[],
  t: Translate,
  date: DateFormat,
): string {
  if (key === "earlier") return t("app.planner.views.group.earlier");
  if (key === "nodate") return t("app.planner.views.group.noDate");
  if (key.startsWith("type:")) {
    const type = key.slice(5);
    return type === "event" || type === "note" || type === "task"
      ? t(
          type === "task"
            ? "app.planner.views.group.tasks"
            : type === "event"
              ? "app.planner.views.group.events"
              : "app.planner.views.group.notes",
        )
      : type;
  }
  if (key === "all") return t("app.planner.views.group.all");
  return plannerGroupTitle(parsePlannerGroupKey(key), today, agents, t, date);
}

export type PlannerViewListRow =
  | { kind: "group"; key: string; group: string; count: number; collapsed: boolean }
  | { kind: "item"; key: string; group: string; row: PlannerViewRunRow };

/** A run's rows with a header before each group (when grouped); a collapsed group keeps only its header. */
export function plannerViewListRows(
  run: Pick<PlannerViewRun, "groups" | "rows">,
  options: { headers: boolean; collapsed: ReadonlySet<string> },
): PlannerViewListRow[] {
  const counts = new Map(run.groups.map((group) => [group.key, group.count]));
  const rows: PlannerViewListRow[] = [];
  let current: string | null = null;
  for (const row of run.rows) {
    if (options.headers && row.group !== current) {
      current = row.group;
      rows.push({
        kind: "group",
        key: `group|${row.group}`,
        group: row.group,
        count: counts.get(row.group) ?? 0,
        collapsed: options.collapsed.has(row.group),
      });
    }
    if (options.headers && options.collapsed.has(row.group)) continue;
    rows.push({ kind: "item", key: `${row.group}|${row.entry.entity}:${row.entry.item.id}`, group: row.group, row });
  }
  return rows;
}

/** Where a view shows, for the Views page and the sidebar. */
export function plannerViewPlaceLabel(view: Pick<PlannerView, "scope" | "page">, t: Translate): string {
  if (view.scope === "page")
    return view.page === "calendar"
      ? t("app.planner.views.place.calendar")
      : view.page === "collections"
        ? t("app.planner.views.place.collections")
        : t("app.planner.views.place.tasks");
  if (view.scope === "folder") return t("app.planner.views.place.folder");
  if (view.scope === "tag") return t("app.planner.views.place.tag");
  return t("app.planner.views.place.global");
}

export function viewTask(entry: PlannerViewEntry): PlannerTask | undefined {
  return entry.entity === "task" ? entry.item : undefined;
}

export function viewEvent(entry: PlannerViewEntry): PlannerEvent | undefined {
  return entry.entity === "event" ? entry.item : undefined;
}

export function viewNote(entry: PlannerViewEntry): PlannerNote | undefined {
  return entry.entity === "note" ? entry.item : undefined;
}

export function viewGroupRow(row: { kind: string }): Extract<PlannerViewListRow, { kind: "group" }> | undefined {
  return isGroupRow(row) ? row : undefined;
}

function isGroupRow(row: { kind: string }): row is Extract<PlannerViewListRow, { kind: "group" }> {
  return row.kind === "group";
}

export function viewItemRow(row: PlannerViewListRow): Extract<PlannerViewListRow, { kind: "item" }> | undefined {
  return row.kind === "item" ? row : undefined;
}
