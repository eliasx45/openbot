import { encodeModelTagId, parseModelTagId } from "@openbot/contracts/chat-tag-references";
import type {
  AgentProviderStatus,
  AgentStatus,
  AgentTask,
  ClientAgentModelOption,
  CustomProviderSummary,
} from "@openbot/contracts/ipc";
import { afterEach, describe, expect, it } from "vitest";
import { currentText } from "../../text";
import { serializeEditor } from "./composer-dom";
import {
  buildComposerModelOptions,
  filterComposerModels,
  formatTaskModelBadge,
  modelChipInfo,
} from "./composer-model-options";
import { type AttachmentTokenActions, createModelToken, renderEditorValue } from "./composer-tokens";
import { sideThreadItem } from "./threads/thread-items";

const text = currentText();
const fakeTranslate = text.t;
const fakeText = text;

const noopAttachmentActions: AttachmentTokenActions = {
  tooltipId: "test-tooltip",
  open: () => {},
  showTooltip: () => {},
  hideTooltip: () => {},
  remove: () => {},
};

function makeModelOption(
  id: string,
  name: string,
  provider: ClientAgentModelOption["provider"],
): ClientAgentModelOption {
  return {
    id,
    name,
    provider,
    description: "",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["low", "medium", "high"],
  };
}

