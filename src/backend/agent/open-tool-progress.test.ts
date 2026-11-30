// Fork (docs/fork/FEATURES.md, "Live tool status").
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { describe, expect, it } from "vitest";
import type { ThreadItem } from "../protocol";
import { OpenTools } from "./open-tool-progress";
import { toolProgressText } from "./thread-items";

const tool = (id: string, name: string, toolKind: string, args: DynamicRecord): ThreadItem => ({
  type: "toolCall",
  id,
  name,
  toolKind,
  arguments: args,
});

function apply(open: OpenTools, item: ThreadItem, completed: boolean, failure: string | null = null) {
  return open.progress(item, completed, toolProgressText(item, completed), failure).map((step) => step.detail);
}

const REVIEWING = sourceText("status.agent.toolResultReviewing");

describe("OpenTools", () => {
  it("names Antigravity's command, file and search inputs", () => {
    expect(toolProgressText(tool("a", "run_command", "execute", { CommandLine: "npm test" }), false)).toBe(
      sourceText("status.agent.commandRunning", { program: "npm" }),
    );
    expect(
      toolProgressText(
        tool("b", "run_command", "execute", { CommandLine: '"cd /tmp\\n# render\\npython3 bench.py"' }),
        false,
      ),
    ).toBe(sourceText("status.agent.commandRunning", { program: "python3" }));
    expect(toolProgressText(tool("c", "view_file", "read", { AbsolutePath: "/x/y/report.json" }), false)).toBe(
      sourceText("status.agent.fileReading", { name: "report.json" }),
    );
    expect(toolProgressText(tool("d", "grep_search", "search", { Query: "dotGridGround" }), false)).toBe(
      sourceText("status.agent.textSearching", { query: "dotGridGround" }),
    );
  });

  it("shows the newest tool that still runs when another ends", () => {
    const open = new OpenTools();
    const bench = tool("bench", "run_command", "execute", { CommandLine: "python3 bench.py" });
    const poll = tool("poll", "manage_task", "other", { Action: "status" });
    const running = sourceText("status.agent.commandRunning", { program: "python3" });
    expect(apply(open, bench, false)).toEqual([running]);
    expect(apply(open, poll, false)).toEqual([sourceText("status.agent.toolStepWorking")]);
    expect(apply(open, poll, true)).toEqual([running]);
    expect(open.size).toBe(1);
    expect(apply(open, bench, true)).toEqual([REVIEWING]);
    expect(open.size).toBe(0);
  });

  it("shows a failed tool's error first, then the tool that still runs", () => {
    const open = new OpenTools();
    const bench = tool("bench", "run_command", "execute", { CommandLine: "python3 bench.py" });
    const read = { ...tool("read", "read_file", "read", { Path: "/x/missing.py" }), status: "failed" };
    apply(open, bench, false);
    apply(open, read, false);
    const steps = open.progress(read, true, toolProgressText(read, true), "file does not exist");
    expect(steps.map((step) => [step.detail, step.error])).toEqual([
      [sourceText("status.agent.toolStepFailed"), "file does not exist"],
      [sourceText("status.agent.commandRunning", { program: "python3" }), null],
    ]);
  });

  it("keeps a tool's start label when an update brings no new one, and says 'Reviewing' after a silent last tool", () => {
    const open = new OpenTools();
    const memories = { type: "dynamicToolCall", id: "m", namespace: "openbot", tool: "search_memories" };
    expect(apply(open, memories, false)).toEqual([sourceText("status.agent.memoriesSearching")]);
    expect(apply(open, memories, true)).toEqual([REVIEWING]);
    expect(apply(open, memories, true)).toEqual([]);
  });

  it("passes a non-tool item's text through and keeps no state for it", () => {
    const open = new OpenTools();
    expect(open.progress({ type: "agentMessage", id: "a" }, false, null, null)).toEqual([]);
    expect(open.size).toBe(0);
  });
});
