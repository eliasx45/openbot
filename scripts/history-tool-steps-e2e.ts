import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type AgentSummary, type ConversationMessage, routineQuietStepsItemId } from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { z } from "zod";
import { HistoryTools, isHistoryBrowse } from "../src/backend/agent/history-tools";
import { toolProgressText, toolTraceDetail } from "../src/backend/agent/thread-items";
import { claudeBridgedToolName } from "../src/backend/agent/tool-catalog";
import { TurnTraces } from "../src/backend/agent/turn-traces";
import { AgentStore } from "../src/backend/agent-store";
import type { AgentThreadRecord } from "../src/backend/agent-threads/agent-thread-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { OpenBotDatabase } from "../src/backend/openbot-database";

const root = await mkdtemp(join(tmpdir(), "openbot-tool-history-"));
const out = resolve(import.meta.dirname, "../.openbot-build/history-tool-steps-e2e");
const threadId = "openbot-thread-artist";
type ToolFixture = string | { name: string; toolKind: string; arguments?: Record<string, string> };
const agent = {
  id: "artist",
  provider: "claude",
  name: "Artist",
  title: "Artist",
  description: "",
  notifications: false,
  model: "claude-opus-5-5",
  reasoningEffort: "medium",
  threadId,
  workspacePath: root,
  preview: "",
  updatedAt: "2026-12-18T04:00:00.000Z",
  avatarSeed: "artist",
  avatarHue: null,
  avatarUrl: null,
} satisfies AgentSummary;

const traces = new TurnTraces();
const maskAppNames = (value: string) => value.replaceAll("privateName", "•••");
function reply(turnId: string, createdAt: string, text: string, names: ToolFixture[]): ConversationMessage {
  traces.begin(turnId, createdAt, "claude");
  for (const [index, fixture] of names.entries()) {
    const name = typeof fixture === "string" ? fixture : fixture.name;
    const id = `call-${index}`;
    const item = typeof fixture === "string" ? { type: "toolCall", name } : { type: "toolCall", ...fixture };
    traces.observe(turnId, id, "tool", {
      completed: false,
      text: toolProgressText(item, false, maskAppNames),
      ...toolTraceDetail(item, maskAppNames),
    });
    if (name.endsWith("pending")) continue;
    const failed = name.endsWith("quote_generation") || name.endsWith("long_error");
    const error = name.endsWith("long_error") ? `${"detail ".repeat(65)}limit reached` : "missing scope privateValue";
    traces.observe(turnId, id, "tool", {
      completed: true,
      failed,
      error: failed ? error : null,
      result: "privateResult",
    });
  }
  const saved = traces.take(turnId, createdAt);
  assert.ok(saved);
  assert.doesNotMatch(JSON.stringify(saved.trace), /private(?:Name|Result|Path)/);
  return {
    id: turnId,
    turnId,
    author: "assistant",
    source: "assistant",
    text,
    createdAt,
    status: "completed",
    trace: saved.trace,
  };
}

