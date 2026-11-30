/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): which Google Calendar transport the sync uses. A test
 * copy sets `OPENBOT_FORK_GOOGLE_CALENDAR_MOCK` to the mock Google server; otherwise Composio's proxy.
 */

import type { ForkComposio } from "../../fork-composio";
import { type GoogleCalendarApi, HttpGoogleCalendar } from "./google-api";

let mock: HttpGoogleCalendar | null = null;

export function plannerGoogleCalendar(composio: ForkComposio | null): GoogleCalendarApi | null {
  const base = process.env.OPENBOT_FORK_GOOGLE_CALENDAR_MOCK?.trim();
  if (base && /^http:\/\/127\.0\.0\.1:\d+\/?$/u.test(base)) {
    mock ??= new HttpGoogleCalendar(base);
    return mock;
  }
  return composio?.googleCalendar() ?? null;
}
