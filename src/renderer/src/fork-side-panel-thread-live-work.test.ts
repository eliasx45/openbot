// @vitest-environment node
import type { ConversationSubagent } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { findSubagent } from "./features/conversation/subagent-dock";

// Fork (docs/fork/FEATURES.md, vanish-2 V3): a thread in the side panel has the live-work pills too, and a
// pill opens that thread's subagent. The subagent panel found a subagent only in the main chat and the
// thread tab, so a side-panel thread's pill opened an empty panel.

const subagent = (id: string, title: string, status: ConversationSubagent["status"]): ConversationSubagent => ({
  id,
  title,
  agentType: "self",
  prompt: null,
  status,
  startedAt: "2026-11-29T11:47:20.840Z",
  endedAt: null,
  steps: [],
  error: null,
});

describe("the subagent a pill opens", () => {
  const main = [{ subagents: [subagent("main-1", "Wind-Tunnel Builder", "running")] }];
  const tab = [{ subagents: [subagent("tab-1", "YouTube Stream Analyst", "running")] }];
  const sidePanel = [
    { subagents: [subagent("side-1", "Factory Repo Analyst", "running")] },
    { subagents: [subagent("side-1", "Factory Repo Analyst", "completed")] },
  ];

  it("is found in a side-panel thread, from its newest row", () => {
    expect(findSubagent([main, tab, sidePanel], "side-1")?.status).toBe("completed");
  });

  it("is found in the main chat and the thread tab as before, and not when no chat lists it", () => {
    expect(findSubagent([main, tab, sidePanel], "main-1")?.title).toBe("Wind-Tunnel Builder");
    expect(findSubagent([main, undefined, tab], "tab-1")?.title).toBe("YouTube Stream Analyst");
    expect(findSubagent([main, tab], "side-1")).toBeUndefined();
  });
});
