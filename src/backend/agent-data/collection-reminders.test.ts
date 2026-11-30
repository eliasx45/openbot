import { describe, expect, it } from "vitest";
import { reminderTime } from "./collection-reminders";

describe("collection reminder times", () => {
  it("reminds on the day at 9:00 or at the date's time, or some time before", () => {
    expect(reminderTime({ date: "2026-12-05", time: null, remind: "day" })).toBe("2026-12-05T09:00");
    expect(reminderTime({ date: "2026-12-05", time: "14:30", remind: "day" })).toBe("2026-12-05T14:30");
    expect(reminderTime({ date: "2026-12-05", time: null, remind: "1d" })).toBe("2026-12-04T09:00");
    expect(reminderTime({ date: "2026-12-05", time: null, remind: "3d" })).toBe("2026-12-02T09:00");
    expect(reminderTime({ date: "2026-12-05", time: "08:15", remind: "1w" })).toBe("2026-11-28T08:15");
    expect(reminderTime({ date: "2026-03-31", time: null, remind: "1m" })).toBe("2026-02-28T09:00");
    expect(reminderTime({ date: "2026-01-15", time: null, remind: "1m" })).toBe("2025-12-15T09:00");
    expect(reminderTime({ date: "2026-12-05", time: null, remind: "none" })).toBeNull();
  });
});