const database = new OpenBotDatabase(root);
try {
  await runCauseEffect(database.initialize());
  database.replaceAgents("tool-history", [agent], "agents.imported");
  const image = reply("image", "2026-12-17T04:00:00.000Z", "The image is ready.", [
    "mcp__youart__quote_generation",
    "mcp__youart__run_project_workflow",
    "mcp__youart__pending",
    "mcp__privateName__other",
    "mcp__other__long_error",
    { name: "github-create_issue: create_issue", toolKind: "other" },
    { name: "Run mcp_github_search_issues", toolKind: "other" },
    { name: "GitHub MCP call", toolKind: "other", arguments: { ServerName: "github", ToolName: "list_repos" } },
    { name: "github__create_issue", toolKind: "other" },
    { name: "mcp_github.create_issue", toolKind: "other" },
  ]);
  const profile = reply("profile", agent.updatedAt, "Done.", [
    claudeBridgedToolName("mcp__openbot__tool_call", {
      name: "openbot.update_profile",
      arguments: { avatarPath: "privatePath" },
    }),
  ]);
  database.persistConversation(
    { agentId: agent.id, threadId, activeTurnId: null, revision: 0, messages: [image, profile] },
    "conversation.seeded",
  );
  let threads: AgentThreadRecord[] = [];
  const history = new HistoryTools({
    store: new AgentStore(root, root, database),
    redact: (text) => text.replaceAll("privateValue", "•••"),
    capturedSteps: () => Effect.succeed(null),
    pageText: () => Effect.succeed(null),
    recentThreads: (_agentId, _after, limit) => threads.slice(0, limit),
  });
  const page = async (
    tool: "history_search" | "history_read",
    args:
      | { query: string; after?: string; limit?: number; cursor?: string }
      | { cursor: string; limit?: number }
      | { messageId: string; includeWorkSteps?: boolean },
  ) => {
    const response = await runCauseEffect(history.call(agent.id, threadId, tool, args));
    const item = response.contentItems[0];
    assert.ok(item?.type === "inputText");
    const result = JSON.parse(item.text);
    assert.ok(isDynamicRecord(result) && Array.isArray(result.messages));
    assert.doesNotMatch(item.text, /private(?:Value|Name|Result|Path)/);
    if (tool === "history_search") assert.ok(JSON.stringify(response).length <= 8000);
    return { messages: result.messages.filter(isDynamicRecord), cursor: result.nextCursor };
  };
  const search = (query: string) => page("history_search", { query });
  const workflow = (await search("run_project_workflow")).messages[0];
  assert.deepEqual(workflow?.matchedTools, ["youart.run_project_workflow (completed)"]);
  assert.equal(workflow?.text, image.text);
  assert.equal(workflow?.offset, 0);
  assert.equal(workflow?.totalCharacters, image.text.length);
  assert.deepEqual((await search("image youart completed")).messages, [workflow]);
  const avatar = (await search("update_profile")).messages[0];
  assert.deepEqual(avatar?.matchedTools, ["openbot.update_profile (completed)"]);
  const githubNames = (await search("github.create_issue")).messages[0]?.matchedTools;
  assert.ok(Array.isArray(githubNames) && githubNames.includes("github.create_issue (completed)"));
  assert.deepEqual((await search("github_search_issues")).messages[0]?.matchedTools, [
    "github_search_issues (completed)",
  ]);
  assert.deepEqual((await search("github.list_repos")).messages[0]?.matchedTools, ["github.list_repos (completed)"]);
  assert.deepEqual((await search("github__create_issue")).messages[0]?.matchedTools, [
    "github__create_issue (completed)",
  ]);
  assert.deepEqual((await search("mcp_github.create_issue")).messages[0]?.matchedTools, [
    "mcp_github.create_issue (completed)",
  ]);
  const both = (await search("youart")).messages[0]?.matchedTools;
  assert.deepEqual(both, [
    "youart.run_project_workflow (completed)",
    "youart.quote_generation (failed) missing scope •••",
    "youart.pending (unfinished)",
  ]);
  assert.equal((await search("missing scope")).messages.length, 1);
  const longError = (await search("limit reached")).messages[0]?.matchedTools;
  assert.ok(Array.isArray(longError) && longError.length === 1);
  assert.match(longError[0], /^other\.long_error \(failed\).*limit reached/);
  assert.ok(longError[0].length <= 400);
  assert.equal((await search("quote_generation completed")).messages.length, 0);
  assert.equal((await search("privateValue")).messages.length, 0);
  assert.equal((await search("image")).messages[0]?.matchedTools, undefined);
  const recent = await page("history_search", { query: "completed", limit: 1 });
  assert.equal(recent.messages[0]?.messageId, profile.id);
  assert.ok(typeof recent.cursor === "string" && recent.cursor);
  const earlier = await page("history_search", { query: "completed", limit: 1, cursor: recent.cursor });
  assert.equal(earlier.messages[0]?.messageId, image.id);
  const searchCursor = recent.cursor;
  assert.equal(isHistoryBrowse("history_search", { cursor: searchCursor }), false);
  assert.deepEqual(await page("history_search", { cursor: searchCursor, limit: 1 }), earlier);
  assert.deepEqual(
    await page("history_search", { query: '"COMPLETED"', limit: 1, cursor: searchCursor }),
    earlier,
    "The same search words in other case and with quote marks continue the search.",
  );
  const refusalOf = async (
    tool: "history_search" | "history_read",
    args: { cursor?: string; query?: string; before?: string },
  ) => {
    const error = await runCauseEffect(history.call(agent.id, threadId, tool, args)).then(
      () => null,
      (reason: unknown) => reason,
    );
    assert.ok(error instanceof z.ZodError, `${tool} did not refuse the arguments.`);
    return error.issues[0]?.path.join(".");
  };
  const newestRead = await runCauseEffect(history.call(agent.id, threadId, "history_read", { limit: 1 }));
  const newestReadItem = newestRead.contentItems[0];
  assert.ok(newestReadItem?.type === "inputText");
  const { nextCursor: readCursor } = JSON.parse(newestReadItem.text);
  assert.ok(typeof readCursor === "string");
  const cursorRefusals = {
    otherWords: await refusalOf("history_search", { query: "youart", cursor: searchCursor }),
    readCursorInSearch: await refusalOf("history_search", { cursor: readCursor }),
    searchCursorInRead: await refusalOf("history_read", { before: searchCursor }),
    damagedCursor: await refusalOf("history_search", { query: "completed", cursor: searchCursor.slice(0, -6) }),
  };
  assert.deepEqual(cursorRefusals, {
    otherWords: "query",
    readCursorInSearch: "cursor",
    searchCursorInRead: "before",
    damagedCursor: "cursor",
  });
  assert.equal((await page("history_search", { query: "youart", after: agent.updatedAt })).messages.length, 0);
  const read = await page("history_read", { messageId: image.id, includeWorkSteps: true });
  assert.match(String(read.messages[0]?.workSteps), /youart\.run_project_workflow .*\(completed\)/);
  assert.equal((await page("history_read", { messageId: image.id })).messages[0]?.matchedTools, undefined);
  const prompt = (id: string, turnId: string, createdAt: string, author: "user" | "agent" = "user") =>
    ({ id, turnId, author, source: "user", text: "Look at the inbox.", createdAt, status: "completed" }) as const;
  const inboxReply = (turnId: string, createdAt: string, text: string, tool: string) =>
    reply(turnId, createdAt, text, [`mcp__mailbox__${tool}`, "mcp__mailbox__quote_generation"]);
  const hidden = (turnId: string, id: string, createdAt: string, text: string, tool: string): ConversationMessage => ({
    ...inboxReply(turnId, createdAt, text, tool),
    id,
    itemType: "commentary",
  });
  const inboxMessages: ConversationMessage[] = [
    prompt("quiet-ask", "quiet", "2026-12-16T01:00:00.000Z"),
    hidden("quiet", routineQuietStepsItemId("quiet"), "2026-12-16T01:00:01.000Z", "", "quiet_search"),
    prompt("thought-ask", "thought", "2026-12-16T02:00:00.000Z", "agent"),
    hidden("thought", "rs_0a1b", "2026-12-16T02:00:01.000Z", "Hidden parrot plan.", "thought_search"),
    prompt("first-ask", "steered", "2026-12-16T03:00:00.000Z"),
    prompt("second-ask", "steered", "2026-12-16T03:00:01.000Z"),
    hidden("steered", routineQuietStepsItemId("steered"), "2026-12-16T03:00:02.000Z", "", "steered_search"),
    prompt("note-ask", "note", "2026-12-16T04:00:00.000Z"),
    hidden("note", "msg_0a1b", "2026-12-16T04:00:01.000Z", "I look now.", "note_search"),
    prompt("answer-ask", "answer", "2026-12-16T05:00:00.000Z"),
    inboxReply("answer", "2026-12-16T05:00:01.000Z", "Two new letters.", "answer_search"),
  ];
  for (const turnId of ["quiet", "thought", "steered", "note", "answer", null]) {
    if (turnId)
      database.bindProviderSession({
        threadId,
        provider: "codex",
        externalSessionId: `native-${turnId}`,
        model: agent.model,
        effort: agent.reasoningEffort,
      });
    database.persistConversation(
      { agentId: agent.id, threadId, activeTurnId: turnId, revision: 0, messages: [...inboxMessages, image, profile] },
      "conversation.seeded",
    );
  }
  const hiddenSteps: Awaited<ReturnType<typeof search>>["messages"] = [];
  for (const [tool, messageId] of [
    ["quiet_search", "quiet-ask"],
    ["thought_search", "thought-ask"],
    ["steered_search", "second-ask"],
    ["note_search", "msg_0a1b"],
    ["answer_search", "answer"],
  ] as const) {
    const found = (await search(`mailbox.${tool}`)).messages;
    assert.deepEqual(
      found.map((message) => [message.messageId, message.matchedTools]),
      [[messageId, [`mailbox.${tool} (completed)`]]],
    );
    hiddenSteps.push(...found);
  }
  assert.doesNotMatch(JSON.stringify(hiddenSteps), /parrot/);
  assert.deepEqual((await search("parrot")).messages, []);
  assert.deepEqual(
    (await search("mailbox missing scope")).messages.map((message) => message.messageId),
    ["answer", "msg_0a1b", "second-ask", "thought-ask", "quiet-ask"],
  );
  const inboxOnly = (await search("inbox")).messages;
  assert.ok(inboxOnly.length > 0 && inboxOnly.every((message) => message.matchedTools === undefined));
  const steered = await page("history_search", { query: "steered_search", limit: 1 });
  assert.equal(steered.messages[0]?.messageId, "second-ask");
  assert.ok(typeof steered.cursor === "string");
  assert.deepEqual((await page("history_search", { cursor: steered.cursor })).messages, []);
  let skippedChats: unknown;
  const nextOf = async (query: string, after?: string) => {
    const response = await runCauseEffect(
      history.searchAll(agent.id, threadId, { query, ...(after ? { after } : {}) }),
    );
    const item = response.contentItems[0];
    assert.ok(item?.type === "inputText");
    const result = JSON.parse(item.text);
    assert.ok(isDynamicRecord(result) && result.more === false && typeof result.next === "string");
    skippedChats = result.skippedChats;
    return result.next;
  };
  const oneWord = await nextOf("mango");
  assert.equal(skippedChats, undefined);
  assert.match(oneWord, /^This search of your chats is complete\./);
  assert.doesNotMatch(oneWord, /nextCursor|Search again/);
  const suggestsAnother = /Search again with fewer or shorter words\..*nextCursor/;
  assert.match(await nextOf("mango lassi"), suggestsAnother);
  assert.match(await nextOf('"mango lassi"'), suggestsAnother, "A quoted phrase has several words.");
  assert.match(await nextOf("mango", agent.updatedAt), suggestsAnother, "A time window is not the whole history.");
  assert.doesNotMatch(await nextOf("youart"), /complete/);
  const thread = (name: string): AgentThreadRecord => ({
    agentId: agent.id,
    taskId: name,
    threadId: `openbot-thread-${name}`,
    origin: "user",
    title: name,
    titleSource: "user",
    outcome: null,
    error: null,
    createdAt: agent.updatedAt,
    updatedAt: agent.updatedAt,
    closedAt: null,
    branch: null,
    routineId: null,
    workflowId: null,
  });
  threads = [thread("unreadable")];
  const unread = await nextOf("mango");
  assert.match(unread, suggestsAnother, "A chat that OpenBot could not read keeps the search open.");
  assert.equal(skippedChats, 1);
  const manyThreads = async (count: number) => {
    threads = Array.from({ length: count }, (_, index) => thread(`empty-${index}`));
    const response = await runCauseEffect(history.searchAll(agent.id, threadId, { query: "youart" }));
    const item = response.contentItems[0];
    assert.ok(item?.type === "inputText");
    const { messages, more, searchedNewestChats } = JSON.parse(item.text);
    return { found: messages.length, more, searchedNewestChats };
  };
  assert.deepEqual(await manyThreads(8), { found: 1, more: false, searchedNewestChats: undefined });
  assert.deepEqual(await manyThreads(9), { found: 1, more: true, searchedNewestChats: 8 });
  await mkdir(out, { recursive: true });
  await writeFile(
    join(out, "report.json"),
    JSON.stringify({ workflow, avatar, both, hiddenSteps, cursorRefusals, oneWord, unread, passed: true }, null, 2),
  );
} finally {
  database.close();
  await rm(root, { recursive: true, force: true });
}
