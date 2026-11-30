/**
 * Fork (docs/fork/FEATURES.md #150): `/task` and drafts end to end on a real AgentService with a fake Codex
 * (scripts/fork/planner-slash-fake-codex.cjs) and the real tool path. Checks REPORT.md §6 row 2:
 * `/task Ship export fix @friday #filmcraft` parses, links the chat and message, posts the card fast with no
 * model call; the assigned bot analyzes on its own, read-only; a 2-bot draft starts 2 threads, both on the team
 * board, each with a draft; Accept discards the other; undo after Accept restores the task; a task an agent
 * creates links its chat. Run: `tsx scripts/fork/planner-slash-e2e.ts`.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-slash-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-planner-slash-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
process.env.PLANNER_FAKE_LOG = fakeLog;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../../src/backend/agent-service");
const { AgentStore } = await import("../../src/backend/agent-store");
const { runCauseEffect } = await import("../../src/backend/effect-boundary");
const { forkHub } = await import("../../src/backend/fork-hub");
const { MailboxStore } = await import("../../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../../src/backend/openbot-database");
const { SidebarLayoutStore } = await import("../../src/backend/sidebar-layout-store");
const { LibraryFoldersStore } = await import("../../src/backend/library-folders-store");
const { discoverTools } = await import("../../src/backend/agent/tool-catalog");

const PERSON = { id: "local", name: "Alex" };

interface LogEntry {
  kind: "turn" | "tool";
  threadId: string;
  turnId: string;
  text?: string;
  sandbox?: { type: string; writableRoots?: string[] } | null;
  tool?: string;
  result?: { success: boolean; contentItems: { type: string; text: string }[] } | null;
}

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function logs(): LogEntry[] {
  try {
    return readFileSync(fakeLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  timings: Record<string, number>;
  passed: boolean;
  error?: string;
} = { checks: [], timings: {}, passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail && !condition ? { detail } : {}) });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

await writeFile(
  fakeCodex,
  `#!/bin/sh\nexec node ${JSON.stringify(resolve(import.meta.dirname, "planner-slash-fake-codex.cjs"))} "$@"\n`,
  {
    mode: 0o755,
  },
);
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const library = new LibraryFoldersStore(join(userData, "library-folders.json"));
const agents = new AgentService({
  store,
  mailbox,
  browser,
  sidebarLayout: sidebar,
  libraryFolders: {
    getSnapshot: () => library.getSnapshot(),
    placeInPath: (agentId, names, fileIds, context) => library.placeInPath(agentId, names, fileIds, context),
    mutate: (action, context) => library.mutate(action, context),
    removeAgent: (agentId) => library.removeAgent(agentId),
    fileAgents: () => Effect.succeed(new Map<string, string | null>()),
    fileWorkflows: () => Effect.succeed(new Map()),
  },
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
  channelRemotePerson: () => false,
  approvalAutomation: {
    autoApproves: () => true,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});

function idle(agentId: string) {
  return waitFor(
    "the chat to be idle",
    () =>
      agents
        .listQueue(agentId)
        .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)) &&
      agents.listTasks(agentId).tasks.every((task) => task.state !== "running" && task.state !== "queued"),
  );
}

async function makeAgent(name: string, title: string, description: string) {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description,
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await idle(agent.id);
  await runCauseEffect(agents.updateAgent({ agentId: agent.id, title, description }));
  return agent;
}

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(library.initialize());
  await runCauseEffect(agents.initialize());
  const chief = await makeAgent("Chief", "Team lead", "Chief organizes the team and answers questions.");
  const filmy = await makeAgent("Filmy", "Video editor", "Cuts film, exports video and fixes export presets.");
  const codey = await makeAgent("Codey", "Software engineer", "Writes TypeScript and fixes bugs.");
  const planner = forkHub.planner;
  const slash = forkHub.plannerSlash;
  assert.ok(planner && slash, "The planner and /task are running.");

  const search = JSON.stringify(
    discoverTools(
      {
        threadId: "t",
        turnId: "t",
        callId: "c",
        namespace: "openbot",
        tool: "tool_search",
        arguments: { queries: ["planner drafts", "submit draft"] },
      },
      "codex",
    ),
  );
  pass(
    "tool_search finds the draft tools",
    ["plan_request_drafts", "plan_submit_draft", "plan_list_drafts", "plan_accept_draft"].every((name) =>
      search.includes(`openbot.${name}`),
    ),
    search.slice(0, 400),
  );

  // A message in the chat to link.
  await runCauseEffect(agents.sendMessage({ agentId: chief.id, text: "The export breaks on three clips." }));
  await idle(chief.id);
  const chiefThread = store.get(chief.id)?.threadId ?? "";
  const userMessage = (await runCauseEffect(agents.readConversation(chief.id))).messages.find(
    (message) => message.author === "user" && (message.text ?? "").includes("export breaks"),
  );
  assert.ok(userMessage, "The user's message is in the chat.");
  const turnsBefore = logs().filter((entry) => entry.kind === "turn").length;

  // 1. /task through the normal send path: deterministic, no model call in the chat.
  const started = performance.now();
  const receipt = await runCauseEffect(
    agents.sendMessage({ agentId: chief.id, text: "/task Ship export fix @friday #filmcraft !high" }),
  );
  report.timings.slashSendMs = Math.round(performance.now() - started);
  pass("/task returns a receipt with no delivery (nothing queued for the model)", receipt.deliveries.length === 0);
  const taskRow = await waitFor("the task", () =>
    planner.listTasks({ text: "Ship export fix" }).tasks.find((task) => task.title === "Ship export fix"),
  );
  pass(
    "/task sets the date (next Friday), the tag and the priority",
    taskRow.due?.date !== undefined && taskRow.tags[0] === "filmcraft" && taskRow.priority === 3,
    JSON.stringify(taskRow),
  );
  const friday = new Date(`${taskRow.due?.date}T12:00:00Z`).getUTCDay();
  pass("The date is a Friday", friday === 5, taskRow.due?.date);
  pass(
    "The task links the chat",
    taskRow.links.some((link) => link.kind === "chat" && link.agentId === chief.id && link.threadId === chiefThread),
    JSON.stringify(taskRow.links),
  );
  pass(
    "OpenBot picked the video editor for an export task",
    taskRow.assignees[0] === filmy.id && taskRow.assignment?.method === "auto",
    JSON.stringify(taskRow.assignment),
  );
  const cards = store.database.readConversationMessagesOfItemType(chief.id, chiefThread, `planner-task:${taskRow.id}`);
  pass("The task card is a message in the chat", cards.length === 1);
  pass("The card came in under 150 ms", report.timings.slashSendMs < 150, String(report.timings.slashSendMs));

  // The same through the IPC path, with a selected message: timed by the service itself.
  const made = slash.quickTask({ agentId: chief.id, text: "fix pins tmr 3pm !high", messageIds: [userMessage.id] });
  report.timings.quickTaskMs = made.ms;
  pass("quickTask itself takes under 150 ms", made.ms < 150, String(made.ms));
  pass(
    "fix pins tmr 3pm !high: time 15:00, high",
    made.task.due?.time === "15:00" && made.task.priority === 3,
    JSON.stringify(made.task.due),
  );
  pass(
    "A selected message becomes the task's context",
    made.task.links.some(
      (link) =>
        link.kind === "chat" &&
        link.messageIds?.includes(userMessage.id) === true &&
        (link.contextSnapshot ?? "").includes("export breaks"),
    ),
    JSON.stringify(made.task.links),
  );

  // 2. Analyze auto: the assigned bot's analysis runs on its own, read-only, and hands in a plan.
  const analysis = await waitFor("the analysis to be ready", () => {
    const draft = planner.task(taskRow.id)?.drafts.find((entry) => entry.kind === "analysis");
    return draft?.state === "ready" ? draft : null;
  });
  pass("The analysis is by the assigned bot", analysis.agentId === filmy.id);
  pass(
    "The analysis has the plan and estimate",
    analysis.estimateMin === 45 && (analysis.summary ?? "").startsWith("Plan:"),
    JSON.stringify(analysis),
  );
  const turnsAfter = logs()
    .filter((entry) => entry.kind === "turn")
    .slice(turnsBefore);
  pass(
    "No model turn saw the /task line",
    turnsAfter.every((entry) => !(entry.text ?? "").includes("/task")),
    JSON.stringify(turnsAfter.map((entry) => entry.text?.slice(0, 80))),
  );
  const analysisTurn = turnsAfter.find((entry) => (entry.text ?? "").includes("[Planner analysis"));
  pass(
    "The analysis turn runs with nothing writable",
    analysisTurn?.sandbox?.type === "workspaceWrite" && analysisTurn.sandbox.writableRoots?.length === 0,
    JSON.stringify(analysisTurn?.sandbox),
  );
  const refused = logs().find(
    (entry) => entry.kind === "tool" && entry.tool === "plan_create_task" && entry.threadId === analysisTurn?.threadId,
  );
  pass(
    "The analysis run cannot make changes (a write tool is refused)",
    refused?.result?.success === false && JSON.stringify(refused.result).includes("read-only"),
    JSON.stringify(refused?.result),
  );
  pass("No task was made by the analysis", planner.listTasks({ text: "side effect" }).tasks.length === 0);
  pass(
    "No real draft started without a click",
    (planner.task(taskRow.id)?.drafts ?? []).every((draft) => draft.kind === "analysis"),
  );
  const runTask = agents.listTasks(filmy.id).tasks.find((task) => task.draftFor?.taskId === taskRow.id);
  pass(
    "The analysis thread carries draftFor",
    runTask?.draftFor?.kind === "analysis",
    JSON.stringify(runTask?.draftFor),
  );

  // 3. Draft with ▾: two bots, side by side; both on the team board.
  slash.request({ taskId: taskRow.id, agentIds: [filmy.id, codey.id], kind: "draft" }, { kind: "user" });
  const board = await waitFor("both drafts on the team board", () => {
    const drafts = agents.forkTeamBoard({ leadId: chief.id }).drafts?.filter((draft) => draft.kind === "draft") ?? [];
    return drafts.length === 2 ? drafts : null;
  });
  pass(
    "2 drafts are on the team board",
    new Set(board.map((draft) => draft.agentId)).size === 2,
    JSON.stringify(board),
  );
  const ready = await waitFor("both drafts ready", () => {
    const drafts = planner.task(taskRow.id)?.drafts.filter((draft) => draft.kind === "draft") ?? [];
    return drafts.length === 2 && drafts.every((draft) => draft.state === "ready") ? drafts : null;
  });
  pass(
    "Each bot returned a draft",
    ready.every((draft) => (draft.summary ?? "") !== ""),
    JSON.stringify(ready),
  );
  pass(
    "Two separate side threads",
    new Set(ready.map((draft) => draft.agentTaskId)).size === 2 && ready.every((draft) => draft.agentTaskId),
  );
  await idle(filmy.id);
  await idle(codey.id);
  const before = planner.task(taskRow.id);
  const chosen = ready[0];
  assert.ok(chosen && before);
  const accepted = slash.accept({ taskId: taskRow.id, draftId: chosen.id }, { kind: "user" });
  assert.ok(accepted.status === "applied");
  const after = planner.task(taskRow.id);
  pass("Accept marks the task done", after?.status === "done");
  pass(
    "Accept discards the other draft",
    after?.drafts
      .filter((draft) => draft.kind === "draft")
      .map((draft) => draft.state)
      .sort()
      .join(",") === "accepted,discarded",
    JSON.stringify(after?.drafts.map((draft) => draft.state)),
  );
  planner.undo({ groupId: accepted.change.groupId }, { kind: "user" });
  pass("Undo after Accept restores the task", JSON.stringify(planner.task(taskRow.id)) === JSON.stringify(before));

  // 4. An agent-created task links its chat (through the real tool path).
  const toolsBefore = logs().filter((entry) => entry.kind === "tool").length;
  await runCauseEffect(
    agents.sendMessage(
      {
        agentId: codey.id,
        text: `PLANNER-CALL <<ARGS${JSON.stringify({ __tool: "plan_create_task", title: "Write the release note" })}ARGS>>`,
      },
      PERSON,
    ),
  );
  await waitFor("the create", () => logs().filter((entry) => entry.kind === "tool").length > toolsBefore);
  const agentTask = await waitFor("the agent task", () => planner.listTasks({ text: "release note" }).tasks[0]);
  pass(
    "A task an agent creates links its chat",
    agentTask.links.some(
      (link) => link.kind === "chat" && link.agentId === codey.id && link.threadId === store.get(codey.id)?.threadId,
    ),
    JSON.stringify(agentTask.links),
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const check of report.checks) process.stdout.write(`${check.passed ? "ok  " : "FAIL"} ${check.name}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
