import type { AppFormat } from "@openbot/i18n/mobile";
import { currentText } from "@/shared/lib/text";

export function formatUpdatedAt(value: string | null, format: AppFormat = currentText().format): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return format.date(date, { hour: "2-digit", minute: "2-digit" });
  }
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  if (date.getFullYear() !== today.getFullYear()) options.year = "numeric";
  return format.date(date, options);
}