function makeStatus(providers: AgentProviderStatus[]): AgentStatus {
  return {
    phase: "ready",
    cliVersion: "1.0.0",
    auth: { kind: "chatgpt", email: null },
    capabilities: {
      chat: "ready",
      browser: "ready",
      computerUse: "ready",
    },
    message: null,
    fullAccess: true,
    providers,
  };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("buildComposerModelOptions & filterComposerModels", () => {
  const modelOptions: ClientAgentModelOption[] = [
    makeModelOption("gpt-5.4", "GPT-5.4", "codex"),
    makeModelOption("claude-opus-4-7", "Claude Opus 4.7", "claude"),
    makeModelOption("deepseek/deepseek-v3", "DeepSeek V3", "pi"),
    makeModelOption("anthropic/claude-sonnet-4:free", "Anthropic: Claude Sonnet 4", "openrouter"),
  ];

  const customProviders: CustomProviderSummary[] = [
    {
      id: "deepseek",
      name: "DeepSeek",
      harness: "pi",
      baseUrl: "https://api.deepseek.com/v1",
      hasApiKey: true,
      models: [],
    },
  ];

  it("builds single-account built-in and custom provider entries without redundant account suffix", () => {
    const status = makeStatus([
      {
        id: "codex",
        state: "available",
        version: "1.0.0",
        message: null,
        accounts: [{ id: "default", label: "Personal", email: "me@example.com", state: "connected", message: null }],
      },
      { id: "claude", state: "available", version: "1.0.0", message: null },
      { id: "pi", state: "available", version: "1.0.0", message: null },
      { id: "openrouter", state: "available", version: "1.0.0", message: null },
    ]);

    const items = buildComposerModelOptions({
      modelOptions,
      agentStatus: status,
      customProviders,
      t: fakeTranslate,
    });

    const codexItem = items.find((item) => item.provider === "codex");
    expect(codexItem).toBeDefined();
    expect(codexItem?.name).toBe("GPT-5.4");
    expect(codexItem?.providerName).toBe("ChatGPT");
    expect(codexItem?.accountId).toBeUndefined();
    expect(codexItem?.accountLabel).toBeUndefined();
    expect(codexItem?.displayLabel).toBe("GPT-5.4 · ChatGPT");
    expect(codexItem?.id).toBe(encodeModelTagId({ provider: "codex", model: "gpt-5.4" }));

    const claudeItem = items.find((item) => item.provider === "claude");
    expect(claudeItem?.displayLabel).toBe("Claude Opus 4.7 · Claude");

    const piItem = items.find((item) => item.provider === "pi");
    expect(piItem?.providerName).toBe("DeepSeek");
    expect(piItem?.displayLabel).toBe("DeepSeek V3 · DeepSeek");

    const openRouterItem = items.find((item) => item.provider === "openrouter");
    expect(openRouterItem?.providerName).toBe("Anthropic");
    expect(openRouterItem?.name).toBe("Claude Sonnet 4");
  });

  it("expands multi-account providers into per-account entries and skips signed-out accounts", () => {
    const status = makeStatus([
      {
        id: "codex",
        state: "available",
        version: "1.0.0",
        message: null,
        accounts: [
          { id: "default", label: "Personal", email: "personal@example.com", state: "connected", message: null },
          { id: "a0123456789abcdef", label: "Work", email: "work@example.com", state: "connected", message: null },
          { id: "afedcba9876543210", label: "Old", email: "old@example.com", state: "signed-out", message: null },
        ],
      },
    ]);

    const items = buildComposerModelOptions({
      modelOptions: [makeModelOption("gpt-5.4", "GPT-5.4", "codex")],
      agentStatus: status,
      t: fakeTranslate,
    });

    expect(items).toHaveLength(2);
    expect(items[0]?.accountId).toBe("default");
    expect(items[0]?.accountLabel).toBe("Personal");
    expect(items[0]?.displayLabel).toBe("GPT-5.4 · ChatGPT (Personal)");
    expect(items[0]?.id).toBe(encodeModelTagId({ provider: "codex", model: "gpt-5.4", accountId: "default" }));

    expect(items[1]?.accountId).toBe("a0123456789abcdef");
    expect(items[1]?.accountLabel).toBe("Work");
    expect(items[1]?.displayLabel).toBe("GPT-5.4 · ChatGPT (Work)");
    expect(items[1]?.id).toBe(
      encodeModelTagId({ provider: "codex", model: "gpt-5.4", accountId: "a0123456789abcdef" }),
    );
  });

  it("filters and ranks models by name, model ID, provider/harness, and account label", () => {
    const status = makeStatus([
      {
        id: "codex",
        state: "available",
        version: "1.0.0",
        message: null,
        accounts: [
          { id: "default", label: "Personal", email: null, state: "connected", message: null },
          { id: "a0123456789abcdef", label: "Work", email: null, state: "connected", message: null },
        ],
      },
      { id: "claude", state: "available", version: "1.0.0", message: null },
      { id: "pi", state: "available", version: "1.0.0", message: null },
    ]);

    const items = buildComposerModelOptions({
      modelOptions: modelOptions.slice(0, 3),
      agentStatus: status,
      customProviders,
      t: fakeTranslate,
    });

    expect(filterComposerModels(items, "opus").map((item) => item.model)).toEqual(["claude-opus-4-7"]);
    expect(filterComposerModels(items, "deepseek").map((item) => item.model)).toEqual(["deepseek/deepseek-v3"]);
    expect(filterComposerModels(items, "codex work").map((item) => item.accountLabel)).toEqual(["Work"]);
    expect(filterComposerModels(items, "gpt-5.4 personal").map((item) => item.accountLabel)).toEqual(["Personal"]);
    expect(filterComposerModels(items, "nonexistent-model")).toEqual([]);
  });
});

describe("composer model chip round-trip", () => {
  it("serializes and restores model chips with slashes, colons, and accountId cleanly", () => {
    const encodedWithSpecialChars = encodeModelTagId({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4:free",
      accountId: "a0123456789abcdef",
    });

    const chip = createModelToken(
      {
        id: encodedWithSpecialChars,
        provider: "openrouter",
        model: "anthropic/claude-sonnet-4:free",
        name: "Claude Sonnet 4",
        providerName: "Anthropic · Work",
        accountId: "a0123456789abcdef",
        accountLabel: "Work",
        displayLabel: "Claude Sonnet 4 · Anthropic (Work)",
      },
      fakeTranslate,
    );

    expect(chip.dataset.kind).toBe("model");
    expect(chip.dataset.modelId).toBe(encodedWithSpecialChars);
    expect(chip.contentEditable).toBe("false");
    expect(chip.textContent).toBe("@Claude Sonnet 4 · Anthropic (Work)");

    const editor = document.createElement("div");
    editor.contentEditable = "true";
    editor.append(document.createTextNode("Ask "), chip, document.createTextNode(" to review this"));
    document.body.append(editor);

    const serialized = serializeEditor(editor);
    expect(serialized).toBe(
      `Ask @[Claude Sonnet 4 · Anthropic (Work)](model:${encodedWithSpecialChars}) to review this`,
    );

    const restored = document.createElement("div");
    restored.contentEditable = "true";
    document.body.append(restored);
    renderEditorValue(
      restored,
      serialized,
      {
        agents: [],
        skills: [],
        mcpServers: [],
        models: [],
        attachments: [],
        references: { tabIds: new Set(), threadIds: new Set(), sectionIds: new Set() },
        text: fakeText,
      },
      noopAttachmentActions,
    );

    const restoredChip = restored.querySelector<HTMLElement>("[data-model-id]");
    expect(restoredChip).not.toBeNull();
    expect(restoredChip?.dataset.kind).toBe("model");
    expect(restoredChip?.dataset.modelId).toBe(encodedWithSpecialChars);
    expect(parseModelTagId(restoredChip?.dataset.modelId ?? "")).toEqual({
      provider: "openrouter",
      model: "anthropic/claude-sonnet-4:free",
      accountId: "a0123456789abcdef",
    });
    expect(serializeEditor(restored)).toBe(serialized);
  });

  it("formats sent message chip info and tooltips cleanly", () => {
    const encoded = encodeModelTagId({
      provider: "codex",
      model: "gpt-5.4",
      accountId: "a0123456789abcdef",
    });
    const info = modelChipInfo("GPT-5.4 · ChatGPT (Work)", encoded);
    expect(info.chipLabel).toBe("@GPT-5.4 · ChatGPT (Work)");
    expect(info.tooltip).toBe("ChatGPT / gpt-5.4 (a0123456789abcdef)");
    expect(info.provider).toBe("codex");
  });
});

describe("task model badge formatting & sideThreadItem", () => {
  const baseTask: AgentTask = {
    id: "task-1",
    agentId: "agent-1",
    threadId: "thread-1",
    title: "Cross-model audit",
    origin: "agent",
    state: "running",
    outcome: null,
    hold: null,
    activeTurnId: null,
    createdAt: "2026-12-17T10:00:00.000Z",
    updatedAt: "2026-12-17T10:05:00.000Z",
    closedAt: null,
    progress: null,
    error: null,
    queuedMessages: [],
  };

  it("returns null when task has no provider or model override", () => {
    expect(formatTaskModelBadge(undefined, undefined)).toBeNull();
    const item = sideThreadItem(baseTask, undefined, 0);
    expect(item.provider).toBeUndefined();
    expect(item.model).toBeUndefined();
  });

  it("preserves provider and model overrides on ThreadItem and formats concise labels", () => {
    const task: AgentTask = { ...baseTask, provider: "codex", modelOverride: "gpt-5.4" };
    const item = sideThreadItem(task, undefined, 0);
    expect(item.provider).toBe("codex");
    expect(item.model).toBe("gpt-5.4");

    const badge = formatTaskModelBadge(item.provider, item.model);
    expect(badge?.label).toBe("gpt-5.4 · ChatGPT");
    expect(badge?.compactLabel).toBe("gpt-5.4");
    expect(badge?.tooltip).toBe("ChatGPT / gpt-5.4");
  });
});
