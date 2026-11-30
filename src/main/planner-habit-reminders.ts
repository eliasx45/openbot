/**
 * Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): habit reminders. A habit with `remindAt`
 * (set in the repeat editor, "Remind me at") shows an OpenBot desktop notification at that time on each of its
 * days, whether or not it is checked off yet (as in Woday). It reuses OpenBot's notifications (and their
 * on/off switch); no routine is ever made. Reminders whose minute passed while OpenBot was closed or asleep are
 * not sent late.
 */

import type { PlannerHabit, PlannerHabitList } from "@openbot/contracts/planner-habits";
import { habitAnchor, habitLocalDate, habitOccursOn } from "@openbot/contracts/planner-habits";

const CHECK_MS = 20_000;
const FIRED_LIMIT = 2_000;

function clock(at: Date): string {
  return `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
}

/**
 * The habits to remind about between the last check (excluded) and `now` (included), on today's local date,
 * each once a day (`fired` holds `id@date`).
 */
export function dueHabitReminders(
  list: PlannerHabitList,
  last: Date,
  now: Date,
  fired: ReadonlySet<string>,
): PlannerHabit[] {
  const today = habitLocalDate(now);
  const sameDay = habitLocalDate(last) === today;
  const from = sameDay ? clock(last) : "";
  const to = clock(now);
  return list.habits.filter(({ task, stats }) => {
    const at = task.repeat?.habit?.remindAt;
    if (!at || !task.repeat || stats.state === "ended") return false;
    if (!(at > from && at <= to)) return false;
    if (fired.has(`${task.id}@${today}`)) return false;
    return habitOccursOn(task.repeat, habitAnchor(task), today);
  });
}

export interface PlannerHabitRemindersOptions {
  habits: () => PlannerHabitList | null;
  enabled: () => boolean;
  notify: (habit: PlannerHabit) => void;
  now?: () => Date;
}

/** Checks every 20 s; returns the stop function. */
export function startPlannerHabitReminders(options: PlannerHabitRemindersOptions): () => void {
  const now = options.now ?? (() => new Date());
  const fired = new Set<string>();
  let last = now();
  const check = () => {
    const current = now();
    // A jump back (clock change) or a long sleep: start from now, nothing late.
    if (current.getTime() < last.getTime() || current.getTime() - last.getTime() > 5 * 60_000) {
      last = current;
      return;
    }
    if (clock(current) === clock(last) && habitLocalDate(current) === habitLocalDate(last)) return;
    const from = last;
    last = current;
    if (!options.enabled()) return;
    let list: PlannerHabitList | null;
    try {
      list = options.habits();
    } catch {
      return;
    }
    if (!list) return;
    const today = habitLocalDate(current);
    for (const habit of dueHabitReminders(list, from, current, fired)) {
      fired.add(`${habit.task.id}@${today}`);
      options.notify(habit);
    }
    if (fired.size > FIRED_LIMIT) fired.clear();
  };
  const timer = setInterval(check, CHECK_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
