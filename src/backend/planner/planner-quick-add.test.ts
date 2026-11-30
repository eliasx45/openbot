// @vitest-environment node
import { parsePlannerQuickAdd, plannerSlashTaskText } from "@openbot/contracts/planner-quick-add";
import { describe, expect, it } from "vitest";

// Sunday 29 Nov 2026.
const today = "2026-11-29";
const parse = (text: string, day = today) => parsePlannerQuickAdd(text, { today: day });

describe("plannerSlashTaskText", () => {
  it("reads typed /task and the $ list's command tag", () => {
    expect(plannerSlashTaskText("/task fix pins")).toBe("fix pins");
    expect(plannerSlashTaskText("  /task")).toBe("");
    expect(plannerSlashTaskText("/TASK x")).toBe("x");
    expect(plannerSlashTaskText("@[task](skill:agent-cmd:task) ship it")).toBe("ship it");
    expect(plannerSlashTaskText("/tasks are fun")).toBeNull();
    expect(plannerSlashTaskText("please /task this")).toBeNull();
  });
});

describe("parsePlannerQuickAdd", () => {
  it("reads the acceptance line: @friday and #filmcraft", () => {
    const parsed = parse("Ship export fix @friday #filmcraft");
    expect(parsed.title).toBe("Ship export fix");
    expect(parsed.due).toEqual({ date: "2026-12-04" });
    expect(parsed.tags).toEqual(["filmcraft"]);
    expect(parsed.tokens.map((token) => token.kind)).toEqual(["date", "tag"]);
  });

  it("reads a plain date and time at the end, and !high", () => {
    const parsed = parse("fix pins tmr 3pm !high");
    expect(parsed).toMatchObject({ title: "fix pins", due: { date: "2026-11-30", time: "15:00" }, priority: 3 });
  });

  it("keeps a date word inside the title", () => {
    expect(parse("fix the monday report").title).toBe("fix the monday report");
    expect(parse("fix the monday report").due).toBeUndefined();
  });

  it("never eats the whole title", () => {
    expect(parse("tomorrow")).toMatchObject({ title: "tomorrow" });
    expect(parse("tomorrow").due).toBeUndefined();
  });

  it("reads more date forms", () => {
    expect(parse("call mom @next week").due).toEqual({ date: "2026-11-30" });
    expect(parse("dentist dec 3 at 9am").due).toEqual({ date: "2026-12-03", time: "09:00" });
    expect(parse("dentist 3 december").due).toEqual({ date: "2026-12-03" });
    expect(parse("renew passport @2027-01-15").due).toEqual({ date: "2027-01-15" });
    expect(parse("plan trip in 3 days").due).toEqual({ date: "2026-12-02" });
    expect(parse("learn piano someday").due).toEqual({ period: "someday" });
    expect(parse("standup @9:30").due).toEqual({ date: today, time: "09:30" });
    expect(parse("lunch with Bo at noon").due).toEqual({ date: today, time: "12:00" });
    expect(parse("review @next friday").due).toEqual({ date: "2026-12-11" });
    // On a Friday, "friday" is today.
    expect(parse("ship @friday", "2026-12-04").due).toEqual({ date: "2026-12-04" });
    // Feb 30 is no date.
    expect(parse("x @2027-02-30").due).toBeUndefined();
  });

  it("reads priorities", () => {
    expect(parse("a !").priority).toBe(1);
    expect(parse("a !!").priority).toBe(2);
    expect(parse("a !!!").priority).toBe(3);
    expect(parse("a !low").priority).toBe(1);
    expect(parse("a !med").priority).toBe(2);
    expect(parse("a !urgent").priority).toBe(3);
    expect(parse("wow!").priority).toBeUndefined();
    expect(parse("a !banana").priority).toBeUndefined();
  });

  it("reads tags and folder tags, once each", () => {
    const parsed = parse("send invoice #work/clients #Work/clients #money issue #12");
    expect(parsed.tags).toEqual(["work/clients", "money"]);
    expect(parsed.title).toBe("send invoice issue #12");
  });

  it("takes an @ mention of an agent as the assignee", () => {
    const parsed = parse("@[Codey Bot](agent:agent-codey) review the PR @tmr");
    expect(parsed.agentIds).toEqual(["agent-codey"]);
    expect(parsed.title).toBe("review the PR");
    expect(parsed.due).toEqual({ date: "2026-11-30" });
  });

  it("is fast: 5,000 lines in well under a second", () => {
    const started = performance.now();
    for (let index = 0; index < 5_000; index += 1) parse(`task number ${index} @friday #tag${index % 7} !high 3pm`);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
