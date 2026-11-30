// @vitest-environment node
import { isDynamicIslandAction, isDynamicIslandPresentation } from "@openbot/contracts/ipc";
import {
  createDynamicIslandPresentation,
  type DynamicIslandPresentationInput,
  type DynamicIslandText,
} from "@openbot/team-client/dynamic-island-presentation";
import { describe, expect, it } from "vitest";

// Fork (docs/fork/FEATURES.md #150): planner proposals in the island's approval mode, running drafts in working.

const text: DynamicIslandText = {
  taskWorking: "Working",
  questionHeader: "Question",
  questionText: "Answer",
  optionFallback: (number) => `Option ${number}`,
  takeoverTitle: "Takeover",
  takeoverDetail: "Detail",
  failureTitle: "Failed",
  failureDetail: "Detail",
  approvalCommand: "Run a command",
  approvalFileChange: "Change files",
  approvalPermissions: "More access",
  proposalTitle: "Change to your planner",
  draftTask: (title) => `Drafting: ${title}`,
  errorMessage: (_error, fallback) => fallback,
};

const agent = (id: string, name: string) => ({
  id,
  name,
  avatarSeed: id,
  avatarHue: null,
  avatarUrl: null,
  notifications: true,
});

const base: DynamicIslandPresentationInput = {
  serverId: "local",
  agents: [agent("agent-codey", "Codey"), agent("agent-filmy", "Filmy")],
  activeTurns: {},
  queues: {},
  unreadReplies: {},
  liveMessages: {},
  pendingPrompts: {},
  pendingApprovals: {},
  failedTurns: {},
};

describe("planner in the dynamic island", () => {
  it("shows a pending planner proposal in the approval mode, with Always allow", () => {
    const presentation = createDynamicIslandPresentation(
      {
        ...base,
        proposals: [
          {
            proposalId: "p1",
            agentId: "agent-codey",
            summary: 'complete task "Ship export fix"',
            reason: "You do not own it.",
            alwaysAllow: true,
          },
        ],
      },
      text,
    );
    expect(presentation.mode).toBe("approval");
    if (presentation.mode !== "approval") return;
    expect(presentation.item.title).toBe("Change to your planner");
    expect(presentation.item.proposal).toEqual({
      source: "planner",
      proposalId: "p1",
      summary: 'complete task "Ship export fix"',
      reason: "You do not own it.",
      alwaysAllow: true,
    });
    expect(isDynamicIslandPresentation(presentation)).toBe(true);
    expect(
      isDynamicIslandAction({
        type: "decide-proposal",
        serverId: "local",
        agentId: "agent-codey",
        source: "planner",
        proposalId: "p1",
        decision: "always",
      }),
    ).toBe(true);
  });

  it("counts running drafts and shows the drafting bots as working", () => {
    const presentation = createDynamicIslandPresentation(
      {
        ...base,
        drafts: [
          { agentId: "agent-codey", taskTitle: "Ship export fix" },
          { agentId: "agent-filmy", taskTitle: "Ship export fix" },
        ],
      },
      text,
    );
    expect(presentation).toMatchObject({ mode: "working", drafts: { running: 2 } });
    if (presentation.mode !== "working") return;
    expect(presentation.working.map((item) => item.task)).toEqual([
      "Drafting: Ship export fix",
      "Drafting: Ship export fix",
    ]);
    expect(isDynamicIslandPresentation(presentation)).toBe(true);
  });

  it("stays idle without planner work", () => {
    expect(createDynamicIslandPresentation(base, text).mode).toBe("idle");
  });
});
