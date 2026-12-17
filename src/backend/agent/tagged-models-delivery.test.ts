// @vitest-environment node

import { encodeModelTagId, serializeChatTagReference } from "@openbot/contracts/chat-tag-references";
import type { ConversationSnapshot, QueueDelivery } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import type { DeliveryContext } from "../mailbox-store";
import { OPENBOT_TOOL_DEFINITIONS } from "../openbot-tools";
import { deliveryPromptInput, displayMessageReferences } from "./delivery-content";
import { toolGuidance } from "./tool-guidance";

const AGENT_ID = "agent-main";
const THREAD_ID = "thread-main";

function makeSnapshot(): ConversationSnapshot {
  return {
    agentId: AGENT_ID,
    threadId: THREAD_ID,
    activeTurnId: null,
    revision: 1,
    messages: [],
  };
}

function makeUserDeliveryText(text: string, taskId?: string): string {
  const delivery: QueueDelivery = {
    id: "del-1",
    recipientAgentId: AGENT_ID,
    messageId: "msg-1",
    replyToMessageId: null,
    sender: { kind: "user" },
    text,
    attachments: [],
    createdAt: "2026-12-17T16:00:00.000Z",
    status: "queued",
    position: 0,
    turnId: null,
    error: null,
    expectsReply: false,
  };
  const context: DeliveryContext = {
    delivery,
    managedAttachments: [],
  };
  const items = deliveryPromptInput(context, {
    agentNames: new Map([[AGENT_ID, "MainBot"]]),
    snapshot: makeSnapshot(),
    routineRun: null,
    ...(taskId ? { taskId } : {}),
  });
  return items[0]?.type === "text" ? items[0].text : "";
}

describe("tagged models delivery prompt", () => {
  it("injects taggedModelsNote with exact provider/model and renders clean @label for a single @model tag", () => {
    const tag = serializeChatTagReference(
      "model",
      "Gemini 4 Neon",
      encodeModelTagId({ provider: "antigravity", model: "gemini-4-neon" }),
    );
    const raw = `orchestrate ${tag} to review the parser`;

    expect(displayMessageReferences(raw, [], new Map())).toBe("orchestrate @Gemini 4 Neon to review the parser");

    const delivered = makeUserDeliveryText(raw);
    expect(delivered).toContain("orchestrate @Gemini 4 Neon to review the parser");
    expect(delivered).toContain("tagging a model does not auto-spawn it");
    expect(delivered).toContain('- @Gemini 4 Neon: provider="antigravity", model="gemini-4-neon"');
    expect(delivered).not.toContain("accountId=");
    expect(delivered).toContain("openbot.start_task");
    expect(delivered).toContain("openbot.read_task");
    expect(delivered).toContain("openbot.message_task");
    expect(delivered).toContain("openbot.close_task");
  });

  it("handles multiple @model tags across providers and accounts, deduplicates repeats, and ignores malformed IDs", () => {
    const codexTag = serializeChatTagReference(
      "model",
      "GPT-5.4",
      encodeModelTagId({ provider: "codex", model: "gpt-5.4", accountId: "acct-work" }),
    );
    const codexDuplicate = serializeChatTagReference(
      "model",
      "GPT-5.4 Duplicate",
      encodeModelTagId({ provider: "codex", model: "gpt-5.4", accountId: "acct-work" }),
    );
    const codexOtherAccount = serializeChatTagReference(
      "model",
      "GPT-5.4 Personal",
      encodeModelTagId({ provider: "codex", model: "gpt-5.4", accountId: "acct-personal" }),
    );
    const claudeTag = serializeChatTagReference(
      "model",
      "Claude Opus 4.7",
      encodeModelTagId({ provider: "claude", model: "claude-opus-4-7" }),
    );
    const malformedNoSeparator = "@[Broken One](model:only-one-part)";
    const malformedEmptyPart = "@[Broken Two](model:codex||acct-1)";
    const malformedExtraPart = "@[Broken Three](model:a|b|c|d)";

    const raw = [
      `Have ${codexTag} draft the fix,`,
      `then have ${claudeTag} review it,`,
      `compare against ${codexOtherAccount} and ${codexDuplicate},`,
      `ignore ${malformedNoSeparator} ${malformedEmptyPart} ${malformedExtraPart}.`,
    ].join(" ");

    const delivered = makeUserDeliveryText(raw);
    const [, noteSection = ""] = delivered.split("\n\nThe user tagged these models");
    expect(noteSection).toContain('- @GPT-5.4: provider="codex", model="gpt-5.4", accountId="acct-work"');
    expect(noteSection).toContain('- @Claude Opus 4.7: provider="claude", model="claude-opus-4-7"');
    expect(noteSection).toContain('- @GPT-5.4 Personal: provider="codex", model="gpt-5.4", accountId="acct-personal"');
    expect(noteSection).not.toContain("GPT-5.4 Duplicate");
    expect(noteSection).not.toContain("only-one-part");
    expect(noteSection).not.toContain("Broken One");
    expect(noteSection).not.toContain("Broken Two");
    expect(noteSection).not.toContain("Broken Three");

    const modelLines = noteSection.split("\n").filter((line) => line.startsWith("- @"));
    expect(modelLines).toHaveLength(3);
  });

  it("produces zero extra note when no valid @model tags are present", () => {
    const plain = "Check the build status and report back.";
    expect(makeUserDeliveryText(plain)).toBe(plain);

    const onlyMalformed = "Try @[Broken](model:invalid-no-pipe) please.";
    const deliveredMalformed = makeUserDeliveryText(onlyMalformed);
    expect(deliveredMalformed).toBe("Try @Broken please.");
    expect(deliveredMalformed).not.toContain("tagged these models");
    expect(deliveredMalformed).not.toContain("openbot.start_task");
  });

  it("omits taggedModelsNote when delivery.taskId is set (inside a side-thread)", () => {
    const tag = serializeChatTagReference(
      "model",
      "Gemini 4 Neon",
      encodeModelTagId({ provider: "antigravity", model: "gemini-4-neon" }),
    );
    const raw = `compare notes with ${tag}`;
    const delivered = makeUserDeliveryText(raw, "task-side-1");
    expect(delivered).toBe("compare notes with @Gemini 4 Neon");
    expect(delivered).not.toContain("tagged these models");
    expect(delivered).not.toContain("openbot.start_task");
  });

  it("documents cross-model start_task options in tool definition and tool guidance", () => {
    const startTaskDef = OPENBOT_TOOL_DEFINITIONS.find((tool) => tool.name === "start_task");
    expect(startTaskDef?.description).toContain("provider");
    expect(startTaskDef?.description).toContain("model");
    expect(startTaskDef?.description).toContain("reasoningEffort");
    expect(startTaskDef?.description).toContain("accountId");
    expect(startTaskDef?.description).toContain("list_models");

    const guidance = toolGuidance("openbot", "start_task").join("\n");
    expect(guidance).toContain("provider");
    expect(guidance).toContain("model");
    expect(guidance).toContain("reasoningEffort");
    expect(guidance).toContain("accountId");
    expect(guidance).toContain("openbot.read_task");
    expect(guidance).toContain("openbot.message_task");
    expect(guidance).toContain("openbot.close_task");
  });
});
